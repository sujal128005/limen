/*
 * Every email the platform has sent: to whom, what kind, and whether the email
 * service accepted it. The body is never shown: it can hold a sign-in, reset
 * or invitation link, and a link is a credential.
 */
import React from 'react';
import { useLoad } from '../core';
import { PageHeader, Pill, Callout, Kpi, Empty } from '../ui';
import { AdminList, ist, count, useTitle } from './common';

const STATUS = {
  sent: ['Sent', 'good'],
  failed: ['Failed', 'bad'],
  'not-sent': ['Not sent', 'warn'],
};
const KIND = {
  verify: 'Email confirmation', reset: 'Password reset', invite: 'Invitation', notice: 'Notice',
  'staff-setup': 'Admin setup', 'admin-alert': 'Admin alert', test: 'Test', otp: 'Sign-up code',
};

export function Emails() {
  useTitle('Emails');
  const s = useLoad('/api/admin/emails?size=1');
  return (
    <>
      <PageHeader icon="bell" eyebrow="Admin" title="Emails">
        Every email Limen sent and whether it went out. When someone says they never got an email, look here first. Message bodies are never shown, because they can carry sign-in links.
      </PageHeader>
      {s.data && !s.data.configured && (
        <Callout tone="warn" title="No email service is set up">SMTP_URL is not set, so emails are written to the server log and nobody receives them.</Callout>
      )}
      {s.data && (
        <div className="pf-kpis" style={{ marginBottom: 16 }}>
          <Kpi label="Sent, last 24 hours" value={count(s.data.last24h.sent)} />
          <Kpi label="Failed, last 24 hours" value={count(s.data.last24h.failed)} tone={s.data.last24h.failed ? 'bad' : ''} />
          <Kpi label="Not sent, last 24 hours" value={count(s.data.last24h.notSent)} />
        </div>
      )}
      <AdminList title="Emails" endpoint="/api/admin/emails" scoped={false}
        filters={[{ key: 'status', label: 'Any status', options: [{ value: 'sent', label: 'Sent' }, { value: 'failed', label: 'Failed' }, { value: 'not-sent', label: 'Not sent' }] }]}
        columns={[
          { id: 'at', label: 'When', cell: (r) => ist(r.at) },
          { id: 'to', label: 'To', cell: (r) => r.to },
          { id: 'kind', label: 'Kind', cell: (r) => KIND[r.kind] || r.kind },
          { id: 'subject', label: 'Subject', cell: (r) => r.subject },
          { id: 'status', label: 'Status', cell: (r) => <><Pill tone={STATUS[r.status][1]}>{STATUS[r.status][0]}</Pill>{r.error && <div className="muted small" style={{ maxWidth: 320 }}>{r.error}</div>}</> },
        ]}
        empty={<Empty title="No emails yet" />}
      />
    </>
  );
}
