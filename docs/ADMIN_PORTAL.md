# Limen Admin Portal

The admin portal is where the people who run Limen look after it. They verify companies, help users with their accounts, and see what is happening across the marketplace. It lives at `/admin` in the same app, and its API is under `/api/admin`.

Limen promises that nobody, not even the platform, can change a company's spending ceiling or selling floor, approve its purchases, or move its money. The portal keeps that promise in the simplest way possible: those routes do not exist. A test lists every route the admin router has and fails if a new one could reach a ceiling, a floor, a purchase stage or a payment.

---

## 1. What was built

| Area | Page | What it does |
|---|---|---|
| Dashboard | `/admin` | Company counts by kind and verification status, people (active and disabled), verification queue and how many are past their deadline, purchases by stage, orders in escrow, money settled (from stored purchases, not the chain), payouts needing attention, system health, and three 30-day trend charts (new companies, purchases started, orders paid) in plain SVG. |
| Verification | `/admin/verification` | The existing reviewer screen, inside the portal. Adds server-side paging, status and kind filters, a deadline countdown, and the decision history from the company's audit chain. The application view, document viewer and Approve/Reject buttons are the existing `ReviewOne` on the existing API, unchanged. |
| Companies | `/admin/companies`, `/admin/companies/:id` | List with search and filters. The detail page shows profile, verification, members with role and desk, invitations, listings (suppliers), purchases (buyers) or orders (suppliers), payout account (last four digits only), whether a floor is published (never the number), and the audit log with **Verify chain**. Actions: **Suspend**, **Reactivate**, **Re-open verification**. |
| Users | `/admin/users`, `/admin/users/:id` | List with filters for state and two-step sign-in. The detail page shows companies and roles, sessions (device and address as stored, never token data), and recent activity. Actions: **Disable**, **Enable**, **Sign out everywhere**, **Resend verification**, **Send password reset**. |
| Purchases | `/admin/purchases`, `/admin/purchases/:id` | Every buyer workspace. Detail is read-only: request, negotiation (rounds, first quote, final price, saving), terms, approval, escrow and deal ids, the transactions, the payout record (`payments.reconcile`), the document list (metadata only), the timeline from the purchase audit, and messages between desks. |
| Suppliers | `/admin/suppliers` | Per supplier: listings, opportunities, screened out, won, lost, orders by stage, on-time rate, on-chain score (only when the chain is ready, and only for the rows on screen), and the amount paid out. |
| Payments | `/admin/payments` | Every purchase that reached escrow: amount, rail, payout id and status, webhook events, funding, delivery and release transactions, and a **mismatch** flag with the reason. Read-only. |
| Analytics | `/admin/analytics` | Buyer funnel, average saving and rounds, verification time and approval rate, top materials and cities, and supplier win rate. Every card says whether demo data is included. |
| Platform audit | `/admin/audit` | The platform audit chain (`orgId 'platform'`) with **Verify chain**. |
| Security and staff | `/admin/security` | Active sessions, accounts without two-step sign-in, sign-in lockouts (see section 6), and the staff list. A super admin adds and removes staff here. |
| System | `/admin/system` | Read-only. Which features are configured (yes or no only), the production check from `server/config.js`, chain mode, chain id and contract addresses, stores, version, engine status, and the last Adversary Console result with a link to the console. |
| Badges | sidebar | The verification queue and payouts needing attention, refreshed every minute. No email notifications were built (section 7). |

All lists page, search and filter on the server, default to **Real only** with a **Real only / Demo only / All** switch, and export to CSV. Each export is recorded in the platform audit.

### Design and motion

The portal has its own look, so staff never mistake it for a company account. The style is modelled on a modern "studio dashboard" design, in Limen's own colours. Everything is in `web/src/platform/admin/admin.css` and scoped to `.adm`, so no company screen changes.

**Look**
- **Background:** a soft mint-to-peach field, with slow drifting colour glows behind it. Dark theme uses deep pine with the same glows.
- **Sidebar:** a floating dark-pine panel. A glowing mint pill **slides** to the page you are on.
- **Cards:** very round frosted glass (translucent white with background blur), soft depth, and no hard borders.
- **Dashboard hero:** a dark banner with an italic accent ("*in plain sight*"), a peach call to action that opens the verification queue, and the Real / Demo / All switch.
- **Figures:** large and light-weight. Charts are capsule bars, peach with the busiest day in teal and labelled. Progress bars are striped.

**Motion**
- **First open of a session:** the logo, then the portal opens out of the top-left corner in a circular reveal (about 1.2 s).
- **Every page:** it rises out of a blur, the title sweeps in, and cards and KPI tiles arrive one after another.
- **Numbers:** they roll into place like an odometer, and roll again when you switch Real / Demo / All.
- **Charts:** bars grow from the bottom one by one.
- **Hover and dialogs:** cards lift on hover, and dialogs pop over a blurred page.
- **Loading:** lists and pages show shimmering skeletons of their shape instead of a spinner.

**Rules the motion keeps**
- Nothing animates for anyone whose device asks for reduced motion (`prefers-reduced-motion`).
- Rolling numbers carry the real figure as hidden text, so screen readers and copy-paste get "₹5,68,996", not a column of digits.
- Browsers without background blur get solid panels, never see-through unreadable ones.
- There are no new dependencies, and the motion is CSS plus two small React components (`Roll`, `Trend`), so it works under the existing CSP.

### Staff roles

Staff roles are separate from company roles. They are defined in `server/platform/staff.js`.

| Staff role | Can do |
|---|---|
| `super_admin` | Everything below, plus managing staff, suspending companies, the platform audit, security and system pages, and seeing a buyer's ceiling. |
| `reviewer` | Verification (decide and re-open), view companies and users, export. |
| `support` | View companies, users, purchases and suppliers. Disable or enable a user, sign them out everywhere, resend the verification email, send the password-reset email. Export. |
| `finance_ops` | View payments, payouts, escrow and reconciliation. Export. |
| `viewer` | Dashboard and analytics, read-only. |

- Every email in `LIMEN_ADMIN_EMAILS` is always a `super_admin`. Today's reviewers keep working with no setup. These people cannot be changed or removed from the portal; change the variable instead.
- Other staff are stored in a new `staff` collection, keyed by email: `{ id, email, role, addedBy, createdAt, disabledAt }`. Only a super admin adds or removes them. Removing someone disables the row.
- Nobody can change their own staff role. Support cannot act on another staff member's account.
- The shared demo account (`publicDemo`) can never be staff. This holds even if its email were listed in `LIMEN_ADMIN_EMAILS`.
- A reviewer cannot decide on, or re-open, a company they belong to.

### One guard

`requireStaff(req, capability)` is the only check, and every admin route uses it, including the existing verification routes.

| Who | Answer |
|---|---|
| Signed out, not staff, or the demo account | **404**. The admin area does not say it exists. A signed-out visitor used to get 401 from the verification routes; it now gets 404, which reveals less. |
| Staff without two-step sign-in | **403**, with the same development-only exception as before: `NODE_ENV` is not `production` and `LIMEN_REVIEWER_MFA=false`. |
| Staff whose role lacks the capability | **403**. |

Every admin response sends `cache-control: no-store`. Every write needs `x-limen-csrf: 1`, and the admin router has its own stricter rate limit.

### The ceiling decision

The buyer's ceiling is its stated budget (`brief.budgetTotal`), which `/api/policy` publishes on chain as the per-deal cap. It is shown **only to `super_admin`**: in the purchase list, the purchase detail and the "under ceiling by" figure. Support and every other role get the purchase without it, and the page says the ceiling is withheld. The super admin is the person accountable for the platform and may need the figure to investigate a dispute. Nobody else needs it to help a buyer.

A supplier's floor is **never** shown, to anyone. The portal reports only whether a floor is published on chain.

### Added in the second release (8 Dec 2026)

| Feature | Where | Who | What it does |
|---|---|---|---|
| Separate admin sign-in | `/admin/login`, `/admin/setup` | staff | Its own sign-in page with no sign-up link or demos. A first-time staff member gets an emailed setup link (only emails already named as staff) and creates an account that belongs to no company. |
| Remove account | user page | super_admin | For test accounts and people who should not be here. Signs the person out everywhere, takes them out of every company, and blocks sign-in for good. The record stays, marked removed, so the audit trail still reads. Never staff, yourself or the demo account. Hidden from the Users list unless you filter for Removed. |
| Close company | company page | super_admin | `status: 'closed'`, for good. Members lose it on their next request; a supplier leaves sourcing. Refused while money is in escrow, and for demo companies. |
| Sign out everyone except me | Security & staff | super_admin | Ends every session on the platform except the one making the request. |
| Emails | `/admin/emails` | super_admin, support | Every email sent, with its status (sent, failed with the error, or not sent because no email service is set up). Never the body, which can hold a link. |
| Send me a test email | System | super_admin | Proves the email service works, and says what happened. |
| Staff notes | company and user pages | super_admin, reviewer, support write; anyone who can open the page reads | Context for the next staff member. The audit records that a note was added, not its text. |
| Application alerts | email | super_admins and reviewers | A new company application emails them, with a link to the queue. Off with `LIMEN_ADMIN_ALERTS=false`. |
| Search | top bar | all staff | Companies, people and purchases by name, email, GSTIN or id, limited to what the role can open. |
| Announcement | System | super_admin | A notice every signed-in buyer and supplier sees at the bottom of the screen until cleared. Information or warning colour. Each person can hide it. |

New routes: `POST /users/:id/remove`, `POST /companies/:id/close`, `POST /security/signout-others`, `POST /companies/:id/notes`, `POST /users/:id/notes`, `GET /emails`, `POST /system/test-email`, `GET /announcement`, `POST /announcement`, `POST /announcement/clear`, `GET /search`, plus `GET /api/platform/announcement` for signed-in users and `POST /api/auth/staff/setup-link`, `/staff/setup-check`, `/staff/setup`. None of them can reach a ceiling, a floor, a purchase stage or money; the route-table test lists each one.

---

## 2. Every new route and its permission

All routes are under `/api/admin`. Every one returns 404 to non-staff.

| Method and path | Capability | Roles |
|---|---|---|
| `GET /me` | `dashboard.read` | all staff |
| `GET /overview?scope=` | `dashboard.read` | all staff |
| `GET /badges` | `dashboard.read` | all staff (counts filtered by role) |
| `GET /analytics?scope=` | `analytics.read` | all staff |
| `GET /verification?status=&kind=&q=&page=&size=&scope=&format=csv` | `verification.review` | super_admin, reviewer |
| `GET /verification/:orgId/history` | `verification.review` | super_admin, reviewer |
| `GET /verification/applications` (existing) | `verification.review` | super_admin, reviewer |
| `GET /verification/applications/:orgId` (existing) | `verification.review` | super_admin, reviewer |
| `GET /verification/applications/:orgId/files/:fileId` (existing) | `verification.review` | super_admin, reviewer |
| `POST /verification/applications/:orgId/decision` (existing) | `verification.review` | super_admin, reviewer |
| `GET /companies?kind=&verification=&status=&q=&page=&scope=&format=csv` | `companies.read` | super_admin, reviewer, support |
| `GET /companies/:id` | `companies.read` | super_admin, reviewer, support |
| `GET /companies/:id/audit/verify` | `companies.read` | super_admin, reviewer, support |
| `POST /companies/:id/suspend` `{reason}` | `companies.suspend` | super_admin |
| `POST /companies/:id/reactivate` `{reason}` | `companies.suspend` | super_admin |
| `POST /companies/:id/reopen-verification` `{reason}` | `verification.reopen` | super_admin, reviewer |
| `GET /users?state=&mfa=&q=&page=&scope=&format=csv` | `users.read` | super_admin, reviewer, support |
| `GET /users/:id` | `users.read` | super_admin, reviewer, support |
| `POST /users/:id/disable` `{reason}` | `users.manage` | super_admin, support |
| `POST /users/:id/enable` `{reason}` | `users.manage` | super_admin, support |
| `POST /users/:id/signout` `{reason}` | `users.manage` | super_admin, support |
| `POST /users/:id/resend-verification` `{reason}` | `users.manage` | super_admin, support |
| `POST /users/:id/send-reset` `{reason}` | `users.manage` | super_admin, support |
| `GET /purchases?stage=&q=&page=&scope=&format=csv` | `purchases.read` | super_admin, support |
| `GET /purchases/:id` | `purchases.read` (ceiling needs `purchases.ceiling`) | super_admin, support |
| `GET /suppliers?q=&page=&scope=&format=csv` | `suppliers.read` | super_admin, support |
| `GET /payments?status=&q=&page=&scope=&format=csv` | `payments.read` | super_admin, finance_ops |
| `GET /audit?q=&page=&format=csv` | `audit.read` | super_admin |
| `GET /audit/verify` | `audit.read` | super_admin |
| `GET /security` | `security.read` | super_admin |
| `POST /staff` `{email, role}` | `staff.manage` | super_admin |
| `POST /staff/:id/remove` `{reason}` | `staff.manage` | super_admin |
| `GET /system` | `system.read` | super_admin |

CSV export (`format=csv`) also needs the `export` capability. The viewer role does not have it.

**Input rules.** Ids must match `[A-Za-z0-9_:.-]{1,100}`. Page size is at most 100. Search text is at most 100 characters. `scope` must be `real`, `demo` or `all`. Filters accept only their listed values. A reason must be at least 5 characters (10 to re-open verification) and is capped at 500.

**Audit.** Every write is recorded twice: in the company's own chain (when there is a company) and in the platform chain. Viewing a purchase, checking a company's chain and every export are also recorded in the platform chain.

**New page paths** in the `KNOWN_PAGE` regex in `server/index.js`:

`/admin`, `/admin/verification`, `/admin/companies[/:id]`, `/admin/users[/:id]`, `/admin/purchases[/:id]`, `/admin/suppliers`, `/admin/payments`, `/admin/analytics`, `/admin/audit`, `/admin/security`, `/admin/system`

---

## 3. New environment variables

All are optional, with safe defaults. No secret is added.

| Variable | Default | What it does |
|---|---|---|
| `LIMEN_ADMIN_EMAILS` | (unset) | Existing. Comma-separated emails that are always super admins. **Required to make the first admin.** |
| `LIMEN_REVIEWER_MFA` | (unset) | Existing. `false` skips the two-step requirement, outside production only. |
| `LIMEN_ADMIN_RATE_LIMIT` | `120` | Admin requests per staff member per minute (minimum 20). |
| `LIMEN_ADMIN_CACHE_MS` | `15000` | How long dashboard counts and list scans are cached. |
| `LIMEN_QUICK_SIGNUP` | (unset) | Existing. Now also needed outside production before a remote caller can use the unverified quick sign-up (see the security fixes in section 8). |

Nothing needs to change in `render.yaml` for the portal. The free plan keeps working: the admin bundle is lazy-loaded (about 55 kB), and the server caches summaries instead of purchase documents. **Do add `NODE_ENV=production` on any deployment real companies use.** See ISSUES_REPORT L-001.

---

## 4. How to deploy

1. Merge the branch. There is no migration: the new `staff` collection lives in the existing `limen_records` table.
2. In Render, set `LIMEN_ADMIN_EMAILS` to the first admin's email, then redeploy or restart.
3. That person signs up, or signs in, with that email.
4. They turn on two-step sign-in in `/account` (required in production).
5. They open **`/admin`**.
6. Under **Security and staff**, they add other staff by email and role. Each person signs in with their own account and turns on two-step sign-in.

**Rollback.** The portal adds one router, one collection, a lazy frontend bundle and some page paths. To remove it:

- revert the `app.use('/api/admin', admin.router)` line in `server/platform/index.js`;
- revert the `/admin` handling in `web/src/main.jsx`.

The verification routes still work through `LIMEN_ADMIN_EMAILS` alone. Rows in the `staff` collection are simply ignored. The security fixes in section 8 are independent of the portal and should stay.

---

## 5. How to test

```bash
npm install
npm run build:web
npm test                           # whole suite, including test/admin.test.js
node test/admin.test.js            # the admin tests alone (boots its own server)
cd limen-core && python3 -m pytest -q    # needs: pip install pytest hypothesis
npm start &                        # in another shell
npm run adversary                  # now 33 attacks; E5-E7 cover the admin area
```

On Windows, set `LIMEN_CORE_PYTHON` to `limen-core\.venv\Scripts\python.exe` first.

**By hand on a laptop:**

```bash
LIMEN_ADMIN_EMAILS=you@example.com LIMEN_REVIEWER_MFA=false npm start
```

Then sign up as `you@example.com` and open `http://localhost:4000/admin`. The demo history (past orders) appears under **Demo only** or **All**.

**Full QA, as a person would do it.** `scripts/admin-qa/` seeds realistic, non-demo data through the app's own routes and clicks through everything. Read its README first, and never run it against a live server.

| Script | Checks | Last result |
|---|---|---|
| `walk.py` | every page, filter, search, real/demo switch, pager, CSV export, every action, all five roles, the 404 for non-staff, the two-step gate, phone and laptop widths, console and server errors | 103 of 103 pass |
| `xcheck.js` | every dashboard and analytics number against the lists, in all three scopes | 47 of 47 pass |

What `test/admin.test.js` proves (31 tests):

- a signed-out visitor, an ordinary account and the demo account get 404 from every admin route;
- staff without two-step sign-in get 403, and a write without the CSRF header gets 403;
- a role table: every role against every guarded route;
- nobody changes their own role; env admins cannot be edited; the demo account can never be staff; removed staff lose access on their next request;
- disable works at once, sign out everywhere revokes every session, and the reset email is sent without the link ever reaching staff;
- suspend stops members acting (company routes, purchase routes, switching back in) and reactivate restores them; demo companies cannot be suspended;
- the payout account is masked;
- re-opening verification blocks an unverified buyer from purchasing;
- paging, validation and the real/demo split; CSV export, formula escaping and the audit entry;
- the ceiling is hidden below super admin;
- the route table holds no write that could reach a ceiling, floor, stage, payment or audit entry, and has no PUT, PATCH or DELETE at all;
- every admin act is in the platform chain, and the chain verifies;
- across the 100+ admin responses the test collected, none contains `passwordHash`, `tokenHash`, a two-step secret or recovery codes, or `accountNumber`;
- the prune fix on both adapters (memory and Postgres via pg-mem), and the two dev-route fixes.

---

## 6. Limits and design notes

- **Searching is a scan.** The platform store indexes three fields. The portal reads up to 5,000 orgs, users and purchase summaries, caches them for 15 seconds, and drops each purchase document as soon as it is summarised. Beyond 5,000 rows, lists say they are truncated. A deployment that grows past that needs real indexes (Postgres JSONB indexes, or columns) before the portal is fast.
- **Failed sign-ins.** `server/doorlock.js` keeps failures in memory, on one instance, cleared on restart. A read-only `snapshot()` was added so the security page can show what it holds: the key (an email or address), the failure count, and the lock time. Successful sign-ins are already in the audit chains. No history of failures beyond that is invented.
- **Suspension.** A suspension is `org.suspension = { at, by, byUserId, reason }`. No new `org.status` was introduced, because `status === 'closed'` already means "retired for good" in `upgrade.js`. Suspension is handled in these places:
  - `auth.middleware` drops a suspended (or closed) company from the session on the very next request;
  - `membershipsOf` and `switch-org` skip or refuse it;
  - accepting an invitation to it is refused;
  - `catalogue.build` stops offering a suspended supplier to buyers' agents;
  - `/api/auth/me` lists `suspendedOrgs`, so the app can explain.

  Money already in escrow is untouched. The contract holds it, and staff could not move it anyway.
- **Documents.** Staff see which documents a purchase has, not the PDFs. The PDF routes are scoped to the buyer's and supplier's own accounts, and there was no reason to widen them.
- **Adversary Console.** The portal shows the last run and links to the console on the buyer desk. It does not run attacks itself. Runs are kept in memory and are lost on restart (ISSUES_REPORT L-009).

---

## 7. What was deliberately not built, and why

- **Impersonation ("sign in as").** Forbidden by the brief, and the most abused support tool there is. Support gets account actions instead.
- **Setting a password or turning off two-step sign-in for a user.** Staff can send the reset email. Only the person can set a password. Turning off someone else's two-step sign-in is an account-takeover tool, so recovery codes remain the path.
- **Any write to purchases, payments, ceilings, floors or audit entries.** See the top of this document.
- **Email notifications to admins.** The brief asked for them only if clean. On the live server mail is `console` (L-005), so emails would go nowhere. The in-portal badges do the job. Adding email is a few lines on top of `mailer.send` once SMTP is set.
- **A trend chart library.** Plain SVG, as asked.
- **Running the Adversary Console from the portal.** The brief said link it, do not duplicate it.
- **Persistent lockout history and a multi-instance rate limit.** Both need shared storage (Redis or a table). That is out of scope and recorded as L-010.

---

## 8. Security fixes made along the way

Each is the smallest change that closes the hole, and each has a test. Details are in `docs/ISSUES_REPORT.md`.

1. **`/api/auth/dev/outbox` was open to anyone whenever `NODE_ENV` was not `production`** (L-001). It listed password-reset links, so anyone could reset any account and sign in as it. It now also requires a direct loopback connection with no proxy headers.
2. **The unverified quick sign-up `/api/auth/signup` had the same exposure** (L-002). A company made there has no verification record, so it counts as verified. It now has the same local-only rule unless `LIMEN_QUICK_SIGNUP=true`.
3. **Purchase pruning could delete real companies' purchases and audit history** (L-003). `prune()` now evicts only workspaces whose company id does not start with `org_`, in both the memory and Postgres adapters.
4. **Reviewers could verify their own company, and two reviewers deciding at once could silently overwrite each other** (L-013). The self-review is refused, and the decision now writes with the version it read.
