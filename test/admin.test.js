'use strict';

/*
 * The admin portal (server/platform/admin.js, staff.js) over HTTP.
 *
 * What it proves, in the order the brief asked for:
 *   - nobody who is not staff learns the admin area exists: every route is a
 *     404 to a visitor, an ordinary account, and the shared demo account;
 *   - staff need two-step sign-in, and a write needs the CSRF header;
 *   - each staff role reaches exactly its own routes (a table);
 *   - nobody changes their own staff role, and the demo account is never staff;
 *   - disabling a person and signing them out take effect on the next request;
 *   - suspending a company stops its members acting, and lifting it restores them;
 *   - every admin act is in the platform audit chain, and the chain verifies;
 *   - no admin response carries a password hash, a session token hash, a
 *     two-step secret or a full bank account number;
 *   - the route table has no way to change a ceiling, a floor, a purchase stage
 *     or a payment.
 *
 * Runs after onboarding.test.js and reuses the server it booted.
 */

const { test, group, eq, ok } = require('./harness');

const ROOT = 'root@admin-test.example';
const PASSWORD = 'admin-test-long-passphrase-42';

async function run() {
  group('Admin portal');
  process.env.LIMEN_ADMIN_EMAILS = `reviewer@limen-test.example,${ROOT}`;
  process.env.LIMEN_REVIEWER_MFA = 'false';
  process.env.LIMEN_ADMIN_RATE_LIMIT = '100000';
  process.env.LIMEN_ADMIN_CACHE_MS = '0';
  process.env.LIMEN_RATE_LIMIT = process.env.LIMEN_RATE_LIMIT || '100000';

  const server = require('../server/index');
  if (!server.chain.escrow) await server.boot();
  const http = server.app.listen(0);
  await new Promise((r) => http.once('listening', r));
  const base = `http://127.0.0.1:${http.address().port}`;
  const platform = server.platform;
  const { routeTable } = require('../server/platform/admin');

  /* Every JSON body an admin route returned, for the secrets scan at the end. */
  const seen = [];

  function client() {
    const jar = new Map();
    return {
      jar,
      async call(method, p, body, { csrf = true, headers = {} } = {}) {
        const h = { 'content-type': 'application/json', ...headers };
        if (csrf) h['x-limen-csrf'] = '1';
        if (jar.size) h.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
        const res = await fetch(base + p, { method, headers: h, body: body == null ? undefined : JSON.stringify(body) });
        const set = res.headers.get('set-cookie');
        if (set) { const [kv] = set.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
        const text = await res.text();
        let json = null; try { json = JSON.parse(text); } catch (_) { /* csv or empty */ }
        if (p.startsWith('/api/admin')) seen.push(text);
        return { status: res.status, body: json || {}, text, headers: res.headers };
      },
    };
  }

  let n = 0;
  async function account(email, kind = 'buyer', company) {
    const c = client();
    const r = await c.call('POST', '/api/auth/signup', {
      name: `Admin Test ${++n}`, email, password: PASSWORD,
      company: { name: company || `Admin Test Co ${n} ${Date.now()}`, kind, city: 'Pune', country: 'India' },
    });
    if (r.status !== 201) throw new Error(`signup ${email}: ${r.status} ${JSON.stringify(r.body)}`);
    c.user = r.body.user; c.org = r.body.org;
    return c;
  }
  async function signIn(email) {
    const c = client();
    const r = await c.call('POST', '/api/auth/login', { email, password: PASSWORD });
    if (r.status !== 200) throw new Error(`login ${email}: ${r.status}`);
    c.user = r.body.user; c.org = r.body.org;
    return c;
  }

  const stamp = Date.now().toString(36);
  const root = await account(ROOT);
  const plain = await account(`plain-${stamp}@admin-test.example`);
  const anon = client();
  const demo = client();
  const demoRes = await demo.call('POST', '/api/auth/demo/supplier', {});

  const routes = routeTable(platform.admin.router);
  const concrete = (r) => { const [m, p] = r.split(' '); return [m, `/api/admin${p.replace(/:[A-Za-z]+/g, 'xyz')}`]; };

  await test('the admin router has routes, and the verification API is still mounted', async () => {
    ok(routes.length >= 25, `only ${routes.length} routes`);
    const r = await root.call('GET', '/api/admin/verification/applications');
    eq(r.status, 200, 'super admin from LIMEN_ADMIN_EMAILS reaches the existing reviewer list');
    ok(Array.isArray(r.body), 'same response shape as before: an array');
  });

  await test('a signed-out visitor gets 404 from every admin route', async () => {
    for (const rt of [...routes, 'GET /verification/applications', 'GET /no-such-thing']) {
      const [m, p] = concrete(rt);
      const r = await anon.call(m, p.replace('/api/admin/verification/applications', '/api/admin/verification/applications'), m === 'GET' ? null : { reason: 'probing the admin area' });
      eq(r.status, 404, `${rt}`);
    }
  });

  await test('an ordinary signed-in account gets 404 from every admin route', async () => {
    for (const rt of [...routes, 'GET /verification/applications']) {
      const [m, p] = concrete(rt);
      const r = await plain.call(m, p, m === 'GET' ? null : { reason: 'probing the admin area', email: plain.user.email, role: 'super_admin' });
      eq(r.status, 404, `${rt}`);
    }
  });

  await test('the shared supplier demo account gets 404 from every admin route', async () => {
    eq(demoRes.status, 200, 'demo sign-in works on this deployment');
    for (const rt of routes) {
      const [m, p] = concrete(rt);
      const r = await demo.call(m, p, m === 'GET' ? null : { reason: 'probing the admin area', email: 'x@y.example', role: 'super_admin' });
      eq(r.status, 404, `${rt}`);
    }
  });

  await test('admin responses are never cached', async () => {
    const r = await root.call('GET', '/api/admin/me');
    eq(r.status, 200);
    eq(r.headers.get('cache-control'), 'no-store');
    eq(r.body.role, 'super_admin');
    eq(r.body.source, 'env');
  });

  await test('staff without two-step sign-in get 403, not the portal', async () => {
    process.env.LIMEN_REVIEWER_MFA = 'true';
    try {
      eq((await root.call('GET', '/api/admin/me')).status, 403, 'me');
      eq((await root.call('GET', '/api/admin/verification/applications')).status, 403, 'reviewer list');
    } finally { process.env.LIMEN_REVIEWER_MFA = 'false'; }
  });

  await test('a staff write without the CSRF header is refused with 403', async () => {
    const r = await root.call('POST', '/api/admin/staff', { email: `x-${stamp}@admin-test.example`, role: 'viewer' }, { csrf: false });
    eq(r.status, 403);
    const list = await root.call('GET', '/api/admin/security');
    ok(!list.body.staff.some((s) => s.email === `x-${stamp}@admin-test.example`), 'nothing was added');
  });

  /* ---------------------------------------------------- staff and roles */

  const roles = ['reviewer', 'support', 'finance_ops', 'viewer'];
  const staffOf = {};
  for (const role of roles) {
    const email = `${role.replace('_', '-')}-${stamp}@admin-test.example`;
    staffOf[role] = await account(email);
  }

  await test('a super admin adds staff, and each role is recognised', async () => {
    for (const role of roles) {
      const r = await root.call('POST', '/api/admin/staff', { email: staffOf[role].user.email, role });
      eq(r.status, 200, `${role}: ${JSON.stringify(r.body)}`);
      const me = await staffOf[role].call('GET', '/api/admin/me');
      eq(me.status, 200, role);
      eq(me.body.role, role);
    }
  });

  const victim = await account(`victim-${stamp}@admin-test.example`, 'buyer', `Victim Co ${stamp}`);

  await test('each staff role reaches its own routes and no others', async () => {
    const T = [
      ['GET', '/api/admin/overview', ['super_admin', 'reviewer', 'support', 'finance_ops', 'viewer']],
      ['GET', '/api/admin/analytics', ['super_admin', 'reviewer', 'support', 'finance_ops', 'viewer']],
      ['GET', '/api/admin/verification', ['super_admin', 'reviewer']],
      ['GET', '/api/admin/verification/applications', ['super_admin', 'reviewer']],
      ['GET', '/api/admin/companies', ['super_admin', 'reviewer', 'support']],
      ['GET', `/api/admin/companies/${victim.org.id}`, ['super_admin', 'reviewer', 'support']],
      ['GET', '/api/admin/users', ['super_admin', 'reviewer', 'support']],
      ['GET', `/api/admin/users/${victim.user.id}`, ['super_admin', 'reviewer', 'support']],
      ['GET', '/api/admin/purchases', ['super_admin', 'support']],
      ['GET', '/api/admin/suppliers', ['super_admin', 'support']],
      ['GET', '/api/admin/payments', ['super_admin', 'finance_ops']],
      ['GET', '/api/admin/audit', ['super_admin']],
      ['GET', '/api/admin/security', ['super_admin']],
      ['GET', '/api/admin/system', ['super_admin']],
      ['POST', `/api/admin/users/${victim.user.id}/signout`, ['super_admin', 'support']],
      ['POST', `/api/admin/companies/${victim.org.id}/suspend`, ['super_admin']],
      ['POST', '/api/admin/staff', ['super_admin']],
    ];
    const who = { super_admin: root, ...staffOf };
    for (const [m, p, allowed] of T) {
      for (const [role, c] of Object.entries(who)) {
        // Writes that would succeed are probed with an invalid body, so the
        // table tests the gate without suspending the company under test.
        const body = m === 'POST' ? { reason: '' } : null;
        const r = await c.call(m, p, body);
        if (allowed.includes(role)) ok(r.status !== 403 && r.status !== 404, `${role} ${m} ${p} should be allowed, got ${r.status}`);
        else eq(r.status, 403, `${role} ${m} ${p}`);
      }
    }
  });

  await test('nobody changes their own staff role; env admins are not editable from the portal', async () => {
    eq((await root.call('POST', '/api/admin/staff', { email: ROOT, role: 'viewer' })).status, 403, 'env super admin, own email');
    const sup = await account(`super2-${stamp}@admin-test.example`);
    eq((await root.call('POST', '/api/admin/staff', { email: sup.user.email, role: 'super_admin' })).status, 200);
    eq((await sup.call('POST', '/api/admin/staff', { email: sup.user.email, role: 'viewer' })).status, 403, 'collection super admin, own email');
    eq((await sup.call('POST', '/api/admin/staff', { email: ROOT, role: 'viewer' })).status, 409, 'another super admin cannot demote an env admin');
    const me = await sup.call('GET', '/api/admin/me');
    eq(me.body.role, 'super_admin', 'unchanged');
  });

  await test('the shared demo account can never be made staff', async () => {
    const users = await platform.store.list('users', { limit: 5000 });
    const d = users.find((u) => u.publicDemo);
    ok(d, 'the demo user exists');
    const r = await root.call('POST', '/api/admin/staff', { email: d.email, role: 'viewer' });
    eq(r.status, 403);
    eq((await demo.call('GET', '/api/admin/me')).status, 404, 'still not staff');
  });

  await test('removed staff lose the portal on their next request', async () => {
    const tmp = await account(`tmp-${stamp}@admin-test.example`);
    const add = await root.call('POST', '/api/admin/staff', { email: tmp.user.email, role: 'viewer' });
    eq((await tmp.call('GET', '/api/admin/overview')).status, 200);
    eq((await root.call('POST', `/api/admin/staff/${add.body.staff.id}/remove`, { reason: 'left the team' })).status, 200);
    eq((await tmp.call('GET', '/api/admin/overview')).status, 404);
  });

  /* ------------------------------------------------------------ users */

  await test('every user action needs a reason', async () => {
    for (const a of ['disable', 'signout', 'send-reset']) {
      eq((await staffOf.support.call('POST', `/api/admin/users/${victim.user.id}/${a}`, {})).status, 422, a);
    }
  });

  await test('disabling a person ends their existing session at once; enabling lets them sign in again', async () => {
    eq((await victim.call('GET', '/api/auth/me')).body.signedIn, true, 'signed in before');
    const r = await staffOf.support.call('POST', `/api/admin/users/${victim.user.id}/disable`, { reason: 'reported compromised' });
    eq(r.status, 200, JSON.stringify(r.body));
    eq((await victim.call('GET', '/api/auth/me')).body.signedIn, false, 'same cookie, now signed out');
    const login = await client().call('POST', '/api/auth/login', { email: victim.user.email, password: PASSWORD });
    eq(login.status, 401, 'cannot sign back in while disabled');
    eq((await staffOf.support.call('POST', `/api/admin/users/${victim.user.id}/enable`, { reason: 'owner confirmed identity' })).status, 200);
    const again = await signIn(victim.user.email);
    eq((await again.call('GET', '/api/auth/me')).body.signedIn, true);
    victim.jar.clear(); for (const [k, v] of again.jar) victim.jar.set(k, v);
  });

  await test('sign out everywhere revokes every session the person has', async () => {
    const second = await signIn(victim.user.email);
    eq((await second.call('GET', '/api/auth/me')).body.signedIn, true);
    const r = await staffOf.support.call('POST', `/api/admin/users/${victim.user.id}/signout`, { reason: 'lost laptop' });
    eq(r.status, 200);
    ok(r.body.revoked >= 2, `revoked ${r.body.revoked}`);
    eq((await victim.call('GET', '/api/auth/me')).body.signedIn, false, 'first session');
    eq((await second.call('GET', '/api/auth/me')).body.signedIn, false, 'second session');
    const sessions = await root.call('GET', `/api/admin/users/${victim.user.id}`);
    ok(sessions.body.sessions.every((s) => !s.active), 'no active session left');
    ok(sessions.body.sessions.every((s) => !('tokenHash' in s)), 'no token data');
    const fresh = await signIn(victim.user.email);
    victim.jar.clear(); for (const [k, v] of fresh.jar) victim.jar.set(k, v);
  });

  await test('support sends the reset email and never sees the link', async () => {
    const r = await staffOf.support.call('POST', `/api/admin/users/${victim.user.id}/send-reset`, { reason: 'user asked by phone' });
    eq(r.status, 200);
    ok(!/reset-password\?token=/.test(r.text), 'no link in the response');
    const mail = await platform.store.list('outbox', { refId: victim.user.email, limit: 5 });
    ok(mail.some((m) => m.kind === 'reset'), 'the reset email went out');
  });

  await test('support cannot act on other staff, or on themselves', async () => {
    eq((await staffOf.support.call('POST', `/api/admin/users/${staffOf.viewer.user.id}/disable`, { reason: 'trying it on' })).status, 403);
    eq((await staffOf.support.call('POST', `/api/admin/users/${staffOf.support.user.id}/disable`, { reason: 'trying it on' })).status, 403);
  });

  /* -------------------------------------------------------- companies */

  await test('suspending a company stops its members acting; reactivating restores them', async () => {
    eq((await victim.call('GET', '/api/org/members')).status, 200, 'member can read their team before');
    eq((await root.call('POST', `/api/admin/companies/${victim.org.id}/suspend`, { reason: '' })).status, 422, 'reason required');
    const s = await root.call('POST', `/api/admin/companies/${victim.org.id}/suspend`, { reason: 'GST registration cancelled' });
    eq(s.status, 200, JSON.stringify(s.body));
    const me = await victim.call('GET', '/api/auth/me');
    eq(me.body.org, null, 'no company in the session');
    ok((me.body.suspendedOrgs || []).some((o) => o.id === victim.org.id), 'told it is suspended');
    eq((await victim.call('GET', '/api/org/members')).status, 403, 'company routes refused');
    const brief = await victim.call('POST', '/api/brief', { text: 'Need 5 MT PET resin in Chennai in 10 days, budget 6 lakh' }, { headers: { 'x-company': victim.org.id, 'x-workspace': victim.org.id } });
    eq(brief.status, 401, 'purchase routes refused');
    eq((await victim.call('POST', '/api/auth/switch-org', { orgId: victim.org.id })).status, 403, 'cannot switch back in');
    const r = await root.call('POST', `/api/admin/companies/${victim.org.id}/reactivate`, { reason: 'GST reinstated' });
    eq(r.status, 200);
    eq((await victim.call('GET', '/api/org/members')).status, 200, 'member acts again');
  });

  await test('demo companies cannot be suspended', async () => {
    const orgs = await platform.store.list('orgs', { limit: 5000 });
    const d = orgs.find((o) => o.demo);
    eq((await root.call('POST', `/api/admin/companies/${d.id}/suspend`, { reason: 'should not work' })).status, 403);
  });

  await test('company detail shows the payout account masked to the last four digits', async () => {
    const sup = await account(`payee-${stamp}@admin-test.example`, 'supplier');
    const acct = `91827364${String(Date.now()).slice(-6)}`;
    const put = await sup.call('PUT', '/api/sp/payout-account', { holder: 'Payee Test Pvt Ltd', bankName: 'Test Bank', ifsc: 'HDFC0001234', accountNumber: acct, accountNumberConfirm: acct });
    eq(put.status, 200, JSON.stringify(put.body));
    const d = await root.call('GET', `/api/admin/companies/${sup.org.id}`);
    eq(d.status, 200);
    eq(d.body.payoutAccount.last4, acct.slice(-4));
    ok(!d.text.includes(acct), 'the full number never appears');
    for (const s of seen) ok(!s.includes(acct), 'no admin response so far carries it');
    const v = await root.call('GET', `/api/admin/companies/${sup.org.id}/audit/verify`);
    eq(v.body.ok, true, 'company chain verifies');
  });

  await test('re-opening verification sends a verified company back to review', async () => {
    const co = await account(`kyb-${stamp}@admin-test.example`);
    // Quick sign-up has no application; give this company one the way onboarding would.
    const org = await platform.store.get('orgs', co.org.id);
    org.kyb = { status: 'verified', reference: `LMN-T-${stamp}`, applicationId: 'app_test', submittedAt: new Date().toISOString(), dueBy: new Date(Date.now() + 864e5).toISOString() };
    await platform.store.put('orgs', org);
    eq((await staffOf.reviewer.call('POST', `/api/admin/companies/${co.org.id}/reopen-verification`, { reason: 'short' })).status, 422, 'reason of ten characters at least');
    const r = await staffOf.reviewer.call('POST', `/api/admin/companies/${co.org.id}/reopen-verification`, { reason: 'Director change needs new documents' });
    eq(r.status, 200, JSON.stringify(r.body));
    eq((await platform.store.get('orgs', co.org.id)).kyb.status, 'in_review');
    const h = await staffOf.reviewer.call('GET', `/api/admin/verification/${co.org.id}/history`);
    ok(h.body.some((e) => e.action === 'company.verification.reopened'), 'history shows it');
    const blocked = await co.call('POST', '/api/brief', { text: 'Need 5 MT PET resin in Chennai, budget 6 lakh' });
    eq(blocked.status, 403, 'a buyer under review cannot run purchases');
  });

  /* ------------------------------------------------- lists and exports */

  await test('lists page on the server, validate input, and separate real from demo', async () => {
    const r = await root.call('GET', '/api/admin/companies?size=2&page=1');
    eq(r.status, 200);
    ok(r.body.rows.length <= 2 && r.body.total >= 2, 'paged');
    ok(r.body.rows.every((x) => x.real), 'default scope is real only');
    const dm = await root.call('GET', '/api/admin/companies?scope=demo&size=100');
    ok(dm.body.rows.length > 0 && dm.body.rows.every((x) => !x.real), 'demo only');
    eq((await root.call('GET', '/api/admin/companies?size=1000')).body.size, 100, 'page size capped at 100');
    eq((await root.call('GET', '/api/admin/companies?scope=everything')).status, 400);
    eq((await root.call('GET', `/api/admin/users?q=${'x'.repeat(101)}`)).status, 400);
    eq((await root.call('GET', '/api/admin/companies/..%2F..')).status, 400, 'odd ids refused');
    const s = await root.call('GET', `/api/admin/users?q=victim-${stamp}`);
    eq(s.body.total, 1, 'search');
  });

  await test('a CSV export downloads, neutralises formulas, and is recorded', async () => {
    const before = (await server.platform.activity.list('platform', 5000)).filter((e) => e.action === 'admin.export').length;
    const r = await root.call('GET', '/api/admin/users?format=csv&scope=all');
    eq(r.status, 200);
    ok(/text\/csv/.test(r.headers.get('content-type')), 'csv');
    ok(r.text.split('\r\n')[0].startsWith('Id,Name,Email'), 'header row');
    const after = (await server.platform.activity.list('platform', 5000)).filter((e) => e.action === 'admin.export').length;
    eq(after, before + 1, 'export recorded in the platform audit');
    const { toCsv } = require('../server/platform/admin');
    ok(toCsv([['a', 'A']], [{ a: '=HYPERLINK("x")' }]).includes("'=HYPERLINK"), 'formula neutralised');
    eq((await staffOf.viewer.call('GET', '/api/admin/overview?format=csv')).status, 200, 'overview ignores format');
  });

  await test('overview, analytics, purchases, payments, suppliers and system answer', async () => {
    for (const p of ['/api/admin/overview?scope=all', '/api/admin/analytics?scope=all', '/api/admin/purchases?scope=all', '/api/admin/payments?scope=all', '/api/admin/suppliers?scope=all', '/api/admin/system', '/api/admin/security', '/api/admin/badges']) {
      const r = await root.call('GET', p);
      eq(r.status, 200, `${p}: ${JSON.stringify(r.body).slice(0, 200)}`);
    }
    const o = await root.call('GET', '/api/admin/overview?scope=all');
    ok(o.body.health && o.body.health.chain && o.body.health.chain.ready, 'health reports the chain');
    eq(typeof o.body.health.gemini, 'boolean', 'gemini is yes or no only');
    eq(o.body.trends.companies.length, 30, 'thirty days');
  });

  await test('a purchase detail hides the buyer ceiling below super admin', async () => {
    // A demo purchase of our own, sourced and negotiated through the real desk.
    const ws = `tadmin${stamp}`;
    const desk = client();
    const login = await desk.call('POST', '/api/session/login', { role: 'sales', code: '2481' }, { headers: { 'x-workspace': ws } });
    eq(login.status, 200, JSON.stringify(login.body));
    const h = { 'x-workspace': ws, authorization: `Bearer ${login.body.token}` };
    eq((await desk.call('POST', '/api/brief', { text: 'Need 5 MT of bottle-grade PET resin, food grade, delivered to Chennai within 10 days. Budget ₹6 lakh.' }, { headers: h })).status, 200, 'brief');
    for (const step of ['/api/candidates', '/api/negotiate', '/api/recommend']) await desk.call('POST', step, {}, { headers: h });
    const list = await root.call('GET', `/api/admin/purchases?scope=demo&q=${ws}`);
    const withBudget = list.body.rows.find((x) => x.id === ws);
    ok(withBudget && withBudget.budget === 600000, `super admin sees the stated budget: ${JSON.stringify(withBudget)}`);
    eq(withBudget.real, false, 'an anonymous desk workspace is demo data');
    const sup = await staffOf.support.call('GET', `/api/admin/purchases/${withBudget.id}`);
    eq(sup.status, 200);
    eq(sup.body.ceilingShown, false);
    ok(!('budget' in sup.body.summary) && !(sup.body.request && 'budget' in sup.body.request), 'no budget for support');
    const su = await root.call('GET', `/api/admin/purchases/${withBudget.id}`);
    eq(su.body.ceilingShown, true);
    const sl = await staffOf.support.call('GET', '/api/admin/purchases?scope=all&size=100');
    ok(sl.body.rows.every((x) => !('budget' in x)), 'no budget in the support list');
  });

  /* ---------------------------------------------- the hard limits */

  await test('the route table has no way to change a ceiling, floor, stage, payment or audit entry', async () => {
    const posts = routes.filter((r) => !r.startsWith('GET '));
    const allowedWrites = [
      'POST /companies/:id/suspend', 'POST /companies/:id/reactivate', 'POST /companies/:id/reopen-verification',
      'POST /users/:id/disable', 'POST /users/:id/enable', 'POST /users/:id/signout', 'POST /users/:id/resend-verification', 'POST /users/:id/send-reset',
      'POST /staff', 'POST /staff/:id/remove',
      'POST /users/:id/remove', 'POST /companies/:id/close', 'POST /security/signout-others',
      'POST /companies/:id/notes', 'POST /users/:id/notes', 'POST /system/test-email', 'POST /announcement', 'POST /announcement/clear',
    ];
    for (const p of posts) ok(allowedWrites.includes(p), `unexpected write route: ${p}`);
    const forbidden = /ceiling|floor|policy|approve|reject|fund|ship|attest|confirm|release|refund|payout|pay\b|stage|impersonat|login-as|become|password|mfa|token|delete|edit/i;
    for (const p of posts) ok(!forbidden.test(p.replace(/^POST \/(companies|users|staff)/, '')), `forbidden verb in ${p}`);
    ok(!routes.some((r) => /^(PUT|PATCH|DELETE) /.test(r)), 'no PUT, PATCH or DELETE at all');
    // And the reviewer router still has exactly its four routes.
    const rv = server.platform.onboarding.admin.stack.filter((l) => l.route).map((l) => `${Object.keys(l.route.methods)[0].toUpperCase()} ${l.route.path}`);
    eq(rv.length, 4, rv.join(', '));
  });

  await test('every admin act is in the platform audit, and the platform chain verifies', async () => {
    const rows = await server.platform.activity.list('platform', 5000);
    for (const a of ['staff.set', 'staff.removed', 'user.disabled', 'user.enabled', 'user.signed-out-everywhere', 'user.reset-sent', 'company.suspended', 'company.reactivated', 'company.verification.reopened', 'admin.export']) {
      ok(rows.some((e) => e.action === a), `missing ${a}`);
    }
    const v = await root.call('GET', '/api/admin/audit/verify');
    eq(v.body.ok, true, JSON.stringify(v.body));
    eq((await server.platform.activity.verify('platform')).ok, true);
  });

  await test('no admin response contains a password hash, token hash, two-step secret or bank number', async () => {
    const all = seen.join('\n');
    for (const bad of ['passwordHash', 'tokenHash', '"secret"', '"recovery"', 'accountNumber', 'mnemonic', 'scrypt$', 'pbkdf2']) {
      ok(!all.includes(bad), `found ${bad} in an admin response`);
    }
    ok(seen.length > 100, `scanned ${seen.length} responses`);
  });

  /* ------------------------------------------- the security fixes */

  await test('purchase pruning never evicts an account company\'s workspace', async () => {
    const { createStore } = require('../server/store');
    const s = createStore({ url: '' });
    await s.create('org_realcompany1', { brief: { material: 'PET' } }, 'org_realcompany1');
    for (let i = 0; i < 5; i++) await s.create(`tdemo${i}`, {}, `tdemo${i}`);
    await s.prune(2);
    ok(await s.load('org_realcompany1'), 'the real company kept its purchase');
    eq(await s.count(), 2, 'only demo workspaces were evicted to make room');
    ok(!(await s.load('tdemo0')), 'the oldest demo one went first');
    // The same through the Postgres adapter, on pg-mem, when it is installed.
    let newDb = null; try { ({ newDb } = require('pg-mem')); } catch (_) { /* skipped */ }
    if (newDb) {
      const db = newDb({ autoCreateForeignKeyIndices: true });
      db.public.registerFunction({ name: 'now', returns: 'timestamptz', implementation: () => new Date() });
      const pg = createStore({ url: 'postgres://in-memory/limen', pg: db.adapters.createPg(), ssl: false });
      await pg.init();
      await pg.create('org_realcompany1', { brief: { material: 'PET' } }, 'org_realcompany1');
      for (let i = 0; i < 5; i++) await pg.create(`tdemo${i}`, {}, `tdemo${i}`);
      await pg.prune(2);
      ok(await pg.load('org_realcompany1'), 'postgres: the real company kept its purchase');
      eq(await pg.count(), 2, 'postgres: only demo workspaces were evicted');
    }
  });

  /* ------------------------------------- the admin portal's own sign-in */

  await test('a Limen admin sets up an account with no company and signs in as staff', async () => {
    const email = `new-admin-${stamp}@admin-test.example`;
    const outsider = `outsider-${stamp}@admin-test.example`;
    // Made staff by the super admin first; only then does a setup link go out.
    eq((await root.call('POST', '/api/admin/staff', { email, role: 'viewer' })).status, 200);
    const a = await client().call('POST', '/api/auth/staff/setup-link', { email });
    const b = await client().call('POST', '/api/auth/staff/setup-link', { email: outsider });
    eq(a.status, 200); eq(b.status, 200);
    eq(a.body.message, b.body.message, 'the same answer for staff and non-staff');
    ok(!/token=/.test(a.text), 'no link in the response');
    eq((await platform.store.list('outbox', { refId: outsider, limit: 5 })).length, 0, 'nothing mailed to a non-staff email');
    const mail = (await platform.store.list('outbox', { refId: email, limit: 5 })).find((m) => m.kind === 'staff-setup');
    ok(mail, 'the setup email went out');
    const token = /admin\/setup\?token=([A-Za-z0-9_\-]+)/.exec(mail.text)[1];

    const c = client();
    eq((await c.call('POST', '/api/auth/staff/setup-check', { token })).body.email, email);
    eq((await c.call('POST', '/api/auth/staff/setup', { token, name: 'New Admin', password: 'short' })).status, 422);
    const made = await c.call('POST', '/api/auth/staff/setup', { token, name: 'New Admin', password: PASSWORD });
    eq(made.status, 201);
    eq(made.body.org, null, 'no company');
    eq(made.body.staff, true, 'told they are staff');
    eq((await c.call('GET', '/api/admin/me')).status, 200, 'and the admin portal opens');
    eq((await client().call('POST', '/api/auth/staff/setup', { token, name: 'Again', password: PASSWORD })).status, 400, 'the link works once');

    const again = await client().call('POST', '/api/auth/login', { email, password: PASSWORD });
    eq(again.status, 200); eq(again.body.staff, true); eq(again.body.org, null);
    eq((await platform.store.list('memberships', { refId: made.body.user.id, limit: 5 })).length, 0, 'never a member of any company');
  });

  await test('a company account is not told it is staff, and gets no setup link', async () => {
    const me = await plain.call('GET', '/api/auth/me');
    ok(!me.body.staff, 'no staff flag');
    await client().call('POST', '/api/auth/staff/setup-link', { email: plain.user.email });
    ok(!(await platform.store.list('outbox', { refId: plain.user.email, limit: 20 })).some((m) => m.kind === 'staff-setup'));
    eq((await client().call('POST', '/api/auth/staff/setup', { token: 'nope', name: 'X', password: PASSWORD })).status, 400);
  });

  await test('the admin sign-in pages are served', async () => {
    const built = require('fs').existsSync(require('path').join(__dirname, '..', 'web', 'dist', 'index.html'));
    for (const p of ['/admin/login', '/admin/setup']) {
      const r = await fetch(base + p);
      if (built) eq(r.status, 200, p); else ok(r.status !== 500, `${p}: ${r.status} (web not built)`);
    }
  });

  await test('the dev outbox is not served through a proxy', async () => {
    const direct = await client().call('GET', '/api/auth/dev/outbox');
    eq(direct.status, 200, 'still works on this machine for development');
    const proxied = await client().call('GET', '/api/auth/dev/outbox', null, { headers: { 'x-forwarded-for': '203.0.113.9' } });
    eq(proxied.status, 404, 'a request through any proxy is refused');
  });

  await test('the unverified quick sign-up is not served through a proxy either', async () => {
    const r = await client().call('POST', '/api/auth/signup', { name: 'Remote', email: `remote-${stamp}@admin-test.example`, password: PASSWORD, company: { name: 'Remote Co', kind: 'buyer' } }, { headers: { 'x-forwarded-for': '203.0.113.9' } });
    eq(r.status, 410);
  });

  /* ------------------------------------------------ the second release */

  await test('remove account: signed out, out of every company, never back, hidden by default', async () => {
    const gone = await account(`gone-${stamp}@admin-test.example`, 'buyer', `Gone Co ${stamp}`);
    const p = `/api/admin/users/${gone.user.id}/remove`;
    eq((await staffOf.support.call('POST', p, { reason: 'support tries to remove' })).status, 403, 'support cannot remove');
    eq((await root.call('POST', p, { reason: 'short' })).status, 422, 'needs a 10-character reason');
    eq((await root.call('POST', `/api/admin/users/${root.user.id}/remove`, { reason: 'removing myself now' })).status, 403, 'not yourself');
    eq((await root.call('POST', `/api/admin/users/${staffOf.viewer.user.id}/remove`, { reason: 'removing a staff member' })).status, 403, 'not staff');
    const r = await root.call('POST', p, { reason: 'test account, made in error' });
    eq(r.status, 200); eq(r.body.companiesLeft, 1);
    eq((await gone.call('GET', '/api/auth/me')).body.signedIn, false, 'their session ended');
    eq((await client().call('POST', '/api/auth/login', { email: gone.user.email, password: PASSWORD })).status, 401, 'cannot sign in again');
    const ms = await platform.store.list('memberships', { refId: gone.user.id, limit: 5 });
    ok(ms.every((m) => m.status === 'removed'), 'left every company');
    const def = await root.call('GET', `/api/admin/users?q=${encodeURIComponent(gone.user.email)}&scope=all`);
    eq(def.body.total, 0, 'hidden from the default list');
    const rem = await root.call('GET', `/api/admin/users?q=${encodeURIComponent(gone.user.email)}&scope=all&state=removed`);
    eq(rem.body.total, 1, 'listed under Removed');
    eq((await root.call('POST', `/api/admin/users/${gone.user.id}/enable`, { reason: 'bring it back' })).status, 409, 'cannot be enabled');
    eq((await root.call('POST', p, { reason: 'test account, made in error' })).status, 409, 'only once');
  });

  await test('close company: members lose it, demo companies and support refused', async () => {
    const co = await account(`closing-${stamp}@admin-test.example`, 'buyer', `Closing Co ${stamp}`);
    const p = `/api/admin/companies/${co.org.id}/close`;
    eq((await staffOf.support.call('POST', p, { reason: 'support tries to close' })).status, 403);
    const r = await root.call('POST', p, { reason: 'duplicate test company' });
    eq(r.status, 200);
    eq((await co.call('GET', '/api/auth/me')).body.org, null, 'the member no longer acts for it');
    const d = await root.call('GET', `/api/admin/companies/${co.org.id}`);
    eq(d.body.company.status, 'closed'); ok(d.body.closure && d.body.closure.reason === 'duplicate test company'); eq(d.body.canClose, false);
    eq((await root.call('POST', p, { reason: 'duplicate test company' })).status, 409, 'only once');
    eq((await root.call('POST', `/api/admin/companies/${co.org.id}/suspend`, { reason: 'suspend a closed one' })).status, 409, 'a closed company cannot be suspended');
  });

  await test('staff notes: reviewers and support write them, viewers read nothing, the audit keeps no text', async () => {
    const p = `/api/admin/companies/${victim.org.id}/notes`;
    eq((await staffOf.support.call('POST', p, { reason: 'Called them about the GST certificate.' })).status, 200);
    eq((await staffOf.reviewer.call('POST', `/api/admin/users/${victim.user.id}/notes`, { reason: 'Prefers email.' })).status, 200);
    eq((await staffOf.viewer.call('POST', p, { reason: 'viewer note' })).status, 403);
    eq((await root.call('POST', p, { reason: 'x' })).status, 422, 'too short');
    const d = await root.call('GET', `/api/admin/companies/${victim.org.id}`);
    eq(d.body.notes[0].text, 'Called them about the GST certificate.');
    const u = await root.call('GET', `/api/admin/users/${victim.user.id}`);
    eq(u.body.notes[0].text, 'Prefers email.');
    const audit = await root.call('GET', '/api/admin/audit?q=note.added');
    ok(!audit.text.includes('GST certificate'), 'the note text is not in the audit');
  });

  await test('emails: the log shows status but never a body; test email reports what happened', async () => {
    const r = await root.call('GET', '/api/admin/emails?size=100');
    eq(r.status, 200);
    ok(r.body.rows.length > 0, 'emails are listed');
    ok(r.body.rows.every((m) => !('text' in m)), 'no body');
    ok(!/token=/.test(r.text), 'no link anywhere');
    ok('last24h' in r.body && 'configured' in r.body);
    eq((await staffOf.support.call('GET', '/api/admin/emails')).status, 200, 'support reads it');
    eq((await staffOf.finance_ops.call('GET', '/api/admin/emails')).status, 403, 'finance does not');
    const t = await root.call('POST', '/api/admin/system/test-email', {});
    eq(t.status, 200); eq(t.body.to, ROOT); eq(t.body.status, 'not-sent', 'no SMTP in tests');
    eq((await staffOf.support.call('POST', '/api/admin/system/test-email', {})).status, 403);
    const f = await root.call('GET', '/api/admin/emails?status=not-sent&q=test%20email');
    ok(f.body.rows.some((m) => m.kind === 'test'), 'the test email is in the log');
  });

  await test('announcement: staff publish, every signed-in user reads it, nobody signed out does', async () => {
    eq((await staffOf.support.call('POST', '/api/admin/announcement', { reason: 'support announcement' })).status, 403);
    eq((await root.call('POST', '/api/admin/announcement', { reason: 'Planned maintenance tonight 11 pm.', tone: 'warn' })).status, 200);
    const seen = await plain.call('GET', '/api/platform/announcement');
    eq(seen.body.text, 'Planned maintenance tonight 11 pm.'); eq(seen.body.tone, 'warn');
    eq((await client().call('GET', '/api/platform/announcement')).body.text, null, 'not for visitors');
    eq((await root.call('POST', '/api/admin/announcement/clear', {})).status, 200);
    eq((await plain.call('GET', '/api/platform/announcement')).body.text, null, 'cleared');
  });

  await test('search finds companies and people, only within the role', async () => {
    const r = await root.call('GET', `/api/admin/search?q=${encodeURIComponent(`Victim Co ${stamp}`)}`);
    ok(r.body.companies.some((c) => c.id === victim.org.id), 'company found');
    const u = await root.call('GET', `/api/admin/search?q=${encodeURIComponent(victim.user.email)}`);
    ok(u.body.users.some((x) => x.id === victim.user.id), 'person found');
    const v = await staffOf.viewer.call('GET', `/api/admin/search?q=${encodeURIComponent(victim.user.email)}`);
    eq(v.body.users.length + v.body.companies.length + v.body.purchases.length, 0, 'a viewer finds nothing they cannot open');
    eq((await root.call('GET', '/api/admin/search?q=a')).body.companies.length, 0, 'needs two characters');
  });

  // Last, because it signs every other test client out.
  await test('sign out everyone except me', async () => {
    const other = await signIn(plain.user.email);
    eq((await staffOf.support.call('POST', '/api/admin/security/signout-others', { reason: 'support tries it' })).status, 403);
    const r = await root.call('POST', '/api/admin/security/signout-others', { reason: 'clearing test sessions' });
    eq(r.status, 200); ok(r.body.revoked >= 2, `revoked ${r.body.revoked}`);
    eq((await other.call('GET', '/api/auth/me')).body.signedIn, false, 'others are signed out');
    eq((await root.call('GET', '/api/admin/me')).status, 200, 'the caller is not');
  });

  http.close();
}

module.exports = { run };

if (require.main === module) {
  run().then(() => { const { summary } = require('./harness'); process.exit(summary() ? 1 : 0); }).catch((e) => { console.error(e); process.exit(1); });
}
