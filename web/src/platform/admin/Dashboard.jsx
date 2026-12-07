/*
 * The dashboard: how many companies, people and purchases there are, what is
 * waiting on staff, how much money has settled, and whether the system is
 * healthy. Every number says whether it includes demo data.
 */
import React, { useState } from 'react';
import { useLoad } from '../core';
import { Card, Kpi, Pill, DL, Callout } from '../ui';
import { linkProps, initials } from '../core';
import { Loaded, ScopeSwitch, ScopeNote, Trend, HBars, CountUp, rupees, count, ist, STAGE_LABEL, useTitle, yesNo, staffCan, useStaff } from './common';

export function Dashboard() {
  useTitle('Dashboard');
  const staff = useStaff();
  const [scope, setScope] = useState('real');
  const l = useLoad(`/api/admin/overview?scope=${scope}`);
  return (
    <>
      <section className="adm-hero">
        <div>
          <div className="eyebrow">Limen platform · {staff.roleLabel}</div>
          <h1>Every company, every rupee, <em>in plain sight</em></h1>
          <p><ScopeNote scope={scope} /> Staff can look and help here. Ceilings, floors, approvals and money stay with the companies and the contracts.</p>
          {l.data && staffCan(staff, 'verification.review') && (
            <a className="adm-hero-cta" {...linkProps('/admin/verification?status=in_review')}>
              {l.data.verification.queue ? `Review ${l.data.verification.queue} application${l.data.verification.queue === 1 ? '' : 's'}` : 'Open verification'} →
            </a>
          )}
        </div>
        <div className="adm-hero-side">
          <ScopeSwitch value={scope} onChange={setScope} />
          <div className="adm-stack" aria-hidden="true"><span>{initials(staff.name)}</span><span>LI</span><span>AI</span></div>
          <div className="adm-hero-live"><i aria-hidden="true" /> Live · refreshes every few seconds</div>
        </div>
      </section>
      <Loaded l={l}>{(d) => {
        const k = (kind) => d.companies[kind] || { total: 0, verified: 0, pending: 0, in_review: 0, rejected: 0, suspended: 0 };
        const stages = Object.entries(d.purchases.byStage).map(([s, n]) => ({ label: STAGE_LABEL[s] || s, n })).sort((a, b) => b.n - a.n);
        const h = d.health;
        return (
          <>
            <div className="pf-kpis">
              <Kpi label="Buyer companies" value={<CountUp value={k('buyer').total} />} hint={`${count(k('buyer').verified)} verified · ${count(k('buyer').suspended)} suspended`} to={staffCan(staff, 'companies.read') ? '/admin/companies?kind=buyer' : undefined} />
              <Kpi label="Supplier companies" value={<CountUp value={k('supplier').total} />} hint={`${count(k('supplier').verified)} verified · ${count(k('supplier').suspended)} suspended`} to={staffCan(staff, 'companies.read') ? '/admin/companies?kind=supplier' : undefined} />
              <Kpi label="People" value={<CountUp value={d.users.active} />} hint={`${count(d.users.disabled)} disabled`} to={staffCan(staff, 'users.read') ? '/admin/users' : undefined} />
              <Kpi label="Verification queue" value={<CountUp value={d.verification.queue} />} hint={`${count(d.verification.overdue)} past their deadline`} tone={d.verification.overdue ? 'warn' : ''} to={staffCan(staff, 'verification.review') ? '/admin/verification' : undefined} />
              <Kpi label="Orders in escrow" value={<CountUp value={d.ordersInEscrow.count} />} hint={rupees(d.ordersInEscrow.amount)} />
              <Kpi label="Money settled" value={<CountUp value={d.settled.amount} format={rupees} />} hint={`${count(d.settled.count)} paid order${d.settled.count === 1 ? '' : 's'}, from stored purchases`} />
            </div>
            {d.payoutsNeedingAttention > 0 && (
              <Callout tone="warn" title={`${d.payoutsNeedingAttention} payout${d.payoutsNeedingAttention === 1 ? '' : 's'} need attention`}>
                Failed, reversed, or not reported by the rail after the stuck limit. {staffCan(staff, 'payments.read') && <a href="/admin/payments?status=mismatch">Open payments</a>}
              </Callout>
            )}
            <div className="pf-grid pf-g3" style={{ marginTop: 16 }}>
              <Card title="New companies"><Trend title="Registered" series={d.trends.companies} /></Card>
              <Card title="Purchases started"><Trend title="Started" series={d.trends.purchases} /></Card>
              <Card title="Orders paid"><Trend title="Paid" series={d.trends.paid} /></Card>
            </div>
            <div className="pf-grid pf-g2" style={{ marginTop: 16 }}>
              <Card title="Purchases by stage" sub={`${count(d.purchases.total)} in total`}>
                <HBars rows={stages} />
              </Card>
              <Card title="System health" sub={`Checked ${ist(d.at)}`}>
                <DL rows={[
                  ['Ready for traffic', h.ready ? <Pill tone="good">Ready</Pill> : <Pill tone="bad">Not ready</Pill>],
                  ['Purchase store', h.store === 'memory' ? <Pill tone="warn">Memory: lost on restart</Pill> : 'Postgres'],
                  ['Platform store', h.platformStore === 'memory' ? <Pill tone="warn">Memory</Pill> : 'Postgres'],
                  ['Email', h.mail === 'smtp' ? 'SMTP' : <Pill tone="warn">Console only: no email is sent</Pill>],
                  ['Chain', h.chain ? `${h.chain.mode} (chain ${h.chain.chainId}) · ${h.chain.ready ? 'ready' : 'not ready'}` : '—'],
                  ['Decision engine', h.engine ? (h.engine.ready ? 'Reachable' : <Pill tone="bad">Down</Pill>) : '—'],
                  ['Razorpay', h.razorpay],
                  ['Gemini configured', yesNo(h.gemini)],
                  ['Up for', `${Math.floor(h.uptimeSec / 3600)} h ${Math.floor((h.uptimeSec % 3600) / 60)} min`],
                  ['Last adversary run', h.lastAdversaryRun ? `${h.lastAdversaryRun.summary ? `${h.lastAdversaryRun.summary.contained}/${h.lastAdversaryRun.summary.run} contained` : h.lastAdversaryRun.status} · ${ist(h.lastAdversaryRun.startedAt)}` : 'None since the last restart'],
                ]} />
              </Card>
            </div>
          </>
        );
      }}</Loaded>
    </>
  );
}
