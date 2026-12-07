'use strict';

/*
 * The admin portal's API: /api/admin/*.
 *
 * Who it is for is decided in staff.js. What it may do is decided here, and the
 * short version is: look, explain, and handle accounts. It can see companies,
 * people, purchases, orders and payments; it can verify a company, suspend one,
 * disable a person and send them the emails they are owed. It cannot do any of
 * the things Limen promises nobody can do:
 *
 *   - change a buyer's ceiling or a supplier's floor, on chain or off;
 *   - approve, reject, fund, ship, confirm or release a purchase;
 *   - move money, trigger a payout, or edit a payment record;
 *   - sign in as somebody, or read a password hash, a session token, a
 *     two-step secret or a full bank account number;
 *   - edit or delete any audit entry.
 *
 * Those are not refused by a check here. There is simply no route for them,
 * and test/admin.test.js lists every route this router has and fails if one
 * appears whose path could reach any of those things.
 *
 * Purchases are read the way the supplier portal reads them (projection.js):
 * by allow-list, field by field, never by passing the purchase document
 * through. The buyer's ceiling (its stated budget, which IS the on-chain
 * per-deal cap, see /api/policy in index.js) is shown only to super_admin.
 * A supplier's floor is never shown to anybody here: only whether one is
 * published. Staff do not need the number to support a supplier, and a number
 * nobody reads cannot leak.
 *
 * Every write records an entry in the company's own audit chain (where there is
 * a company) and in the platform chain (orgId 'platform'), and every CSV export
 * records one in the platform chain.
 *
 * Performance. The platform store indexes three fields and nothing else, so a
 * search across companies is a scan. On a deployment this size (hundreds of
 * companies, MAX_WORKSPACES purchases) that is fine if it is done once every few
 * seconds rather than on every request, so the directory and the purchase
 * summaries are cached for LIMEN_ADMIN_CACHE_MS (15 s) and a summary never keeps the purchase
 * document itself: the free instance has 512 MB, and the documents are large.
 */

const express = require('express');
const { purchaseState } = require('../authorization');
const { orderStage } = require('./projection');
const { STAFF_ROLES, STAFF_CAN } = require('./staff');
const S = require('./secure');

/* Read on use, not at load, so a deployment (or a test) can change it without a restart. */
const cacheMs = () => Number(process.env.LIMEN_ADMIN_CACHE_MS || 15000);
const SCAN_LIMIT = 5000;
const ACCOUNT_PREFIX = 'org_';

/* ------------------------------------------------------------ helpers */

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

const ID = /^[A-Za-z0-9_:.\-]{1,100}$/;
function idParam(v, what = 'id') {
  const s = String(v || '');
  if (!ID.test(s)) throw httpError(400, `That ${what} is not valid.`);
  return s;
}

const SCOPES = ['real', 'demo', 'all'];
function listParams(q) {
  const page = Math.max(1, Math.min(10000, parseInt(q.page, 10) || 1));
  const size = Math.max(1, Math.min(100, parseInt(q.size, 10) || 25));
  const search = String(q.q || '').trim().toLowerCase();
  if (search.length > 100) throw httpError(400, 'Search text is too long. Use at most 100 characters.');
  const scope = q.scope == null || q.scope === '' ? 'real' : String(q.scope);
  if (!SCOPES.includes(scope)) throw httpError(400, 'Choose real, demo or all.');
  return { page, size, search, scope, csv: q.format === 'csv' };
}
function enumParam(v, allowed, label) {
  if (v == null || v === '') return null;
  const s = String(v);
  if (!allowed.includes(s)) throw httpError(400, `That ${label} is not one of: ${allowed.join(', ')}.`);
  return s;
}
function reasonFrom(body, min = 5) {
  const r = String((body && body.reason) || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 500);
  if (r.length < min) throw httpError(422, 'Give a reason, at least a few words. It is kept in the audit log.');
  return r;
}
const inScope = (scope, isReal) => scope === 'all' || (scope === 'real' ? isReal : !isReal);
const paged = (rows, { page, size }) => ({ total: rows.length, page, size, pages: Math.max(1, Math.ceil(rows.length / size)), rows: rows.slice((page - 1) * size, page * size) });

/*
 * Defence in depth. Every admin response passes through this. The routes build
 * their answers from allow-lists already; this is the second lock, so a field
 * added to a record next year cannot reach a staff screen by accident.
 */
const FORBIDDEN = /^(passwordHash|tokenHash|secret|recovery|mfaSecret|accountNumber|accountConfirm|mnemonic|privateKey|apiKey|keySecret|data|_version)$/i;
function scrub(v, depth = 0) {
  if (depth > 12 || v == null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => scrub(x, depth + 1));
  const out = {};
  for (const [k, val] of Object.entries(v)) {
    if (FORBIDDEN.test(k)) continue;
    out[k] = scrub(val, depth + 1);
  }
  return out;
}

/* CSV with spreadsheet formula injection neutralised. */
function toCsv(columns, rows) {
  const cell = (v) => {
    let s = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [columns.map(([, label]) => cell(label)).join(','), ...rows.map((r) => columns.map(([k]) => cell(typeof k === 'function' ? k(r) : r[k])).join(','))].join('\r\n');
}

/* ---------------------------------------------------- purchase summary */

const STAGE_ORDER = ['DRAFT', 'AI_COMPLETED', 'SALES_REVIEW', 'HEAD_APPROVAL', 'APPROVED', 'REJECTED', 'FUNDED', 'PAYMENT_READY', 'PAYMENT_PROCESSING', 'SETTLED', 'FAILED', 'REVERSED'];

function firstSupplierQuote(state, supplierId) {
  const neg = (state.negotiations || []).find((n) => n && n.supplierId === supplierId);
  const m = neg && Array.isArray(neg.transcript) ? neg.transcript.find((x) => x && x.actor === 'supplier' && x.unitPrice != null) : null;
  return m ? Number(m.unitPrice) : null;
}

/*
 * One purchase, reduced to what a list row and the analytics need. Built from
 * an allow-list. `budget` is carried for super_admin and removed for everyone
 * else at the route (see withCeiling).
 */
function summarise(row, orgsById) {
  const st = row.state || {};
  const brief = st.brief || {};
  const rec = st.recommendation || null;
  const w = rec && rec.status === 'recommended' ? rec.winner : null;
  const stage = purchaseState(st);
  const facts = st.settlementFacts || {};
  const pay = st.payment || null;
  const buyerOrg = row.companyId && row.companyId.startsWith(ACCOUNT_PREFIX) ? orgsById.get(row.companyId) || null : null;
  const real = !!(buyerOrg && !buyerOrg.demo) && !st.demoHistory && !st.demoClone;
  const first = w ? firstSupplierQuote(st, w.supplierId) : null;
  return {
    id: row.id,
    companyId: row.companyId || null,
    buyerName: buyerOrg ? buyerOrg.name : st.historyBuyer && st.historyBuyer.name ? st.historyBuyer.name : 'Demo workspace',
    real,
    reference: st.reference || null,
    material: brief.material || null,
    grade: brief.grade || null,
    quantity: brief.quantityKg || null,
    unit: brief.unit || 'kg',
    city: brief.deliveryCity || null,
    stage,
    started: !!st.brief,
    sourced: Array.isArray(st.candidates) && st.candidates.length > 0,
    recommended: !!w,
    approved: !!st.headApproval,
    funded: !!st.dealId,
    delivered: !!facts.deliveryTx,
    paid: stage === 'SETTLED',
    amount: w ? w.total : null,
    supplierId: w ? w.supplierId : null,
    supplierName: w ? w.name : null,
    rounds: w && w.rounds != null ? w.rounds : null,
    firstQuote: first,
    finalUnitPrice: w ? w.unitPrice : null,
    savingPct: first && w && w.unitPrice ? Math.round(((first - w.unitPrice) / first) * 1000) / 10 : null,
    budget: brief.budgetTotal || null,
    dealId: st.dealId || null,
    payment: pay ? { status: pay.status, rail: pay.rail || null, payoutId: pay.payoutId || null, amount: pay.amount, createdAt: pay.createdAt || null, updatedAt: pay.updatedAt || null, attempts: pay.attempts || null, events: (pay.events || []).length } : null,
    txs: { funding: facts.fundingTx || null, delivery: facts.deliveryTx || null, release: facts.releaseTx || null },
    createdAt: st.createdAt ? new Date(st.createdAt).toISOString() : null,
    updatedAt: row.updatedAt || null,
    paidAt: facts.settledAt || (pay && pay.status === 'settled' ? pay.updatedAt : null) || null,
  };
}

/* Stored state and the payment record disagree. Read-only: it is a flag for a
   person to look at, never something this code acts on. */
function mismatchOf(p, payments) {
  const why = [];
  if (p.txs.release && !p.payment) why.push('escrow released on chain but there is no payment record');
  if (p.payment && p.payment.status === 'settled' && !p.txs.release) why.push('payment settled but no on-chain release is recorded');
  if (p.payment && p.amount != null && p.payment.amount != null && Math.abs(Number(p.payment.amount) - Number(p.amount)) > 1) why.push('payment amount differs from the agreed total');
  const rc = p.payment ? payments.reconcile({ ...p.payment, events: new Array(p.payment.events || 0).fill({}) }) : null;
  if (rc && rc.stuck) why.push('payout has not been reported by the rail');
  if (p.payment && ['failed', 'reversed'].includes(p.payment.status)) why.push(`payout ${p.payment.status}`);
  return why;
}

/* ================================================================= router */

function makeAdmin({ store, auth, activity, staff, mailer, payments, getWorkspaceStore, getSystem, onCatalogueChanged }) {
  const r = express.Router();

  r.use((req, res, next) => { res.setHeader('cache-control', 'no-store'); next(); });

  /* Stricter than the public limit: a small team of people, never a crawler. */
  const HITS = new Map();
  r.use((req, res, next) => {
    const key = req.account && req.account.user ? `u:${req.account.user.id}` : `ip:${req.ip}`;
    const now = Date.now();
    if (HITS.size > 5000) for (const [k, v] of HITS) if (now > v.reset) HITS.delete(k);
    const w = HITS.get(key) || { count: 0, reset: now + 60000 };
    if (now > w.reset) { w.count = 0; w.reset = now + 60000; }
    w.count += 1;
    HITS.set(key, w);
    if (w.count > Math.max(20, Number(process.env.LIMEN_ADMIN_RATE_LIMIT || 120))) { res.setHeader('retry-after', Math.ceil((w.reset - now) / 1000)); return res.status(429).json({ error: 'Too many requests. Wait a moment.' }); }
    return next();
  });

  /* Same rule as the reviewer router: a write without the header is refused. */
  r.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.get('x-limen-csrf') === '1') return next();
    return res.status(403).json({ error: 'This request was refused. Reload the page and try again.' });
  });

  const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).then((body) => {
    if (body === undefined || res.headersSent) return;
    res.json(scrub(body));
  }).catch((e) => {
    const status = e.status || (e.conflict ? 409 : 400);
    if (status >= 500) console.error('[admin]', e);
    if (!res.headersSent) res.status(status).json({ error: String(e.message || 'Request failed').split('\n')[0].slice(0, 300) });
  });

  /* Every admin act, twice: the company's chain (if any) and the platform's. */
  async function audited(a, action, { orgId = null, target = null, detail = null } = {}) {
    const d = { ...(detail || {}), staffRole: a.staff.role };
    if (orgId) await activity.record(orgId, { user: a.user, action, target, detail: d });
    await activity.record('platform', { user: a.user, action, target: target || orgId, detail: d });
  }

  async function sendCsv(req, res, a, name, columns, rows) {
    if (!staff.can(a.staff.role, 'export')) throw httpError(403, `Your staff role (${STAFF_ROLES[a.staff.role].label}) cannot export.`);
    await audited(a, 'admin.export', { target: name, detail: { rows: rows.length, query: { q: req.query.q || null, scope: req.query.scope || 'real' } } });
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', `attachment; filename="limen-${name}-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(toCsv(columns, rows));
  }

  /* ---------------------------------------------------- cached directory */

  let dirCache = null;
  async function directory() {
    if (dirCache && Date.now() - dirCache.at < cacheMs()) return dirCache;
    const [orgs, users, memberships] = await Promise.all([
      store.list('orgs', { limit: SCAN_LIMIT }), store.list('users', { limit: SCAN_LIMIT }), store.list('memberships', { limit: SCAN_LIMIT * 2 }),
    ]);
    const orgsById = new Map(orgs.map((o) => [o.id, o]));
    const usersById = new Map(users.map((u) => [u.id, u]));
    const membersOf = new Map(); const orgsOfUser = new Map();
    for (const m of memberships) {
      if (m.status !== 'active') continue;
      if (!membersOf.has(m.orgId)) membersOf.set(m.orgId, []);
      membersOf.get(m.orgId).push(m);
      if (!orgsOfUser.has(m.userId)) orgsOfUser.set(m.userId, []);
      orgsOfUser.get(m.userId).push(m);
    }
    dirCache = { at: Date.now(), orgs, users, orgsById, usersById, membersOf, orgsOfUser, truncated: orgs.length >= SCAN_LIMIT || users.length >= SCAN_LIMIT };
    return dirCache;
  }

  let wsCache = null;
  async function purchases() {
    if (wsCache && Date.now() - wsCache.at < cacheMs()) return wsCache;
    const dir = await directory();
    const rows = await getWorkspaceStore().scanWorkspaces(SCAN_LIMIT);
    // Summaries only. The documents are dropped as soon as they are read.
    const list = rows.map((row) => summarise(row, dir.orgsById));
    wsCache = { at: Date.now(), list, truncated: rows.length >= SCAN_LIMIT };
    return wsCache;
  }
  const invalidate = () => { dirCache = null; wsCache = null; overviewCache.clear(); };

  const isRealOrg = (o) => !!o && String(o.id).startsWith(ACCOUNT_PREFIX) && !o.demo;
  const isRealUser = (u) => !!u && !u.demo && !u.publicDemo;
  const withCeiling = (a, p) => {
    if (staff.can(a.staff.role, 'purchases.ceiling')) return p;
    const { budget, ...rest } = p;
    return rest;
  };

  const orgRow = (o, dir) => ({
    id: o.id, name: o.name, legalName: o.legalName || null, kind: o.kind, city: o.city || null, state: o.state || null,
    gstin: o.registeredId || null, verification: o.kyb ? o.kyb.status : 'verified', legacy: !o.kyb,
    status: o.status === 'closed' ? 'closed' : o.suspension ? 'suspended' : 'active',
    members: (dir.membersOf.get(o.id) || []).length, createdAt: o.createdAt || null, lastActivity: o.updatedAt || o.createdAt || null,
    real: isRealOrg(o), supplierId: o.supplierId || null,
  });

  /* ================================================================ me */

  r.get('/me', wrap(async (req) => {
    const a = await staff.requireStaff(req, 'dashboard.read');
    return {
      email: a.user.email, name: a.user.name, role: a.staff.role, roleLabel: STAFF_ROLES[a.staff.role].label,
      source: a.staff.source, sections: staff.sectionsFor(a.staff.role),
      capabilities: (STAFF_CAN[a.staff.role] || []).slice(),
    };
  }));

  /* =========================================================== overview */

  const overviewCache = new Map();
  r.get('/overview', wrap(async (req) => {
    const a = await staff.requireStaff(req, 'dashboard.read');
    const { scope } = listParams(req.query);
    const hit = overviewCache.get(scope);
    if (hit && Date.now() - hit.at < cacheMs()) return withHealth(hit.body);
    const dir = await directory();
    // Only purchases somebody started: a workspace with no request yet is not a purchase.
    const ps = (await purchases()).list.filter((p) => p.started && inScope(scope, p.real));
    const orgs = dir.orgs.filter((o) => inScope(scope, isRealOrg(o)));
    const users = dir.users.filter((u) => inScope(scope, isRealUser(u)));
    const now = Date.now();

    const companies = {};
    for (const o of orgs) {
      const k = `${o.kind}`;
      companies[k] = companies[k] || { total: 0, verified: 0, pending: 0, in_review: 0, rejected: 0, suspended: 0 };
      companies[k].total += 1;
      const v = o.kyb ? o.kyb.status : 'verified';
      companies[k][v] = (companies[k][v] || 0) + 1;
      if (o.suspension) companies[k].suspended += 1;
    }
    const queue = orgs.filter((o) => o.kyb && ['pending', 'in_review'].includes(o.kyb.status));
    const byStage = {};
    for (const p of ps) byStage[p.stage] = (byStage[p.stage] || 0) + 1;
    const inEscrow = ps.filter((p) => ['FUNDED', 'PAYMENT_READY'].includes(p.stage));
    const paid = ps.filter((p) => p.paid);
    const troubled = ps.filter((p) => p.payment && (payments.reconcile({ ...p.payment, events: [] }) || {}).needsAttention);

    // Trends: last 30 days, IST calendar days.
    const day = (t) => new Date(new Date(t).getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);
    const days = []; for (let i = 29; i >= 0; i--) days.push(day(now - i * 86400e3));
    const series = (items, at) => { const m = Object.fromEntries(days.map((d) => [d, 0])); for (const it of items) { const t = at(it); if (t && m[day(t)] != null) m[day(t)] += 1; } return days.map((d) => ({ day: d, n: m[d] })); };

    const body = {
      scope, at: new Date(now).toISOString(),
      companies, users: { total: users.length, disabled: users.filter((u) => u.disabledAt).length, active: users.filter((u) => !u.disabledAt).length },
      verification: { queue: queue.length, overdue: queue.filter((o) => o.kyb.dueBy && Date.parse(o.kyb.dueBy) < now).length },
      purchases: { total: ps.length, byStage },
      ordersInEscrow: { count: inEscrow.length, amount: Math.round(inEscrow.reduce((s, p) => s + (p.amount || 0), 0)) },
      settled: { count: paid.length, amount: Math.round(paid.reduce((s, p) => s + (p.amount || 0), 0)), source: 'stored purchase state' },
      payoutsNeedingAttention: troubled.length,
      trends: {
        companies: series(orgs, (o) => o.createdAt),
        purchases: series(ps.filter((p) => p.started), (p) => p.createdAt),
        paid: series(paid, (p) => p.paidAt),
      },
      includesDemo: scope !== 'real', truncated: dir.truncated,
    };
    overviewCache.set(scope, { at: now, body });
    return withHealth(body);

    async function withHealth(b) { return { ...b, health: await health() }; }
  }));

  async function health() {
    const sys = getSystem();
    const ready = sys ? await sys.ready().catch(() => null) : null;
    const chainInfo = sys ? sys.chain() : null;
    const d = require('../checkout').diagnostics();
    const last = lastAdversary();
    return {
      store: getWorkspaceStore().kind, platformStore: store.kind,
      mail: mailer.configured() ? 'smtp' : 'console',
      chain: chainInfo ? { mode: chainInfo.mode, chainId: chainInfo.chainId, ready: chainInfo.ready } : null,
      engine: ready ? { ready: !!ready.checks.engine } : null,
      ready: ready ? ready.ok : false,
      razorpay: payments.configured() ? (d.keyIdLooksLive ? 'live' : 'test') : (d.keyIdLooksTest ? 'test (checkout only)' : d.keyIdLooksLive ? 'live (checkout only)' : 'local'),
      gemini: !!(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY),
      uptimeSec: Math.round(process.uptime()),
      lastAdversaryRun: last,
    };
  }

  function lastAdversary() {
    try {
      const { runs } = require('../routes/adversary');
      const { summarise: sum } = require('../adversary/evidence');
      let best = null;
      for (const [id, rec] of runs) if (!best || String(rec.startedAt) > String(best.rec.startedAt)) best = { id, rec };
      if (!best) return null;
      const s = best.rec.result && best.rec.result.evidences ? sum(best.rec.result.evidences) : null;
      return { id: best.id, status: best.rec.status, startedAt: best.rec.startedAt, completedAt: best.rec.completedAt || null, summary: s };
    } catch (_) { return null; }
  }

  /* Small counters for the sidebar badges. */
  r.get('/badges', wrap(async (req) => {
    const a = await staff.requireStaff(req, 'dashboard.read');
    const dir = await directory();
    const out = {};
    if (staff.can(a.staff.role, 'verification.review')) out.verification = dir.orgs.filter((o) => o.kyb && ['pending', 'in_review'].includes(o.kyb.status)).length;
    if (staff.can(a.staff.role, 'payments.read')) out.payments = (await purchases()).list.filter((p) => p.payment && (payments.reconcile({ ...p.payment, events: [] }) || {}).needsAttention).length;
    return out;
  }));

  /* ======================================================== verification */

  const KYB = ['pending', 'in_review', 'verified', 'rejected'];
  r.get('/verification', wrap(async (req, res) => {
    const a = await staff.requireStaff(req, 'verification.review');
    const p = listParams(req.query);
    const status = enumParam(req.query.status, KYB, 'status');
    const kind = enumParam(req.query.kind, ['buyer', 'supplier'], 'kind');
    const dir = await directory();
    const now = Date.now();
    const rank = { in_review: 0, pending: 1, rejected: 2, verified: 3 };
    const rows = dir.orgs
      .filter((o) => o.kyb && o.kyb.applicationId && inScope(p.scope, isRealOrg(o)))
      .filter((o) => (!status || o.kyb.status === status) && (!kind || o.kind === kind))
      .filter((o) => !p.search || [o.legalName, o.name, o.registeredId, o.kyb.reference, o.city].some((x) => String(x || '').toLowerCase().includes(p.search)))
      .map((o) => ({
        orgId: o.id, kind: o.kind, name: o.legalName || o.name, gstin: o.registeredId || null, city: o.city || null,
        status: o.kyb.status, reference: o.kyb.reference || null, submittedAt: o.kyb.submittedAt || null, dueBy: o.kyb.dueBy || null,
        overdue: ['pending', 'in_review'].includes(o.kyb.status) && o.kyb.dueBy ? Date.parse(o.kyb.dueBy) < now : false,
        msLeft: o.kyb.dueBy ? Date.parse(o.kyb.dueBy) - now : null,
        summary: o.kyb.agent ? o.kyb.agent.summary : null, real: isRealOrg(o),
      }))
      .sort((x, y) => (rank[x.status] - rank[y.status]) || String(x.dueBy).localeCompare(String(y.dueBy)));
    if (p.csv) return sendCsv(req, res, a, 'verification', [['reference', 'Reference'], ['name', 'Company'], ['kind', 'Kind'], ['gstin', 'GSTIN'], ['city', 'City'], ['status', 'Status'], ['submittedAt', 'Submitted'], ['dueBy', 'Due by'], ['overdue', 'Overdue']], rows);
    return paged(rows, p);
  }));

  /* What reviewers and the agent decided about one company, from its audit chain. */
  r.get('/verification/:orgId/history', wrap(async (req) => {
    await staff.requireStaff(req, 'verification.review');
    const orgId = idParam(req.params.orgId, 'company id');
    const rows = (await activity.list(orgId, 500)).filter((e) => /^company\.(verification|created|suspended|reactivated)/.test(e.action) || /^admin\.verification/.test(e.action));
    return rows.map((e) => ({ seq: e.seq, at: e.at, actor: e.actorName, action: e.action, note: e.detail && (e.detail.note || e.detail.summary || e.detail.reason) || null }));
  }));

  /* =========================================================== companies */

  r.get('/companies', wrap(async (req, res) => {
    const a = await staff.requireStaff(req, 'companies.read');
    const p = listParams(req.query);
    const kind = enumParam(req.query.kind, ['buyer', 'supplier'], 'kind');
    const verification = enumParam(req.query.verification, KYB, 'verification status');
    const status = enumParam(req.query.status, ['active', 'suspended', 'closed'], 'status');
    const dir = await directory();
    const rows = dir.orgs.map((o) => orgRow(o, dir))
      .filter((o) => inScope(p.scope, o.real))
      .filter((o) => (!kind || o.kind === kind) && (!verification || o.verification === verification) && (!status || o.status === status))
      .filter((o) => !p.search || [o.name, o.legalName, o.gstin, o.city, o.state, o.id].some((x) => String(x || '').toLowerCase().includes(p.search)))
      .sort((x, y) => String(y.createdAt).localeCompare(String(x.createdAt)));
    if (p.csv) return sendCsv(req, res, a, 'companies', [['id', 'Id'], ['name', 'Name'], ['kind', 'Kind'], ['city', 'City'], ['state', 'State'], ['gstin', 'GSTIN'], ['verification', 'Verification'], ['status', 'Status'], ['members', 'Members'], ['createdAt', 'Created'], ['lastActivity', 'Last activity']], rows);
    return { ...paged(rows, p), truncated: dir.truncated };
  }));

  r.get('/companies/:id', wrap(async (req) => {
    const a = await staff.requireStaff(req, 'companies.read');
    const id = idParam(req.params.id, 'company id');
    const org = await store.get('orgs', id);
    if (!org) throw httpError(404, 'No such company.');
    const dir = await directory();
    const members = (await store.list('memberships', { orgId: id, limit: 500 })).map((m) => {
      const u = dir.usersById.get(m.userId);
      return { userId: m.userId, name: u ? u.name : null, email: u ? u.email : null, role: m.role, desk: m.desk || null, status: m.status, joinedAt: m.createdAt || null, disabled: !!(u && u.disabledAt) };
    });
    const invites = (await store.list('invites', { orgId: id, limit: 200 })).map((i) => ({
      id: i.id, email: i.email, role: i.role, desk: i.desk || null, expiresAt: i.expiresAt ? new Date(i.expiresAt).toISOString() : null,
      state: i.acceptedAt ? 'accepted' : i.revokedAt ? 'revoked' : i.expiresAt < Date.now() ? 'expired' : 'pending',
    }));
    const listings = org.kind === 'supplier' ? (await store.list('listings', { orgId: id, limit: 500 })).map((l) => ({
      id: l.id, sku: l.sku, material: l.material || null, grade: l.grade || null, active: !!l.active, listUnitPrice: l.listUnitPrice,
      // Whether the private mandate is confirmed, never its numbers.
      mandateConfirmed: !!(l.private && l.private.confirmedAt), createdAt: l.createdAt,
    })) : [];
    let purchaseRows = [];
    let orders = [];
    if (org.kind === 'buyer') {
      purchaseRows = (await purchases()).list.filter((p) => p.companyId === id && p.started).map((p) => withCeiling(a, p));
    } else if (org.supplierId) {
      orders = (await store.list('opportunities', { orgId: org.supplierId, limit: 1000 })).map((v) => ({
        id: v.id, workspaceId: v.workspaceId, status: v.status, material: v.request && v.request.material, quantity: v.request && v.request.quantityKg,
        stage: v.order ? v.order.stage : null, total: v.order && v.order.terms ? v.order.terms.total : null, demo: !!v.demo, updatedAt: v.updatedAt,
      }));
    }
    const acc = org.kind === 'supplier' ? await store.getByKey('payout_accounts', id) : null;
    let floorPublished = null;
    const sys = getSystem();
    if (org.kind === 'supplier' && sys && sys.floorPublished) floorPublished = await sys.floorPublished(org).catch(() => null);
    const auditRows = (await activity.list(id, 100)).map((e) => ({ seq: e.seq, at: e.at, actor: e.actorName, action: e.action, target: e.target, detail: e.detail }));
    return {
      company: { ...auth.publicOrg(org), gstin: org.registeredId || null, pan: org.pan || null, demo: !!org.demo, real: isRealOrg(org), suspension: org.suspension || null },
      kyb: org.kyb ? { status: org.kyb.status, reference: org.kyb.reference, submittedAt: org.kyb.submittedAt, dueBy: org.kyb.dueBy, decidedAt: org.kyb.decidedAt || null, decidedBy: org.kyb.decidedBy || null, note: org.kyb.note || null, agentSummary: org.kyb.agent ? org.kyb.agent.summary : null } : null,
      members, invites, listings, purchases: purchaseRows, orders,
      payoutAccount: acc ? { holder: acc.holder, bankName: acc.bankName || null, ifsc: acc.ifsc, last4: acc.last4, registeredWithRail: !!acc.fundAccountId, changedAt: acc.updatedAt || acc.createdAt } : null,
      floorPublished,
      audit: auditRows,
      canSuspend: staff.can(a.staff.role, 'companies.suspend'), canReopen: staff.can(a.staff.role, 'verification.reopen'),
      canClose: staff.can(a.staff.role, 'companies.close') && org.status !== 'closed' && isRealOrg(org), closure: org.closure || null,
      canNote: staff.can(a.staff.role, 'notes.write'), notes: await notesAbout(`org:${id}`),
    };
  }));

  r.get('/companies/:id/audit/verify', wrap(async (req) => {
    const a = await staff.requireStaff(req, 'companies.read');
    const id = idParam(req.params.id, 'company id');
    if (!(await store.get('orgs', id))) throw httpError(404, 'No such company.');
    const v = await activity.verify(id);
    await activity.record('platform', { user: a.user, action: 'admin.audit.verified', target: id, detail: { ok: v.ok, entries: v.entries, staffRole: a.staff.role } });
    return v;
  }));

  async function loadOrgForWrite(id) {
    const org = await store.get('orgs', idParam(id, 'company id'));
    if (!org) throw httpError(404, 'No such company.');
    if (org.status === 'closed') throw httpError(409, 'This company is closed.');
    return org;
  }

  r.post('/companies/:id/suspend', wrap(async (req) => {
    const a = await staff.requireStaff(req, 'companies.suspend');
    const reason = reasonFrom(req.body);
    const org = await loadOrgForWrite(req.params.id);
    if (org.demo) throw httpError(403, 'Demo companies cannot be suspended: every visitor uses them.');
    if (org.suspension) throw httpError(409, 'This company is already suspended.');
    org.suspension = { at: new Date().toISOString(), by: a.user.name, byUserId: a.user.id, reason };
    await store.put('orgs', org, org._version);
    await audited(a, 'company.suspended', { orgId: org.id, target: org.id, detail: { reason } });
    invalidate();
    if (org.kind === 'supplier' && onCatalogueChanged) await onCatalogueChanged().catch(() => {});
    return { ok: true, status: 'suspended' };
  }));

  r.post('/companies/:id/reactivate', wrap(async (req) => {
    const a = await staff.requireStaff(req, 'companies.suspend');
    const reason = reasonFrom(req.body);
    const org = await loadOrgForWrite(req.params.id);
    if (!org.suspension) throw httpError(409, 'This company is not suspended.');
    const was = org.suspension;
    delete org.suspension;
    await store.put('orgs', org, org._version);
    await audited(a, 'company.reactivated', { orgId: org.id, target: org.id, detail: { reason, suspendedAt: was.at } });
    invalidate();
    if (org.kind === 'supplier' && onCatalogueChanged) await onCatalogueChanged().catch(() => {});
    return { ok: true, status: 'active' };
  }));

  r.post('/companies/:id/reopen-verification', wrap(async (req) => {
    const a = await staff.requireStaff(req, 'verification.reopen');
    const reason = reasonFrom(req.body, 10);
    const org = await loadOrgForWrite(req.params.id);
    if (!org.kyb) throw httpError(409, 'This company registered before verification existed, so there is no application to re-open.');
    if (org.kyb.status === 'in_review') throw httpError(409, 'This application is already with a reviewer.');
    const own = await store.getByKey('memberships', `${org.id}:${a.user.id}`);
    if (own && own.status === 'active') throw httpError(403, 'You are a member of this company, so another reviewer must do this.');
    const from = org.kyb.status;
    org.kyb = { ...org.kyb, status: 'in_review', reopenedAt: new Date().toISOString(), reopenedBy: a.user.name, note: reason, decidedAt: null, decidedBy: null };
    await store.put('orgs', org, org._version);
    await audited(a, 'company.verification.reopened', { orgId: org.id, target: org.id, detail: { reason, from } });
    invalidate();
    if (onCatalogueChanged) await onCatalogueChanged().catch(() => {});
    return { ok: true, status: 'in_review' };
  }));

  /* =============================================================== users */

  const userRow = (u, dir, staffEmails) => ({
    id: u.id, name: u.name, email: u.email, emailVerified: !!u.emailVerifiedAt, mfa: !!(u.mfa && u.mfa.enabledAt),
    companies: (dir.orgsOfUser.get(u.id) || []).map((m) => { const o = dir.orgsById.get(m.orgId); return { id: m.orgId, name: o ? o.name : m.orgId, kind: o ? o.kind : null, role: m.role, desk: m.desk || null }; }),
    lastLoginAt: u.lastLoginAt || null, createdAt: u.createdAt || null, disabledAt: u.disabledAt || null, removedAt: u.removedAt || null,
    staff: staffEmails.get(String(u.email).toLowerCase()) || null, real: isRealUser(u), demo: !!u.publicDemo,
  });
  async function staffEmails() { return new Map((await staff.list()).filter((s) => !s.disabledAt).map((s) => [s.email, s.role])); }

  r.get('/users', wrap(async (req, res) => {
    const a = await staff.requireStaff(req, 'users.read');
    const p = listParams(req.query);
    const state = enumParam(req.query.state, ['active', 'disabled', 'removed'], 'state');
    const mfa = enumParam(req.query.mfa, ['on', 'off'], 'two-step filter');
    const dir = await directory();
    const se = await staffEmails();
    const rows = dir.users.map((u) => userRow(u, dir, se))
      .filter((u) => inScope(p.scope, u.real))
      // Removed accounts are kept for the audit trail but shown only when asked for.
      .filter((u) => (state === 'removed' ? !!u.removedAt : !u.removedAt && (!state || (state === 'disabled') === !!u.disabledAt)) && (!mfa || (mfa === 'on') === u.mfa))
      .filter((u) => !p.search || [u.name, u.email, u.id, ...u.companies.map((c) => c.name)].some((x) => String(x || '').toLowerCase().includes(p.search)))
      .sort((x, y) => String(y.createdAt).localeCompare(String(x.createdAt)));
    if (p.csv) return sendCsv(req, res, a, 'users', [['id', 'Id'], ['name', 'Name'], ['email', 'Email'], ['emailVerified', 'Email verified'], ['mfa', 'Two-step'], [(u) => u.companies.map((c) => `${c.name} (${c.role}${c.desk ? `/${c.desk}` : ''})`).join('; '), 'Companies'], ['lastLoginAt', 'Last sign-in'], ['createdAt', 'Created'], ['disabledAt', 'Disabled']], rows);
    return { ...paged(rows, p), truncated: dir.truncated };
  }));

  r.get('/users/:id', wrap(async (req) => {
    const a = await staff.requireStaff(req, 'users.read');
    const id = idParam(req.params.id, 'user id');
    const u = await store.get('users', id);
    if (!u) throw httpError(404, 'No such user.');
    const dir = await directory();
    const sessions = (await store.list('sessions', { refId: id, limit: 100 })).map((s) => ({
      id: s.id, createdAt: s.createdAt, lastSeenAt: s.lastSeenAt ? new Date(s.lastSeenAt).toISOString() : null,
      expiresAt: s.expiresAt ? new Date(s.expiresAt).toISOString() : null, ip: s.ip || null, ua: s.ua || null,
      revokedAt: s.revokedAt ? new Date(s.revokedAt).toISOString() : null, revokedWhy: s.revokedWhy || null,
      active: !s.revokedAt && s.expiresAt > Date.now(), orgId: s.orgId || null,
    }));
    const recent = (await store.list('audit', { refId: id, limit: 50 })).map((e) => ({ orgId: e.orgId, seq: e.seq, at: e.at, action: e.action, target: e.target || null }));
    return {
      user: { ...userRow(u, dir, await staffEmails()), disabledReason: u.disabledReason || null, removedReason: u.removedReason || null, removedBy: u.removedBy || null },
      sessions, recent, canManage: staff.can(a.staff.role, 'users.manage') && u.id !== a.user.id && !u.removedAt, isSelf: u.id === a.user.id,
      canRemove: staff.can(a.staff.role, 'accounts.remove') && u.id !== a.user.id && !u.removedAt && !u.publicDemo,
      canNote: staff.can(a.staff.role, 'notes.write'), notes: await notesAbout(`user:${id}`),
    };
  }));

  async function loadUserForWrite(a, id, { allowSelf = false } = {}) {
    const u = await store.get('users', idParam(id, 'user id'));
    if (!u) throw httpError(404, 'No such user.');
    if (!allowSelf && u.id === a.user.id) throw httpError(403, 'You cannot do this to your own account.');
    if (u.publicDemo) throw httpError(403, 'This is the shared demo account. It cannot be changed from here.');
    // Support cannot act against other staff. Only a super admin can.
    const target = await staff.roleOf({ ...u, disabledAt: null });
    if (target && a.staff.role !== 'super_admin') throw httpError(403, 'This person is platform staff. Ask a super admin.');
    return u;
  }

  r.post('/users/:id/disable', wrap(async (req) => {
    const a = await staff.requireStaff(req, 'users.manage');
    const reason = reasonFrom(req.body);
    const u = await loadUserForWrite(a, req.params.id);
    if (u.disabledAt) throw httpError(409, 'This account is already disabled.');
    u.disabledAt = new Date().toISOString();
    u.disabledReason = reason;
    await store.put('users', u, u._version);
    // auth.middleware already treats disabledAt as signed out; revoking makes
    // it permanent and shows in the person's session list.
    await auth.revokeAllFor(u.id, null, 'disabled-by-staff');
    await audited(a, 'user.disabled', { target: u.id, detail: { reason, email: u.email } });
    invalidate();
    return { ok: true };
  }));

  r.post('/users/:id/enable', wrap(async (req) => {
    const a = await staff.requireStaff(req, 'users.manage');
    const reason = reasonFrom(req.body);
    const u = await loadUserForWrite(a, req.params.id);
    if (u.removedAt) throw httpError(409, 'This account was removed. Removed accounts stay closed.');
    if (!u.disabledAt) throw httpError(409, 'This account is not disabled.');
    u.disabledAt = null;
    u.disabledReason = null;
    await store.put('users', u, u._version);
    await audited(a, 'user.enabled', { target: u.id, detail: { reason, email: u.email } });
    invalidate();
    return { ok: true };
  }));

  r.post('/users/:id/signout', wrap(async (req) => {
    const a = await staff.requireStaff(req, 'users.manage');
    const reason = reasonFrom(req.body);
    const u = await loadUserForWrite(a, req.params.id);
    const before = (await store.list('sessions', { refId: u.id, limit: 1000 })).filter((s) => !s.revokedAt).length;
    await auth.revokeAllFor(u.id, null, 'signed-out-by-staff');
    await audited(a, 'user.signed-out-everywhere', { target: u.id, detail: { reason, sessions: before, email: u.email } });
    return { ok: true, revoked: before };
  }));

  r.post('/users/:id/resend-verification', wrap(async (req) => {
    const a = await staff.requireStaff(req, 'users.manage');
    const reason = reasonFrom(req.body);
    const u = await loadUserForWrite(a, req.params.id);
    if (u.emailVerifiedAt) throw httpError(409, 'This email is already verified.');
    if (u.disabledAt) throw httpError(409, 'This account is disabled.');
    await auth.sendVerification(u, null);
    await audited(a, 'user.verification-resent', { target: u.id, detail: { reason, email: u.email } });
    return { ok: true };
  }));

  r.post('/users/:id/send-reset', wrap(async (req) => {
    const a = await staff.requireStaff(req, 'users.manage');
    const reason = reasonFrom(req.body);
    const u = await loadUserForWrite(a, req.params.id);
    if (u.disabledAt) throw httpError(409, 'This account is disabled. Enable it first.');
    // The same email the person would get from "Forgot password". Staff never
    // see the link, never set a password.
    await auth.sendReset(u);
    await audited(a, 'user.reset-sent', { target: u.id, detail: { reason, email: u.email } });
    return { ok: true };
  }));

  /* =========================================================== purchases */

  const STAGES = STAGE_ORDER;
  r.get('/purchases', wrap(async (req, res) => {
    const a = await staff.requireStaff(req, 'purchases.read');
    const p = listParams(req.query);
    const stage = enumParam(req.query.stage, STAGES, 'stage');
    const all = await purchases();
    const rows = all.list
      .filter((x) => x.started && inScope(p.scope, x.real))
      .filter((x) => !stage || x.stage === stage)
      .filter((x) => !p.search || [x.id, x.reference, x.buyerName, x.material, x.city, x.supplierName].some((v) => String(v || '').toLowerCase().includes(p.search)))
      .sort((x, y) => String(y.updatedAt).localeCompare(String(x.updatedAt)))
      .map((x) => withCeiling(a, x));
    if (p.csv) return sendCsv(req, res, a, 'purchases', [['id', 'Workspace'], ['reference', 'Reference'], ['buyerName', 'Buyer'], ['material', 'Material'], ['quantity', 'Quantity'], ['unit', 'Unit'], ['stage', 'Stage'], ['amount', 'Amount (INR)'], ['supplierName', 'Supplier'], ['updatedAt', 'Updated'], ['real', 'Real']], rows);
    return { ...paged(rows, p), truncated: all.truncated };
  }));

  r.get('/purchases/:id', wrap(async (req) => {
    const a = await staff.requireStaff(req, 'purchases.read');
    const id = idParam(req.params.id, 'purchase id');
    const ws = getWorkspaceStore();
    const row = await ws.load(id);
    if (!row) throw httpError(404, 'No such purchase.');
    const dir = await directory();
    const st = row.state || {};
    const sum = summarise({ id, companyId: row.companyId, state: st, updatedAt: null }, dir.orgsById);
    const rec = st.recommendation && st.recommendation.status === 'recommended' ? st.recommendation : null;
    const w = rec ? rec.winner : null;
    const timeline = (await ws.audit(id, 200)).map((e) => ({ at: e.at, actor: e.actorName || null, role: e.actorRole || null, action: e.action, from: e.fromState || null, to: e.toState || null }));
    const messages = (await ws.messages(id, 200)).map((m) => ({ at: m.at, from: m.fromRole || m.from || null, to: m.recipient || null, kind: m.kind, text: String(m.text || m.body || '').slice(0, 2000) }));
    const showCeiling = staff.can(a.staff.role, 'purchases.ceiling');
    await activity.record('platform', { user: a.user, action: 'admin.purchase.viewed', target: id, detail: { staffRole: a.staff.role } });
    return {
      summary: withCeiling(a, sum),
      request: st.brief ? { material: st.brief.material, grade: st.brief.grade, quantity: st.brief.quantityKg, unit: st.brief.unit || 'kg', city: st.brief.deliveryCity, deadlineDays: st.brief.deadlineDays, certifications: st.brief.certifications || [], ...(showCeiling ? { budget: st.brief.budgetTotal || null } : {}) } : null,
      negotiation: {
        candidates: (st.candidates || []).length, eligible: (st.candidates || []).filter((c) => c && c.eligible).length,
        negotiated: (st.negotiations || []).length, agreed: (st.negotiations || []).filter((n) => n && n.outcome === 'agreed').length,
        rounds: w ? w.rounds : null, firstQuote: sum.firstQuote, finalUnitPrice: w ? w.unitPrice : null, savingPct: sum.savingPct,
      },
      terms: w ? { supplierId: w.supplierId, supplier: w.name, sku: w.sku, unitPrice: w.unitPrice, quantity: w.quantityKg, unit: w.unit, total: w.total, leadTimeDays: w.leadTimeDays, creditDays: w.creditDays, ...(showCeiling ? { budgetHeadroom: w.budgetHeadroom } : {}) } : null,
      approval: st.headApproval ? { by: st.headApproval.approver || null, at: st.headApproval.at || null } : null,
      rejection: st.rejection ? { by: st.rejection.approver || null, at: st.rejection.at || null, reason: st.rejection.reason || null } : null,
      submittedAt: st.submittedAt || null, sentToHeadAt: st.sentToHeadAt || null,
      receipt: st.receipt ? { by: st.receipt.confirmedBy || null, at: st.receipt.at || null } : null,
      shipment: st.shipment ? { reference: st.shipment.reference, carrier: st.shipment.carrier || null, txHash: st.shipment.txHash || null, at: st.shipment.at || null, simulated: !!st.shipment.simulated } : null,
      escrow: { dealId: st.dealId || null, ...sum.txs },
      payment: st.payment ? payments.reconcile(st.payment) : null,
      orderStage: w ? orderStage(st) : null,
      documents: st.dealId ? ['purchase_order', 'acknowledgement', 'invoice', 'challan', 'grn', 'payment_advice'] : [],
      documentsNote: 'Document metadata only. The PDFs are the buyer\'s and supplier\'s papers and open from their own accounts.',
      timeline, messages,
      ceilingShown: showCeiling,
    };
  }));

  /* =========================================================== suppliers */

  r.get('/suppliers', wrap(async (req, res) => {
    const a = await staff.requireStaff(req, 'suppliers.read');
    const p = listParams(req.query);
    const dir = await directory();
    const sys = getSystem();
    const sups = dir.orgs.filter((o) => o.kind === 'supplier' && o.supplierId && inScope(p.scope, isRealOrg(o)))
      .filter((o) => !p.search || [o.name, o.legalName, o.supplierId, o.city].some((x) => String(x || '').toLowerCase().includes(p.search)));
    const rows = [];
    for (const o of sups) {
      const opps = await store.list('opportunities', { orgId: o.supplierId, limit: 2000 });
      const scoped = opps.filter((v) => inScope(p.scope, !v.demo));
      const by = (s) => scoped.filter((v) => v.status === s).length;
      const orders = scoped.filter((v) => v.order);
      const stages = {}; for (const v of orders) stages[v.order.stage] = (stages[v.order.stage] || 0) + 1;
      const timed = orders.filter((v) => v.order.onTime != null);
      rows.push({
        id: o.id, supplierId: o.supplierId, name: o.name, city: o.city || null, verification: o.kyb ? o.kyb.status : 'verified', suspended: !!o.suspension,
        listings: await store.count('listings', { orgId: o.id }),
        opportunities: scoped.length, screenedOut: by('screened_out'), won: orders.filter((v) => v.status === 'won').length,
        lost: by('lost') + by('not_selected') + by('no_agreement'), ordersByStage: stages,
        onTimeRate: timed.length ? Math.round((timed.filter((v) => v.order.onTime).length / timed.length) * 100) / 100 : null,
        paidOut: Math.round(orders.filter((v) => v.order.stage === 'paid').reduce((s, v) => s + (v.order.terms.total || 0), 0)),
        score: null, real: isRealOrg(o),
      });
    }
    rows.sort((x, y) => y.opportunities - x.opportunities || x.name.localeCompare(y.name));
    const page = paged(rows, p);
    // The on-chain score, only for the rows on screen and only when the chain is up.
    if (sys && sys.chain().ready && sys.supplierScore) for (const row of page.rows) row.score = await sys.supplierScore(row.supplierId).catch(() => null);
    if (p.csv) return sendCsv(req, res, a, 'suppliers', [['supplierId', 'Supplier id'], ['name', 'Name'], ['listings', 'Listings'], ['opportunities', 'Opportunities'], ['screenedOut', 'Screened out'], ['won', 'Won'], ['lost', 'Lost'], ['onTimeRate', 'On-time rate'], ['paidOut', 'Paid out (INR)']], rows);
    return { ...page, chainReady: !!(sys && sys.chain().ready) };
  }));

  /* ============================================================ payments */

  r.get('/payments', wrap(async (req, res) => {
    const a = await staff.requireStaff(req, 'payments.read');
    const p = listParams(req.query);
    const status = enumParam(req.query.status, ['processing', 'settled', 'failed', 'reversed', 'mismatch'], 'status');
    const all = await purchases();
    const rows = all.list
      .filter((x) => (x.payment || x.dealId) && inScope(p.scope, x.real))
      .map((x) => {
        const issues = mismatchOf(x, payments);
        return {
          id: x.id, reference: x.reference, buyerName: x.buyerName, supplierName: x.supplierName, amount: x.amount, stage: x.stage,
          rail: x.payment ? x.payment.rail : null, payoutId: x.payment ? x.payment.payoutId : null, status: x.payment ? x.payment.status : null,
          attempts: x.payment ? x.payment.attempts : null, webhookEvents: x.payment ? x.payment.events : 0,
          dealId: x.dealId, fundingTx: x.txs.funding, deliveryTx: x.txs.delivery, releaseTx: x.txs.release,
          mismatch: issues.length > 0, issues, updatedAt: x.updatedAt, real: x.real,
        };
      })
      .filter((x) => !status || (status === 'mismatch' ? x.mismatch : x.status === status))
      .filter((x) => !p.search || [x.id, x.reference, x.buyerName, x.supplierName, x.payoutId].some((v) => String(v || '').toLowerCase().includes(p.search)))
      .sort((x, y) => String(y.updatedAt).localeCompare(String(x.updatedAt)));
    if (p.csv) return sendCsv(req, res, a, 'payments', [['id', 'Workspace'], ['reference', 'Reference'], ['buyerName', 'Buyer'], ['supplierName', 'Supplier'], ['amount', 'Amount (INR)'], ['rail', 'Rail'], ['payoutId', 'Payout id'], ['status', 'Status'], ['webhookEvents', 'Webhook events'], ['dealId', 'Deal id'], ['fundingTx', 'Funding tx'], ['deliveryTx', 'Delivery tx'], ['releaseTx', 'Release tx'], [(x) => x.issues.join('; '), 'Mismatch']], rows);
    return { ...paged(rows, p), truncated: all.truncated };
  }));

  /* =========================================================== analytics */

  r.get('/analytics', wrap(async (req) => {
    await staff.requireStaff(req, 'analytics.read');
    const { scope } = listParams(req.query);
    const dir = await directory();
    const ps = (await purchases()).list.filter((x) => x.started && inScope(scope, x.real));
    const funnel = ['started', 'sourced', 'recommended', 'approved', 'funded', 'delivered', 'paid'].map((k) => ({ stage: k, n: ps.filter((x) => x[k]).length }));
    const saved = ps.filter((x) => x.savingPct != null);
    const rounds = ps.filter((x) => x.rounds != null);
    const decided = dir.orgs.filter((o) => inScope(scope, isRealOrg(o)) && o.kyb && o.kyb.submittedAt && o.kyb.decidedAt && ['verified', 'rejected'].includes(o.kyb.status));
    const top = (key) => { const m = new Map(); for (const x of ps) { const k = x[key]; if (k) m.set(k, (m.get(k) || 0) + 1); } return [...m].sort((p1, p2) => p2[1] - p1[1]).slice(0, 8).map(([label, n]) => ({ label, n })); };
    let oppTotal = 0; let oppEligible = 0; let oppWon = 0;
    for (const o of dir.orgs.filter((x) => x.kind === 'supplier' && x.supplierId)) {
      const opps = (await store.list('opportunities', { orgId: o.supplierId, limit: 2000 })).filter((v) => inScope(scope, !v.demo));
      oppTotal += opps.length; oppEligible += opps.filter((v) => v.screening && v.screening.eligible).length; oppWon += opps.filter((v) => v.order && v.status === 'won').length;
    }
    const avg = (xs) => (xs.length ? Math.round((xs.reduce((s, v) => s + v, 0) / xs.length) * 10) / 10 : null);
    return {
      scope, includesDemo: scope !== 'real',
      funnel,
      negotiation: { purchases: saved.length, avgSavingPct: avg(saved.map((x) => x.savingPct)), avgRounds: avg(rounds.map((x) => x.rounds)), note: 'Saving is the first supplier quote against the agreed unit price, for the winning supplier.' },
      verification: {
        decided: decided.length,
        avgHours: avg(decided.map((o) => (Date.parse(o.kyb.decidedAt) - Date.parse(o.kyb.submittedAt)) / 3600e3)),
        approvalRate: decided.length ? Math.round((decided.filter((o) => o.kyb.status === 'verified').length / decided.length) * 100) / 100 : null,
      },
      topMaterials: top('material'), topCities: top('city'),
      suppliers: { opportunities: oppTotal, eligible: oppEligible, won: oppWon, winRate: oppEligible ? Math.round((oppWon / oppEligible) * 100) / 100 : null },
    };
  }));

  /* ====================================================== audit, security */

  r.get('/audit', wrap(async (req, res) => {
    const a = await staff.requireStaff(req, 'audit.read');
    const p = listParams({ ...req.query, scope: 'all' });
    const rows = (await activity.list('platform', 5000))
      .map((e) => ({ seq: e.seq, at: e.at, actor: e.actorName, action: e.action, target: e.target || null, detail: e.detail || null, hash: e.hash }))
      .filter((e) => !p.search || [e.actor, e.action, e.target].some((v) => String(v || '').toLowerCase().includes(p.search)));
    if (p.csv) return sendCsv(req, res, a, 'platform-audit', [['seq', 'Seq'], ['at', 'At'], ['actor', 'Actor'], ['action', 'Action'], ['target', 'Target'], ['detail', 'Detail'], ['hash', 'Hash']], rows);
    return paged(rows, p);
  }));

  r.get('/audit/verify', wrap(async (req) => {
    await staff.requireStaff(req, 'audit.read');
    return activity.verify('platform');
  }));

  r.get('/security', wrap(async (req) => {
    const a = await staff.requireStaff(req, 'security.read');
    const dir = await directory();
    const sessions = await store.count('sessions');
    const live = (await store.list('sessions', { limit: SCAN_LIMIT })).filter((s) => !s.revokedAt && s.expiresAt > Date.now()).length;
    const real = dir.users.filter(isRealUser);
    const doorlock = require('../doorlock');
    // Lockouts as the door lock holds them: in memory, this instance, since
    // boot. Keys name an email or an address; staff see that much and no more.
    const locks = typeof doorlock.snapshot === 'function' ? doorlock.snapshot() : null;
    return {
      sessions: { stored: sessions, active: live },
      usersWithoutTwoStep: real.filter((u) => !(u.mfa && u.mfa.enabledAt)).map((u) => ({ id: u.id, name: u.name, email: u.email })).slice(0, 200),
      usersWithoutTwoStepCount: real.filter((u) => !(u.mfa && u.mfa.enabledAt)).length,
      failedSignIns: locks,
      failedSignInsNote: 'Kept in memory by server/doorlock.js on this instance only, and cleared on restart. Successful sign-ins are not logged here; see the platform audit.',
      staff: staff.can(a.staff.role, 'staff.manage') ? (await staff.list()).map(({ _version, ...s }) => s) : null,
      roles: Object.entries(STAFF_ROLES).map(([id, x]) => ({ id, ...x })),
    };
  }));

  /* --------------------------------------------------------------- staff */

  r.post('/staff', wrap(async (req) => {
    const a = await staff.requireStaff(req, 'staff.manage');
    const b = req.body || {};
    const saved = await staff.upsert(a, { email: b.email, role: b.role });
    await audited(a, 'staff.set', { target: saved.email, detail: { role: saved.role } });
    return { ok: true, staff: { id: saved.id, email: saved.email, role: saved.role } };
  }));

  r.post('/staff/:id/remove', wrap(async (req) => {
    const a = await staff.requireStaff(req, 'staff.manage');
    const reason = reasonFrom(req.body);
    const saved = await staff.disable(a, idParam(req.params.id, 'staff id'));
    await audited(a, 'staff.removed', { target: saved.email, detail: { reason, role: saved.role } });
    return { ok: true };
  }));

  /* ============================================================== system */

  r.get('/system', wrap(async (req) => {
    await staff.requireStaff(req, 'system.read');
    const sys = getSystem();
    const { problems } = require('../config');
    const prob = problems({ ...process.env, NODE_ENV: 'production' });
    const yes = (k) => !!(process.env[k] && String(process.env[k]).trim());
    return {
      environment: process.env.NODE_ENV || 'development',
      production: process.env.NODE_ENV === 'production',
      configured: {
        DATABASE_URL: yes('DATABASE_URL'), LIMEN_SESSION_SECRET: yes('LIMEN_SESSION_SECRET'), LIMEN_DATA_KEY: yes('LIMEN_DATA_KEY'),
        LIMEN_PUBLIC_URL: yes('LIMEN_PUBLIC_URL'), SMTP_URL: yes('SMTP_URL'), MAIL_FROM: yes('MAIL_FROM'),
        GEMINI_API_KEY: yes('GEMINI_API_KEY') || yes('GOOGLE_API_KEY'), RAZORPAY_KEY_ID: yes('RAZORPAY_KEY_ID'), RAZORPAY_ACCOUNT_NUMBER: yes('RAZORPAY_ACCOUNT_NUMBER'),
        RAZORPAY_WEBHOOK_SECRET: yes('RAZORPAY_WEBHOOK_SECRET'), LIMEN_ADMIN_EMAILS: yes('LIMEN_ADMIN_EMAILS'), SMS: yes('MSG91_AUTH_KEY') || yes('TWILIO_ACCOUNT_SID'),
        LIMEN_BUYER_MNEMONIC: yes('LIMEN_BUYER_MNEMONIC'),
      },
      // Messages name variables, never values.
      productionCheck: { errors: prob.errors, warnings: prob.warnings },
      flags: { publicDemo: process.env.LIMEN_PUBLIC_DEMO !== 'false', demoAccounts: process.env.LIMEN_DEMO_ACCOUNTS === 'true' || process.env.NODE_ENV !== 'production' },
      chain: sys ? sys.chain() : null,
      engine: sys ? sys.engine() : null,
      store: { purchases: getWorkspaceStore().kind, platform: store.kind },
      version: { app: require('../../package.json').version, commit: process.env.RENDER_GIT_COMMIT || process.env.LIMEN_COMMIT || null, node: process.version },
      uptimeSec: Math.round(process.uptime()),
      adversary: { last: lastAdversary(), console: '/', note: 'The Adversary Console is the Adversary tab of the buyer desk. Run it there; the portal shows the last result and does not run attacks itself.' },
    };
  }));

  /* ============================================== removing and closing */

  /*
   * Remove an account: for test accounts, people who have left, and accounts
   * that should never have existed. The person is signed out everywhere, can
   * never sign in again, and leaves every company. The record stays, marked
   * removed, so the audit trail still says who did what. Never staff, never
   * yourself, never the shared demo account.
   */
  r.post('/users/:id/remove', wrap(async (req) => {
    const a = await staff.requireStaff(req, 'accounts.remove');
    const reason = reasonFrom(req.body, 10);
    const u = await loadUserForWrite(a, req.params.id);
    if (u.removedAt) throw httpError(409, 'This account is already removed.');
    if (await staff.roleOf({ ...u, disabledAt: null })) throw httpError(403, 'This person is platform staff. Remove them from staff first, under Security & staff.');
    const now = new Date().toISOString();
    u.removedAt = now; u.removedReason = reason; u.removedBy = a.user.email;
    if (!u.disabledAt) { u.disabledAt = now; u.disabledReason = `Removed: ${reason}`; }
    await store.put('users', u, u._version);
    await auth.revokeAllFor(u.id, null, 'removed-by-staff');
    const left = [];
    for (const m of await store.list('memberships', { refId: u.id, limit: 500 })) {
      if (m.status !== 'active') continue;
      await store.put('memberships', { ...m, status: 'removed', removedAt: now }, m._version);
      left.push(m.orgId);
      await activity.record(m.orgId, { user: a.user, action: 'member.removed-by-staff', target: u.id, detail: { email: u.email, reason, staffRole: a.staff.role } });
    }
    await audited(a, 'user.removed', { target: u.id, detail: { reason, email: u.email, companies: left } });
    invalidate();
    return { ok: true, companiesLeft: left.length };
  }));

  /* Close a company for good: what `status: 'closed'` already means. Members
     lose it from their session on their next request; nothing is deleted. */
  r.post('/companies/:id/close', wrap(async (req) => {
    const a = await staff.requireStaff(req, 'companies.close');
    const reason = reasonFrom(req.body, 10);
    const org = await loadOrgForWrite(req.params.id);
    if (org.demo || !isRealOrg(org)) throw httpError(403, 'Demo companies cannot be closed: every visitor uses them.');
    const p = (await purchases()).list.filter((x) => x.companyId === org.id && ['FUNDED', 'PAYMENT_READY', 'PAYMENT_PROCESSING'].includes(x.stage));
    if (p.length) throw httpError(409, `This company has ${p.length} purchase${p.length === 1 ? '' : 's'} with money in escrow. Close it after they settle.`);
    org.status = 'closed';
    org.closure = { at: new Date().toISOString(), by: a.user.name, byUserId: a.user.id, reason };
    await store.put('orgs', org, org._version);
    await audited(a, 'company.closed', { orgId: org.id, target: org.id, detail: { reason } });
    invalidate();
    if (org.kind === 'supplier' && onCatalogueChanged) await onCatalogueChanged().catch(() => {});
    return { ok: true, status: 'closed' };
  }));

  /* Sign out every session on the platform except the one making this request. */
  r.post('/security/signout-others', wrap(async (req) => {
    const a = await staff.requireStaff(req, 'security.manage');
    const reason = reasonFrom(req.body, 10);
    let n = 0;
    for (const s of await store.list('sessions', { limit: SCAN_LIMIT * 4 })) {
      if (s.revokedAt || s.id === a.session.id || s.expiresAt < Date.now()) continue;
      await auth.revokeSession(s, 'signed-out-by-staff');
      n += 1;
    }
    await audited(a, 'security.signed-out-everyone-else', { detail: { reason, sessions: n } });
    return { ok: true, revoked: n };
  }));

  /* ============================================================= notes */

  async function notesAbout(about) {
    return (await store.list('staff_notes', { refId: about, limit: 200 }))
      .map((n) => ({ id: n.id, text: n.text, by: n.byName, byEmail: n.byEmail, at: n.createdAt }))
      .sort((x, y) => String(y.at).localeCompare(String(x.at)));
  }
  async function addNote(req, about, check) {
    const a = await staff.requireStaff(req, 'notes.write');
    const text = reasonFrom(req.body, 3);
    await check();
    await store.insert('staff_notes', { id: S.newId('note'), about, text, byName: a.user.name, byEmail: a.user.email });
    // The audit says a note was added, not what it says: notes can be sensitive.
    await audited(a, 'note.added', { target: about, detail: { length: text.length } });
    return { ok: true };
  }
  r.post('/companies/:id/notes', wrap(async (req) => {
    const id = idParam(req.params.id, 'company id');
    return addNote(req, `org:${id}`, async () => { if (!(await store.get('orgs', id))) throw httpError(404, 'No such company.'); });
  }));
  r.post('/users/:id/notes', wrap(async (req) => {
    const id = idParam(req.params.id, 'user id');
    return addNote(req, `user:${id}`, async () => { if (!(await store.get('users', id))) throw httpError(404, 'No such user.'); });
  }));

  /* ============================================================ emails */

  const mailStatus = (m) => (m.error ? 'failed' : m.deliveredVia === 'smtp' ? 'sent' : 'not-sent');
  r.get('/emails', wrap(async (req, res) => {
    const a = await staff.requireStaff(req, 'emails.read');
    const p = listParams(req.query);
    const status = enumParam(req.query.status, ['sent', 'failed', 'not-sent'], 'status');
    const all = await store.list('outbox', { limit: SCAN_LIMIT });
    // Never the body: in development it holds live links, and a link is a credential.
    const rows = all.map((m) => ({ id: m.id, to: m.to, kind: m.kind, subject: m.subject, at: m.at, status: mailStatus(m), error: m.error || null, orgId: m.orgId || null }))
      .filter((m) => !status || m.status === status)
      .filter((m) => !p.search || [m.to, m.subject, m.kind].some((x) => String(x || '').toLowerCase().includes(p.search)))
      .sort((x, y) => String(y.at).localeCompare(String(x.at)));
    if (p.csv) return sendCsv(req, res, a, 'emails', [['at', 'Sent at'], ['to', 'To'], ['kind', 'Kind'], ['subject', 'Subject'], ['status', 'Status'], ['error', 'Error']], rows);
    const day = Date.now() - 24 * 3600 * 1000;
    const recent = rows.filter((m) => Date.parse(m.at) > day);
    return {
      ...paged(rows, p), truncated: all.length >= SCAN_LIMIT, configured: mailer.configured(),
      last24h: { sent: recent.filter((m) => m.status === 'sent').length, failed: recent.filter((m) => m.status === 'failed').length, notSent: recent.filter((m) => m.status === 'not-sent').length },
    };
  }));

  /* A test email to the person asking, to prove the email service works. */
  r.post('/system/test-email', wrap(async (req) => {
    const a = await staff.requireStaff(req, 'emails.test');
    const rec = await mailer.send({ to: a.user.email, kind: 'test', subject: 'Limen test email',
      text: `Hello ${a.user.name},\n\nThis is a test email from the Limen admin portal, sent ${new Date().toISOString()}.\nIf you can read this, email from Limen is working.\n\nLimen` });
    await audited(a, 'system.test-email', { detail: { status: mailStatus(rec) } });
    return { ok: !rec.error && rec.deliveredVia === 'smtp', status: mailStatus(rec), error: rec.error || null, to: a.user.email };
  }));

  /* ====================================================== announcement */

  r.get('/announcement', wrap(async (req) => {
    await staff.requireStaff(req, 'dashboard.read');
    const s = await store.getByKey('settings', 'announcement');
    return s && s.text ? { text: s.text, tone: s.tone || 'info', by: s.byName, at: s.at } : { text: null };
  }));
  async function setAnnouncement(a, text, tone) {
    const prior = await store.getByKey('settings', 'announcement');
    const rec = { name: 'announcement', text, tone, byName: a.user.name, at: new Date().toISOString() };
    if (prior) await store.put('settings', { ...prior, ...rec }, prior._version);
    else await store.insert('settings', { id: S.newId('set'), ...rec });
  }
  r.post('/announcement', wrap(async (req) => {
    const a = await staff.requireStaff(req, 'announce');
    const text = reasonFrom(req.body, 5);
    const tone = req.body && req.body.tone === 'warn' ? 'warn' : 'info';
    await setAnnouncement(a, text, tone);
    await audited(a, 'announcement.published', { detail: { text, tone } });
    return { ok: true };
  }));
  r.post('/announcement/clear', wrap(async (req) => {
    const a = await staff.requireStaff(req, 'announce');
    await setAnnouncement(a, null, 'info');
    await audited(a, 'announcement.cleared', {});
    return { ok: true };
  }));

  /* ============================================================ search */

  r.get('/search', wrap(async (req) => {
    const a = await staff.requireStaff(req, 'dashboard.read');
    const q = String(req.query.q || '').trim().toLowerCase().slice(0, 100);
    if (q.length < 2) return { companies: [], users: [], purchases: [] };
    const has = (...xs) => xs.some((x) => String(x || '').toLowerCase().includes(q));
    const dir = await directory();
    const out = { companies: [], users: [], purchases: [] };
    if (staff.can(a.staff.role, 'companies.read')) {
      out.companies = dir.orgs.filter((o) => has(o.name, o.legalName, o.registeredId, o.city, o.id)).slice(0, 6)
        .map((o) => ({ id: o.id, name: o.name, kind: o.kind, city: o.city || null, real: isRealOrg(o) }));
    }
    if (staff.can(a.staff.role, 'users.read')) {
      out.users = dir.users.filter((u) => has(u.name, u.email, u.id)).slice(0, 6)
        .map((u) => ({ id: u.id, name: u.name, email: u.email, real: isRealUser(u), removed: !!u.removedAt }));
    }
    if (staff.can(a.staff.role, 'purchases.read')) {
      out.purchases = (await purchases()).list.filter((p) => p.started && has(p.id, p.reference, p.material, p.buyerName, p.supplierName)).slice(0, 6)
        .map((p) => ({ id: p.id, material: p.material || null, company: p.buyerName || null, stage: p.stage || null, real: p.real }));
    }
    return out;
  }));

  /* Anything else under /api/admin is not here, for anybody. */
  r.use((req, res) => res.status(404).json({ error: 'Not found.' }));

  return { router: r, invalidate };
}

/* The admin router's own route table, for the test that asserts what it can do. */
function routeTable(router) {
  return router.stack.filter((l) => l.route).flatMap((l) => Object.keys(l.route.methods).map((m) => `${m.toUpperCase()} ${l.route.path}`));
}

module.exports = { makeAdmin, routeTable, scrub, toCsv, summarise };
