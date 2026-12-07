/*
 * Company verification inside the portal. The list is the admin API's (server
 * paging, filters, SLA countdown); the application itself, its documents and
 * the decision are the existing reviewer screen (ReviewOne in Onboarding.jsx)
 * on the existing /api/admin/verification routes, unchanged. Added beside it:
 * the decision history from the company's audit chain.
 */
import React, { useState } from 'react';
import { useLoad } from '../core';
import { Card, PageHeader, ErrorBox, Empty } from '../ui';
import { ReviewOne } from '../Onboarding';
import { AdminList, KybPill, RealTag, Skeleton, ist, until, useTitle } from './common';

function History({ orgId }) {
  const l = useLoad(`/api/admin/verification/${encodeURIComponent(orgId)}/history`);
  if (l.error) return <ErrorBox error={l.error} />;
  if (!l.data) return <Skeleton rows={3} />;
  if (!l.data.length) return <Empty title="No decisions yet" />;
  return (
    <ol className="adm-timeline">
      {l.data.map((e) => (
        <li key={e.seq}><span className="t">{ist(e.at)}</span><b>{e.action.replace(/^company\.|^admin\./, '').replace(/\./g, ' ')}</b><span>{e.actor || 'Limen'}</span>{e.note && <q>{e.note}</q>}</li>
      ))}
    </ol>
  );
}

export function Verification() {
  useTitle('Verification');
  const [open, setOpen] = useState(() => new URLSearchParams(window.location.search).get('open'));
  const [tick, setTick] = useState(0);
  return (
    <>
      <PageHeader icon="shield" eyebrow="Admin" title="Company verification">
        Applications in the order they need attention: with a reviewer first, then waiting on the agent, nearest deadline first.
        You cannot decide on a company you belong to.
      </PageHeader>
      <div className={`adm-split ${open ? 'has-open' : ''}`}>
        <AdminList key={tick} title="Applications" endpoint="/api/admin/verification"
          filters={[
            { key: 'status', label: 'Any status', options: [{ value: 'in_review', label: 'With a reviewer' }, { value: 'pending', label: 'With the agent' }, { value: 'verified', label: 'Verified' }, { value: 'rejected', label: 'Rejected' }] },
            { key: 'kind', label: 'Any kind', options: [{ value: 'buyer', label: 'Buyers' }, { value: 'supplier', label: 'Suppliers' }] },
          ]}
          columns={[
            { id: 'name', label: 'Company', cell: (r) => <button type="button" className="adm-link" onClick={() => setOpen(r.orgId)}>{r.name}</button> },
            { id: 'kind', label: 'Kind', cell: (r) => <>{r.kind} <RealTag real={r.real} /></> },
            { id: 'ref', label: 'Reference', cell: (r) => <span className="mono small">{r.reference}</span> },
            { id: 'status', label: 'Status', cell: (r) => <KybPill status={r.status} /> },
            { id: 'sla', label: 'Deadline', cell: (r) => (['pending', 'in_review'].includes(r.status) ? <span className={r.overdue ? 'adm-late' : ''}>{until(r.msLeft)}</span> : <span className="muted">{ist(r.dueBy, false)}</span>) },
          ]}
        />
        {open && (
          <div className="adm-pane">
            <div className="adm-pane-h"><button type="button" className="pf-btn sm" onClick={() => setOpen(null)}>Close</button></div>
            <ReviewOne key={`${open}:${tick}`} id={open} onDecided={() => setTick((t) => t + 1)} />
            <Card title="Decision history" sub="From the company's audit log"><History key={`${open}:${tick}`} orgId={open} /></Card>
          </div>
        )}
      </div>
    </>
  );
}
