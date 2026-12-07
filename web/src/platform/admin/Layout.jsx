/*
 * The admin portal's frame and router. Loaded lazily from main.jsx, so nobody
 * who is not on an /admin path ever downloads it.
 *
 * Who is staff is asked once, from /api/admin/me. A 404 there means "not
 * staff", and the portal answers with the same page-not-found as any unknown
 * address: it never says an admin area exists. A 403 means staff without
 * two-step sign-in, and they are told how to fix it.
 *
 * The frame says ADMIN in the sidebar and the top bar, in a colour no company
 * screen uses, so a staff member who is also a company member never confuses
 * the two.
 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import '../platform.css';
import './admin.css';
import { api, linkProps, match, initials, getTheme, setTheme, usePath } from '../core';
import { Icon, Mark, Spinner, ToastHost, Callout } from '../ui';
import { StaffContext } from './common';
import { NotFound } from '../../Legal';
import { Dashboard } from './Dashboard';
import { Verification } from './Verification';
import { Companies, CompanyDetail } from './Companies';
import { Users, UserDetail } from './Users';
import { Purchases, PurchaseDetail } from './Purchases';
import { Suppliers } from './Suppliers';
import { Payments } from './Payments';
import { Analytics } from './Analytics';
import { Audit, Security } from './Audit';
import { System } from './System';
import { Emails } from './Emails';

const NAV = [
  { id: 'dashboard', to: '/admin', label: 'Dashboard', icon: 'home', exact: true },
  { id: 'verification', to: '/admin/verification', label: 'Verification', icon: 'shield', badge: 'verification' },
  { id: 'companies', to: '/admin/companies', label: 'Companies', icon: 'building' },
  { id: 'users', to: '/admin/users', label: 'Users', icon: 'users' },
  { id: 'purchases', to: '/admin/purchases', label: 'Purchases', icon: 'desk' },
  { id: 'suppliers', to: '/admin/suppliers', label: 'Suppliers', icon: 'truck' },
  { id: 'payments', to: '/admin/payments', label: 'Payments', icon: 'wallet', badge: 'payments' },
  { id: 'analytics', to: '/admin/analytics', label: 'Analytics', icon: 'chart' },
  { id: 'emails', to: '/admin/emails', label: 'Emails', icon: 'bell' },
  { id: 'audit', to: '/admin/audit', label: 'Platform audit', icon: 'log' },
  { id: 'security', to: '/admin/security', label: 'Security & staff', icon: 'lock' },
  { id: 'system', to: '/admin/system', label: 'System', icon: 'gear' },
];

const ROUTES = [
  ['/admin', Dashboard, 'dashboard'],
  ['/admin/verification', Verification, 'verification'],
  ['/admin/companies', Companies, 'companies'],
  ['/admin/companies/:id', CompanyDetail, 'companies'],
  ['/admin/users', Users, 'users'],
  ['/admin/users/:id', UserDetail, 'users'],
  ['/admin/purchases', Purchases, 'purchases'],
  ['/admin/purchases/:id', PurchaseDetail, 'purchases'],
  ['/admin/suppliers', Suppliers, 'suppliers'],
  ['/admin/payments', Payments, 'payments'],
  ['/admin/analytics', Analytics, 'analytics'],
  ['/admin/emails', Emails, 'emails'],
  ['/admin/audit', Audit, 'audit'],
  ['/admin/security', Security, 'security'],
  ['/admin/system', System, 'system'],
];

/* One box to find a company, a person or a purchase by name, email, GSTIN or id. */
function AdminSearch() {
  const [q, setQ] = useState('');
  const [res, setRes] = useState(null);
  const [open, setOpen] = useState(false);
  const { path } = usePath();
  useEffect(() => { setOpen(false); setQ(''); setRes(null); }, [path]);
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setRes(null); return undefined; }
    let alive = true;
    const t = setTimeout(() => { api.get(`/api/admin/search?q=${encodeURIComponent(term)}`).then((r) => alive && setRes(r)).catch(() => alive && setRes(null)); }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [q]);
  const groups = res ? [
    ['Companies', res.companies.map((c) => ({ to: `/admin/companies/${encodeURIComponent(c.id)}`, main: c.name, sub: `${c.kind}${c.city ? ` · ${c.city}` : ''}${c.real ? '' : ' · demo'}` }))],
    ['People', res.users.map((u) => ({ to: `/admin/users/${encodeURIComponent(u.id)}`, main: u.name, sub: `${u.email}${u.removed ? ' · removed' : ''}` }))],
    ['Purchases', res.purchases.map((p) => ({ to: `/admin/purchases/${encodeURIComponent(p.id)}`, main: p.material || p.id, sub: `${p.company || ''}${p.stage ? ` · ${p.stage.replace(/_/g, ' ').toLowerCase()}` : ''}` }))],
  ].filter(([, rows]) => rows.length) : [];
  return (
    <div className="adm-search" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
      <Icon name="search" size={16} />
      <input type="search" placeholder="Search companies, people, purchases" aria-label="Search the admin portal" value={q} maxLength={100}
        onFocus={() => setOpen(true)} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onKeyDown={(e) => { if (e.key === 'Escape') { setOpen(false); e.currentTarget.blur(); } }} />
      {open && q.trim().length >= 2 && res && (
        <div className="adm-search-pop" role="listbox">
          {!groups.length ? <div className="muted small" style={{ padding: 10 }}>Nothing found.</div> : groups.map(([label, rows]) => (
            <div key={label}>
              <div className="adm-search-h">{label}</div>
              {rows.map((r) => <a key={r.to} className="adm-search-row" {...linkProps(r.to)}><b>{r.main}</b><small>{r.sub}</small></a>)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ThemeSwitch() {
  const [theme, set] = useState(getTheme);
  const next = theme === 'dark' ? 'light' : 'dark';
  return (
    <button type="button" className="pf-btn sm" aria-label={`Switch to the ${next} theme`} onClick={() => { setTheme(next); set(next); }}>
      {next === 'dark' ? 'Dark theme' : 'Light theme'}
    </button>
  );
}

/* The first open of a session: the logo, then the portal opens out of the top-left corner. */
const introOnce = () => {
  try {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
    if (sessionStorage.getItem('limen.admin.intro')) return false;
    sessionStorage.setItem('limen.admin.intro', '1');
    return true;
  } catch (_) { return false; }
};

function Frame({ staff, path, children }) {
  const [sideOpen, setSideOpen] = useState(false);
  const [intro] = useState(introOnce);
  const navRef = useRef(null);
  const [ind, setInd] = useState(null);
  /* The glowing pill under the current page slides to it, rather than jumping. */
  useLayoutEffect(() => {
    const nav = navRef.current;
    const a = nav && nav.querySelector('a.on');
    setInd(a ? { y: a.offsetTop, h: a.offsetHeight } : null);
  }, [path, staff]);
  const [badges, setBadges] = useState({});
  useEffect(() => { setSideOpen(false); }, [path]);
  useEffect(() => {
    let alive = true;
    const load = () => api.get('/api/admin/badges').then((b) => alive && setBadges(b)).catch(() => {});
    load();
    const t = setInterval(load, 60000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  async function signOut() {
    try { await api.post('/api/auth/logout'); } catch (_) { /* signed out either way */ }
    window.location.assign('/admin/login');
  }
  const items = NAV.filter((n) => staff.sections.includes(n.id));
  const on = (n) => (n.exact ? path === n.to : path === n.to || path.startsWith(`${n.to}/`));
  return (
    <>
    {intro && <div className="adm-veil" aria-hidden="true"><Mark size={54} /></div>}
    <div className={`pf pf-shell adm ${intro ? 'adm-intro' : ''}`}>
      <div className="adm-orbs" aria-hidden="true"><i /><i /><i /></div>
      <aside className={`pf-side ${sideOpen ? 'open' : ''}`} aria-label="Admin navigation">
        <div className="pf-side-brand">
          <a href="/admin" className="pf-side-home" title="Admin home"><Mark /><b>Limen</b></a>
          <span className="pf-app adm-badge">Admin</span>
          <button type="button" className="pf-side-close" onClick={() => setSideOpen(false)} aria-label="Close navigation"><Icon name="x" size={18} /></button>
        </div>
        <div className="pf-orgcard adm-who">
          <span className="pf-org-av adm-av">{initials(staff.name)}</span>
          <span className="pf-org-t"><b>{staff.name}</b><small>{staff.roleLabel}{staff.source === 'env' ? ' · from LIMEN_ADMIN_EMAILS' : ''}</small></span>
        </div>
        <nav className="pf-nav" ref={navRef}>
          {ind && <span className="adm-nav-ind" aria-hidden="true" style={{ transform: `translateY(${ind.y}px)`, height: ind.h }} />}
          <div className="pf-nav-grp">
            {items.map((n) => (
              <a key={n.id} className={on(n) ? 'on' : ''} aria-current={on(n) ? 'page' : undefined} {...linkProps(n.to)}>
                <Icon name={n.icon} /><span>{n.label}</span>{n.badge && badges[n.badge] ? <span className="pf-badge" aria-label={`${badges[n.badge]} need attention`}>{badges[n.badge]}</span> : null}
              </a>
            ))}
          </div>
        </nav>
        <div className="pf-side-foot">
          <div className="pf-side-note">
            <Icon name="shield" size={16} />
            <span>Staff can look and help. Nobody here can change a ceiling or a floor, approve a purchase, or move money.</span>
          </div>
          <a href="/" className="pf-side-back"><Icon name="back" size={16} /> Limen home</a>
        </div>
      </aside>
      {sideOpen && <div className="pf-scrim" style={{ zIndex: 45 }} onClick={() => setSideOpen(false)} />}
      <div className="pf-main">
        <header className="pf-top adm-top">
          <button className="pf-iconbtn pf-hamburger" onClick={() => setSideOpen(true)} aria-label="Open navigation"><Icon name="menu" /></button>
          <span className="adm-flag" aria-label="You are in the admin portal">ADMIN</span>
          <span className="adm-top-t">Limen platform administration</span>
          <AdminSearch />
          <div className="pf-top-right">
            <span className="adm-me"><b>{staff.name}</b><small>{staff.roleLabel}</small></span>
            <ThemeSwitch />
            <button type="button" className="pf-btn sm" onClick={signOut}><Icon name="out" size={16} /> Sign out</button>
          </div>
        </header>
        <main className="pf-content" id="main"><div key={path} className="adm-enter">{children}</div></main>
      </div>
    </div>
    </>
  );
}

export default function AdminApp() {
  const { path } = usePath();
  const [staff, setStaff] = useState(undefined);
  const [err, setErr] = useState(null);
  useEffect(() => {
    api.get('/api/admin/me').then(setStaff).catch((e) => { setErr(e); setStaff(null); });
    setTheme(getTheme());
  }, []);
  if (staff === undefined) return <div className="pf"><Spinner label="Opening the admin portal" /></div>;
  if (!staff) {
    if (err && err.status === 403) {
      return (
        <div className="pf adm-gate">
          <Callout tone="warn" title="Turn on two-step sign-in first">
            <p>The admin portal needs two-step sign-in on your account. It uses a six-digit code from an authenticator app on your phone (Google Authenticator or similar); no email or SMS is sent.</p>
            <p>On the next page, press "Set up two-step sign-in", scan the QR code, enter the code, save your recovery codes, and you are brought back here.</p>
            <p><a className="pf-btn primary" href="/account">Turn on two-step sign-in</a></p>
          </Callout>
        </div>
      );
    }
    return <NotFound />;
  }
  for (const [pattern, Page, section] of ROUTES) {
    const params = match(pattern, path);
    if (!params) continue;
    if (!staff.sections.includes(section)) {
      return <ToastHost><StaffContext.Provider value={staff}><Frame staff={staff} path={path}><Callout tone="warn" title="Not part of your role">Your staff role ({staff.roleLabel}) does not include this section.</Callout></Frame></StaffContext.Provider></ToastHost>;
    }
    return (
      <ToastHost>
        <StaffContext.Provider value={staff}>
          <Frame staff={staff} path={path}><Page {...params} /></Frame>
        </StaffContext.Provider>
      </ToastHost>
    );
  }
  return <NotFound />;
}
