/*
 * What every admin screen shares: the staff context, formats (IST dates, rupees
 * with Indian grouping), a server-paged list with search, filters, the
 * Real / Demo / All switch and CSV export, a confirmation dialog that will not
 * submit without a reason, and two small charts drawn in plain SVG.
 *
 * Nothing here decides what a staff member may do. The sidebar hides sections
 * a role cannot use, and the server refuses them anyway; a hidden button is a
 * courtesy, never the control.
 */
import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { api, navigate, useLoad } from '../core';
import { Button, Field, Textarea, Modal, ErrorBox, Spinner, Empty, Pill, Select, Card, useToast } from '../ui';

export const StaffContext = createContext(null);
export const useStaff = () => useContext(StaffContext);
export const staffCan = (staff, cap) => !!(staff && (staff.capabilities || []).includes(cap));

/* ------------------------------------------------------------- formats */

/* Every date on the portal is India time, whatever the reviewer's laptop says. */
export function ist(s, withTime = true) {
  if (!s) return '—';
  const d = new Date(typeof s === 'number' ? s : String(s));
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric',
    ...(withTime ? { hour: '2-digit', minute: '2-digit', hour12: false } : {}),
  }) + (withTime ? ' IST' : '');
}
export const rupees = (n) => (n == null || Number.isNaN(Number(n)) ? '—'
  : Number(n).toLocaleString('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }));
export const count = (n) => (n == null ? '—' : Number(n).toLocaleString('en-IN'));
export const yesNo = (b) => (b ? 'Yes' : 'No');
export function until(ms) {
  if (ms == null) return '—';
  const late = ms < 0; const m = Math.round(Math.abs(ms) / 60000);
  const txt = m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`;
  return late ? `${txt} overdue` : `${txt} left`;
}
export const STAGE_LABEL = {
  DRAFT: 'Draft', AI_COMPLETED: 'Agent finished', SALES_REVIEW: 'Sales review', HEAD_APPROVAL: 'Awaiting approval',
  APPROVED: 'Approved', REJECTED: 'Rejected', FUNDED: 'In escrow', PAYMENT_READY: 'Delivered', PAYMENT_PROCESSING: 'Paying out',
  SETTLED: 'Paid', FAILED: 'Payout failed', REVERSED: 'Payout reversed',
};
export function StagePill({ stage }) {
  const tone = stage === 'SETTLED' ? 'good' : ['FAILED', 'REVERSED', 'REJECTED'].includes(stage) ? 'bad' : ['HEAD_APPROVAL', 'PAYMENT_PROCESSING'].includes(stage) ? 'warn' : '';
  return <Pill tone={tone}>{STAGE_LABEL[stage] || stage}</Pill>;
}
export function KybPill({ status }) {
  const tone = status === 'verified' ? 'good' : status === 'rejected' ? 'bad' : 'warn';
  return <Pill tone={tone}>{String(status || 'verified').replace('_', ' ')}</Pill>;
}
export const RealTag = ({ real }) => (real ? null : <Pill plain>demo</Pill>);

/* ----------------------------------------------------------- the switch */

export function ScopeSwitch({ value, onChange }) {
  return (
    <div className="pf-chips adm-scope" role="group" aria-label="Which data">
      {[['real', 'Real only'], ['demo', 'Demo only'], ['all', 'All']].map(([id, label]) => (
        <button key={id} type="button" className={`pf-chip ${value === id ? 'on' : ''}`} aria-pressed={value === id} onClick={() => onChange(id)}>{label}</button>
      ))}
    </div>
  );
}
export function ScopeNote({ scope }) {
  return <span className="muted small">{scope === 'real' ? 'Real companies only. Demo data is excluded.' : scope === 'demo' ? 'Demo data only.' : 'Includes demo data.'}</span>;
}

/* ---------------------------------------------------------- query state */

/* List state in the address bar, so a filtered list can be shared and the back button works. */
export function useQueryState(defaults) {
  const read = () => {
    const sp = new URLSearchParams(window.location.search);
    const out = { ...defaults };
    for (const k of Object.keys(defaults)) if (sp.has(k)) out[k] = sp.get(k);
    return out;
  };
  const [state, setState] = useState(read);
  useEffect(() => {
    const on = () => setState(read());
    window.addEventListener('popstate', on);
    return () => window.removeEventListener('popstate', on);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (patch) => {
    const next = { ...state, ...patch };
    if (!('page' in patch)) next.page = '1';
    setState(next);
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(next)) if (v !== '' && v != null && String(v) !== String(defaults[k])) sp.set(k, v);
    const qs = sp.toString();
    window.history.replaceState({}, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`);
  };
  return [state, set];
}
const qs = (o) => { const sp = new URLSearchParams(); for (const [k, v] of Object.entries(o)) if (v !== '' && v != null) sp.set(k, v); return sp.toString(); };

/* ------------------------------------------------------------ the list */

/*
 * A list whose paging, search and filters all happen on the server. `filters`
 * are selects: { key, label, options: [{value,label}] }.
 */
export function AdminList({ title, endpoint, columns, filters = [], rowTo, scoped = true, exportable = true, extra, empty }) {
  const staff = useStaff();
  const defaults = { q: '', page: '1', scope: 'real', ...Object.fromEntries(filters.map((f) => [f.key, ''])) };
  const [st, set] = useQueryState(defaults);
  const [typed, setTyped] = useState(st.q);
  useEffect(() => { const t = setTimeout(() => { if (typed !== st.q) set({ q: typed }); }, 300); return () => clearTimeout(t); }, [typed]); // eslint-disable-line react-hooks/exhaustive-deps
  const query = qs({ ...st, size: 25, ...(scoped ? {} : { scope: '' }) });
  const l = useLoad(`${endpoint}?${query}`);
  const data = l.data;
  const page = Number(st.page) || 1;
  return (
    <section className="pf-card">
      <div className="pf-lv-bar adm-lv-bar">
        <h3 style={{ fontSize: 14.5 }}>{title}</h3>
        <span className="count">{l.loading ? 'Loading…' : data ? `${count(data.total)} item${data.total === 1 ? '' : 's'}` : ''}</span>
        {scoped && <ScopeSwitch value={st.scope} onChange={(scope) => set({ scope })} />}
        <div className="adm-lv-tools">
          {filters.map((f) => (
            <Select key={f.key} aria-label={f.label} value={st[f.key]} placeholder={f.label} options={f.options} onChange={(e) => set({ [f.key]: e.target.value })} />
          ))}
          <input className="pf-lv-search" placeholder="Search" value={typed} onChange={(e) => setTyped(e.target.value)} aria-label={`Search ${title}`} maxLength={100} />
          {exportable && staffCan(staff, 'export') && <a className="pf-btn sm" href={`${endpoint}?${qs({ ...st, page: '', format: 'csv' })}`} download>Export CSV</a>}
          {extra}
        </div>
      </div>
      {data && data.truncated && <div className="adm-note">Showing the first 5,000 records. Narrow the search to see the rest.</div>}
      {l.error ? <div style={{ padding: 16 }}><ErrorBox error={l.error} onRetry={l.reload} /></div>
        : !data ? <Skeleton rows={6} />
          : !data.rows.length ? (empty || <Empty title="Nothing matches">Try another search, or switch between real and demo data.</Empty>)
            : (
              <div className="pf-table-wrap">
                <table className="pf-table">
                  <thead><tr>{columns.map((c) => <th key={c.id} className={c.right ? 'r' : ''} scope="col">{c.label}</th>)}</tr></thead>
                  <tbody>
                    {data.rows.map((r, i) => {
                      const to = rowTo ? rowTo(r) : null;
                      return (
                        <tr key={r.id || r.orgId || i} className={to ? 'click' : ''} tabIndex={to ? 0 : undefined}
                          onClick={to ? () => navigate(to) : undefined}
                          onKeyDown={to ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); navigate(to); } } : undefined}>
                          {columns.map((c) => <td key={c.id} className={c.right ? 'r num' : ''}>{c.cell(r)}</td>)}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
      {data && data.pages > 1 && (
        <nav className="adm-pager" aria-label="Pages">
          <Button size="sm" disabled={page <= 1} onClick={() => set({ page: String(page - 1) })}>Previous</Button>
          <span className="muted small">Page {page} of {data.pages}</span>
          <Button size="sm" disabled={page >= data.pages} onClick={() => set({ page: String(page + 1) })}>Next</Button>
        </nav>
      )}
    </section>
  );
}

/* ------------------------------------------------------ actions with reason */

/*
 * Every admin action asks first, says what it will do in plain words, and will
 * not send without a reason. The reason goes into the audit log.
 */
export function ActionButton({ label, title, explain, endpoint, variant, min = 5, onDone, size = 'sm', disabled, field = 'Reason', hint, body }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const toast = useToast();
  async function go() {
    setBusy(true); setErr(null);
    try {
      const r = await api.post(endpoint, { ...(body || {}), reason });
      toast(`${label}: done.${r && r.revoked != null ? ` ${r.revoked} session${r.revoked === 1 ? '' : 's'} ended.` : ''}`);
      setOpen(false); setReason('');
      if (onDone) onDone(r);
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }
  return (
    <>
      <Button size={size} variant={variant} disabled={disabled} onClick={() => setOpen(true)}>{label}</Button>
      {open && (
        <Modal title={title || label} onClose={() => !busy && setOpen(false)} footer={(
          <>
            <Button onClick={() => setOpen(false)} disabled={busy}>Cancel</Button>
            <Button variant={variant || 'primary'} busy={busy} disabled={reason.trim().length < min} onClick={go}>{label}</Button>
          </>
        )}>
          {explain && <p style={{ marginTop: 0 }}>{explain}</p>}
          <Field label={field} required hint={hint || `Kept in the audit log. At least ${min} characters.`}>
            <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
          </Field>
          <ErrorBox error={err} />
        </Modal>
      )}
    </>
  );
}

/* Notes staff leave on a company or a person, newest first. Only staff see them. */
export function Notes({ notes, canNote, endpoint, onDone }) {
  return (
    <Card title="Staff notes" sub="Seen only by Limen staff. Who wrote each note and when is kept.">
      {canNote && <div style={{ marginBottom: 12 }}><ActionButton label="Add note" field="Note" min={3} hint="At least 3 characters, at most 500." endpoint={endpoint} onDone={onDone} explain="For context the next staff member will need: a phone call, a promise made, a document chased." /></div>}
      {notes && notes.length ? (
        <ul className="adm-plain">{notes.map((n) => <li key={n.id} style={{ marginBottom: 10 }}><div style={{ whiteSpace: 'pre-wrap' }}>{n.text}</div><span className="muted small">{n.by} · {ist(n.at)}</span></li>)}</ul>
      ) : <p className="muted" style={{ margin: 0 }}>No notes yet.</p>}
    </Card>
  );
}

/* --------------------------------------------------------------- charts */

/*
 * A 30-day trend as capsule bars, one per day, growing from the bottom one
 * after another. The busiest day is the teal one and carries its count.
 */
export function Trend({ title, series }) {
  const max = Math.max(1, ...series.map((d) => d.n));
  const top = series.reduce((best, d, i) => (d.n > (series[best] ? series[best].n : -1) ? i : best), -1);
  const total = series.reduce((s, d) => s + d.n, 0);
  return (
    <figure className="adm-caps" role="img" aria-label={`${title}: ${total} in the last 30 days, at most ${max} on one day`}>
      <figcaption className="adm-caps-h"><b>{title}</b><span>{count(total)} in 30 days</span></figcaption>
      <div className="adm-caps-plot" aria-hidden="true">
        {series.map((d, i) => (
          <div key={d.day} className={`adm-cap ${i === top && d.n > 0 ? 'top' : ''}`} title={`${d.day}: ${d.n}`}>
            {d.n > 0 && <i style={{ height: `${Math.max(8, (d.n / max) * 100)}%`, animationDelay: `${i * 18}ms` }} />}
            {i === top && d.n > 0 && <span className="tip">{d.n}</span>}
          </div>
        ))}
      </div>
      <div className="adm-caps-x"><span>{series[0] && series[0].day}</span><span>{series[series.length - 1] && series[series.length - 1].day}</span></div>
    </figure>
  );
}

/*
 * A number that rolls into place like an odometer: each digit is a column
 * of 0-9 that slides to its value, a little after the one before it. The
 * real value is the accessible label from the first paint; only the visible
 * digits move, and not at all with reduced motion. When the value changes
 * (switching Real / Demo / All) the digits roll to the new one.
 */
const DIGITS = '0123456789'.split('');
export function Roll({ value, format = count }) {
  const text = format(Number(value) || 0);
  const reduce = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const [on, setOn] = useState(reduce);
  useEffect(() => { if (reduce) return undefined; const t = setTimeout(() => setOn(true), 60); return () => clearTimeout(t); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  let d = 0;
  return (
    <span className="adm-roll">
      <span className="adm-sr">{text}</span>
      {[...text].map((ch, i) => {
        if (!/\d/.test(ch)) return <span key={`s${i}`} className="adm-roll-ch" aria-hidden="true">{ch}</span>;
        const delay = (d += 1) * 70;
        return (
          <span key={`d${i}`} className="adm-roll-col" aria-hidden="true">
            <span className="adm-roll-strip" style={{ transform: `translateY(-${on ? Number(ch) * 10 : 0}%)`, transitionDelay: `${delay}ms` }}>
              {DIGITS.map((x) => <span key={x}>{x}</span>)}
            </span>
          </span>
        );
      })}
    </span>
  );
}
export const CountUp = Roll;

/* What a card looks like while it loads: its shape first, then the content. */
export function Skeleton({ rows = 4 }) {
  return <div className="adm-skel" aria-busy="true" aria-label="Loading">{Array.from({ length: rows }, (_, i) => <i key={i} />)}</div>;
}

/* Horizontal bars with the number written beside each, so nothing needs a legend. */
export function HBars({ rows, format = count }) {
  const max = Math.max(1, ...rows.map((r) => r.n));
  if (!rows.length) return <Empty icon="chart" title="No data yet" />;
  return (
    <div className="adm-hbars">
      {rows.map((r) => (
        <div key={r.label} className="row">
          <span className="lbl" title={r.label}>{r.label}</span>
          <span className="track"><i style={{ width: `${(r.n / max) * 100}%` }} /></span>
          <span className="n">{format(r.n)}</span>
        </div>
      ))}
    </div>
  );
}

/* A page that loads one thing, with the three states every page needs. */
export function Loaded({ l, children }) {
  if (l.error) return <ErrorBox error={l.error} onRetry={l.reload} />;
  if (!l.data) return <div className="pf-card"><Skeleton rows={6} /></div>;
  return children(l.data);
}

export function useTitle(t) { useEffect(() => { document.title = `${t} · Limen admin`; }, [t]); }

export { useMemo };
