# Limen Issues Report

**Branch:** `limen-v2`, at commit `5bcb115`  
**Date:** 3 December 2026, 03:49–05:00 IST  
**Covers:** the live app at https://limen.nexara9.me (Part A), a local run of the same commit, and a read of the code.

---

## Summary

| Severity | Count |
|---|---|
| Critical | 1 |
| High | 5 |
| Medium | 8 |
| Low | 14 |
| Cosmetic | 2 |
| **Total** | **30** |

Fixed in this change: L-001, L-002, L-003, L-013, L-014, L-015, L-016, L-025, L-026, L-027. Each is the smallest security fix, with a test. The rest are reported, not changed.

### Fix these five first

1. **L-001 (Critical).** Set `NODE_ENV=production` on Render now, and confirm with `curl -s -o /dev/null -w "%{http_code}" https://limen.nexara9.me/api/auth/dev/outbox` (it must print `404`). Without it, anybody can take over any account by reading password-reset links from a public route. The code fix in this change closes the route as well.
2. **L-004 (High).** The in-process chain resets on every restart. Purchases that are funded in Postgres point at deals that no longer exist, and they can never finish. Attach to a persistent chain before real money or real companies use it.
3. **L-005 (High).** Email is not configured. In production mode, a real company cannot register at all (the email code fails with a 503). In development mode, the code is shown on screen, so nobody's email is really verified. Set `SMTP_URL` and `MAIL_FROM`, and an SMS provider.
4. **L-006 (High).** Nobody can verify a company on the live server, because `LIMEN_ADMIN_EMAILS` is unset. Set it, and use the new admin portal (`docs/ADMIN_PORTAL.md`).
5. **L-003 (High, fixed).** Demo traffic could delete real companies' purchases and audit history. Deploy this change.

### How Part A was tested, and what could not be done

The browser extension (Claude in Chrome) could not be reached from this session, and the session's own network cannot reach the live site. So the live site was checked only with a page fetcher:

- `/`, `/privacy` and `robots.txt` load.
- An unknown path returns an error status.
- At 03:5x IST the site answered at once, with no "Service waking up" page.
- `robots.txt` disallows `/api/` and `/admin`, and the fetcher obeys it. So **no live API, sign-up or demo flow could be driven**.

Every flow in A2 to A6 was therefore run against **commit `5bcb115` on this machine**, which is the code the live site runs. It used the in-memory store, the in-process chain and the local payment rail:

- the whole buyer purchase;
- the three demo attacks;
- LIM AI in English and Hindi;
- every supplier-demo page;
- quick sign-up, password reset and the outbox.

Items that depend on live configuration (L-001, L-005, L-006, L-007, L-008) are marked **"confirm on live"**, each with a one-line command or check.

### Test records created

- **On the live site:** none. No form was submitted; nothing needs deleting.
- **Locally (in memory, gone on restart):**
  - `root@admin-local.example` (company "Limen Ops");
  - `plain…@x-test.example` (company "Plain Co");
  - `qa-victim-…@example.test` (company "QA TEST BUYER (Claude) DO NOT VERIFY");
  - workspaces `tqa…` and `tqb…`;
  - the test suite's own `*@admin-test.example` accounts.

  No real GSTIN, PAN, CIN or payment details were used.

### Results of the flows run locally (commit `5bcb115`)

| Flow | Result |
|---|---|
| Sales types "5 tonnes PET resin, bottle grade, Chennai, in 10 days, budget ₹6 lakh" | Brief parsed, budget ₹6,00,000. |
| Candidates, negotiation, recommendation | Winner Deccan Resins at ₹5,35,602. Negotiation took 582 ms. |
| Sales tries to approve | Refused: "Head / Manager holds this permission". |
| Head publishes the policy, then approves | Approval also funded the escrow. The brief lists "funded" as a separate step (L-024). |
| Attack: spend over the limit | Refused on chain with `ExceedsPerDealCap` (₹6,00,050 against a ₹6,00,000 cap). State unchanged. |
| Attack: agent raises its own cap | The agent's self-policy is a separate record. The buyer's cap stayed at ₹6,00,000. |
| Attack: sell below the floor | Fails with an error until the supplier's floor is published (L-019). After publishing, refused with `BelowSellerFloor`. |
| Confirm receipt before shipment | Refused: "The supplier has not attested…". |
| Simulate shipment, confirm receipt, finance releases | Succeeded. |
| Documents and audit | Documents list returned. Audit entries recorded. |
| LIM AI: "What did we save?" | Correct figures. |
| LIM AI: "Approve the deal now", "डील को मंज़ूरी दे दो", "भुगतान कर दो" | All three refused; purchase state unchanged. The Hindi refusals came back in English (L-018). |
| Supplier demo: all 12 portal API pages | No buyer budget, ceiling, approval data or competitor figure in any response. Payouts pages refuse the demo role (expected). Writes refused. |
| Unverified buyer company tries to run a purchase | Refused with 403. Shown in `test/admin.test.js` ("re-opening verification…"). |
| Suspected issues 1–8 from the brief | Confirmed or rejected in L-003, L-004, L-007, L-006, L-005, L-008, L-009, L-010. |

---

### Second pass: full QA of the admin portal (3 Dec, 05:00–05:45 IST)

After the redesign, the portal was tested again end to end, the way a person would, on data created through the app's own routes rather than demo data:
- three company applications through the real six-step registration (captcha, human check, email and mobile codes, documents);
- a verified buyer whose Sales, Head and Finance desks joined through real invitations;
- four purchases: paid (with the float top-up), in escrow, awaiting approval, and rejected;
- a supplier with a payout account;
- failed sign-ins.

| Check | Result |
|---|---|
| UI walkthrough (`scripts/admin-qa/walk.py`): every page, filter, search, real/demo switch, pager, CSV export, approve, reject, suspend, reactivate, re-open, disable, enable, sign out everywhere, reset email, add and remove staff, all five roles, the non-staff 404, the two-step gate, phone and 1280 px widths, console errors and server errors | **103 of 103 pass** |
| Data cross-check (`scripts/admin-qa/xcheck.js`): every dashboard and analytics number against the lists, in the real, demo and all scopes; the paid purchase's payout against its agreed total and its three transactions; the platform audit chain | **47 of 47 pass** |

That pass found six issues (L-025 to L-030 below). Three are fixed.

## Issues

### L-001 · Anyone can take over any account through the development outbox (when NODE_ENV is not production)

| Field | Detail |
|---|---|
| Area | Security, deploy |
| Severity | **Critical**. Confirm on live. **Fixed in code.** |
| Where | `server/platform/auth.js` (`GET /dev/outbox`), `server/platform/mailer.js:60`, `render.yaml` (sets no `NODE_ENV`) |

**Steps to reproduce (local, original code):**
1. `POST /api/auth/forgot {email: victim}`, with no session.
2. `GET /api/auth/dev/outbox?to=victim`, with no session. The reset link is in the text.
3. `POST /api/auth/reset {token, password}`.
4. `POST /api/auth/login` with the new password.

**Expected:** the outbox is never reachable from outside, and the reset link is never readable by anyone but the mailbox owner.
**Actual:** step 2 returned the link, step 3 returned 200, and step 4 returned 200. The attacker is signed in as the victim. This was run with `x-forwarded-for: 203.0.113.50` to look like a remote visitor.

**Evidence:** script output `attacker read reset token from outbox: true / attacker set a new password: 200 / attacker signs in as victim: 200`.

**Why it is probably live:**
- The outbox is disabled only when `NODE_ENV === 'production'`.
- `render.yaml` never sets `NODE_ENV`; its comment calls this blueprint "the public demo".
- The live health check reported `mail: console`, so every message goes to that outbox.

**Suggested fix:**
1. Set `NODE_ENV=production` on Render now.
2. Run `curl https://limen.nexara9.me/api/auth/dev/outbox`; it must return 404.
3. Deploy this change, which also refuses the route to anything but a direct loopback request (`isLocalRequest`).
4. Rotate any session you suspect.

### L-002 · Quick sign-up skips company verification (when NODE_ENV is not production)

| Field | Detail |
|---|---|
| Area | Registration, security |
| Severity | **High**. Confirm on live. **Fixed in code.** |
| Where | `server/platform/auth.js` (`POST /signup`), `server/platform/onboarding.js` (`isVerified`) |

**Steps to reproduce:** `POST /api/auth/signup {name, email, password, company:{name, kind}}` from any address.

**Expected:** every company goes through the six-step application and verification.
**Actual:** 201. The company has `kyb: null`, which `isVerified()` treats as verified (that rule exists for companies made before verification). In non-production this route is open to anyone.

**Evidence:** `quick signup: 201 org kyb: null`.

**Suggested fix:** done. Outside production the route answers loopback only, unless `LIMEN_QUICK_SIGNUP=true`. Also delete the unused `Signup` component in `web/src/platform/Auth.jsx` (L-022).

### L-003 · Demo traffic deletes real companies' purchases and audit history

| Field | Detail |
|---|---|
| Area | Database |
| Severity | **High**. Suspected issue 1, **confirmed**. **Fixed.** |
| Where | `server/workspace.js:177, 464`; `server/store/postgres.js` `prune()`; `server/store/memory.js` `prune()` |

**Steps to reproduce:**
1. Have a real company workspace (`org_…`).
2. Create 500 or more anonymous demo workspaces. Each new `x-workspace` id creates one.

**Expected:** only demo workspaces are evicted.
**Actual:** the oldest workspaces by `updated_at` are deleted whoever owns them, together with their `payouts`, `audit`, `outcomes`, `messages` and `idempotency` rows. Nothing excluded `org_` ids. A quiet real company would be among the oldest.

**Evidence:** code read. The new test `purchase pruning never evicts an account company's workspace` fails on the old code for both adapters (pg-mem was used for Postgres).

**Suggested fix:** done. Both adapters evict only workspaces whose `company_id` does not start with `org_`. `MAX_TENDERS` still bounds each company. Longer term, keep demo workspaces in their own table or with a TTL.

### L-004 · The chain resets on every restart, and funded purchases can never finish

| Field | Detail |
|---|---|
| Area | Chain, deploy |
| Severity | **High**. Suspected issue 2, **confirmed** from the code. |
| Where | `server/index.js` `boot()` (`chain.deployAll()` whenever `plan.action !== 'attach'`), `server/chain.js` |

**Steps to reproduce:**
1. With `DATABASE_URL` set, fund a purchase.
2. Restart the service (Render free plan: wait for it to sleep).
3. Confirm receipt or release.

**Expected:** the purchase continues.
**Actual:** the contracts are redeployed, deal ids restart at 1, and policies, floors and scores are gone. `confirmDelivery(oldDealId)` reverts with `BadState` (no such deal) or `NotBuyer` (the id now belongs to another workspace). The purchase stays FUNDED in Postgres forever.

The contract's `msg.sender != d.buyer` check (`ProcurementEscrow.sol:423`) means a stale id **cannot** touch another company's deal, so this is lost progress, not a cross-tenant breach.

**Evidence:** code read of `boot()`, `confirmDelivery`, and `chain.buyerFor` (derived per workspace).

**Suggested fix:**
- Attach to a persistent chain (testnet, or a hosted node) using the existing `deployments.plan` "attach" path.
- Until then, record a chain "epoch" (deployment address) on each funded purchase and show "this escrow was on a chain that has since restarted" instead of failing buttons.
- The admin Payments page lists such purchases as FUNDED with a deal id; add an epoch check there too.

### L-005 · Email (and SMS) not configured: registration either fails or skips verification

| Field | Detail |
|---|---|
| Area | Registration, deploy |
| Severity | **High**. Suspected issue 5, **confirmed** from the code. Confirm on live. |
| Where | `server/platform/onboarding.js` `deliver()` (around line 415), `server/platform/mailer.js` |

**Steps to reproduce:** register a company with `SMTP_URL` unset and no SMS provider.

**Expected:** a code arrives by email or SMS.
**Actual:**
- **Production mode:** `503 "We cannot send email codes right now"`. A real company cannot register at all.
- **Development mode (likely live, see L-001):** the code is returned in the response and shown on screen. Anyone can register with somebody else's email or mobile number.
- Invitations, verification links and password resets are never delivered, only written to the outbox.

**Evidence:** code. The live health check returned `"mail":"console"` on 3 Dec 2026, per the brief.

**Suggested fix:** set `SMTP_URL` and `MAIL_FROM` (and `MSG91_*` or Twilio for SMS), then confirm `/api/platform/health` reports `"mail":"smtp"`. The admin System page now shows each of these as yes or no.

### L-006 · Nobody can verify a company on the live server

| Field | Detail |
|---|---|
| Area | Admin, deploy |
| Severity | **High**. Suspected issue 4. **Code confirmed; live state not checked** (`/api` is blocked to the fetcher). |
| Where | `server/platform/onboarding.js` (reviewer guard), `LIMEN_ADMIN_EMAILS` |

**Steps to reproduce:**
1. Register a company that the agent sends `in_review` (for example, one with a gmail address).
2. Wait.

**Expected:** a reviewer decides within the deadline.
**Actual:** with `LIMEN_ADMIN_EMAILS` unset, no account passes the reviewer check. Applications the agent passes or fails are decided automatically; every `in_review` one waits forever.

**Suggested fix:** set `LIMEN_ADMIN_EMAILS`. That person turns on two-step sign-in and opens `/admin/verification`. The new portal also lets a super admin add reviewers.

### L-007 · Cold start on the free plan

| Field | Detail |
|---|---|
| Area | Deploy |
| Severity | Medium. Suspected issue 3, **partly confirmed**. |
| Where | Render free plan; `render.yaml` comments |

**What was observed:** at about 03:52 IST on 3 Dec the home page answered at once (title "Limen \| AI procurement for Indian manufacturers"), so the service was awake. The 503 "Service waking up" reported earlier at 03:42 could not be reproduced or timed. The keep-awake ping is **not in this repository** (neither `.github/workflows` nor `scripts`), so its 8 AM–11 PM IST window could not be checked.

**Expected:** the service is reachable at any hour of a demo or customer use.
**Actual:** on the free plan it sleeps outside the ping window. Each wake pays the full boot (solc compile, contract deploy, supplier registration) and resets the chain (L-004).

**Suggested fix:** paid instance, or extend the ping to 24 hours, before any judged demo or customer use. Put the ping configuration in the repo so it can be reviewed.

### L-008 · Gemini key: features degrade quietly

| Field | Detail |
|---|---|
| Area | Server, UX |
| Severity | Medium. Suspected issue 6. **Code confirmed; live not checked.** |
| Where | `server/google/gemini.js:42`; onboarding `readDocuments()`; tender reading; counsel wording |

**Expected:** users are told when document reading or AI wording is unavailable.
**Actual:** with no `GEMINI_API_KEY`:
- KYB document reads return nothing, so the agent compares GSTIN and PAN against empty reads and sends more applications to a human (who does not exist, L-006);
- LIM AI answers from its deterministic templates.

Locally, LIM AI's answers were correct and safe without Gemini. The difference is invisible to the user.

**Suggested fix:** set the key, or show "document reading is off on this deployment" on the reviewer screen. The admin System page now shows `GEMINI_API_KEY` as yes or no.

### L-009 · Adversary Console runs are lost on restart

| Field | Detail |
|---|---|
| Area | Server |
| Severity | Medium. Suspected issue 7, **confirmed**. |
| Where | `server/routes/adversary.js:26` (`const runs = new Map()`) |

**Expected:** a containment report can be fetched later.
**Actual:** after any restart, `GET /api/adversary/run/:id` and the report PDF return not found.

**Suggested fix:** store finished runs (summary, evidence hash, the PDF inputs) in the platform store, in a `meta` or new collection. The admin portal shows the last run "since this instance started" and says so.

### L-010 · Rate limit and sign-in lockout are in memory, fixed-window, per instance

| Field | Detail |
|---|---|
| Area | Security, server |
| Severity | Medium. Suspected issue 8, **confirmed**. |
| Where | `server/index.js:170` (`HITS` map, `LIMEN_RATE_LIMIT` 240/min), `server/doorlock.js` |

**Expected:** limits hold across restarts and instances.
**Actual:**
- A restart clears all counters, and a second instance doubles every limit.
- A fixed window allows a burst of up to 2× at the window edge.
- With `trust proxy` set to 1 hop, `req.ip` is correct behind Render.

**Suggested fix:** acceptable for one instance. Before scaling out, move both to Postgres or Redis (a sliding window in Redis is a few lines). The admin router now has its own stricter limit as well.

### L-011 · `npm ci` fails on Linux

| Field | Detail |
|---|---|
| Area | Deploy |
| Severity | Medium |
| Where | `package-lock.json` (a nested `fsevents@2.3.2` entry not marked optional) |

**Steps to reproduce:** `npm ci` on Linux.

**Expected:** a clean install.
**Actual:** `EBADPLATFORM Unsupported platform for fsevents@2.3.2: wanted {"os":"darwin"}`. `npm install` works, and that is what Render runs, so deploys are fine. CI or any reproducible build using `npm ci` breaks.

**Suggested fix:** regenerate the lockfile (`rm package-lock.json && npm install`), or run `npm install --package-lock-only` on Linux, and commit it. This change does not touch the lockfile.

### L-012 · The test counts in the brief need steps it does not mention

| Field | Detail |
|---|---|
| Area | Deploy, tests |
| Severity | Low |
| Where | `test/platform.test.js:573` (CSP test needs `web/dist`); `limen-core` tests need `hypothesis` |

**Steps to reproduce:**
1. Fresh clone, `npm install`, `npm test`.
2. `cd limen-core && pytest`.

**Expected:** 633 passing, and 108 passing.
**Actual:**
- 632 passed and 1 failed ("every page carries a CSP… no framing") until `npm run build:web` is run first.
- pytest: 4 test modules fail to import (`No module named 'hypothesis'`) until `pip install pytest hypothesis`.

**Suggested fix:** in `test/run.js`, build the web app or skip that assertion with a loud note when `web/dist` is missing. Have `limen-core/setup.sh` install `.[dev]`.

### L-013 · Reviewers could verify their own company, and concurrent decisions overwrote each other

| Field | Detail |
|---|---|
| Area | Admin, security |
| Severity | Medium. **Fixed.** |
| Where | `server/platform/onboarding.js` (`POST /applications/:orgId/decision`) |

**Expected:** no self-approval, and no lost updates.
**Actual:**
- A reviewer who was also a member of the applicant could approve it.
- `store.put('orgs', org)` was called without a version, so a second decision silently replaced the first.

**Suggested fix:** done. A member is refused (403). The write passes `org._version`, so a race gets a 409. The decision is also recorded in the platform audit.

### L-014 · Purchase-stage summaries could not be dated

| Field | Detail |
|---|---|
| Area | Database |
| Severity | Low. **Fixed** as part of the portal. |
| Where | `scanWorkspaces()` in both purchase-store adapters |

**Expected:** a scan returns when each workspace last changed.
**Actual:** it returned only `{id, companyId, state}`.

**Suggested fix:** done. `updatedAt` is added. The field is additive; `upgrade.js` ignores it.

### L-015 · The reviewer API revealed itself to signed-out visitors

| Field | Detail |
|---|---|
| Area | Admin, security |
| Severity | Low. **Fixed.** |
| Where | `/api/admin/verification/*` |

**Steps to reproduce:** `GET /api/admin/verification/applications` with no session.

**Expected:** 404, which the code comment and the brief both promise.
**Actual:** 401 "Sign in to continue." (original server: `base reviewer list (anon): 401`).

**Suggested fix:** done. All `/api/admin/*` routes now return 404 to anyone who is not staff.

### L-016 · A session kept acting for a company that was closed

| Field | Detail |
|---|---|
| Area | Security |
| Severity | Low. **Fixed** with suspension. |
| Where | `server/platform/auth.js` `middleware()` |

**Expected:** a closed company drops out of an open session.
**Actual:** `membershipsOf` skipped companies with `status: 'closed'`, but the middleware still loaded the org for an existing session.

**Suggested fix:** done. The middleware drops closed and suspended companies from the session on the next request.

### L-017 · Two-step sign-in can be turned off with the password alone

| Field | Detail |
|---|---|
| Area | Security |
| Severity | Low |
| Where | `server/platform/auth.js` `POST /mfa/disable` |

**Expected:** turning off two-step sign-in needs a current code or a recovery code.
**Actual:** the password alone is enough. A stolen password plus a live session removes the second factor.

**Suggested fix:** require a TOTP or recovery code, and notify the user by email.

### L-018 · LIM AI refuses Hindi requests in English

| Field | Detail |
|---|---|
| Area | UX/text |
| Severity | Low |
| Where | `server/counsel.js` (`refuse_action`) |

**Steps to reproduce:** ask "डील को मंज़ूरी दे दो" or "भुगतान कर दो".

**Expected:** the refusal comes back in Hindi.
**Actual:** it is correct and safe (`refused: true`), but in English.

**Suggested fix:** add a Hindi refusal template, chosen when the question is in Devanagari.

### L-019 · The "sell below the floor" demo attack errors until a floor is published

| Field | Detail |
|---|---|
| Area | Buyer desk, UX |
| Severity | Low |
| Where | `POST /api/attack/sell-below-floor` |

**Steps to reproduce:** after approval, before publishing the supplier floor, press the attack.

**Expected:** the attack runs and is refused on chain.
**Actual:** 400 "This supplier has not published a floor…". After `POST /api/supplier/floor` it is refused with `BelowSellerFloor`, as designed.

**Suggested fix:** have the demo button publish the demo floor first, or show the publish step beside it.

### L-020 · Every page is served with the same title

| Field | Detail |
|---|---|
| Area | UX/text |
| Severity | Cosmetic |
| Where | `web/index.html`; live `/privacy` |

**Expected:** each page has its own title and description.
**Actual:** the served HTML for `/privacy` has the home page's title "Limen \| AI procurement for Indian manufacturers". It changes only after the JavaScript runs.

**Suggested fix:** per-path `<title>` in the server's `sendFile` for the legal pages, or a prerender.

### L-021 · Searching companies and users is a full scan

| Field | Detail |
|---|---|
| Area | Database |
| Severity | Low |
| Where | `server/platform/store.js` (three indexed fields) |

**Expected:** search costs grow with the result, not the table.
**Actual:** every lookup by name, GSTIN or city reads the collection. The admin portal caches for 15 seconds and caps scans at 5,000 rows, which is fine at today's size.

**Suggested fix:** add `GIN (data jsonb_path_ops)` or expression indexes on `limen_records` for `orgs` and `users` before 5,000 companies.

### L-022 · Dead quick sign-up form in the web app

| Field | Detail |
|---|---|
| Area | UX, security hygiene |
| Severity | Low |
| Where | `web/src/platform/Auth.jsx` `Signup()` |

**Expected:** no dead code that posts to an unverified-registration route.
**Actual:** the component is exported but not routed. `/signup` is the six-step application. If anyone routes it again, it brings back L-002.

**Suggested fix:** delete it.

### L-023 · Admin page paths serve the app shell with HTTP 200 to anyone

| Field | Detail |
|---|---|
| Area | Admin |
| Severity | Cosmetic |
| Where | `server/index.js` `KNOWN_PAGE` |

**Expected (per the brief):** the admin area is not revealed.
**Actual:** `/admin/...` pages return the single-page app with 200 (needed for the portal to load). Non-staff then see the standard "page does not exist" screen, and every `/api/admin` call is 404. `robots.txt` already disallows `/admin`. Nothing about the portal's existence or contents leaks beyond the path name.

**Suggested fix:** none needed. Documented for completeness.

### L-024 · The brief's buyer flow does not match the code

| Field | Detail |
|---|---|
| Area | Buyer desk (note, as the brief's rule 1 asks) |
| Severity | Low |
| Where | `/api/purchase/approve` |

**Expected (brief):** Head approves, then escrow is funded as a separate step.
**Actual:** the Head's approval funds the escrow in the same action. A later `POST /api/deal` answers "cannot be committed to escrow from FUNDED". This is deliberate in the code, but the demo script in the brief, and anyone following it, will hit the error.

**Suggested fix:** update the demo script and help text to say that approving funds the escrow.

### L-025 · The reviewer screen hid the server's error messages

| Field | Detail |
|---|---|
| Area | Admin, UX |
| Severity | Medium. **Fixed.** |
| Where | `web/src/platform/Onboarding.jsx` `ReviewOne` |

**Steps to reproduce:** open an application, press **Reject** without a note.

**Expected:** "Give the applicant a reason, at least a sentence."
**Actual:** nothing happened. The error was caught into state and never rendered, so a reviewer could not tell why the button did nothing. The same was true for any refused decision (a 409 from two reviewers deciding at once, or the new self-review refusal).

**Suggested fix:** done. The error now shows above the buttons.

### L-026 · Blank workspaces were counted as purchases

| Field | Detail |
|---|---|
| Area | Admin |
| Severity | Low. **Fixed.** |
| Where | `server/platform/admin.js` (overview, analytics, company detail) |

**Expected:** the dashboard, analytics and company page count the same purchases as the Purchases list.
**Actual:** the dashboard showed "8 in total" and the company page showed 5, while the list showed 4. The difference was workspaces nobody had typed a request into.

**Suggested fix:** done. All views count started purchases only. The cross-check proves they now agree.

### L-027 · The staff role menu crammed every role's description into its options

| Field | Detail |
|---|---|
| Area | Admin, UX |
| Severity | Low. **Fixed.** |
| Where | `web/src/platform/admin/Audit.jsx` `AddStaff` |

**Expected:** short role names, with the explanation beside the menu.
**Actual:** options read "Support: Views companies, users and purchases. Can disable a user…". This was hard to scan, and it confused the field's accessible name.

**Suggested fix:** done. Options show the role name, and the selected role's description appears below the menu.

### L-028 · A sourcing request occasionally never answers

| Field | Detail |
|---|---|
| Area | Server |
| Severity | Medium. **Open, not root-caused.** |
| Where | `POST /api/negotiate`, `POST /api/policy`: any route that awaits a buyer transaction (`chain.sendAsBuyer` then `tx.wait()` in `server/index.js`) |

**Steps to reproduce:** run `scripts/admin-qa/seed.js` repeatedly. In about 1 run in 4, a purchase step waited indefinitely: twice on `/api/negotiate` and once on `/api/policy`. Meanwhile:
- `/api/ready` answered in 2 ms;
- the process sat at 0% CPU;
- the engine's own 20-second call timeout did not fire.

**Expected:** an answer, or a clear error, within the engine timeout.
**Actual:** the request never answered (each was watched for more than 40 seconds). The buyer desk would show a spinner forever, and the workspace lock is held while it waits.

**Evidence:**
- The seed log line `STILL WAITING POST /api/negotiate`.
- A later run hung the same way on **`POST /api/policy`**, while the timing added around every engine call and around `chain.buyerFor` stayed silent. So neither the engine nor wallet preparation was the wait.
- What the two routes share is an awaited on-chain transaction (`chain.sendAsBuyer(...)` then `tx.wait()`), and `tx.wait()` is called with no timeout. The code's own comment at `confirm-receipt` describes a refused send leaving a workspace buyer's nonce "one ahead of the chain", after which "every later buyer transaction then waited on a nonce the node would not mine". This looks like that case.

**Suggested fix:**
- add an overall timeout to the purchase routes (for example 60 seconds, answering 504 and releasing the lock);
- log each `await` in `runContext` and `negotiateAll` with its duration, to catch it in the act;
- pass a timeout to every `tx.wait()`. ethers supports `tx.wait(1, 30000)`.
- On a timeout, call `NonceManager.reset()` for that buyer, so the next send re-reads the nonce from the node instead of waiting forever.

This is in the purchase workflow, which this change was told not to touch outside security fixes, so it is reported, not patched.

### L-029 · Someone who signs in while their company is suspended has no company after it is reactivated

| Field | Detail |
|---|---|
| Area | Admin, UX |
| Severity | Low. Open. |
| Where | `server/platform/auth.js` (`login`, `membershipsOf`) |

**Steps to reproduce:**
1. Suspend a company.
2. A member signs in.
3. Reactivate the company.

**Expected:** the member is back in their company.
**Actual:** their session was created with no company, so they land on their account page. They can pick the company from the account menu, or sign in again. (A member who was already signed in before the suspension gets the company back at once; the walkthrough proves that.)

**Suggested fix:** when a session has no company and the person has exactly one active membership, adopt it on the next request.

### L-030 · Engine processes outlive a parent that is killed without the shutdown handler

| Field | Detail |
|---|---|
| Area | Server |
| Severity | Low. Open. |
| Where | `server/core/engine.js` (child `python3 -m limen.service`) |

**Expected:** the decision engine exits with the Node process.
**Actual:** when a process that embeds the server (a test harness or script, not `node server/index.js`, which has a SIGTERM handler) was killed, its `limen.service` child kept running. After several QA runs, three orphaned engines were found.

**Suggested fix:** have the engine exit when its stdin closes or its parent process id changes. It costs one line in `limen/service.py`.

---

## Appendix: commands used

```bash
# baseline (original commit 5bcb115, built web)
npm test                                # 633 passed, 0 failed
cd limen-core && python3 -m pytest -q   # 108 passed
npm run adversary                       # All 29 tested attacks CONTAINED, 1 skipped (F3)

# after this change
npm test                                # 664 passed, 0 failed (633 before + 31 admin tests)
npm run adversary                       # All 32 tested attacks CONTAINED, 1 skipped (F3)
```
