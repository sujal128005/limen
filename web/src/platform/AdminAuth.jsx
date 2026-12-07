/*
 * The Limen admin portal's own sign-in and first-time setup. Kept apart from
 * the company sign-in on purpose: no sign-up link, no demos, no buyer or
 * supplier wording. A person who signs in here and is not on the Limen team
 * is signed straight out again.
 */
import React, { useState } from 'react';
import { api, linkProps } from './core';
import { Button, Field, Input, Mark, ErrorBox } from './ui';

function nextAdminPath() {
  const next = new URLSearchParams(window.location.search).get('next') || '';
  return /^\/admin(\/[A-Za-z0-9/_\-%.]*)?$/.test(next) && !/^\/admin\/(login|setup)/.test(next) ? next : '/admin';
}

function Frame({ title, lead, children }) {
  return (
    <div className="pf pf-auth adm-auth">
      <aside className="pf-auth-art">
        <span className="pf-auth-brand"><Mark size={30} /> <b>Limen</b> <span className="adm-auth-tag">ADMIN</span></span>
        <div className="pf-auth-art-body">
          <span className="pf-auth-kicker">Limen platform administration</span>
          <h2>For the Limen team only.</h2>
          <p>Company verification, accounts, purchases, payments and system health. Companies sign in on the main sign-in page.</p>
        </div>
      </aside>
      <main className="pf-auth-form">
        <div className="pf-auth-card">
          <span className="pf-auth-mbrand"><Mark size={26} /> <b>Limen admin</b></span>
          <h1>{title}</h1>
          {lead && <p className="lead">{lead}</p>}
          {children}
        </div>
      </main>
    </div>
  );
}

export function AdminLogin() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [mfa, setMfa] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function submit(e) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const me = await api.post('/api/auth/login', { email, password, ...(mfa ? { code } : {}) });
      if (me.mfaRequired) { setMfa(true); return; }
      if (!me.staff) {
        await api.post('/api/auth/logout', {}).catch(() => {});
        setMfa(false); setCode('');
        throw new Error('This account is not on the Limen admin team. Companies sign in at the main sign-in page.');
      }
      window.location.assign(nextAdminPath());
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Frame title={mfa ? 'Two-step sign-in' : 'Admin sign-in'} lead={mfa ? 'Enter the six-digit code from your authenticator app, or a recovery code.' : 'Sign in to the Limen admin portal.'}>
      <form onSubmit={submit}>
        <ErrorBox error={error} />
        {!mfa ? (
          <>
            <Field label="Email"><Input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required /></Field>
            <Field label="Password"><Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></Field>
          </>
        ) : (
          <Field label="Code"><Input inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} autoFocus required /></Field>
        )}
        <Button type="submit" variant="primary" size="lg" block busy={busy}>{mfa ? 'Verify' : 'Sign in'}</Button>
      </form>
      <div className="pf-auth-alt">
        <a {...linkProps('/forgot-password')}>Forgot your password?</a> · First time? <a {...linkProps('/admin/setup')}>Set up your admin account</a>
      </div>
    </Frame>
  );
}

export function AdminSetup() {
  const token = new URLSearchParams(window.location.search).get('token') || '';
  return token ? <SetupWithToken token={token} /> : <SetupAsk />;
}

/* Step one: the email. Only an address already named as Limen admin gets a link. */
function SetupAsk() {
  const [email, setEmail] = useState('');
  const [done, setDone] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  async function submit(e) {
    e.preventDefault(); setBusy(true); setError(null);
    try { setDone((await api.post('/api/auth/staff/setup-link', { email })).message); } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  return (
    <Frame title="Set up your admin account" lead="Enter your Limen team email. We will email you a link to choose your password.">
      {done ? <div className="pf-ok">{done}</div> : (
        <form onSubmit={submit}>
          <ErrorBox error={error} />
          <Field label="Email"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></Field>
          <Button type="submit" variant="primary" block busy={busy}>Email me a setup link</Button>
        </form>
      )}
      <div className="pf-auth-alt"><a {...linkProps('/admin/login')}>Back to admin sign-in</a></div>
    </Frame>
  );
}

/* Step two: from the emailed link, a name and a password the person chooses. */
function SetupWithToken({ token }) {
  const [state, setState] = useState({ loading: true });
  const [name, setName] = useState('');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  React.useEffect(() => {
    api.post('/api/auth/staff/setup-check', { token })
      .then((r) => setState({ email: r.email }))
      .catch((err) => setState({ failed: err.message }));
  }, [token]);
  async function submit(e) {
    e.preventDefault(); setBusy(true); setError(null);
    try {
      await api.post('/api/auth/staff/setup', { token, name, password: pw });
      window.location.assign('/admin');
    } catch (err) { setError(err.message); setBusy(false); }
  }
  if (state.loading) return <Frame title="Set up your admin account" lead="Checking your link..." />;
  if (state.failed) {
    return (
      <Frame title="This link does not work" lead={state.failed}>
        <div className="pf-auth-alt"><a {...linkProps('/admin/setup')}>Ask for a new link</a> · <a {...linkProps('/admin/login')}>Admin sign-in</a></div>
      </Frame>
    );
  }
  return (
    <Frame title="Set up your admin account" lead={`For ${state.email}. Choose a password only you know.`}>
      <form onSubmit={submit}>
        <ErrorBox error={error} />
        <Field label="Your name"><Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required /></Field>
        <Field label="Password" hint="At least 12 characters."><Input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} required minLength={12} /></Field>
        <Button type="submit" variant="primary" block busy={busy}>Create admin account</Button>
      </form>
    </Frame>
  );
}
