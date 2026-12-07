/*
 * Companies: the list, and one company's whole record. Members, invitations,
 * listings, purchases or orders, the payout account (last four digits only)
 * and the company's audit chain with a button that re-checks every hash.
 *
 * The actions are suspend / reactivate and re-open verification. Each asks for
 * a reason, says what will happen, and is recorded in the company's audit and
 * the platform's.
 */
import React, { useState } from 'react';
import { api, useLoad } from '../core';
import { Card, PageHeader, Pill, DL, Callout, Tabs, Empty, Button, A, useToast } from '../ui';
import { AdminList, Loaded, ActionButton, Notes, KybPill, RealTag, StagePill, ist, rupees, count, useTitle, staffCan, useStaff } from './common';

export function Companies() {
  useTitle('Companies');
  return (
    <>
      <PageHeader icon="building" eyebrow="Admin" title="Companies">Every buyer and supplier company. Open one to see its people, orders and audit log.</PageHeader>
      <AdminList title="Companies" endpoint="/api/admin/companies" rowTo={(r) => `/admin/companies/${encodeURIComponent(r.id)}`}
        filters={[
          { key: 'kind', label: 'Any kind', options: [{ value: 'buyer', label: 'Buyers' }, { value: 'supplier', label: 'Suppliers' }] },
          { key: 'verification', label: 'Any verification', options: ['pending', 'in_review', 'verified', 'rejected'].map((v) => ({ value: v, label: v.replace('_', ' ') })) },
          { key: 'status', label: 'Any status', options: ['active', 'suspended', 'closed'].map((v) => ({ value: v, label: v })) },
        ]}
        columns={[
          { id: 'name', label: 'Name', cell: (r) => <><b>{r.name}</b> <RealTag real={r.real} /></> },
          { id: 'kind', label: 'Kind', cell: (r) => r.kind },
          { id: 'place', label: 'City, state', cell: (r) => [r.city, r.state].filter(Boolean).join(', ') || '—' },
          { id: 'gstin', label: 'GSTIN', cell: (r) => <span className="mono small">{r.gstin || '—'}</span> },
          { id: 'kyb', label: 'Verification', cell: (r) => <KybPill status={r.verification} /> },
          { id: 'status', label: 'Status', cell: (r) => (r.status === 'active' ? 'Active' : <Pill tone="bad">{r.status}</Pill>) },
          { id: 'members', label: 'Members', right: true, cell: (r) => count(r.members) },
          { id: 'created', label: 'Created', cell: (r) => ist(r.createdAt, false) },
          { id: 'last', label: 'Last activity', cell: (r) => ist(r.lastActivity, false) },
        ]}
      />
    </>
  );
}

function AuditTab({ id, rows }) {
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  async function check() {
    setBusy(true);
    try { const r = await api.get(`/api/admin/companies/${encodeURIComponent(id)}/audit/verify`); setRes(r); toast(r.ok ? 'Audit chain verified' : 'The audit chain is broken', r.ok ? 'ok' : 'bad'); } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); }
  }
  return (
    <Card title="Audit log" sub="Latest 100 entries. Entries are hash-chained: none can be edited or removed without breaking the chain." actions={<Button size="sm" busy={busy} onClick={check}>Verify chain</Button>} flush>
      {res && <div style={{ padding: '12px 16px' }}>{res.ok ? <Callout tone="info" title="Chain intact">{count(res.entries)} entries, every hash checks out.</Callout> : <Callout tone="bad" title="Chain broken">At entry {res.brokenAt}: {res.why}.</Callout>}</div>}
      {!rows.length ? <Empty title="No entries" /> : (
        <div className="pf-table-wrap"><table className="pf-table">
          <thead><tr><th>#</th><th>When</th><th>Who</th><th>What</th><th>Detail</th></tr></thead>
          <tbody>{rows.map((e) => <tr key={e.seq}><td className="num">{e.seq}</td><td className="small">{ist(e.at)}</td><td>{e.actor || '—'}</td><td><span className="mono small">{e.action}</span></td><td className="small adm-detail">{e.detail ? JSON.stringify(e.detail) : ''}</td></tr>)}</tbody>
        </table></div>
      )}
    </Card>
  );
}

export function CompanyDetail({ id }) {
  const staff = useStaff();
  const l = useLoad(`/api/admin/companies/${encodeURIComponent(id)}`);
  const [tab, setTab] = useState('people');
  useTitle('Company');
  return (
    <Loaded l={l}>{(d) => {
      const c = d.company;
      const suspended = !!c.suspension;
      const closed = c.status === 'closed';
      const tabs = [
        { id: 'people', label: 'People', count: d.members.length },
        { id: 'invites', label: 'Invitations', count: d.invites.length },
        ...(c.kind === 'supplier' ? [{ id: 'listings', label: 'Listings', count: d.listings.length }, { id: 'orders', label: 'Orders', count: d.orders.length }] : [{ id: 'purchases', label: 'Purchases', count: d.purchases.length }]),
        { id: 'audit', label: 'Audit log' },
      ];
      return (
        <>
          <PageHeader icon="building" eyebrow={`${c.kind === 'supplier' ? 'Supplier' : 'Buyer'} company`} title={c.name}
            crumbs={[{ label: 'Companies', to: '/admin/companies' }, { label: c.name }]}
            actions={(
              <>
                {!closed && d.canReopen && d.kyb && d.kyb.status !== 'in_review' && (
                  <ActionButton label="Re-open verification" min={10} endpoint={`/api/admin/companies/${encodeURIComponent(id)}/reopen-verification`} onDone={l.reload}
                    explain="The company goes back to a reviewer. Until it is verified again, a buyer cannot run purchases and a supplier is not offered to buyers. Say what needs checking." />
                )}
                {!closed && d.canSuspend && !c.demo && (suspended
                  ? <ActionButton label="Reactivate" endpoint={`/api/admin/companies/${encodeURIComponent(id)}/reactivate`} onDone={l.reload} explain="Members can sign in and act for this company again." />
                  : <ActionButton label="Suspend" variant="danger" endpoint={`/api/admin/companies/${encodeURIComponent(id)}/suspend`} onDone={l.reload}
                    explain="Every member stops being able to act for this company at once, including anyone signed in now. Nothing is deleted, and money already in escrow stays where the contract holds it. A supplier is taken out of sourcing." />
                )}
                {d.canClose && (
                  <ActionButton label="Close company" variant="danger" min={10} endpoint={`/api/admin/companies/${encodeURIComponent(id)}/close`} onDone={l.reload}
                    explain="For good: for a test company, a duplicate, or one that has left. Members can no longer act for it, a supplier is taken out of sourcing, and it cannot be reopened from here. Nothing is deleted; its records and audit log stay. Refused while money is in escrow." />
                )}
              </>
            )}>
            {c.legalName && c.legalName !== c.name ? `${c.legalName} · ` : ''}{[c.city, c.state].filter(Boolean).join(', ')} <RealTag real={c.real} />
          </PageHeader>
          {closed && <Callout tone="bad" title="Closed">{d.closure ? `By ${d.closure.by} on ${ist(d.closure.at)}. Reason: ${d.closure.reason}` : 'This company is closed.'}</Callout>}
          {suspended && <Callout tone="bad" title="Suspended">By {c.suspension.by} on {ist(c.suspension.at)}. Reason: {c.suspension.reason}</Callout>}
          <div className="pf-grid pf-g2" style={{ margin: '16px 0' }}>
            <Card title="Profile">
              <DL rows={[
                ['Company id', <span className="mono small">{c.id}</span>],
                ['GSTIN', c.gstin ? <span className="mono">{c.gstin}</span> : null],
                ['PAN', c.pan ? <span className="mono">{c.pan}</span> : null],
                c.supplierId && ['Supplier id', <span className="mono">{c.supplierId}</span>],
                ['Created', ist(c.createdAt)],
                c.kind === 'supplier' && ['Floor on chain', d.floorPublished == null ? 'Unknown (chain not ready)' : d.floorPublished ? 'Published' : 'Not published'],
              ]} />
              {c.kind === 'supplier' && <p className="muted small" style={{ marginBottom: 0 }}>The floor price itself is the supplier's secret and is not shown here.</p>}
            </Card>
            <Card title="Verification">
              {d.kyb ? <DL rows={[
                ['Status', <KybPill status={d.kyb.status} />],
                ['Reference', <span className="mono small">{d.kyb.reference}</span>],
                ['Submitted', ist(d.kyb.submittedAt)],
                ['Deadline', ist(d.kyb.dueBy)],
                ['Decided', d.kyb.decidedAt ? `${ist(d.kyb.decidedAt)} by ${d.kyb.decidedBy}` : '—'],
                ['Note', d.kyb.note],
                ['Agent', d.kyb.agentSummary],
              ]} /> : <p className="muted">Registered before verification existed, so it counts as verified.</p>}
              {d.kyb && staffCan(staff, 'verification.review') && <A className="pf-btn sm" to={`/admin/verification?open=${encodeURIComponent(c.id)}`}>Open application</A>}
            </Card>
            {c.kind === 'supplier' && (
              <Card title="Payout account" sub="Masked. The full number is encrypted and is never shown to staff.">
                {d.payoutAccount ? <DL rows={[['Holder', d.payoutAccount.holder], ['Bank', d.payoutAccount.bankName], ['IFSC', <span className="mono">{d.payoutAccount.ifsc}</span>], ['Account', <span className="mono">•••• {d.payoutAccount.last4}</span>], ['Registered with the rail', d.payoutAccount.registeredWithRail ? 'Yes' : 'No'], ['Changed', ist(d.payoutAccount.changedAt)]]} /> : <p className="muted">None added.</p>}
              </Card>
            )}
          </div>
          <Tabs tabs={tabs} value={tab} onChange={setTab} />
          <div style={{ marginTop: 12 }}>
            {tab === 'people' && <Simple rows={d.members} cols={[['Name', (m) => (staffCan(staff, 'users.read') ? <A to={`/admin/users/${encodeURIComponent(m.userId)}`}>{m.name}</A> : m.name)], ['Email', (m) => m.email], ['Role', (m) => m.role], ['Desk', (m) => m.desk || '—'], ['Status', (m) => (m.disabled ? <Pill tone="bad">disabled</Pill> : m.status)], ['Joined', (m) => ist(m.joinedAt, false)]]} />}
            {tab === 'invites' && <Simple rows={d.invites} cols={[['Email', (i) => i.email], ['Role', (i) => i.role], ['Desk', (i) => i.desk || '—'], ['State', (i) => i.state], ['Expires', (i) => ist(i.expiresAt)]]} />}
            {tab === 'listings' && <Simple rows={d.listings} cols={[['SKU', (x) => <span className="mono small">{x.sku}</span>], ['Material', (x) => x.material], ['Grade', (x) => x.grade || '—'], ['List price', (x) => rupees(x.listUnitPrice)], ['Live', (x) => (x.active ? 'Yes' : 'No')], ['Mandate confirmed', (x) => (x.mandateConfirmed ? 'Yes' : 'No')]]} />}
            {tab === 'orders' && <Simple rows={d.orders} cols={[['Purchase', (o) => (staffCan(staff, 'purchases.read') ? <A to={`/admin/purchases/${encodeURIComponent(o.workspaceId)}`} className="mono small">{o.workspaceId}</A> : <span className="mono small">{o.workspaceId}</span>)], ['Material', (o) => o.material], ['Quantity', (o) => count(o.quantity)], ['Result', (o) => o.status.replace(/_/g, ' ')], ['Order stage', (o) => (o.stage ? o.stage.replace(/_/g, ' ') : '—')], ['Total', (o) => rupees(o.total)], ['Demo', (o) => (o.demo ? 'Yes' : 'No')]]} />}
            {tab === 'purchases' && <Simple rows={d.purchases} cols={[['Purchase', (p) => (staffCan(staff, 'purchases.read') ? <A to={`/admin/purchases/${encodeURIComponent(p.id)}`} className="mono small">{p.reference || p.id}</A> : p.reference || p.id)], ['Material', (p) => p.material || '—'], ['Stage', (p) => <StagePill stage={p.stage} />], ['Amount', (p) => rupees(p.amount)], ['Supplier', (p) => p.supplierName || '—'], ['Updated', (p) => ist(p.updatedAt)]]} />}
            {tab === 'audit' && <AuditTab id={id} rows={d.audit} />}
          </div>
          <div style={{ marginTop: 16 }}><Notes notes={d.notes} canNote={d.canNote} endpoint={`/api/admin/companies/${encodeURIComponent(id)}/notes`} onDone={l.reload} /></div>
        </>
      );
    }}</Loaded>
  );
}

function Simple({ rows, cols }) {
  if (!rows.length) return <Card><Empty title="Nothing here" /></Card>;
  return (
    <Card flush>
      <div className="pf-table-wrap"><table className="pf-table">
        <thead><tr>{cols.map(([h]) => <th key={h} scope="col">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={r.id || r.userId || i}>{cols.map(([h, f]) => <td key={h}>{f(r)}</td>)}</tr>)}</tbody>
      </table></div>
    </Card>
  );
}

export { Simple };
