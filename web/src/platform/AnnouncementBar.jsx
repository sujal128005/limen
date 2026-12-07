/*
 * The announcement Limen staff set in the admin portal (System page), shown to
 * every signed-in buyer and supplier as a bar at the bottom of the screen.
 * Hiding it hides that one announcement; a new one shows again.
 */
import React, { useEffect, useState } from 'react';
import { api } from './core';

const KEY = 'limen.announcement.hidden';

export function AnnouncementBar() {
  const [a, setA] = useState(null);
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(KEY) || ''; } catch (_) { return ''; } });
  useEffect(() => {
    let alive = true;
    api.get('/api/platform/announcement').then((r) => alive && setA(r && r.text ? r : null)).catch(() => {});
    return () => { alive = false; };
  }, []);
  if (!a) return null;
  const id = `${a.at}`;
  if (hidden === id) return null;
  const hide = () => { try { localStorage.setItem(KEY, id); } catch (_) { /* private mode */ } setHidden(id); };
  return (
    <div className={`pf-announce ${a.tone === 'warn' ? 'warn' : ''}`} role="status">
      <span className="pf-announce-t"><b>Limen:</b> {a.text}</span>
      <button type="button" onClick={hide} aria-label="Hide this announcement">Hide</button>
    </div>
  );
}
