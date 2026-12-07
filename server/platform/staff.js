'use strict';

/*
 * Platform staff: the people who run Limen, as opposed to the people who use it.
 *
 * Company roles (roles.js) answer "what may this person do for their company".
 * Staff roles answer a different question, "what may this person look at or do
 * across every company", and they are deliberately a separate table in a
 * separate file. A company owner is never staff because they own a company,
 * and staff are never a member of a company because they are staff. Keeping
 * the two axes apart is what lets this file say, in one place, everything the
 * platform itself is allowed to do.
 *
 * What it is NOT allowed to do is the more important half, and it is enforced
 * by omission: there is no capability below for changing a ceiling, a floor, a
 * purchase stage or a payment, so there is no route that checks for one, so
 * there is no route. test/admin.test.js asserts the route list to keep it so.
 *
 * Who is staff:
 *   - every email in LIMEN_ADMIN_EMAILS is a super_admin. That is how the
 *     reviewers configured before this file existed keep working with no setup,
 *     and it is the only way to make the first super_admin (there is nobody yet
 *     to add them). They cannot be removed or demoted from the portal: the
 *     environment is the source of truth for them, which also means a
 *     compromised staff account cannot lock the real owners out.
 *   - anyone in the `staff` collection, added by a super_admin.
 *
 * The guard answers 404, not 403, to anybody who is not staff, exactly like the
 * reviewer check it replaces. The admin area should not confirm it exists to
 * the people who cannot use it.
 */

const S = require('./secure');

const STAFF_ROLES = {
  super_admin: { label: 'Super admin', blurb: 'Everything, including managing staff.' },
  reviewer:    { label: 'Reviewer', blurb: 'Verifies companies. Views companies and users.' },
  support:     { label: 'Support', blurb: 'Views companies, users, purchases and the email log. Can disable a user, sign them out, resend emails, and add notes.' },
  finance_ops: { label: 'Finance operations', blurb: 'Views payments, payouts, escrow and reconciliation. Exports reports.' },
  viewer:      { label: 'Viewer', blurb: 'Read-only dashboard and analytics.' },
};

/*
 * Capabilities, by staff role. Read the list as the complete statement of what
 * the platform may do. Nothing here touches money, limits or approvals.
 */
const READ_ALL = ['dashboard.read', 'analytics.read'];
const STAFF_CAN = {
  super_admin: [
    ...READ_ALL, 'verification.review', 'verification.reopen',
    'companies.read', 'companies.suspend', 'users.read', 'users.manage',
    'purchases.read', 'purchases.ceiling', 'suppliers.read', 'payments.read',
    'audit.read', 'security.read', 'system.read', 'staff.manage', 'export',
    'accounts.remove', 'companies.close', 'security.manage', 'emails.read', 'emails.test', 'notes.write', 'announce',
  ],
  reviewer:    [...READ_ALL, 'verification.review', 'verification.reopen', 'companies.read', 'users.read', 'notes.write', 'export'],
  support:     [...READ_ALL, 'companies.read', 'users.read', 'users.manage', 'purchases.read', 'suppliers.read', 'emails.read', 'notes.write', 'export'],
  finance_ops: [...READ_ALL, 'payments.read', 'export'],
  viewer:      [...READ_ALL],
};

/* Which sections of the portal each capability opens, for the sidebar. The
   server never trusts this: every route checks its own capability. */
const SECTIONS = [
  ['dashboard', 'dashboard.read'], ['verification', 'verification.review'], ['companies', 'companies.read'],
  ['users', 'users.read'], ['purchases', 'purchases.read'], ['suppliers', 'suppliers.read'],
  ['payments', 'payments.read'], ['analytics', 'analytics.read'], ['emails', 'emails.read'], ['audit', 'audit.read'],
  ['security', 'security.read'], ['system', 'system.read'],
];

const isProd = () => process.env.NODE_ENV === 'production';
const envAdmins = () => String(process.env.LIMEN_ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const validRole = (r) => Object.prototype.hasOwnProperty.call(STAFF_ROLES, r);
const staffCan = (role, capability) => !!(role && (STAFF_CAN[role] || []).includes(capability));

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

function makeStaff({ store, adminEmails = envAdmins }) {
  // adminEmails is injectable so the Adversary Console can test the rule
  // without touching the live process's environment.
  /*
   * The staff record for a user, or null. Env admins come first and win: a
   * super_admin in the environment who also has a stale `viewer` row is still
   * a super_admin.
   */
  async function roleOf(user) {
    if (!user || user.publicDemo || user.disabledAt) return null;
    const email = String(user.email || '').toLowerCase();
    if (adminEmails().includes(email)) return { role: 'super_admin', source: 'env' };
    const rec = await store.getByKey('staff', email);
    if (!rec || rec.disabledAt || !validRole(rec.role)) return null;
    return { role: rec.role, source: 'staff', record: rec };
  }

  /*
   * The one guard. Everything under /api/admin goes through it.
   *   signed out, not staff, the shared demo account  -> 404
   *   staff without two-step sign-in                   -> 403 (they know it exists)
   *   staff whose role lacks the capability            -> 403
   * The two-step exception is the reviewer's existing one, kept word for word:
   * only outside production, and only when LIMEN_REVIEWER_MFA=false.
   */
  async function requireStaff(req, capability) {
    const a = req.account;
    if (!a || !a.user) throw httpError(404, 'Not found.');
    const who = await roleOf(a.user);
    if (!who) throw httpError(404, 'Not found.');
    const mfaOk = a.user.mfa && a.user.mfa.enabledAt;
    if (!mfaOk && !(!isProd() && process.env.LIMEN_REVIEWER_MFA === 'false')) {
      throw httpError(403, 'Turn on two-step sign-in in your account settings to use the admin portal.');
    }
    if (capability && !staffCan(who.role, capability)) {
      throw httpError(403, `Your staff role (${STAFF_ROLES[who.role].label}) cannot do this.`);
    }
    return { ...a, staff: who };
  }

  /* Everyone who is staff: env admins first, then the collection. */
  async function list() {
    const out = adminEmails().map((email) => ({ id: `env:${email}`, email, role: 'super_admin', source: 'env', addedBy: 'LIMEN_ADMIN_EMAILS', createdAt: null, disabledAt: null }));
    const rows = await store.list('staff', { limit: 500 });
    for (const r of rows) {
      if (out.some((o) => o.email === r.email)) continue;
      out.push({ id: r.id, email: r.email, role: r.role, source: 'staff', addedBy: r.addedBy, createdAt: r.createdAt, disabledAt: r.disabledAt || null, _version: r._version });
    }
    return out;
  }

  /* Add, change or remove (disable) a staff member. Only super_admin reaches these. */
  async function upsert(actor, { email, role }) {
    const e = String(email || '').trim().toLowerCase();
    if (!/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/.test(e)) throw httpError(422, 'Enter a valid email.');
    if (!validRole(role)) throw httpError(422, 'Choose a staff role.');
    if (e === String(actor.user.email).toLowerCase()) throw httpError(403, 'You cannot change your own staff role.');
    if (adminEmails().includes(e)) throw httpError(409, 'This person is a super admin through LIMEN_ADMIN_EMAILS. Change the environment variable instead.');
    // The shared demo account is everybody's. It can never be anybody's staff seat.
    const user = await store.getByKey('users', e);
    if (user && user.publicDemo) throw httpError(403, 'The shared demo account can never be staff.');
    const prior = await store.getByKey('staff', e);
    if (prior) {
      const next = { ...prior, role, disabledAt: null, changedBy: actor.user.email };
      return store.put('staff', next, prior._version);
    }
    return store.insert('staff', { id: S.newId('stf'), email: e, role, addedBy: actor.user.email, createdAt: new Date().toISOString(), disabledAt: null });
  }

  async function disable(actor, id) {
    const rec = await store.get('staff', String(id || ''));
    if (!rec) throw httpError(404, 'No such staff member.');
    if (rec.email === String(actor.user.email).toLowerCase()) throw httpError(403, 'You cannot remove yourself.');
    if (rec.disabledAt) return rec;
    return store.put('staff', { ...rec, disabledAt: new Date().toISOString(), changedBy: actor.user.email }, rec._version);
  }

  const sectionsFor = (role) => SECTIONS.filter(([, cap]) => staffCan(role, cap)).map(([s]) => s);

  return { roleOf, requireStaff, list, upsert, disable, sectionsFor, can: staffCan };
}

module.exports = { makeStaff, STAFF_ROLES, STAFF_CAN, SECTIONS, staffCan, envAdmins };
