/*
 * Transactions and payments: every purchase that reached escrow, its payout
 * record and its on-chain transactions, with a flag where the stored state and
 * the payment record disagree. Read-only, on purpose: reconciling a payout is a
 * job for the provider dashboard and the people who own the money.
 */
import React from 'react';
import { PageHeader, Pill, A, Callout } from '../ui';
import { AdminList, StagePill, RealTag, ist, rupees, count, useTitle } from './common';

const short = (h) => (h ? `${h.slice(0, 8)}…${h.slice(-4)}` : '—');

export function Payments() {
  useTitle('Payments');
  return (
    <>
      <PageHeader icon="wallet" eyebrow="Admin" title="Transactions and payments">
        Escrow deals, payouts and webhook events. Nothing here moves money or edits a payment.
      </PageHeader>
      <Callout tone="info" title="What the mismatch flag means">
        The purchase and its payout record disagree: released on chain with no payout, a payout settled with no release, a different amount, or a payout the rail has not reported on. Check it against the provider dashboard.
      </Callout>
      <div style={{ height: 12 }} />
      <AdminList title="Payments" endpoint="/api/admin/payments"
        filters={[{ key: 'status', label: 'Any payout status', options: [{ value: 'processing', label: 'Processing' }, { value: 'settled', label: 'Settled' }, { value: 'failed', label: 'Failed' }, { value: 'reversed', label: 'Reversed' }, { value: 'mismatch', label: 'Mismatch only' }] }]}
        columns={[
          { id: 'ref', label: 'Purchase', cell: (r) => <><A to={`/admin/purchases/${encodeURIComponent(r.id)}`} className="mono small">{r.reference || r.id}</A> <RealTag real={r.real} /></> },
          { id: 'who', label: 'Buyer → supplier', cell: (r) => <span className="small">{r.buyerName} → {r.supplierName || '—'}</span> },
          { id: 'amt', label: 'Amount', right: true, cell: (r) => rupees(r.amount) },
          { id: 'stage', label: 'Stage', cell: (r) => <StagePill stage={r.stage} /> },
          { id: 'rail', label: 'Rail', cell: (r) => r.rail || '—' },
          { id: 'payout', label: 'Payout', cell: (r) => (r.payoutId ? <><span className="mono small">{short(r.payoutId)}</span> <span className="small">{r.status}</span></> : '—') },
          { id: 'events', label: 'Webhooks', right: true, cell: (r) => count(r.webhookEvents) },
          { id: 'tx', label: 'Fund / deliver / release', cell: (r) => <span className="mono small">{[r.fundingTx, r.deliveryTx, r.releaseTx].map(short).join(' / ')}</span> },
          { id: 'mm', label: 'Check', cell: (r) => (r.mismatch ? <span title={r.issues.join('; ')}><Pill tone="bad">mismatch</Pill></span> : <span className="muted small">ok</span>) },
          { id: 'upd', label: 'Updated', cell: (r) => ist(r.updatedAt) },
        ]}
      />
    </>
  );
}
