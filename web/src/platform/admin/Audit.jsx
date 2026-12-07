/*
 * The platform audit chain (orgId 'platform': every staff act, plus the
 * account events that belong to no company), and the security page: active
 * sessions, people without two-step sign-in, sign-in lockouts as the door lock
 * holds them, and the staff list, which a super admin manages here.
 */
import React, { useState } from 'react';
import { api, useLoad } from '../core';
import { Card, PageHeader, Callout, Button, Field, Input, Select, Kpi, Pill, ErrorBox, A, useToast } from '../ui';
import { AdminList, Loaded, ActionButton, ist, count, useTitle, staffCan, useStaff } from './common';
import { Simple } from './Companies';

export function Audit() {
  useTitle('Platform audit');
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  async function check() { setBusy(true); try { setRes(await api.get('/api/admin/audit/verify')); } catch (e) { setRes({ ok: false, why: e.message }); } finally { setBusy(false); } }
  return (
    <>
      <PageHeader icon="log" eyebrow="Admin" title="Platform audit" actions={<Button busy={busy} onClick={check}>Verify chain</Button>}>
        Every action staff take, hash-chained like each company's own log. Entries cannot be edited or removed from here or anywhere else without breaking the chain.
      </PageHeader>
      {res && (res.ok ? <Callout title="Chain intact">{count(res.entries)} entries, every hash checks out.</Callout> : <Callout tone="bad" title="Chain broken">{res.brokenAt ? `At entry ${res.brokenAt}: ` : ''}{res.why}</Callout>)}
      <div style={{ height: 12 }} />
      <AdminList title="Entries" endpoint="/api/admin/audit" scoped={false}
        columns={[
          { id: 'seq', label: '#', right: true, cell: (e) => e.seq },
          { id: 'at', label: 'When', cell: (e) => ist(e.at) },
          { id: 'who', label: 'Who', cell: (e) => e.actor || '—' },
          { id: 'what', label: 'What', cell: (e) => <span className="mono small">{e.action}</span> },
          { id: 'target', label: 'Target', cell: (e) => <span className="mono small">{e.target || ''}</span> },
          { id: 'detail', label: 'Detail', cell: (e) => <span className="small adm-detail">{e.detail ? JSON.stringify(e.detail) : ''}</span> },
        ]}
      />
    </>
  );
}

function AddStaff({ roles, onDone }) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const toast = useToast();
  async function add() {
    setBusy(true); setErr(null);
    try { await api.post('/api/admin/staff', { email, role }); toast(`${email} is now ${role.replace('_', ' ')}`); setEmail(''); setRole(''); onDone(); } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }
  return (
    <div className="adm-addstaff">
      <Field label="Staff email"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" /></Field>
      <Field label="Staff role" hint={(roles.find((r) => r.id === role) || {}).blurb || 'What the person may do in the portal.'}>
        <Select value={role} onChange={(e) => setRole(e.target.value)} placeholder="Choose a role" options={roles.map((r) => ({ value: r.id, label: r.label }))} />
      </Field>
      <Button variant="primary" busy={busy} disabled={!email || !role} onClick={add}>Add or change</Button>
      <ErrorBox error={err} />
      <p className="muted small" style={{ gridColumn: '1 / -1', margin: 0 }}>The person signs in with their own account and needs two-step sign-in on. People in LIMEN_ADMIN_EMAILS are always super admins and are changed in the environment, not here. Nobody can change their own role.</p>
    </div>
  );
}

export function Security() {
  useTitle('Security and staff');
  const me = useStaff();
  const l = useLoad('/api/admin/security');
  return (
    <>
      <PageHeader icon="lock" eyebrow="Admin" title="Security and staff"
        actions={staffCan(me, 'security.manage') && (
          <ActionButton label="Sign out everyone except me" variant="danger" min={10} endpoint="/api/admin/security/signout-others" onDone={l.reload}
            explain="Ends every session on the platform, on every device, except the one you are using now: every buyer, supplier and staff member, including your own other devices. Everyone can sign in again. Use it after a suspected leak, or to clear test sessions." />
        )} />
      <Loaded l={l}>{(d) => (
        <>
          <div className="pf-kpis">
            <Kpi label="Active sessions" value={count(d.sessions.active)} hint={`${count(d.sessions.stored)} stored`} />
            <Kpi label="Without two-step sign-in" value={count(d.usersWithoutTwoStepCount)} hint="Real accounts" tone={d.usersWithoutTwoStepCount ? 'warn' : ''} />
            <Kpi label="Sign-in lockouts" value={d.failedSignIns ? count(d.failedSignIns.filter((x) => x.lockedUntil).length) : '—'} hint="This instance, since restart" />
          </div>
          {d.staff && (
            <Card title="Platform staff">
              <AddStaff roles={d.roles} onDone={l.reload} />
              <div style={{ marginTop: 12 }}>
                <Simple rows={d.staff} cols={[
                  ['Email', (s) => s.email], ['Role', (s) => s.role.replace('_', ' ')],
                  ['Source', (s) => (s.source === 'env' ? 'LIMEN_ADMIN_EMAILS' : `added by ${s.addedBy}`)],
                  ['State', (s) => (s.disabledAt ? <Pill tone="bad">removed</Pill> : 'Active')],
                  ['', (s) => (s.source === 'staff' && !s.disabledAt ? <ActionButton label="Remove" variant="danger" endpoint={`/api/admin/staff/${encodeURIComponent(s.id)}/remove`} onDone={l.reload} explain={`${s.email} loses the admin portal on their next request.`} /> : null)],
                ]} />
              </div>
            </Card>
          )}
          <div className="pf-grid pf-g2" style={{ marginTop: 16 }}>
            <Card title="Failed sign-ins and lockouts" sub={d.failedSignInsNote}>
              {!d.failedSignIns ? <p className="muted">The door lock does not expose its state on this version.</p>
                : !d.failedSignIns.length ? <p className="muted">No failures recorded since this instance started.</p>
                  : <Simple rows={d.failedSignIns} cols={[['Key', (x) => <span className="mono small">{x.key}</span>], ['Failures', (x) => x.failures], ['Locked until', (x) => (x.lockedUntil ? ist(x.lockedUntil) : 'not locked')]]} />}
            </Card>
            <Card title="Accounts without two-step sign-in" sub="First 200">
              {d.usersWithoutTwoStep.length ? <ul className="adm-plain">{d.usersWithoutTwoStep.map((u) => <li key={u.id}><A to={`/admin/users/${encodeURIComponent(u.id)}`}>{u.name}</A> <span className="muted small">{u.email}</span></li>)}</ul> : <p className="muted">Everyone has it on.</p>}
            </Card>
          </div>
        </>
      )}</Loaded>
    </>
  );
}
