// Sound timing shared by an account's TVs (Dec 18, 2026, owner: "Share across TVs").
//   GET  /api/tv/sound-timing   → {items:[{k, ms, at}]}
//   POST /api/tv/sound-timing {k, ms} → {ok, at}
// k is made on the TV from the history key (HMAC of the playlist's account id and the stream), so this site never
// learns which channel a value belongs to.
import { json, body } from './auth.js';

export async function handleSoundTimingTv(request, env, d) {
  if (!d) return json({ error: 'This device is not linked.' }, 401);
  if (request.method === 'GET') {
    const r = await env.DB.prepare('SELECT k, ms, at FROM sound_timing WHERE user_id = ?1 ORDER BY at DESC LIMIT 500').bind(d.user_id).all();
    return json({ items: r.results });
  }
  if (request.method !== 'POST') return json({ error: 'Use GET or POST.' }, 405);
  const b = await body(request);
  const k = typeof b?.k === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(b.k) ? b.k : null;
  const ms = Number.isInteger(b?.ms) && Math.abs(b.ms) <= 120_000 ? b.ms : null;
  if (!k || ms === null) return json({ error: 'k and ms are needed.' }, 400);
  const at = Date.now();
  await env.DB.prepare(`INSERT INTO sound_timing (user_id, k, ms, at) VALUES (?1, ?2, ?3, ?4)
    ON CONFLICT(user_id, k) DO UPDATE SET ms = excluded.ms, at = excluded.at`).bind(d.user_id, k, ms, at).run();
  return json({ ok: true, at });
}
