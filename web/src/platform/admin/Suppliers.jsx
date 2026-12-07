/*
 * Supplier activity, from the supplier-side projection (the same views the
 * supplier portal reads) and listings. The on-chain score appears only when the
 * chain is up; after a restart of the in-process chain it is empty, and the
 * page says so rather than showing zeros.
 */
import React from 'react';
import { PageHeader, A } from '../ui';
import { AdminList, KybPill, RealTag, rupees, count, useTitle } from './common';

export function Suppliers() {
  useTitle('Suppliers');
  return (
    <>
      <PageHeader icon="truck" eyebrow="Admin" title="Supplier activity">
        Opportunities each supplier received, how they did, and what has been paid out. The on-chain reputation score is read live and only shows when the chain is ready.
      </PageHeader>
      <AdminList title="Suppliers" endpoint="/api/admin/suppliers"
        columns={[
          { id: 'name', label: 'Supplier', cell: (r) => <><A to={`/admin/companies/${encodeURIComponent(r.id)}`}>{r.name}</A> <RealTag real={r.real} /><div className="mono small muted">{r.supplierId}</div></> },
          { id: 'kyb', label: 'Verification', cell: (r) => <>{<KybPill status={r.verification} />}{r.suspended && <> <span className="adm-late">suspended</span></>}</> },
          { id: 'list', label: 'Listings', right: true, cell: (r) => count(r.listings) },
          { id: 'opp', label: 'Opportunities', right: true, cell: (r) => count(r.opportunities) },
          { id: 'out', label: 'Screened out', right: true, cell: (r) => count(r.screenedOut) },
          { id: 'won', label: 'Won', right: true, cell: (r) => count(r.won) },
          { id: 'lost', label: 'Lost', right: true, cell: (r) => count(r.lost) },
          { id: 'stages', label: 'Orders by stage', cell: (r) => Object.entries(r.ordersByStage).map(([k, v]) => `${k.replace(/_/g, ' ')} ${v}`).join(', ') || '—' },
          { id: 'ontime', label: 'On time', right: true, cell: (r) => (r.onTimeRate == null ? '—' : `${Math.round(r.onTimeRate * 100)}%`) },
          { id: 'score', label: 'Chain score', right: true, cell: (r) => (r.score == null ? '—' : count(r.score)) },
          { id: 'paid', label: 'Paid out', right: true, cell: (r) => rupees(r.paidOut) },
        ]}
      />
    </>
  );
}
