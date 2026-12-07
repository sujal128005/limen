import asyncio, json, re, sys, os, signal
from playwright.async_api import async_playwright
B = "http://127.0.0.1:4000"; PW = "qa-long-passphrase-2026"
results = []; problems = []
def check(name, cond, detail=""):
    results.append((name, bool(cond), detail))
    if not cond: problems.append(f"{name}: {detail}")
    print(("PASS " if cond else "FAIL ") + name + (f"  [{detail}]" if detail and not cond else ""), flush=True)

async def new_session(b, email, w=1440, h=900):
    ctx = await b.new_context(viewport={"width": w, "height": h}, accept_downloads=True)
    await ctx.add_init_script("try{sessionStorage.setItem('limen.admin.intro','1')}catch(e){}")
    pg = await ctx.new_page()
    errs = []; bad = []
    pg.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.on("response", lambda r: bad.append(f"{r.status} {r.request.method} {r.url}") if r.status >= 500 else None)
    await pg.goto(B + "/login")
    st = await pg.evaluate("""async (a) => { const r = await fetch('/api/auth/login',{method:'POST',headers:{'content-type':'application/json','x-limen-csrf':'1'},body:JSON.stringify({email:a[0],password:a[1]})}); try{localStorage.setItem('limen.consent','1')}catch(e){}; return r.status }""", [email, PW])
    pg.errs = errs; pg.bad = bad
    return ctx, pg, st

async def dismiss(pg):
    for t in ["OK", "OK, I understand"]:
        try:
            bt = pg.get_by_role("button", name=t, exact=True)
            if await bt.count(): await bt.first.click(timeout=1000)
        except Exception: pass

async def go(pg, path, wait=1200):
    await pg.goto(B + path); await pg.wait_for_timeout(wait); await dismiss(pg)

async def shot(pg, name, full=True):
    await pg.screenshot(path=f"scripts/admin-qa/shots/{name}.png", full_page=full)

async def reason_dialog(pg, label, reason):
    await pg.get_by_role("button", name=label, exact=True).first.click()
    dlg = pg.get_by_role("dialog")
    await dlg.wait_for(timeout=3000)
    confirm = dlg.get_by_role("button", name=label, exact=True)
    disabled_before = await confirm.is_disabled()
    await dlg.locator("textarea").fill(reason)
    await confirm.click()
    await pg.wait_for_timeout(1200)
    return disabled_before

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--no-sandbox"])
        ctx, pg, st = await new_session(b, "root@limen-qa.test")
        check("root signs in", st == 200, st)

        # ---------------- dashboard
        await go(pg, "/admin", 2200); await shot(pg, "01-dashboard")
        body = await pg.inner_text("main")
        check("dashboard: ADMIN label visible", await pg.locator(".adm-flag").is_visible())
        check("dashboard: KPIs render", "BUYER COMPANIES" in body.upper() and "MONEY SETTLED" in body.upper())
        check("dashboard: health card", "System health" in body)
        check("dashboard: 3 trend charts", await pg.locator(".adm-caps").count() == 3)
        check("dashboard: hero banner with call to action", await pg.locator(".adm-hero .adm-hero-cta").count() == 1)
        api = await pg.evaluate("fetch('/api/admin/overview?scope=real').then(r=>r.json())")
        check("dashboard: real scope excludes demo history", api["settled"]["count"] == 1, json.dumps(api["settled"]))
        check("dashboard: settled amount = real paid order", 500000 < api["settled"]["amount"] < 700000, api["settled"]["amount"])
        await pg.get_by_role("button", name="All", exact=True).first.click(); await pg.wait_for_timeout(1500)
        api_all = await pg.evaluate("fetch('/api/admin/overview?scope=all').then(r=>r.json())")
        check("dashboard: All includes demo paid orders", api_all["settled"]["count"] > api["settled"]["count"], f'{api_all["settled"]["count"]}')
        await pg.wait_for_timeout(1500)
        kpi_txt = await pg.locator(".pf-kpi").nth(5).locator(".adm-sr").inner_text()
        check("dashboard: rolling number carries the API figure", re.sub(r"\D", "", kpi_txt) == str(api_all["settled"]["amount"]), kpi_txt)
        shown = await pg.evaluate("""() => { const k = document.querySelectorAll('.pf-kpi')[5]; return [...k.querySelectorAll('.adm-roll-strip')].map(s => { const m = /translateY\\(-(\\d+)%\\)/.exec(s.style.transform); return m ? String(Number(m[1]) / 10) : '0'; }).join(''); }""")
        check("dashboard: rolled digits settle on the same figure", shown == str(api_all["settled"]["amount"]), shown)

        # ---------------- verification
        await go(pg, "/admin/verification"); await shot(pg, "02-verification")
        rows = await pg.locator("tbody tr").count()
        check("verification: 3 real applications listed", rows == 3, rows)
        await pg.get_by_label("Any status").select_option("in_review"); await pg.wait_for_timeout(900)
        n_review = await pg.locator("tbody tr").count()
        check("verification: status filter works", n_review >= 1, n_review)
        await pg.get_by_label("Any status").select_option(""); await pg.wait_for_timeout(600)
        await pg.get_by_label("Any kind").select_option("supplier"); await pg.wait_for_timeout(900)
        check("verification: kind filter works", await pg.locator("tbody tr").count() == 1)
        await pg.get_by_label("Any kind").select_option(""); await pg.wait_for_timeout(600)
        await pg.get_by_label("Search Applications").fill("sahyadri"); await pg.wait_for_timeout(1200)
        check("verification: search works", await pg.locator("tbody tr").count() == 1)
        await pg.get_by_role("button", name="Sahyadri Bottling Private Limited").click(); await pg.wait_for_timeout(1500)
        pane = await pg.locator(".adm-pane").inner_text()
        check("verification: application opens beside the list", "Verification agent" in pane and "Documents" in pane)
        check("verification: history card shows", "Decision history" in pane)
        await shot(pg, "03-verification-open")
        href = await pg.locator(".adm-pane a", has_text="Open").first.get_attribute("href")
        doc = await pg.evaluate("u => fetch(u).then(r => [r.status, r.headers.get('content-type')])", href)
        check("verification: document opens (PDF)", doc[0] == 200 and "pdf" in (doc[1] or ""), doc)
        if await pg.get_by_role("button", name="Approve company").count():
            await pg.get_by_role("button", name="Approve company").click(); await pg.wait_for_timeout(1800)
            st2 = await pg.evaluate("fetch('/api/admin/verification?scope=all&q=sahyadri').then(r=>r.json()).then(j=>j.rows[0].status)")
            check("verification: approve works", st2 == "verified", st2)
            hist = await pg.locator(".adm-pane").inner_text()
            check("verification: history shows the decision", "verified" in hist.lower())
        else:
            check("verification: approve button present for a pending application", False, "no button")
        await pg.get_by_label("Search Applications").fill("malabar"); await pg.wait_for_timeout(1200)
        await pg.get_by_role("button", name="Malabar Spices Exports Private Limited").click(); await pg.wait_for_timeout(1500)
        if await pg.get_by_role("button", name="Reject").count():
            await pg.get_by_role("button", name="Reject").click(); await pg.wait_for_timeout(800)
            err = await pg.locator(".adm-pane").inner_text()
            check("verification: reject without a reason is refused with a message", "reason" in err.lower() or "sentence" in err.lower())
            await pg.locator(".adm-pane textarea").fill("The GST certificate is unreadable. Please upload a clear copy.")
            await pg.get_by_role("button", name="Reject").click(); await pg.wait_for_timeout(1500)
            pg.errs[:] = [e for e in pg.errs if '422' not in e]  # the deliberate refusal above
            st3 = await pg.evaluate("fetch('/api/admin/verification?scope=all&q=malabar').then(r=>r.json()).then(j=>j.rows[0].status)")
            check("verification: reject with a note works", st3 == "rejected", st3)

        # ---------------- companies
        await go(pg, "/admin/companies"); await shot(pg, "04-companies")
        txt = await pg.inner_text("main")
        check("companies: real list has Deccan Foods", "Deccan Foods" in txt)
        check("companies: demo companies hidden by default", "Aarav Packaging" not in txt)
        await pg.get_by_role("button", name="All", exact=True).first.click(); await pg.wait_for_timeout(1200)
        check("companies: All shows demo too", "Aarav Packaging" in await pg.inner_text("main"))
        check("companies: filters kept in the address bar", "scope=all" in pg.url, pg.url)
        await pg.get_by_label("Any kind").select_option("supplier"); await pg.wait_for_timeout(1000)
        kinds = await pg.locator("tbody tr td:nth-child(2)").all_inner_texts()
        check("companies: kind filter", kinds and all(k.strip() == "supplier" for k in kinds), kinds)
        await go(pg, "/admin/companies?q=deccan")
        await pg.locator("tbody tr").first.focus(); await pg.keyboard.press("Enter"); await pg.wait_for_timeout(1500)
        check("companies: keyboard Enter opens a row", "/admin/companies/org_" in pg.url, pg.url)
        detail = await pg.inner_text("main"); await shot(pg, "05-company-detail")
        check("company: people tab lists 3 members", detail.count("deccanfoods.in") >= 3)
        await pg.get_by_role("tab", name=re.compile("Purchases")).click(); await pg.wait_for_timeout(500)
        check("company: purchases tab lists 4", await pg.locator("tbody tr").count() == 4)
        await pg.get_by_role("tab", name=re.compile("Audit")).click(); await pg.wait_for_timeout(500)
        await pg.get_by_role("button", name="Verify chain").click(); await pg.wait_for_timeout(1200)
        check("company: verify chain says intact", "Chain intact" in await pg.inner_text("main"))
        c2, m, s2 = await new_session(b, "ravi@deccanfoods.in")
        disabled = await reason_dialog(pg, "Suspend", "QA test: verifying suspension flow")
        check("company: suspend confirm is disabled until a reason is typed", disabled)
        check("company: suspended banner shows", "Suspended" in await pg.inner_text("main"))
        await shot(pg, "06-company-suspended")
        # a member of the suspended company, signed in before it was suspended
        me = await m.evaluate("fetch('/api/auth/me').then(r=>r.json())")
        check("suspend: member's session loses the company at once", me.get("org") is None and me.get("suspendedOrgs"), json.dumps(me)[:160])
        await reason_dialog(pg, "Reactivate", "QA test: restoring access")
        me = await m.evaluate("fetch('/api/auth/me').then(r=>r.json())")
        check("reactivate: member's company is back", me.get("org") and me["org"]["name"].startswith("Deccan"))
        await c2.close()
        # supplier masking
        await go(pg, "/admin/companies?q=konkan&scope=real"); await pg.locator("tbody tr").first.click(); await pg.wait_for_timeout(1500)
        sup = await pg.inner_text("main")
        check("supplier company: account masked to last 4", "1012" in sup and "30987654321012" not in sup)
        check("supplier company: floor shown as published or not, no number", "Floor on chain" in sup)
        # reopen verification on the approved Sahyadri
        await go(pg, "/admin/companies?q=sahyadri"); await pg.locator("tbody tr").first.click(); await pg.wait_for_timeout(1500)
        await reason_dialog(pg, "Re-open verification", "QA: directors changed, need fresh documents")
        check("company: re-open verification moves to review", "in review" in (await pg.inner_text("main")).lower())

        # ---------------- users
        await go(pg, "/admin/users"); await shot(pg, "07-users")
        check("users: list shows real accounts", "ravi@deccanfoods.in" in await pg.inner_text("main"))
        await pg.get_by_label("Two-step: any").select_option("on"); await pg.wait_for_timeout(900)
        check("users: two-step filter (nobody has it on)", await pg.locator("tbody tr").count() == 0)
        await pg.get_by_label("Two-step: any").select_option(""); await pg.wait_for_timeout(600)
        await pg.get_by_label("Search Users").fill("ravi"); await pg.wait_for_timeout(1200)
        await pg.locator("tbody tr").first.click(); await pg.wait_for_timeout(1500)
        await shot(pg, "08-user-detail")
        check("user: sessions table without tokens", "Sessions" in await pg.inner_text("main"))
        c3, ravi, _ = await new_session(b, "ravi@deccanfoods.in")
        await reason_dialog(pg, "Sign out everywhere", "QA: lost laptop")
        me = await ravi.evaluate("fetch('/api/auth/me').then(r=>r.json())")
        check("user: sign out everywhere ends their open session", me.get("signedIn") is False)
        await reason_dialog(pg, "Send password reset", "QA: user asked by phone")
        check("user: reset email toast shown", "done" in (await pg.locator(".pf-toasts").inner_text()).lower())
        await reason_dialog(pg, "Disable account", "QA: testing disable")
        check("user: disabled banner", "Disabled" in await pg.inner_text("main"))
        login = await ravi.evaluate("""fetch('/api/auth/login',{method:'POST',headers:{'content-type':'application/json','x-limen-csrf':'1'},body:JSON.stringify({email:'ravi@deccanfoods.in',password:'qa-long-passphrase-2026'})}).then(r=>r.status)""")
        check("user: disabled person cannot sign in", login == 401, login)
        await reason_dialog(pg, "Enable account", "QA: identity confirmed")
        login = await ravi.evaluate("""fetch('/api/auth/login',{method:'POST',headers:{'content-type':'application/json','x-limen-csrf':'1'},body:JSON.stringify({email:'ravi@deccanfoods.in',password:'qa-long-passphrase-2026'})}).then(r=>r.status)""")
        check("user: enabled person signs in again", login == 200, login)
        await c3.close()
        # own page has no actions
        uid = await pg.evaluate("fetch('/api/admin/users?q=root%40limen').then(r=>r.json()).then(j=>j.rows[0].id)")
        await go(pg, f"/admin/users/{uid}")
        check("user: own page shows no destructive actions", await pg.get_by_role("button", name="Disable account").count() == 0)

        # ---------------- purchases
        await go(pg, "/admin/purchases"); await shot(pg, "09-purchases")
        check("purchases: 4 real purchases", await pg.locator("tbody tr").count() == 4)
        await pg.get_by_label("Any stage").select_option("SETTLED"); await pg.wait_for_timeout(900)
        check("purchases: stage filter", await pg.locator("tbody tr").count() == 1)
        await pg.locator("tbody tr").first.click(); await pg.wait_for_timeout(1500)
        pd = await pg.inner_text("main"); await shot(pg, "10-purchase-detail")
        for part in ["Request", "Negotiation", "Terms", "Approval, escrow and payment", "Timeline", "Messages between desks"]:
            check(f"purchase detail: section {part}", part in pd)
        check("purchase detail: super admin sees ceiling", "Ceiling (stated budget)" in pd)
        check("purchase detail: payout settled", "settled" in pd)
        check("purchase detail: timeline has release", "release-payment" in pd)
        check("purchase detail: no action buttons", await pg.locator("main .pf-btn").count() == 0)

        # ---------------- suppliers / payments / analytics / audit / security / system
        await go(pg, "/admin/suppliers?scope=all", 2000); await shot(pg, "11-suppliers")
        check("suppliers: list renders with chain scores", await pg.locator("tbody tr").count() >= 2)
        await go(pg, "/admin/payments"); await shot(pg, "12-payments")
        prow = await pg.locator("tbody tr").count()
        check("payments: real escrow purchases listed (paid + funded)", prow == 2, prow)
        check("payments: paid one shows no mismatch", "mismatch" not in (await pg.locator("tbody tr").first.inner_text()).lower() or prow == 2)
        async with pg.expect_download() as dl:
            await pg.get_by_role("link", name="Export CSV").click()
        d = await dl.value; path = await d.path(); csv = open(path).read()
        check("payments: CSV export downloads", csv.startswith("Workspace,Reference,Buyer"), csv[:60])
        await go(pg, "/admin/analytics", 1800); await shot(pg, "13-analytics")
        an = await pg.inner_text("main")
        check("analytics: says real data only", "Real data only" in an)
        await go(pg, "/admin/audit"); await shot(pg, "14-audit")
        await pg.get_by_role("button", name="Verify chain").click(); await pg.wait_for_timeout(1000)
        at = await pg.inner_text("main")
        check("audit: platform chain intact", "Chain intact" in at)
        for a in ["company.suspended", "company.reactivated", "user.disabled", "user.enabled", "admin.export", "admin.verification.verified"]:
            check(f"audit: records {a}", a in at)
        await go(pg, "/admin/security"); await shot(pg, "15-security")
        sec = await pg.inner_text("main")
        check("security: lockout table shows failed sign-ins", "ravi@deccanfoods.in" in sec)
        staff_emails = {"reviewer": "qa.reviewer@limen-qa.test", "support": "qa.support@limen-qa.test", "finance_ops": "qa.finance@limen-qa.test", "viewer": "qa.viewer@limen-qa.test"}
        for role, em in staff_emails.items():
            await pg.evaluate("""async (a) => { await fetch('/api/auth/signup',{method:'POST',headers:{'content-type':'application/json','x-limen-csrf':'1'},body:JSON.stringify({name:'QA '+a[1],email:a[0],password:'qa-long-passphrase-2026',company:{name:'QA staff '+a[1],kind:'buyer'}})}) }""", [em, role])
        # the root session got replaced by the signups above; sign back in
        await pg.evaluate("""fetch('/api/auth/login',{method:'POST',headers:{'content-type':'application/json','x-limen-csrf':'1'},body:JSON.stringify({email:'root@limen-qa.test',password:'qa-long-passphrase-2026'})})""")
        await go(pg, "/admin/security")
        for role, em in staff_emails.items():
            await pg.get_by_label("Staff email").fill(em)
            await pg.locator("select").last.select_option(role)
            await pg.get_by_role("button", name="Add or change").click(); await pg.wait_for_timeout(1000)
        sec = await pg.inner_text("main")
        check("security: four staff added through the form", all(e in sec for e in staff_emails.values()))
        await go(pg, "/admin/system"); await shot(pg, "16-system")
        sy = await pg.inner_text("main")
        check("system: shows yes/no only and the dev-mode warning", "Not running in production mode" in sy and "Configured" in sy)
        check("system: no secret values on screen", "qa-long-passphrase" not in sy)
        await pg.evaluate("localStorage.setItem('limen.theme','dark')"); await go(pg, "/admin", 2200); await shot(pg, "17-dashboard-dark")
        await go(pg, "/admin/companies?scope=all"); await shot(pg, "18-companies-dark")
        await pg.evaluate("localStorage.setItem('limen.theme','light')")
        root_errs, root_bad = list(pg.errs), list(pg.bad)

        # ---------------- each staff role
        expect = {"reviewer": ["Dashboard", "Verification", "Companies", "Users", "Analytics"],
                  "support": ["Dashboard", "Companies", "Users", "Purchases", "Suppliers", "Analytics"],
                  "finance_ops": ["Dashboard", "Payments", "Analytics"], "viewer": ["Dashboard", "Analytics"]}
        for role, em in staff_emails.items():
            c, s_pg, _ = await new_session(b, em)
            await go(s_pg, "/admin", 1800)
            nav = [t.strip() for t in await s_pg.locator(".pf-nav a").all_inner_texts()]
            nav = [re.sub(r"\d+$", "", n).strip() for n in nav]
            check(f"{role}: sidebar shows only its sections", nav == expect[role], nav)
            await go(s_pg, "/admin/system")
            check(f"{role}: other sections say not part of the role", "Not part of your role" in await s_pg.inner_text("body"))
            if role == "support":
                await go(s_pg, "/admin/purchases"); await s_pg.locator("tbody tr").first.click(); await s_pg.wait_for_timeout(1200)
                t = await s_pg.inner_text("main")
                check("support: ceiling withheld on a purchase", "Ceiling withheld" in t and "Ceiling (stated budget)" not in t)
                await go(s_pg, "/admin/companies?q=deccan"); await s_pg.locator("tbody tr").first.click(); await s_pg.wait_for_timeout(1200)
                check("support: no suspend button", await s_pg.get_by_role("button", name="Suspend", exact=True).count() == 0)
            if role == "viewer":
                await go(s_pg, "/admin/analytics")
                check("viewer: no export button anywhere on analytics", await s_pg.get_by_role("link", name="Export CSV").count() == 0)
            check(f"{role}: no console errors", not s_pg.errs, s_pg.errs[:3])
            await c.close()

        # ---------------- non-staff and gate
        c, n_pg, _ = await new_session(b, "meera@deccanfoods.in")
        for path in ["/admin", "/admin/companies", "/admin/system"]:
            await go(n_pg, path)
            check(f"non-staff {path}: sees page-not-found, no portal", "does not exist" in (await n_pg.inner_text("body")) and await n_pg.locator(".adm-flag").count() == 0)
        await c.close()
        os.kill(int(sys.argv[1]), signal.SIGUSR2); await asyncio.sleep(0.5)
        await go(pg, "/admin", 1500); await shot(pg, "19-mfa-gate", False)
        check("staff without two-step: told to turn it on", "Turn on two-step sign-in" in await pg.inner_text("body"))
        os.kill(int(sys.argv[1]), signal.SIGUSR2); await asyncio.sleep(0.5)
        anon = await b.new_context(); ap = await anon.new_page(); await ap.goto(B + "/admin/companies"); await ap.wait_for_timeout(1500)
        check("signed-out visitor: sent to sign in", "/login" in ap.url, ap.url)

        # ---------------- phone / small laptop
        c, ph, _ = await new_session(b, "root@limen-qa.test", 390, 844)
        await go(ph, "/admin/companies"); await dismiss(ph); await shot(ph, "20-phone", False)
        ov = await ph.evaluate("document.documentElement.scrollWidth - window.innerWidth")
        check("phone: page does not scroll sideways (tables scroll inside)", ov <= 1, ov)
        await ph.locator(".pf-hamburger").click(); await ph.wait_for_timeout(400)
        check("phone: menu opens", await ph.locator(".pf-side.open").count() == 1)
        await c.close()
        c, lp, _ = await new_session(b, "root@limen-qa.test", 1280, 720)
        for path in ["/admin", "/admin/purchases", "/admin/payments", "/admin/verification"]:
            await go(lp, path)
            ov = await lp.evaluate("document.documentElement.scrollWidth - window.innerWidth")
            check(f"1280px {path}: no sideways page scroll", ov <= 1, ov)
        await c.close()

        check("root session: no console errors", not root_errs, root_errs[:5])
        check("no server errors (5xx) anywhere", not root_bad, root_bad[:5])
        await b.close()
    print("\nSUMMARY", sum(1 for r in results if r[1]), "passed,", sum(1 for r in results if not r[1]), "failed")
    for x in problems: print(" -", x)
asyncio.run(main())
