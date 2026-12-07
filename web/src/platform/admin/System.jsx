/*
 * The system, read-only: which features are configured (yes or no, never a
 * value), what a production check would say, the chain and its contracts, the
 * stores, the version, and the last Adversary Console result. The console
 * itself lives on the buyer desk; this page links to it and does not run it.
 */
import React from 'react';
import { useLoad } from '../core';
import { Card, PageHeader, DL, Pill, Callout } from '../ui';
import { Loaded, ist, yesNo, useTitle } from './common';

export function System() {
  useTitle('System');
  const l = useLoad('/api/admin/system');
  return (
    <>
      <PageHeader icon="gear" eyebrow="Admin" title="System">Read-only. Values are never shown, only whether each one is set.</PageHeader>
      <Loaded l={l}>{(d) => (
        <>
          {!d.production && <Callout tone="warn" title="Not running in production mode">NODE_ENV is "{d.environment}". Development-only routes and defaults are active. Set NODE_ENV=production on a real deployment.</Callout>}
          <div className="pf-grid pf-g2" style={{ marginTop: 16 }}>
            <Card title="Configured">
              <DL rows={Object.entries(d.configured).map(([k, v]) => [<span className="mono small">{k}</span>, v ? <Pill tone="good">Yes</Pill> : <Pill tone="warn">No</Pill>])} />
            </Card>
            <Card title="Production check" sub="What scripts/check-env.js would report with NODE_ENV=production">
              {!d.productionCheck.errors.length && !d.productionCheck.warnings.length ? <p>Nothing to report.</p> : (
                <ul className="adm-plain">
                  {d.productionCheck.errors.map((x) => <li key={x}><Pill tone="bad">blocks start</Pill> {x}</li>)}
                  {d.productionCheck.warnings.map((x) => <li key={x}><Pill tone="warn">warning</Pill> {x}</li>)}
                </ul>
              )}
            </Card>
            <Card title="Chain and contracts">
              {d.chain ? <DL rows={[
                ['Mode', d.chain.mode], ['Chain id', d.chain.chainId], ['Ready', yesNo(d.chain.ready)],
                ...Object.entries(d.chain.addresses || {}).map(([k, v]) => [k, <span className="mono small">{String(v)}</span>]),
              ]} /> : <p className="muted">Not reported.</p>}
              {d.chain && d.chain.mode === 'in-process' && <p className="muted small" style={{ marginBottom: 0 }}>The in-process chain is deployed fresh at every start. On-chain policies, floors, deals and scores do not survive a restart.</p>}
            </Card>
            <Card title="Runtime">
              <DL rows={[
                ['Environment', d.environment], ['Version', d.version.app], ['Commit', d.version.commit ? <span className="mono small">{d.version.commit}</span> : 'Not reported'],
                ['Node', d.version.node], ['Purchase store', d.store.purchases], ['Platform store', d.store.platform],
                ['Decision engine', d.engine ? `${d.engine.ready ? 'ready' : 'down'} · ${d.engine.mode} · v${d.engine.version || '?'} · ${d.engine.restarts} restarts` : '—'],
                ['Up for', `${Math.floor(d.uptimeSec / 3600)} h ${Math.floor((d.uptimeSec % 3600) / 60)} min`],
                ['Public demo', yesNo(d.flags.publicDemo)], ['Demo accounts', yesNo(d.flags.demoAccounts)],
              ]} />
            </Card>
            <Card title="Adversary Console" sub={d.adversary.note}>
              {d.adversary.last ? (
                <DL rows={[
                  ['Last run', ist(d.adversary.last.startedAt)], ['Status', d.adversary.last.status],
                  ['Result', d.adversary.last.summary ? `${d.adversary.last.summary.contained} of ${d.adversary.last.summary.run} contained, ${d.adversary.last.summary.breaches} breaches, ${d.adversary.last.summary.skipped} skipped` : '—'],
                ]} />
              ) : <p className="muted">No run since this instance started. Runs are kept in memory and are lost on restart.</p>}
              <a className="pf-btn sm" href={d.adversary.console}>Open the buyer desk</a>
            </Card>
          </div>
        </>
      )}</Loaded>
    </>
  );
}
