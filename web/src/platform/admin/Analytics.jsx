/*
 * Analytics. The buyer funnel, negotiation outcomes, verification speed, what
 * is bought and where, and how often suppliers win. Every card repeats whether
 * demo data is included, because a demo-heavy deployment would otherwise look
 * like a busy marketplace.
 */
import React, { useState } from 'react';
import { useLoad } from '../core';
import { Card, PageHeader, DL, Kpi } from '../ui';
import { Loaded, ScopeSwitch, ScopeNote, HBars, count, useTitle } from './common';

export function Analytics() {
  useTitle('Analytics');
  const [scope, setScope] = useState('real');
  const l = useLoad(`/api/admin/analytics?scope=${scope}`);
  return (
    <>
      <PageHeader icon="chart" eyebrow="Admin" title="Analytics" actions={<ScopeSwitch value={scope} onChange={setScope} />}><ScopeNote scope={scope} /></PageHeader>
      <Loaded l={l}>{(d) => {
        const demo = d.includesDemo ? 'Includes demo data' : 'Real data only';
        return (
          <>
            <div className="pf-kpis">
              <Kpi label="Average saving" value={d.negotiation.avgSavingPct != null ? `${d.negotiation.avgSavingPct}%` : '—'} hint={`${count(d.negotiation.purchases)} purchases · ${demo}`} />
              <Kpi label="Average rounds" value={d.negotiation.avgRounds != null ? d.negotiation.avgRounds : '—'} hint={demo} />
              <Kpi label="Verification time" value={d.verification.avgHours != null ? `${d.verification.avgHours} h` : '—'} hint={`${count(d.verification.decided)} decided · ${demo}`} />
              <Kpi label="Approval rate" value={d.verification.approvalRate != null ? `${Math.round(d.verification.approvalRate * 100)}%` : '—'} hint={demo} />
              <Kpi label="Supplier win rate" value={d.suppliers.winRate != null ? `${Math.round(d.suppliers.winRate * 100)}%` : '—'} hint={`${count(d.suppliers.won)} won of ${count(d.suppliers.eligible)} eligible · ${demo}`} />
            </div>
            <div className="pf-grid pf-g2">
              <Card title="Buyer funnel" sub={demo}><HBars rows={d.funnel.map((f) => ({ label: f.stage, n: f.n }))} /></Card>
              <Card title="How it is measured" sub={demo}>
                <DL rows={[['Saving', d.negotiation.note], ['Verification time', 'From submission to the decision, for decided applications.'], ['Win rate', 'Orders won out of opportunities where the supplier was eligible.']]} />
              </Card>
              <Card title="Top materials" sub={demo}><HBars rows={d.topMaterials} /></Card>
              <Card title="Top delivery cities" sub={demo}><HBars rows={d.topCities} /></Card>
            </div>
          </>
        );
      }}</Loaded>
    </>
  );
}
