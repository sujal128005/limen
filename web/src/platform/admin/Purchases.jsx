/*
 * Buyer activity: every purchase workspace, and one purchase read-only.
 *
 * The detail is built on the server from an allow-list. The buyer's ceiling
 * (its stated budget, which is the on-chain per-deal cap) is shown only to a
 * super admin; everyone else sees that it is withheld. Nothing on this page
 * can move a purchase: there are no buttons, because there are no routes.
 */
import React from 'react';
import { useLoad } from '../core';
import { Card, PageHeader, DL, Callout, Pill, A } from '../ui';
import { AdminList, Loaded, StagePill, RealTag, STAGE_LABEL, ist, rupees, count, useTitle } from './common';
import { Simple } from './Companies';

const Hash = ({ h }) => (h ? <span className="mono small" title={h}>{`${h.slice(0, 12)}…${h.slice(-6)}`}</span> : null);

export function Purchases() {
  useTitle('Purchases');
  return (
    <>
      <PageHeader icon="desk" eyebrow="Admin" title="Purchases">Every purchase a buyer has started, newest activity first. Read-only.</PageHeader>
      <AdminList title="Purchases" endpoint="/api/admin/purchases" rowTo={(r) => `/admin/purchases/${encodeURIComponent(r.id)}`}
        filters={[{ key: 'stage', label: 'Any stage', options: Object.entries(STAGE_LABEL).map(([value, label]) => ({ value, label })) }]}
        columns={[
          { id: 'ref', label: 'Reference', cell: (r) => <span className="mono small">{r.reference || r.id}</span> },
          { id: 'buyer', label: 'Buyer', cell: (r) => <>{r.buyerName} <RealTag real={r.real} /></> },
          { id: 'mat', label: 'Material', cell: (r) => r.material || '—' },
          { id: 'qty', label: 'Quantity', right: true, cell: (r) => (r.quantity ? `${count(r.quantity)} ${r.unit}` : '—') },
          { id: 'stage', label: 'Stage', cell: (r) => <StagePill stage={r.stage} /> },
          { id: 'amt', label: 'Amount', right: true, cell: (r) => rupees(r.amount) },
          { id: 'sup', label: 'Supplier chosen', cell: (r) => r.supplierName || '—' },
          { id: 'upd', label: 'Last updated', cell: (r) => ist(r.updatedAt) },
        ]}
      />
    </>
  );
}

export function PurchaseDetail({ id }) {
  const l = useLoad(`/api/admin/purchases/${encodeURIComponent(id)}`);
  useTitle('Purchase');
  return (
    <Loaded l={l}>{(d) => {
      const s = d.summary;
      return (
        <>
          <PageHeader icon="desk" eyebrow="Purchase, read-only" title={s.reference || s.material || id} crumbs={[{ label: 'Purchases', to: '/admin/purchases' }, { label: s.reference || id }]}>
            {s.companyId && s.real ? <A to={`/admin/companies/${encodeURIComponent(s.companyId)}`}>{s.buyerName}</A> : s.buyerName} <RealTag real={s.real} /> · <StagePill stage={s.stage} />
          </PageHeader>
          {!d.ceilingShown && <Callout tone="info" title="Ceiling withheld">The buyer's spending ceiling is shown to super admins only.</Callout>}
          <div className="pf-grid pf-g2" style={{ margin: '16px 0' }}>
            <Card title="Request">
              {d.request ? <DL rows={[
                ['Material', [d.request.material, d.request.grade].filter(Boolean).join(', ')],
                ['Quantity', d.request.quantity ? `${count(d.request.quantity)} ${d.request.unit}` : null],
                ['Deliver to', d.request.city], ['Within', d.request.deadlineDays ? `${d.request.deadlineDays} days` : null],
                ['Certifications', (d.request.certifications || []).join(', ')],
                d.ceilingShown && ['Ceiling (stated budget)', rupees(d.request.budget)],
              ]} /> : <p className="muted">No request yet.</p>}
            </Card>
            <Card title="Negotiation">
              <DL rows={[
                ['Suppliers screened', `${count(d.negotiation.candidates)} (${count(d.negotiation.eligible)} eligible)`],
                ['Negotiated with', `${count(d.negotiation.negotiated)} (${count(d.negotiation.agreed)} agreed)`],
                ['Rounds (winner)', d.negotiation.rounds],
                ['First quote', d.negotiation.firstQuote != null ? `${rupees(d.negotiation.firstQuote)} per unit` : null],
                ['Final price', d.negotiation.finalUnitPrice != null ? `${rupees(d.negotiation.finalUnitPrice)} per unit` : null],
                ['Saving', d.negotiation.savingPct != null ? `${d.negotiation.savingPct}%` : null],
              ]} />
            </Card>
            <Card title="Terms">
              {d.terms ? <DL rows={[
                ['Supplier', d.terms.supplier], ['SKU', <span className="mono small">{d.terms.sku}</span>],
                ['Unit price', rupees(d.terms.unitPrice)], ['Quantity', `${count(d.terms.quantity)} ${d.terms.unit || ''}`],
                ['Total', rupees(d.terms.total)], ['Lead time', d.terms.leadTimeDays != null ? `${d.terms.leadTimeDays} days` : null], ['Credit', d.terms.creditDays != null ? `${d.terms.creditDays} days` : null],
                d.ceilingShown && d.terms.budgetHeadroom != null && ['Under ceiling by', rupees(d.terms.budgetHeadroom)],
              ]} /> : <p className="muted">No supplier recommended yet.</p>}
            </Card>
            <Card title="Approval, escrow and payment">
              <DL rows={[
                ['Sent to the head', ist(d.sentToHeadAt)],
                ['Approved', d.approval ? `${ist(d.approval.at)} by ${d.approval.by || 'the head'}` : null],
                d.rejection && ['Rejected', `${ist(d.rejection.at)}${d.rejection.reason ? `: ${d.rejection.reason}` : ''}`],
                ['Deal id', d.escrow.dealId],
                ['Funding tx', <Hash h={d.escrow.funding} />],
                ['Shipment', d.shipment ? `${d.shipment.reference}${d.shipment.simulated ? ' (simulated)' : ''}` : null],
                ['Delivery tx', <Hash h={d.escrow.delivery} />],
                ['Receipt', d.receipt ? `${ist(d.receipt.at)} by ${d.receipt.by || 'sales'}` : null],
                ['Release tx', <Hash h={d.escrow.release} />],
                ['Payout', d.payment ? <>{d.payment.status} on {d.payment.rail} {d.payment.needsAttention && <Pill tone="bad">needs attention</Pill>}</> : null],
                d.payment && ['Payout id', <span className="mono small">{d.payment.payoutId}</span>],
                d.payment && d.payment.note && ['Note', d.payment.note],
              ]} />
            </Card>
          </div>
          <Card title="Documents" sub={d.documentsNote}>{d.documents.length ? d.documents.map((x) => <Pill key={x} plain>{x.replace(/_/g, ' ')}</Pill>) : <span className="muted">None until escrow is funded.</span>}</Card>
          <h3 className="adm-h3">Timeline</h3>
          <Simple rows={d.timeline} cols={[['When', (e) => ist(e.at)], ['Who', (e) => [e.actor, e.role].filter(Boolean).join(', ') || '—'], ['What', (e) => <span className="mono small">{e.action}</span>], ['From', (e) => (e.from ? STAGE_LABEL[e.from] || e.from : '')], ['To', (e) => (e.to ? STAGE_LABEL[e.to] || e.to : '')]]} />
          <h3 className="adm-h3">Messages between desks</h3>
          <Simple rows={d.messages} cols={[['When', (m) => ist(m.at)], ['From', (m) => m.from || '—'], ['To', (m) => m.to || 'everyone'], ['Message', (m) => <span className="small">{m.text}</span>]]} />
        </>
      );
    }}</Loaded>
  );
}
