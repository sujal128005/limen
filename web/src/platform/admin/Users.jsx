/*
 * People. The list, and one person: their companies, sessions (device and
 * address as stored, never any token), and what they did recently.
 *
 * Support can disable or enable an account, sign it out everywhere, and send
 * the two emails a person is owed (verify, reset). Nobody here can set a
 * password, see one, or sign in as somebody.
 */
import React from 'react';
import { useLoad } from '../core';
import { Card, PageHeader, Pill, DL, Callout, A } from '../ui';
import { AdminList, Loaded, ActionButton, Notes, RealTag, ist, useTitle } from './common';
import { Simple } from './Companies';

export function Users() {
  useTitle('Users');
  return (
    <>
      <PageHeader icon="users" eyebrow="Admin" title="Users">Everyone with an account, the companies they belong to, and whether two-step sign-in is on.</PageHeader>
      <AdminList title="Users" endpoint="/api/admin/users" rowTo={(r) => `/admin/users/${encodeURIComponent(r.id)}`}
        filters={[
          { key: 'state', label: 'Active and disabled', options: [{ value: 'active', label: 'Active' }, { value: 'disabled', label: 'Disabled' }, { value: 'removed', label: 'Removed' }] },
          { key: 'mfa', label: 'Two-step: any', options: [{ value: 'on', label: 'Two-step on' }, { value: 'off', label: 'Two-step off' }] },
        ]}
        columns={[
          { id: 'name', label: 'Name', cell: (r) => <><b>{r.name}</b> <RealTag real={r.real} />{r.staff && <> <Pill tone="warn">staff</Pill></>}</> },
          { id: 'email', label: 'Email', cell: (r) => <>{r.email}{!r.emailVerified && <span className="muted small"> (not verified)</span>}</> },
          { id: 'mfa', label: 'Two-step', cell: (r) => (r.mfa ? 'On' : <span className="muted">Off</span>) },
          { id: 'cos', label: 'Companies and roles', cell: (r) => r.companies.map((c) => `${c.name} (${c.role}${c.desk ? `, ${c.desk}` : ''})`).join('; ') || '—' },
          { id: 'last', label: 'Last sign-in', cell: (r) => ist(r.lastLoginAt) },
          { id: 'created', label: 'Created', cell: (r) => ist(r.createdAt, false) },
          { id: 'disabled', label: 'State', cell: (r) => (r.removedAt ? <Pill tone="bad">removed</Pill> : r.disabledAt ? <Pill tone="bad">disabled</Pill> : 'Active') },
        ]}
      />
    </>
  );
}

export function UserDetail({ id }) {
  const l = useLoad(`/api/admin/users/${encodeURIComponent(id)}`);
  useTitle('User');
  return (
    <Loaded l={l}>{(d) => {
      const u = d.user;
      const ep = (a) => `/api/admin/users/${encodeURIComponent(id)}/${a}`;
      return (
        <>
          <PageHeader icon="user" eyebrow="Person" title={u.name} crumbs={[{ label: 'Users', to: '/admin/users' }, { label: u.name }]}
            actions={((d.canManage && !u.demo) || d.canRemove) && (
              <>
                {d.canManage && !u.demo && (<>
                {!u.emailVerified && <ActionButton label="Resend verification" endpoint={ep('resend-verification')} explain={`Sends a new email-confirmation link to ${u.email}.`} />}
                <ActionButton label="Send password reset" endpoint={ep('send-reset')} explain={`Sends the same reset email as "Forgot password" to ${u.email}. The link goes only to them; you will not see it, and no password changes until they choose one.`} />
                <ActionButton label="Sign out everywhere" endpoint={ep('signout')} onDone={l.reload} explain="Ends every session this person has, on every device, now. They can sign in again." />
                {u.disabledAt
                  ? <ActionButton label="Enable account" endpoint={ep('enable')} onDone={l.reload} explain="The person can sign in again. Their old sessions stay ended." />
                  : <ActionButton label="Disable account" variant="danger" endpoint={ep('disable')} onDone={l.reload} explain="The person is signed out at once and cannot sign in until the account is enabled. Nothing they own is deleted." />}
                </>)}
                {d.canRemove && <ActionButton label="Remove account" variant="danger" min={10} endpoint={ep('remove')} onDone={l.reload} explain={`For good: ${u.email} is signed out everywhere, leaves every company, and can never sign in again. The record stays so the audit trail still makes sense. Use it for test accounts and people who should not be here.`} />}
              </>
            )}>
            {u.email} <RealTag real={u.real} />
          </PageHeader>
          {u.removedAt && <Callout tone="bad" title="Removed">By {u.removedBy} on {ist(u.removedAt)}. Reason: {u.removedReason}</Callout>}
          {u.disabledAt && !u.removedAt && <Callout tone="bad" title="Disabled">Since {ist(u.disabledAt)}.{u.disabledReason ? ` Reason: ${u.disabledReason}` : ''}</Callout>}
          {d.isSelf && <Callout tone="info" title="This is you">Staff cannot disable, sign out or reset their own account from here. Use your account settings.</Callout>}
          {u.demo && <Callout tone="info" title="Shared demo account">Every visitor to the supplier demo uses this account. It cannot be changed here.</Callout>}
          <div className="pf-grid pf-g2" style={{ margin: '16px 0' }}>
            <Card title="Account">
              <DL rows={[
                ['User id', <span className="mono small">{u.id}</span>],
                ['Email verified', u.emailVerified ? 'Yes' : 'No'],
                ['Two-step sign-in', u.mfa ? 'On' : 'Off'],
                ['Platform staff', u.staff ? u.staff.replace('_', ' ') : 'No'],
                ['Last sign-in', ist(u.lastLoginAt)],
                ['Created', ist(u.createdAt)],
              ]} />
            </Card>
            <Card title="Companies">
              {u.companies.length ? <ul className="adm-plain">{u.companies.map((c) => <li key={c.id}><A to={`/admin/companies/${encodeURIComponent(c.id)}`}>{c.name}</A> <span className="muted small">{c.kind} · {c.role}{c.desk ? ` · ${c.desk} desk` : ''}</span></li>)}</ul> : <p className="muted">No active membership.</p>}
            </Card>
          </div>
          <h3 className="adm-h3">Sessions</h3>
          <p className="muted small">Device and address as stored when the session began. Token data is never stored in readable form, and never shown.</p>
          <Simple rows={d.sessions} cols={[
            ['State', (s) => (s.active ? <Pill tone="good">active</Pill> : <span className="muted">{s.revokedWhy ? s.revokedWhy.replace(/-/g, ' ') : 'expired'}</span>)],
            ['Started', (s) => ist(s.createdAt)], ['Last seen', (s) => ist(s.lastSeenAt)], ['Address', (s) => <span className="mono small">{s.ip || '—'}</span>], ['Device', (s) => <span className="small">{s.ua || '—'}</span>],
          ]} />
          <div style={{ margin: '16px 0' }}><Notes notes={d.notes} canNote={d.canNote} endpoint={`/api/admin/users/${encodeURIComponent(id)}/notes`} onDone={l.reload} /></div>
          <h3 className="adm-h3">Recent activity</h3>
          <Simple rows={d.recent} cols={[['When', (e) => ist(e.at)], ['Where', (e) => <span className="mono small">{e.orgId}</span>], ['What', (e) => <span className="mono small">{e.action}</span>], ['Target', (e) => <span className="mono small">{e.target || ''}</span>]]} />
        </>
      );
    }}</Loaded>
  );
}
