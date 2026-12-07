# Admin portal QA

The end-to-end check run before release. It seeds realistic, non-demo data through the app's own routes, clicks through every admin page and action as each staff role, and checks every headline number against the underlying lists.

## What it seeds

- three company applications through the real six-step registration;
- a verified buyer with Sales, Head and Finance desks, joined through real invitations;
- four purchases at different stages: paid (including the float top-up), in escrow, awaiting approval, and rejected;
- a supplier with a payout account;
- a few failed sign-ins.

## Run it

```bash
npm run build:web
node scripts/admin-qa/seed.js &                # boots the server on :4000, prints SEEDED when ready
pip install playwright && playwright install chromium
python3 scripts/admin-qa/walk.py $(pgrep -f admin-qa/seed.js)   # UI walkthrough, 103 checks
node scripts/admin-qa/xcheck.js                # data cross-check, 47 checks
```

`walk.py` sends `SIGUSR2` to the seed process to test the two-step sign-in gate, so pass it that process id. Screenshots go to `scripts/admin-qa/shots/`.

**Do not point these at a live server.** They create accounts and companies.
