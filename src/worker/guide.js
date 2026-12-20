// Match guide… for all of an account's TVs (Dec 20, 2026, owner).
//   GET  /api/tv/guide-matches            → {items:[{k, blob, at}]}
//   POST /api/tv/guide-matches {k, blob}  → {ok, at}
// k is a keyed hash and blob is locked on the TV with the history key: this site never learns which channel or guide
// channel a choice is for. The newest choice for a channel wins; TVs compare times on this site's clock.
import { json, body } from './auth.js';

export async function handleGuideMatchesTv(request, env, d) {
  if (!d) return json({ error: 'This device is not linked.' }, 401);
  if (request.method === 'GET') {
    const r = await env.DB.prepare('SELECT k, blob, at FROM guide_matches WHERE user_id = ?1 ORDER BY at DESC LIMIT 2000').bind(d.user_id).all();
    return json({ items: r.results });
  }
  if (request.method !== 'POST') return json({ error: 'Use GET or POST.' }, 405);
  const b = await body(request);
  const k = typeof b?.k === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(b.k) ? b.k : null;
  const blob = typeof b?.blob === 'string' && b.blob.length <= 2000 && /^[A-Za-z0-9+/=]+$/.test(b.blob) ? b.blob : null;
  if (!k || !blob) return json({ error: 'k and blob are needed.' }, 400);
  const at = Date.now();
  await env.DB.prepare(`INSERT INTO guide_matches (user_id, k, blob, at, by_device) VALUES (?1, ?2, ?3, ?4, ?5)
    ON CONFLICT(user_id, k) DO UPDATE SET blob = excluded.blob, at = excluded.at, by_device = excluded.by_device`)
    .bind(d.user_id, k, blob, at, d.id).run();
  return json({ ok: true, at });
}
