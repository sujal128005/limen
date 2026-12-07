'use strict';
/* QA harness: boots the real server on :4000 and seeds realistic, NON-demo data through the
   app's own HTTP routes (registration, invites, desks, the purchase workflow). */
process.env.LIMEN_ADMIN_EMAILS = 'root@limen-qa.test';
process.env.LIMEN_REVIEWER_MFA = 'false';
process.env.LIMEN_RATE_LIMIT = '100000';
process.env.LIMEN_KYB_DELAY_MS = '0';
process.env.LIMEN_QUIET_MAIL = '1';
process.env.LIMEN_ADMIN_CACHE_MS = '0';
const ROOT = require('path').join(__dirname, '..', '..');
const crypto = require('crypto');
const eng = require(ROOT + '/server/core/engine');
const origCall = eng.call;
eng.call = async function (path, ...rest) { const t0 = Date.now(); const w = setTimeout(() => console.log('  ~ engine still waiting', path), 10000); try { return await origCall.call(this, path, ...rest); } finally { clearTimeout(w); if (Date.now() - t0 > 3000) console.log('  ~ engine slow', path, Date.now() - t0); } };
const server = require(ROOT + '/server/index');
{ const C = server.chain; const ob = C.buyerFor.bind(C); C.buyerFor = async (id) => { const t0 = Date.now(); const w = setTimeout(() => console.log('  ~ buyerFor still waiting', id), 10000); try { return await ob(id); } finally { clearTimeout(w); } }; }
const verification = require(ROOT + '/server/verification');
const PW = 'qa-long-passphrase-2026';
const PDF = Buffer.from('%PDF-1.4\n% qa document\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n');
let base;
function client() {
  const jar = new Map();
  return { jar, token: null,
    async call(method, p, body, headers = {}) {
      const h = { 'x-limen-csrf': '1', ...headers };
      if (!Buffer.isBuffer(body)) h['content-type'] = h['content-type'] || 'application/json';
      if (jar.size) h.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
      if (this.token && p.startsWith('/api/') && !p.startsWith('/api/auth') && !p.startsWith('/api/org') && !p.startsWith('/api/sp') && !p.startsWith('/api/onboarding')) h.authorization = 'Bearer ' + this.token;
      const t0 = Date.now();
      const watch = setTimeout(() => console.log(`  ~ STILL WAITING ${method} ${p} ${JSON.stringify(headers)}`), 15000);
      let res;
      try {
        res = await fetch(base + p, { method, headers: h, body: body == null ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body), signal: AbortSignal.timeout(45000) });
      } catch (e) {
        // A request that never answers (ISSUES_REPORT L-028): skip it and keep seeding.
        clearTimeout(watch);
        console.log(`  ! ${method} ${p} gave no answer in 45 s, skipped (known issue L-028)`);
        return { status: 0, body: {} };
      }
      clearTimeout(watch);
      if (Date.now() - t0 > 5000) console.log(`  ~ slow ${Date.now() - t0}ms ${method} ${p}`);
      const set = res.headers.get('set-cookie');
      if (set) for (const part of set.split(/,(?=\s*[a-z_]+=)/i)) { const [kv] = part.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i).trim(), kv.slice(i + 1)); }
      let json = null; try { json = await res.json(); } catch (_) {}
      if (res.status >= 400 && !headers['x-expect-fail']) console.log(`  ! ${method} ${p} -> ${res.status} ${JSON.stringify(json).slice(0, 160)}`);
      return { status: res.status, body: json || {} };
    } };
}
const gstinFor = (state, pan) => { const f = `${state}${pan}1Z`; return f + verification.gstinCheckDigit(f); };
(async () => {
  await server.boot();
  const http = server.serve();
  await new Promise((r) => setTimeout(r, 500));
  base = 'http://127.0.0.1:' + (process.env.PORT || 4000);
  const ob = server.platform.onboarding;
  const cap = () => ob.captcha._issueKnown('K7QZ3M');
  async function human() {
    log('human');
    const c = ob.captcha.startHuman(); const rec = ob.captcha._gapForTest(c.id);
    let n = 0; for (;; n++) { const h = crypto.createHash('sha256').update(`${c.pow.salt}:${n}`).digest(); if (h[0] === 0 && h[1] === 0) break; }
    await new Promise((r) => setTimeout(r, 950));
    const trail = []; let x = 0; let t = 0;
    while (x < rec.gapX) { x = Math.min(rec.gapX, x + 2 + (trail.length % 5) * 3); t += 16 + (trail.length % 3) * 9; trail.push([x, t]); }
    const v = ob.captcha.verifyHuman({ id: c.id, nonce: n, x: rec.gapX, ms: t, trail }); return v.token;
  }
  /* A full six-step registration, exactly as the web form does it. */
  const log = (...a) => console.log('[seed]', ...a);
  async function register({ kind, legalName, pan, state, city, email, mobile, domain, bank, pin }) {
    log('register', legalName);
    const a = client();
    const company = { legalName, constitution: 'private_limited', gstin: gstinFor(state, pan), pan, cin: `U25209MH2016PTC${String(100000 + Math.floor(Math.random() * 899999))}`, yearIncorporated: 2016, industry: 'Packaging', website: domain, address: 'Plot 4, MIDC', city, district: city, state, pin, turnover: '₹5 to 25 crore', employees: '51 to 200' };
    let r = await a.call('POST', '/api/onboarding/application', { kind, company, human: await human(), captcha: cap() });
    if (r.status !== 201) throw new Error('application ' + JSON.stringify(r.body));
    await a.call('PUT', '/api/onboarding/application/applicant', { applicant: { name: legalName.split(' ')[0] + ' Owner', designation: 'Director', email, mobile, password: PW, passwordConfirm: PW, authorised: true }, captcha: cap() });
    if (kind === 'buyer') await a.call('PUT', '/api/onboarding/application/business', { business: { materials: ['PET resin'], spend: '₹10 to 50 lakh a month', deliveryCities: [city] }, captcha: cap() });
    else await a.call('PUT', '/api/onboarding/application/business', { business: { businessType: 'manufacturer', materials: ['PET resin'], plantAddress: 'Plot 12, IDA Patancheru', plantCity: city, capacity: '500 tonnes a month', bank }, captcha: cap() });
    await a.call('PUT', '/api/onboarding/application/team', { team: [], captcha: cap() });
    const docs = kind === 'buyer' ? ['gst_certificate', 'pan_card', 'authorisation', 'incorporation_certificate'] : ['gst_certificate', 'pan_card', 'authorisation', 'incorporation_certificate', 'cancelled_cheque'];
    for (const k of docs) await a.call('POST', `/api/onboarding/application/files?kind=${k}`, PDF, { 'content-type': 'application/pdf' });
    await a.call('PUT', '/api/onboarding/application/documents', { captcha: cap() });
    for (const ch of ['email', 'mobile']) { const s = await a.call('POST', `/api/onboarding/otp/${ch}/send`); await a.call('POST', `/api/onboarding/otp/${ch}/verify`, { code: s.body.code }); }
    r = await a.call('POST', '/api/onboarding/application/submit', { declarations: { accurate: true, authorised: true, terms: true }, captcha: cap() });
    if (r.status !== 201) throw new Error('submit ' + JSON.stringify(r.body));
    const me = await a.call('GET', '/api/auth/me');
    return { client: a, orgId: me.body.org.id };
  }
  // The admin account first, so nothing later in the seed can stop you signing in.
  const root = client();
  await root.call('POST', '/api/auth/signup', { name: 'Riya Root', email: 'root@limen-qa.test', password: PW, company: { name: 'Limen Operations', kind: 'buyer', city: 'Bengaluru' } });
  console.log('[seed] admin ready: sign in at ' + base.replace('127.0.0.1', 'localhost') + '/login as root@limen-qa.test / ' + PW);
  const out = {};
  // Applications: a real queue for the Verification page.
  out.apps = [];
  out.apps.push(await register({ kind: 'buyer', legalName: 'Sahyadri Bottling Private Limited', pan: 'AAPCS4821K', state: '27', city: 'Pune', pin: '411019', email: 'owner@sahyadribottling.in', mobile: '9822011111', domain: 'sahyadribottling.in' }));
  out.apps.push(await register({ kind: 'buyer', legalName: 'Malabar Spices Exports Private Limited', pan: 'AAPCM7710L', state: '32', city: 'Kochi', pin: '682011', email: 'director.malabar@gmail.com', mobile: '9847022222', domain: 'malabarspices.in' }));
  out.apps.push(await register({ kind: 'supplier', legalName: 'Godavari Polymers Private Limited', pan: 'AAPCG3390M', state: '36', city: 'Hyderabad', pin: '500032', email: 'sales@godavaripolymers.in', mobile: '9849033333', domain: 'godavaripolymers.in', bank: { holder: 'Godavari Polymers Pvt Ltd', bankName: 'HDFC Bank', ifsc: 'HDFC0001234', accountNumber: '50100123456789', accountConfirm: '50100123456789' } }));
  log('agent'); await ob.runAgent(); log('agent done');
  // Real (account) buyer, verified, with three desks via real invitations.
  const head = client();
  let r = await head.call('POST', '/api/auth/signup', { name: 'Ananya Head', email: 'head@deccanfoods.in', password: PW, desk: 'head', company: { name: 'Deccan Foods Private Limited', kind: 'buyer', city: 'Hyderabad', country: 'India' } });
  const buyerOrg = r.body.org.id;
  async function deskMember(name, email, desk) {
    const inv = await head.call('POST', '/api/org/invites', { email, role: 'member', desk });
    const token = new URL(inv.body.devLink).searchParams.get('token');
    const c = client(); await c.call('POST', '/api/auth/invite/accept', { token, name, password: PW });
    const me = await c.call('GET', '/api/auth/me'); c.token = me.body.desk.token; return c;
  }
  const sales = await deskMember('Ravi Sales', 'ravi@deccanfoods.in', 'sales');
  const fin = await deskMember('Meera Finance', 'meera@deccanfoods.in', 'finance');
  head.token = (await head.call('GET', '/api/auth/me')).body.desk.token;
  async function purchase(text, endAt) {
    try { return await purchaseSteps(text, endAt); } catch (e) { console.log('  ! purchase skipped:', e.message); return null; }
  }
  async function purchaseSteps(text, endAt) {
    log('purchase', endAt, text.slice(0, 30));
    const t = await sales.call('POST', '/api/tenders', {});
    const ws = t.body.id || t.body.workspace || (t.body.tender && t.body.tender.id);
    const H = ws ? { 'x-workspace': ws } : {};
    await sales.call('POST', '/api/brief', { text }, H);
    for (const s of ['/api/candidates', '/api/negotiate', '/api/recommend']) await sales.call('POST', s, {}, H);
    await sales.call('POST', '/api/purchase/submit', {}, H);
    await sales.call('POST', '/api/purchase/send-to-head', {}, H);
    if (endAt === 'head') return ws;
    if (endAt === 'reject') { await head.call('POST', '/api/purchase/reject', { reason: 'Budget moved to next quarter' }, H); return ws; }
    await head.call('POST', '/api/policy', {}, H);
    await head.call('POST', '/api/purchase/approve', {}, H);
    if (endAt === 'funded') return ws;
    await sales.call('POST', '/api/simulate/supplier-shipment', {}, H);
    await sales.call('POST', '/api/purchase/confirm-receipt', {}, H);
    // Finance tops up the payment float first, through the local checkout, as a real buyer does.
    const run = await sales.call('GET', '/api/run', null, H);
    const total = run.body.recommendation && run.body.recommendation.winner ? Math.ceil(run.body.recommendation.winner.total) + 10 : 1000000;
    const o = await fin.call('POST', '/api/payments/order', { amount: total }, H);
    const sp = o.body.simulatedPayment;
    if (sp) await fin.call('POST', '/api/payments/confirm', { orderId: o.body.orderId, paymentId: sp.razorpay_payment_id, signature: sp.razorpay_signature }, H);
    await fin.call('POST', '/api/purchase/release', {}, H);
    return ws;
  }
  out.purchases = [];
  out.purchases.push(await purchase('Need 5 MT of bottle-grade PET resin, IV 0.78-0.82, food grade, delivered to Chennai within 10 days. Budget ₹6 lakh.', 'paid'));
  out.purchases.push(await purchase('Need 20,000 pcs corrugated boxes 5 ply 450x300x250 mm for our Pune plant in 10 days. Budget ₹8 lakh.', 'funded'));
  out.purchases.push(await purchase('Need 20 MT HDPE blow moulding grade, MFI 0.3-0.5, BIS certified, deliver to Pune within 14 days. Budget Rs 26 lakh.', 'head'));
  out.purchases.push(await purchase('Need 2 MT of bottle-grade PET resin, IV 0.78-0.82, food grade, delivered to Chennai within 10 days. Budget ₹2.6 lakh.', 'reject'));
  // Real supplier (account), verified (quick sign-up has no kyb), with a payout account.
  const sup = client();
  r = await sup.call('POST', '/api/auth/signup', { name: 'Vikram Supplier', email: 'vikram@konkanpack.in', password: PW, company: { name: 'Konkan Packaging Private Limited', kind: 'supplier', city: 'Ratnagiri', country: 'India' } });
  await sup.call('PUT', '/api/sp/payout-account', { holder: 'Konkan Packaging Pvt Ltd', bankName: 'State Bank of India', ifsc: 'SBIN0001234', accountNumber: '30987654321012', accountNumberConfirm: '30987654321012' });
  // Root admin, and a few failed sign-ins for the security page.
  for (let i = 0; i < 3; i++) await client().call('POST', '/api/auth/login', { email: 'ravi@deccanfoods.in', password: 'wrong-password-123' }, { 'x-expect-fail': '1' });
  out.buyerOrg = buyerOrg; out.supplierOrg = r.body.org && r.body.org.id;
  require('fs').writeFileSync(require('path').join(__dirname, 'seed.json'), JSON.stringify(out, (k, v) => (k === 'client' ? undefined : v), 2));
  const states = [];
  for (const w of out.purchases) { const row = await server.platform && require(ROOT + '/server/workspace').getStore().load(w); states.push(w + ' ' + require(ROOT + '/server/authorization').purchaseState(row && row.state)); }
  console.log('SEEDED', JSON.stringify({ apps: out.apps.map((a) => a.orgId), buyerOrg, states }));
  console.log('\n  Open ' + base.replace('127.0.0.1', 'localhost') + '/admin  (root@limen-qa.test / ' + PW + ')\n');
  // Toggle the two-step exception from outside, for the gate test.
  process.on('SIGUSR2', () => { process.env.LIMEN_REVIEWER_MFA = process.env.LIMEN_REVIEWER_MFA === 'false' ? 'true' : 'false'; console.log('MFA bypass now', process.env.LIMEN_REVIEWER_MFA); });
})().catch((e) => { console.error('SEED FAILED', e); process.exit(1); });
