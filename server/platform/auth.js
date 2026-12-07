'use strict';

/*
 * Accounts, sessions and sign-in.
 *
 * A session is an opaque random token in an HttpOnly cookie, stored server side
 * only as its SHA-256. A stolen database yields no usable session; a script on
 * the page cannot read the cookie; and signing out, resetting a password or an
 * admin removing someone ends the session for real rather than waiting for a
 * signed token to expire.
 *
 * The desk token the purchase workflow already uses is still issued, but now
 * from an account rather than from a four-digit code, and it carries the
 * session id. server/index.js refuses a desk token whose session has ended, so
 * signing out of the account signs out of the desk in the same moment.
 *
 * Cookie-authenticated mutations must carry `x-limen-csrf: 1`. A browser will
 * not attach a custom header to a cross-site request without a CORS preflight
 * this server does not grant, so a forged form post from another origin cannot
 * act as the signed-in user. SameSite=Lax covers the same ground a second way.
 */

const express = require('express');
const S = require('./secure');
const roles = require('./roles');
const doorlock = require('../doorlock');

const COOKIE = 'limen_sid';
const IDLE_MS = Number(process.env.LIMEN_SESSION_IDLE_MS || 7 * 24 * 3600 * 1000);
const ABSOLUTE_MS = Number(process.env.LIMEN_SESSION_MAX_MS || 30 * 24 * 3600 * 1000);
const TOUCH_EVERY_MS = 5 * 60 * 1000;
const isProd = () => process.env.NODE_ENV === 'production';

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/;
const cleanEmail = (e) => String(e || '').trim().toLowerCase();
const cleanText = (s, max = 120) => String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);

function httpError(status, message, extra) {
  const e = new Error(message);
  e.status = status;
  if (extra) Object.assign(e, extra);
  return e;
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch (_) { /* malformed */ }
  }
  return out;
}

function cookieHeader(value, maxAgeMs) {
  const parts = [`${COOKIE}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (maxAgeMs != null) parts.push(`Max-Age=${Math.floor(maxAgeMs / 1000)}`);
  if (isProd() || process.env.LIMEN_SECURE_COOKIES === 'true') parts.push('Secure');
  return parts.join('; ');
}

/* What a person is shown about themselves. Never the hash, never the secret. */
function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id, email: u.email, name: u.name,
    emailVerified: !!u.emailVerifiedAt,
    mfaEnabled: !!(u.mfa && u.mfa.enabledAt),
    createdAt: u.createdAt, lastLoginAt: u.lastLoginAt || null,
    // The shared public-demo account, so the client can say so and hide the
    // account settings it cannot use.
    demo: !!u.publicDemo,
  };
}

function publicOrg(o) {
  if (!o) return null;
  return {
    id: o.id, kind: o.kind, name: o.name, legalName: o.legalName || null,
    country: o.country || null, city: o.city || null, state: o.state || null,
    supplierId: o.supplierId || null, status: o.status || 'active',
    verification: o.verification ? { status: o.verification.status } : null,
    // Registration review (onboarding.js); absent for companies that predate it.
    kyb: o.kyb ? { status: o.kyb.status, reference: o.kyb.reference || null, dueBy: o.kyb.dueBy || null, submittedAt: o.kyb.submittedAt || null } : null,
    createdAt: o.createdAt,
  };
}

/*
 * Whether a company can be acted for right now. 'closed' is the existing end
 * state (upgrade.js retires duplicate suppliers with it). `suspension` is set
 * by platform staff (admin.js) and is reversible: the company and everything in
 * it stays exactly as it was, but nobody can act for it until it is lifted.
 */
const orgActive = (o) => !!o && o.status !== 'closed' && !o.suspension;

function makeAuth({ store, mailer, audit, identity, onOrgCreated, ensureSupplierDemo, isStaffEmail }) {
  /* ------------------------------------------------------ session store */

  async function createSession(req, res, user, orgId) {
    const token = S.newToken();
    const now = Date.now();
    const session = {
      id: S.newId('ses'),
      tokenHash: S.hashToken(token),
      userId: user.id,
      orgId: orgId || null,
      createdAt: new Date(now).toISOString(),
      lastSeenAt: now,
      expiresAt: now + ABSOLUTE_MS,
      // Not recorded for the shared demo account: every visitor signs into the
      // same user, and its session list would show each one the others.
      ip: user.publicDemo ? null : String(req.ip || '').slice(0, 64),
      ua: user.publicDemo ? null : String(req.get('user-agent') || '').slice(0, 200),
      revokedAt: null,
    };
    await store.insert('sessions', session);
    res.setHeader('Set-Cookie', cookieHeader(token, ABSOLUTE_MS));
    return session;
  }

  async function revokeSession(s, why = 'signed-out') {
    if (!s || s.revokedAt) return;
    s.revokedAt = Date.now();
    s.revokedWhy = why;
    await store.put('sessions', s);
  }

  async function revokeAllFor(userId, exceptId = null, why = 'revoked') {
    const all = await store.list('sessions', { refId: userId, limit: 1000 });
    for (const s of all) if (s.id !== exceptId && !s.revokedAt) await revokeSession(s, why);
  }

  async function membershipsOf(userId) {
    const ms = await store.list('memberships', { refId: userId, limit: 200 });
    const out = [];
    for (const m of ms) {
      if (m.status !== 'active') continue;
      const org = await store.get('orgs', m.orgId);
      if (orgActive(org)) out.push({ membership: m, org });
    }
    return out;
  }

  /*
   * Runs on every request. Attaches req.account = {user, session, org,
   * membership} or null. Never throws for a bad cookie: an expired session is
   * an anonymous request, not an error.
   */
  async function middleware(req, res, next) {
    req.account = null;
    try {
      const token = parseCookies(req.headers.cookie)[COOKIE];
      if (!token) return next();
      const session = await store.getByKey('sessions', S.hashToken(token));
      const now = Date.now();
      if (!session || session.revokedAt || session.expiresAt < now || now - session.lastSeenAt > IDLE_MS) {
        if (session && !session.revokedAt) await revokeSession(session, 'expired');
        res.setHeader('Set-Cookie', cookieHeader('', 0));
        return next();
      }
      const user = await store.get('users', session.userId);
      if (!user || user.disabledAt) return next();
      let org = null; let membership = null;
      if (session.orgId) {
        membership = await store.getByKey('memberships', `${session.orgId}:${user.id}`);
        if (membership && membership.status === 'active') org = await store.get('orgs', session.orgId);
        else membership = null;
        // A suspended or closed company stops working at once, mid-session,
        // not at the member's next sign-in.
        if (org && !orgActive(org)) { org = null; membership = null; }
      }
      if (now - session.lastSeenAt > TOUCH_EVERY_MS) {
        session.lastSeenAt = now;
        try { await store.put('sessions', session); } catch (_) { /* a concurrent touch is fine */ }
      }
      req.account = { user, session, org, membership };
    } catch (e) {
      console.warn('[auth] session lookup failed: %s', e.message);
    }
    return next();
  }

  /* Cookie-authenticated writes need the CSRF header. Bearer-only calls (API
     clients, the desk token) do not carry the cookie and are not affected. */
  function csrf(req, res, next) {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
    if (!parseCookies(req.headers.cookie)[COOKIE]) return next();
    if (req.get('x-limen-csrf') === '1') return next();
    return res.status(403).json({ error: 'Missing request header. Reload the page and try again.' });
  }

  const requireUser = (req) => {
    if (!req.account || !req.account.user) throw httpError(401, 'Sign in to continue.');
    return req.account;
  };
  /* Account settings on the shared demo account would be one visitor's
     settings imposed on every other: a password or two-step code would lock
     them out, a name would deface it, and the session list would show them
     each other. */
  const requireOwnAccount = (req) => {
    const a = requireUser(req);
    if (a.user.publicDemo) throw httpError(403, 'This is the shared demo account, so its settings are locked. Create an account to change your own.');
    return a;
  };
  const requireOrg = (req, kind) => {
    const a = requireUser(req);
    if (!a.org || !a.membership) throw httpError(403, 'Choose a company to continue.');
    if (kind && a.org.kind !== kind) throw httpError(403, kind === 'supplier' ? 'This area is for supplier accounts.' : 'This area is for buyer accounts.');
    return a;
  };
  const requireCan = (req, capability, kind) => {
    const a = requireOrg(req, kind);
    if (!roles.can(a.org.kind, a.membership, capability)) {
      throw httpError(403, `Your role (${roles.rolesFor(a.org.kind)[a.membership.role].label}) cannot do this. Ask ${roles.holderOf(a.org.kind, capability)}.`);
    }
    return a;
  };

  /* The desk token for a buyer member, bound to this session. */
  function deskTokenFor(account) {
    const { user, org, membership, session } = account;
    if (!org || org.kind !== 'buyer' || !membership || !membership.desk) return null;
    const t = identity.issue(membership.desk, org.id, { name: user.name, sid: session.id, uid: user.id });
    const role = identity.ROLES[membership.desk];
    // The same shape the desk-code sign-in returns, so the desk cannot tell
    // which door its person came through, and does not need to.
    return { ...t, title: role.title, workspace: org.id, can: role.can.filter((c) => c !== 'read'), account: true };
  }

  async function describe(account) {
    if (!account) return { signedIn: false };
    const list = await membershipsOf(account.user.id);
    const { org, membership } = account;
    // Companies this person belongs to that are suspended, so the app can say
    // why they are missing rather than showing an empty account.
    const suspended = [];
    for (const m of await store.list('memberships', { refId: account.user.id, limit: 200 })) {
      if (m.status !== 'active') continue;
      const o = await store.get('orgs', m.orgId);
      if (o && o.suspension && o.status !== 'closed') suspended.push({ id: o.id, name: o.name });
    }
    return {
      signedIn: true,
      user: publicUser(account.user),
      org: publicOrg(org),
      membership: membership ? {
        id: membership.id, role: membership.role, desk: membership.desk || null,
        roleLabel: roles.rolesFor(org.kind)[membership.role] ? roles.rolesFor(org.kind)[membership.role].label : membership.role,
        capabilities: (roles.CAN[org.kind][membership.role] || []).slice(),
      } : null,
      orgs: list.map(({ org: o, membership: m }) => ({ ...publicOrg(o), role: m.role, desk: m.desk || null })),
      desk: deskTokenFor(account),
      ...(suspended.length ? { suspendedOrgs: suspended } : {}),
      // Told only to the person themselves, so the app can send Limen staff to the admin portal.
      ...(isStaffEmail && !account.user.publicDemo && (await isStaffEmail(account.user.email)) ? { staff: true } : {}),
    };
  }

  /* ---------------------------------------------------------- throttling */

  function throttle(key) {
    const c = doorlock.check(key);
    if (!c.allowed) throw httpError(429, `Too many attempts. Try again in ${doorlock.describeWait(c.waitMs)}.`);
  }

  /* -------------------------------------------------------------- routes */

  const r = express.Router();
  const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => {
    const status = e.status || (e.conflict ? 409 : 400);
    if (status >= 500) console.error('[auth]', e);
    res.status(status).json({ error: String(e.message || 'Request failed').split('\n')[0].slice(0, 300), ...(e.extra || {}) });
  });

  r.get('/me', wrap(async (req, res) => {
    res.setHeader('cache-control', 'no-store');
    res.json(await describe(req.account));
  }));

  r.get('/roles', wrap(async (req, res) => {
    res.json({ buyer: roles.catalogue('buyer'), supplier: roles.catalogue('supplier') });
  }));

  /*
   * Sign up: a person and the company they work for, in one step, because a
   * person without a company can do nothing here and making them come back for
   * a second form is where sign-ups are lost.
   */
  r.post('/signup', wrap(async (req, res) => {
    // Companies register through the verified application (onboarding.js). This
    // one-step route skips verification, so it exists only for development.
    if (isProd() && process.env.LIMEN_QUICK_SIGNUP !== 'true') throw httpError(410, 'Register your company through the application form.');
    /* SECURITY FIX (docs/ISSUES_REPORT.md): a company made here has no
       verification record, which isVerified() reads as verified. Outside
       production it was open to anyone, so a deployment without
       NODE_ENV=production let any visitor skip company verification. Now it
       answers requests made on this machine only, unless explicitly enabled. */
    if (!isProd() && process.env.LIMEN_QUICK_SIGNUP !== 'true' && !isLocalRequest(req)) throw httpError(410, 'Register your company through the application form.');
    const b = req.body || {};
    const email = cleanEmail(b.email);
    const name = cleanText(b.name, 80);
    const companyName = cleanText(b.company && b.company.name, 120);
    const kind = b.company && b.company.kind === 'supplier' ? 'supplier' : 'buyer';
    if (!name) throw httpError(422, 'Enter your name.');
    if (!EMAIL.test(email)) throw httpError(422, 'Enter a valid work email.');
    if (!companyName) throw httpError(422, 'Enter your company name.');
    const problems = S.passwordProblems(b.password, { email });
    if (problems.length) throw httpError(422, problems[0], { extra: { problems } });
    if (process.env.LIMEN_SIGNUPS === 'closed') throw httpError(403, 'Sign-ups are closed on this deployment. Ask for an invitation.');
    throttle(`signup:${req.ip}`);
    // A hidden field people never see; a bot that fills every field fills this.
    if (b.website) throw httpError(422, 'We could not create this account. Please try again.');

    const desk = kind === 'buyer' ? (roles.validDesk(b.desk) ? b.desk : 'head') : null;
    const user = await store.insert('users', {
      id: S.newId('usr'), email, name, passwordHash: await S.hashPassword(b.password),
      emailVerifiedAt: null, mfa: null, lastLoginAt: new Date().toISOString(),
    });
    const org = await store.insert('orgs', {
      id: S.newId('org'), kind, name: companyName, legalName: companyName,
      country: cleanText(b.company.country, 60) || null, city: cleanText(b.company.city, 60) || null,
      status: 'active', createdBy: user.id,
    });
    const membership = await store.insert('memberships', {
      id: S.newId('mem'), orgId: org.id, userId: user.id, role: 'owner', desk, status: 'active', invitedBy: null,
    });
    const finalOrg = onOrgCreated ? (await onOrgCreated(org)) || org : org;
    const session = await createSession(req, res, user, org.id);
    await audit.record(org.id, { user, action: 'company.created', detail: { kind, name: companyName } });
    await sendVerification(user, org.id);
    doorlock.succeed(`signup:${req.ip}`);
    res.status(201).json(await describe({ user, session, org: finalOrg, membership }));
  }));

  async function sendVerification(user, orgId) {
    const token = S.newToken();
    await store.insert('tokens', {
      id: S.newId('tok'), tokenHash: S.hashToken(token), kind: 'verify', userId: user.id,
      expiresAt: Date.now() + 3 * 24 * 3600 * 1000, usedAt: null,
    });
    await mailer.send({
      to: user.email, orgId, kind: 'verify',
      subject: 'Confirm your email for Limen',
      text: `Hello ${user.name},\n\nConfirm your email address to finish setting up your account:\n${mailer.url(`/verify-email?token=${token}`)}\n\nThe link works for three days. If you did not sign up, ignore this message.`,
    });
  }

  /* The reset email. Also sent by support staff (admin.js) on a user's behalf:
     staff can send the link, never set or see a password. */
  async function sendReset(user) {
    const token = S.newToken();
    await store.insert('tokens', {
      id: S.newId('tok'), tokenHash: S.hashToken(token), kind: 'reset', userId: user.id,
      expiresAt: Date.now() + 60 * 60 * 1000, usedAt: null,
    });
    await mailer.send({
      to: user.email, kind: 'reset', subject: 'Reset your Limen password',
      text: `Hello ${user.name},\n\nSomebody asked to reset the password for this account. If it was you, use this link within an hour:\n${mailer.url(`/reset-password?token=${token}`)}\n\nIf it was not you, ignore this message. Your password has not changed.`,
    });
  }

  r.post('/login', wrap(async (req, res) => {
    const b = req.body || {};
    const email = cleanEmail(b.email);
    const key = `login:${email}`;
    throttle(key);
    throttle(`login-ip:${req.ip}`);
    const user = email ? await store.getByKey('users', email) : null;
    const ok = user && !user.disabledAt ? await S.verifyPassword(String(b.password || ''), user.passwordHash) : await S.burnTime(String(b.password || ''));
    if (!ok) {
      doorlock.fail(key);
      doorlock.fail(`login-ip:${req.ip}`);
      throw httpError(401, 'That email and password do not match an account.');
    }
    if (user.mfa && user.mfa.enabledAt) {
      const code = String(b.code || '').trim();
      if (!code) return res.json({ mfaRequired: true });
      const secret = S.open(user.mfa.secret);
      const step = /^\d{6}$/.test(code) ? S.totpVerify(secret, code, Date.now(), user.mfa.lastStep || -1) : null;
      let usedRecovery = false;
      if (step == null) {
        const h = S.sha256(code.toLowerCase());
        const i = (user.mfa.recovery || []).indexOf(h);
        if (i < 0) { doorlock.fail(key); throw httpError(401, 'That code is not valid. Use the current code from your authenticator app.'); }
        user.mfa.recovery.splice(i, 1);
        usedRecovery = true;
      } else {
        user.mfa.lastStep = step;
      }
      if (usedRecovery) await audit.record(null, { user, action: 'mfa.recovery-used' });
    }
    doorlock.succeed(key);
    user.lastLoginAt = new Date().toISOString();
    await store.put('users', user);
    const list = await membershipsOf(user.id);
    const preferred = list.find((x) => x.org.id === b.orgId) || list[0] || null;
    const session = await createSession(req, res, user, preferred ? preferred.org.id : null);
    if (preferred) await audit.record(preferred.org.id, { user, action: 'session.signed-in', detail: { ip: session.ip } });
    res.json(await describe({ user, session, org: preferred && preferred.org, membership: preferred && preferred.membership }));
  }));

  r.post('/logout', wrap(async (req, res) => {
    if (req.account) await revokeSession(req.account.session, 'signed-out');
    res.setHeader('Set-Cookie', cookieHeader('', 0));
    res.json({ ok: true });
  }));

  r.post('/switch-org', wrap(async (req, res) => {
    const a = requireUser(req);
    const orgId = String((req.body || {}).orgId || '');
    const m = await store.getByKey('memberships', `${orgId}:${a.user.id}`);
    if (!m || m.status !== 'active') throw httpError(404, 'You are not a member of that company.');
    const org = await store.get('orgs', orgId);
    if (!orgActive(org)) throw httpError(403, 'This company is suspended. Contact Limen support.');
    a.session.orgId = orgId;
    await store.put('sessions', a.session);
    res.json(await describe({ ...a, org, membership: m }));
  }));

  r.post('/verify-email', wrap(async (req, res) => {
    const t = await store.getByKey('tokens', S.hashToken(String((req.body || {}).token || '')));
    if (!t || t.kind !== 'verify' || t.usedAt || t.expiresAt < Date.now()) throw httpError(400, 'This link has expired or was already used. Sign in and request a new one.');
    const user = await store.get('users', t.userId);
    if (!user) throw httpError(400, 'This link is no longer valid.');
    t.usedAt = Date.now();
    await store.put('tokens', t);
    user.emailVerifiedAt = new Date().toISOString();
    await store.put('users', user);
    res.json({ ok: true, email: user.email });
  }));

  r.post('/resend-verification', wrap(async (req, res) => {
    const a = requireOwnAccount(req);
    if (a.user.emailVerifiedAt) return res.json({ ok: true, alreadyVerified: true });
    throttle(`verify:${a.user.id}`);
    doorlock.fail(`verify:${a.user.id}`);
    await sendVerification(a.user, a.org ? a.org.id : null);
    res.json({ ok: true });
  }));

  /* Always the same answer, so the form cannot be used to test which emails
     have accounts. */
  r.post('/forgot', wrap(async (req, res) => {
    const email = cleanEmail((req.body || {}).email);
    throttle(`forgot:${req.ip}`);
    doorlock.fail(`forgot:${req.ip}`);
    const user = EMAIL.test(email) ? await store.getByKey('users', email) : null;
    if (user && !user.disabledAt && !user.publicDemo) await sendReset(user);
    res.json({ ok: true, message: 'If that email has an account, a reset link is on its way.' });
  }));

  r.post('/reset', wrap(async (req, res) => {
    const b = req.body || {};
    const t = await store.getByKey('tokens', S.hashToken(String(b.token || '')));
    if (!t || t.kind !== 'reset' || t.usedAt || t.expiresAt < Date.now()) throw httpError(400, 'This reset link has expired or was already used. Request a new one.');
    const user = await store.get('users', t.userId);
    if (!user || user.publicDemo) throw httpError(400, 'This reset link is no longer valid.');
    const problems = S.passwordProblems(b.password, { email: user.email });
    if (problems.length) throw httpError(422, problems[0], { extra: { problems } });
    t.usedAt = Date.now();
    await store.put('tokens', t);
    user.passwordHash = await S.hashPassword(b.password);
    if (!user.emailVerifiedAt) user.emailVerifiedAt = new Date().toISOString(); // they read the mailbox
    await store.put('users', user);
    await revokeAllFor(user.id, null, 'password-reset');
    await audit.record(null, { user, action: 'password.reset' });
    res.json({ ok: true });
  }));

  /*
   * Limen staff set up their own sign-in here, without a company: staff are
   * never members of a company. Only an email already named as staff
   * (LIMEN_ADMIN_EMAILS or the staff list) gets a link, and the answer is the
   * same either way so this cannot be used to learn who is staff. The person
   * chooses their own password from the emailed link; nobody else ever does.
   */
  r.post('/staff/setup-link', wrap(async (req, res) => {
    const email = cleanEmail((req.body || {}).email);
    throttle(`staff-setup:${req.ip}`);
    doorlock.fail(`staff-setup:${req.ip}`);
    const reply = { ok: true, message: 'If that email is Limen staff without an account yet, a setup link is on its way.' };
    if (!EMAIL.test(email) || !isStaffEmail || !(await isStaffEmail(email))) return res.json(reply);
    if (await store.getByKey('users', email)) return res.json(reply);
    const token = S.newToken();
    await store.insert('tokens', {
      id: S.newId('tok'), tokenHash: S.hashToken(token), kind: 'staff-setup', userId: null, email,
      expiresAt: Date.now() + 60 * 60 * 1000, usedAt: null,
    });
    await mailer.send({
      to: email, kind: 'staff-setup', subject: 'Set up your Limen staff sign-in',
      text: `Hello,\n\nUse this link within an hour to choose your password for the Limen admin portal:\n${mailer.url(`/admin/setup?token=${token}`)}\n\nIf you did not ask for this, ignore this message.`,
    });
    res.json(reply);
  }));

  async function staffSetupToken(raw) {
    const t = await store.getByKey('tokens', S.hashToken(String(raw || '')));
    if (!t || t.kind !== 'staff-setup' || t.usedAt || t.expiresAt < Date.now()) throw httpError(400, 'This setup link has expired or was already used. Ask for a new one.');
    if (!isStaffEmail || !(await isStaffEmail(t.email))) throw httpError(400, 'This setup link is no longer valid.');
    if (await store.getByKey('users', t.email)) throw httpError(409, 'An account with this email already exists. Sign in instead.');
    return t;
  }

  r.post('/staff/setup-check', wrap(async (req, res) => {
    throttle(`staff-setup-check:${req.ip}`);
    const t = await staffSetupToken((req.body || {}).token);
    res.json({ email: t.email });
  }));

  r.post('/staff/setup', wrap(async (req, res) => {
    const b = req.body || {};
    throttle(`staff-setup-check:${req.ip}`);
    const t = await staffSetupToken(b.token);
    const name = cleanText(b.name, 80);
    if (!name) throw httpError(422, 'Enter your name.');
    const problems = S.passwordProblems(b.password, { email: t.email });
    if (problems.length) throw httpError(422, problems[0], { extra: { problems } });
    t.usedAt = Date.now();
    await store.put('tokens', t);
    const now = new Date().toISOString();
    const user = await store.insert('users', {
      id: S.newId('usr'), email: t.email, name, passwordHash: await S.hashPassword(b.password),
      emailVerifiedAt: now, mfa: null, lastLoginAt: now,
    });
    const session = await createSession(req, res, user, null);
    await audit.record('platform', { user, action: 'staff.account-created', detail: { email: user.email } });
    res.status(201).json(await describe({ user, session, org: null, membership: null }));
  }));

  r.post('/password', wrap(async (req, res) => {
    const a = requireOwnAccount(req);
    const b = req.body || {};
    throttle(`pw:${a.user.id}`);
    if (!(await S.verifyPassword(String(b.current || ''), a.user.passwordHash))) {
      doorlock.fail(`pw:${a.user.id}`);
      throw httpError(401, 'Your current password is not correct.');
    }
    const problems = S.passwordProblems(b.next, { email: a.user.email });
    if (problems.length) throw httpError(422, problems[0], { extra: { problems } });
    a.user.passwordHash = await S.hashPassword(b.next);
    await store.put('users', a.user);
    await revokeAllFor(a.user.id, a.session.id, 'password-changed');
    await audit.record(a.org ? a.org.id : null, { user: a.user, action: 'password.changed' });
    res.json({ ok: true, message: 'Password changed. Every other session has been signed out.' });
  }));

  r.patch('/profile', wrap(async (req, res) => {
    const a = requireOwnAccount(req);
    const name = cleanText((req.body || {}).name, 80);
    if (!name) throw httpError(422, 'Enter your name.');
    a.user.name = name;
    await store.put('users', a.user);
    res.json(await describe(a));
  }));

  r.get('/sessions', wrap(async (req, res) => {
    const a = requireOwnAccount(req);
    const all = await store.list('sessions', { refId: a.user.id, limit: 100 });
    res.json(all.filter((s) => !s.revokedAt && s.expiresAt > Date.now()).map((s) => ({
      id: s.id, current: s.id === a.session.id, createdAt: s.createdAt,
      lastSeenAt: new Date(s.lastSeenAt).toISOString(), ip: s.ip, ua: s.ua,
    })));
  }));

  r.delete('/sessions/:id', wrap(async (req, res) => {
    const a = requireOwnAccount(req);
    const s = await store.get('sessions', req.params.id);
    if (!s || s.userId !== a.user.id) throw httpError(404, 'No such session.');
    await revokeSession(s, 'revoked-by-user');
    res.json({ ok: true });
  }));

  /* ------------------------------------------------------------- 2FA */

  r.post('/mfa/setup', wrap(async (req, res) => {
    const a = requireOwnAccount(req);
    if (a.user.mfa && a.user.mfa.enabledAt) throw httpError(409, 'Two-step sign-in is already on.');
    const secret = S.totpSecret();
    a.user.mfa = { secret: S.seal(secret), enabledAt: null, recovery: [], lastStep: -1 };
    await store.put('users', a.user);
    res.json({ secret, otpauth: S.otpauthUrl(secret, a.user.email) });
  }));

  r.post('/mfa/enable', wrap(async (req, res) => {
    const a = requireOwnAccount(req);
    const m = a.user.mfa;
    if (!m || m.enabledAt) throw httpError(409, 'Start setup first.');
    const step = S.totpVerify(S.open(m.secret), (req.body || {}).code, Date.now(), -1);
    if (step == null) throw httpError(422, 'That code does not match. Check the time on your phone and try the current code.');
    const codes = S.recoveryCodes();
    m.enabledAt = new Date().toISOString();
    m.lastStep = step;
    m.recovery = codes.map((c) => S.sha256(c));
    await store.put('users', a.user);
    await revokeAllFor(a.user.id, a.session.id, 'mfa-enabled');
    await audit.record(a.org ? a.org.id : null, { user: a.user, action: 'mfa.enabled' });
    res.json({ ok: true, recoveryCodes: codes });
  }));

  r.post('/mfa/disable', wrap(async (req, res) => {
    const a = requireOwnAccount(req);
    const b = req.body || {};
    if (!(await S.verifyPassword(String(b.password || ''), a.user.passwordHash))) throw httpError(401, 'Your password is not correct.');
    a.user.mfa = null;
    await store.put('users', a.user);
    await audit.record(a.org ? a.org.id : null, { user: a.user, action: 'mfa.disabled' });
    res.json({ ok: true });
  }));

  /* --------------------------------------------------------- invitations */

  r.get('/invite/:token', wrap(async (req, res) => {
    const inv = await store.getByKey('invites', S.hashToken(req.params.token));
    if (!inv || inv.acceptedAt || inv.revokedAt || inv.expiresAt < Date.now()) throw httpError(404, 'This invitation has expired or was already used.');
    const org = await store.get('orgs', inv.orgId);
    const existing = await store.getByKey('users', inv.email);
    res.json({
      email: inv.email, role: inv.role, desk: inv.desk || null,
      org: publicOrg(org), hasAccount: !!existing,
      roleLabel: roles.rolesFor(org.kind)[inv.role] ? roles.rolesFor(org.kind)[inv.role].label : inv.role,
    });
  }));

  r.post('/invite/accept', wrap(async (req, res) => {
    const b = req.body || {};
    const inv = await store.getByKey('invites', S.hashToken(String(b.token || '')));
    if (!inv || inv.acceptedAt || inv.revokedAt || inv.expiresAt < Date.now()) throw httpError(404, 'This invitation has expired or was already used.');
    if (!orgActive(await store.get('orgs', inv.orgId))) throw httpError(403, 'This company is suspended, so it cannot add people right now.');
    let user = await store.getByKey('users', inv.email);
    if (user) {
      // An existing account joins by proving it is them: signed in as that
      // email, or the password for it.
      const signedInAsThem = req.account && req.account.user.id === user.id;
      if (!signedInAsThem && !(await S.verifyPassword(String(b.password || ''), user.passwordHash))) {
        throw httpError(401, `Sign in as ${inv.email} to accept, or enter that account's password.`);
      }
    } else {
      const name = cleanText(b.name, 80);
      if (!name) throw httpError(422, 'Enter your name.');
      const problems = S.passwordProblems(b.password, { email: inv.email });
      if (problems.length) throw httpError(422, problems[0], { extra: { problems } });
      user = await store.insert('users', {
        id: S.newId('usr'), email: inv.email, name, passwordHash: await S.hashPassword(b.password),
        // The invitation reached this mailbox, which is what verification proves.
        emailVerifiedAt: new Date().toISOString(), mfa: null, lastLoginAt: new Date().toISOString(),
      });
    }
    const membership = await store.insert('memberships', {
      id: S.newId('mem'), orgId: inv.orgId, userId: user.id, role: inv.role, desk: inv.desk || null,
      status: 'active', invitedBy: inv.invitedBy,
    });
    inv.acceptedAt = Date.now();
    await store.put('invites', inv);
    const org = await store.get('orgs', inv.orgId);
    const session = (req.account && req.account.user.id === user.id)
      ? Object.assign(req.account.session, { orgId: org.id })
      : await createSession(req, res, user, org.id);
    if (req.account && req.account.user.id === user.id) await store.put('sessions', session);
    await audit.record(org.id, { user, action: 'member.joined', detail: { role: inv.role, desk: inv.desk || null } });
    res.json(await describe({ user, session, org, membership }));
  }));

  /*
   * The public supplier demo: no account, no password, the supplier-side twin
   * of the buyer's demo desk. Switched off with the buyer one, by
   * LIMEN_PUBLIC_DEMO=false.
   */
  r.post('/demo/supplier', wrap(async (req, res) => {
    if (process.env.LIMEN_PUBLIC_DEMO === 'false' || !ensureSupplierDemo) {
      throw httpError(403, 'The public demo is switched off on this deployment. Sign in with your account.');
    }
    let demo;
    try {
      demo = await ensureSupplierDemo();
    } catch (e) {
      // Two first visits at once can race to create the demo company; the
      // loser finds it on the second look.
      demo = await ensureSupplierDemo();
    }
    if (!demo) throw httpError(503, 'The supplier demo is not available on this deployment.');
    const { user, org, membership } = demo;
    const session = await createSession(req, res, user, org.id);
    res.json(await describe({ user, session, org, membership }));
  }));

  /* Development only: read what would have been emailed. */
  r.get('/dev/outbox', wrap(async (req, res) => {
    /*
     * SECURITY FIX (see docs/ISSUES_REPORT.md). Outside production the outbox
     * keeps live links, reset links included, and this route had no sign-in.
     * A deployment that forgot NODE_ENV=production (the Render blueprint does
     * not set it) therefore let anybody request a reset for any email and read
     * the link back here. Now it also has to be a direct connection from this
     * machine: no proxy hop, so a hosted instance never serves it.
     */
    if (isProd() || !isLocalRequest(req)) throw httpError(404, 'Not found.');
    const to = cleanEmail(req.query.to);
    const rows = await store.list('outbox', to ? { refId: to, limit: 20 } : { limit: 20 });
    res.json(rows.map(({ _version, ...m }) => m));
  }));

  return {
    router: r, middleware, csrf, requireUser, requireOrg, requireCan, describe,
    revokeAllFor, revokeSession, createSession, publicOrg, publicUser, httpError, wrap,
    COOKIE, parseCookies, sendVerification, sendReset, orgActive,
  };
}

/* A request made on this machine, straight to the socket. Read from the socket
   rather than req.ip: with `trust proxy` on, req.ip comes from a header the
   client writes. A request through any proxy carries X-Forwarded-For. */
function isLocalRequest(req) {
  const addr = String((req.socket && req.socket.remoteAddress) || '');
  const loopback = addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
  return loopback && !req.headers['x-forwarded-for'] && !req.headers['forwarded'];
}

module.exports = { makeAuth, publicOrg, publicUser, httpError, parseCookies, cookieHeader, COOKIE, orgActive, isLocalRequest };
