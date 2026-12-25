// The network share (SMB), entered once for every TV (Dec 24, 2026). See migrations/0039_network_share.sql.
//
// Device side (Bearer token):
//   GET  /api/tv/inbox?share=1   adds share: {version, action: set | test | remove, payload?} when there's something to do
//   POST /api/tv/share/ack       {version, ok, problem?, freeGb?}  how it went; also after a later test on the TV
// Account side (signed in):
//   GET  /api/account/share/vault   {vault}  still locked with the account's vault key
//   POST /api/account/share/save    {vault, seals:[{deviceId, payload}], off:[deviceIds]}
//   POST /api/account/share/device  {deviceId, on, payload?}  give it to one TV, or leave that TV out
//   POST /api/account/share/test    {deviceId}
//   POST /api/account/share/remove  {}
//
// payload is the same sealed envelope playlists use (see playlists.js); inside: {kind:'share', address, user, password}.

import { json, body } from './auth.js';
import { deviceFor } from './devices.js';
import { sealedOk, vaultOk } from './playlists.js';

const clip = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
// Later than any version before it, also after a row was deleted and made again.
const NEXT = 'MAX(version + 1, ?1)';

function setStmt(env, userId, deviceId, payload, now) {
  return env.DB.prepare(`INSERT INTO network_share_devices (device_id, user_id, action, payload, version, status, updated_at)
      VALUES (?2, ?3, 'set', ?4, ?1, 'waiting', ?1)
    ON CONFLICT(device_id) DO UPDATE SET user_id = ?3, action = 'set', payload = ?4, version = ${NEXT}, status = 'waiting', problem = NULL, free_gb = NULL, updated_at = ?1`)
    .bind(now, deviceId, userId, JSON.stringify(payload));
}

/** Leaves a TV out: it's told to forget the share if it ever fetched one. */
function offStmt(env, userId, deviceId, now) {
  return env.DB.prepare(`INSERT INTO network_share_devices (device_id, user_id, action, version, status, updated_at) VALUES (?2, ?3, 'off', ?1, 'off', ?1)
    ON CONFLICT(device_id) DO UPDATE SET payload = NULL, problem = NULL, free_gb = NULL, version = ${NEXT}, updated_at = ?1,
      action = CASE WHEN sent_at IS NULL THEN 'off' ELSE 'remove' END, status = CASE WHEN sent_at IS NULL THEN 'off' ELSE 'waiting' END
    WHERE action NOT IN ('off', 'remove')`).bind(now, deviceId, userId);
}

const liveDevices = async (env, userId) =>
  (await env.DB.prepare('SELECT id, name, pubkey, takes_share FROM devices WHERE user_id = ?1 AND revoked_at IS NULL ORDER BY created_at').bind(userId).all()).results;
const hasShare = (env, userId) => env.DB.prepare('SELECT updated_at FROM network_share WHERE user_id = ?1').bind(userId).first();

// ---------------------------------------------------------------- device side

/** What the TV should do about the share, or null. Only asked for by apps that can take one. */
export async function shareForTv(env, d) {
  await env.DB.prepare('UPDATE devices SET takes_share = 1 WHERE id = ?1 AND takes_share = 0').bind(d.id).run();
  const r = await env.DB.prepare(`SELECT action, payload, version, sent_at FROM network_share_devices WHERE device_id = ?1 AND user_id = ?2 AND status = 'waiting'`)
    .bind(d.id, d.user_id).first();
  if (!r) return null;
  if (r.payload && !r.sent_at) await env.DB.prepare('UPDATE network_share_devices SET sent_at = ?1 WHERE device_id = ?2').bind(Date.now(), d.id).run();
  return { version: r.version, action: r.action, ...(r.payload ? { payload: JSON.parse(r.payload) } : {}) };
}

export async function handleShareTvApi(request, env, p) {
  if (p !== '/api/tv/share/ack') return null;
  if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405);
  const d = await deviceFor(request, env);
  if (!d) return json({ error: 'This device is not linked.' }, 401);
  if (d.status !== 'active') return json({ error: 'This account is suspended.' }, 403);
  const b = await body(request);
  const version = Number(b?.version) || 0;
  const row = await env.DB.prepare('SELECT action FROM network_share_devices WHERE device_id = ?1 AND version = ?2').bind(d.id, version).first();
  if (!row) return json({ ok: true, stale: true }); // something newer is waiting, or it's gone
  const now = Date.now();
  if (row.action === 'off') return json({ ok: true, stale: true });
  if (row.action === 'remove') {
    if (!b?.ok) return json({ ok: true });
    // Forgotten. While the account still has a share, the TV stays left out; otherwise nothing is left to remember.
    await env.DB.prepare(`UPDATE network_share_devices SET action = 'off', status = 'off', sent_at = NULL, updated_at = ?1 WHERE device_id = ?2 AND version = ?3`).bind(now, d.id, version).run();
    if (!(await hasShare(env, d.user_id))) await env.DB.prepare(`DELETE FROM network_share_devices WHERE device_id = ?1 AND version = ?2`).bind(d.id, version).run();
    return json({ ok: true });
  }
  const free = Number(b?.freeGb);
  await env.DB.prepare(`UPDATE network_share_devices SET status = ?1, problem = ?2, free_gb = ?3, payload = NULL, updated_at = ?4 WHERE device_id = ?5 AND version = ?6`)
    .bind(b?.ok ? 'works' : 'failed', b?.ok ? null : clip(b?.problem, 200) || 'it couldn’t be used', b?.ok && Number.isFinite(free) && free >= 0 ? Math.floor(free) : null, now, d.id, version).run();
  return json({ ok: true });
}

// ---------------------------------------------------------------- account side

/** For /api/account/manage: whether there's a share, and how each TV is doing with it. */
export async function shareSummary(env, userId) {
  await env.DB.prepare(`DELETE FROM network_share_devices WHERE user_id = ?1 AND device_id NOT IN (SELECT id FROM devices WHERE user_id = ?1 AND revoked_at IS NULL)`).bind(userId).run();
  const [share, devs, rows] = await Promise.all([hasShare(env, userId), liveDevices(env, userId),
    env.DB.prepare('SELECT device_id, action, status, problem, free_gb, updated_at FROM network_share_devices WHERE user_id = ?1').bind(userId).all()]);
  const by = new Map(rows.results.map((r) => [r.device_id, r]));
  return {
    set: Boolean(share), updatedAt: share?.updated_at || null,
    devices: devs.map((d) => {
      const r = by.get(d.id);
      return { deviceId: d.id, takes: Boolean(d.takes_share), action: r?.action || null, status: r?.status || (share ? 'needs' : 'none'),
        problem: r?.problem || null, freeGb: r?.free_gb ?? null, updatedAt: r?.updated_at || null };
    }),
  };
}

export async function shareVault(env, user) {
  const r = await env.DB.prepare('SELECT vault FROM network_share WHERE user_id = ?1').bind(user.id).first();
  return json({ vault: r?.vault || null });
}

const BAD = { error: "The network share wasn't locked correctly. Reload the page and try again." };

export async function shareSave(request, env, user) {
  const b = await body(request);
  const seals = Array.isArray(b?.seals) ? b.seals.slice(0, 50) : [];
  if (!vaultOk(b?.vault) || seals.some((s) => !sealedOk(s?.payload))) return json(BAD, 400);
  const sealed = new Map(seals.map((s) => [String(s.deviceId || ''), s.payload]));
  const off = new Set((Array.isArray(b?.off) ? b.off : []).map(String));
  const now = Date.now();
  const stmts = [env.DB.prepare(`INSERT INTO network_share (user_id, vault, updated_at) VALUES (?1, ?2, ?3)
    ON CONFLICT(user_id) DO UPDATE SET vault = ?2, updated_at = ?3`).bind(user.id, b.vault, now)];
  for (const d of await liveDevices(env, user.id)) {
    if (off.has(d.id)) stmts.push(offStmt(env, user.id, d.id, now));
    else if (sealed.has(d.id)) stmts.push(setStmt(env, user.id, d.id, sealed.get(d.id), now));
    // A TV linked while the page was open: without a row it's listed as still needing its copy.
    else stmts.push(env.DB.prepare('DELETE FROM network_share_devices WHERE device_id = ?1').bind(d.id));
  }
  await env.DB.batch(stmts);
  return json({ ok: true });
}

export async function shareDevice(request, env, user) {
  const b = await body(request);
  const id = clip(b?.deviceId, 40);
  if (!(await liveDevices(env, user.id)).some((d) => d.id === id)) return json({ error: 'That device is no longer in your account.' }, 404);
  if (!(await hasShare(env, user.id))) return json({ error: 'Your account has no network share any more.' }, 404);
  if (!b?.on) { await offStmt(env, user.id, id, Date.now()).run(); return json({ ok: true }); }
  if (!sealedOk(b?.payload)) return json(BAD, 400);
  await setStmt(env, user.id, id, b.payload, Date.now()).run();
  return json({ ok: true });
}

/** Asks a TV that has the share to try it again. */
export async function shareTest(request, env, user) {
  const b = await body(request);
  const r = await env.DB.prepare(`UPDATE network_share_devices SET action = 'test', status = 'waiting', problem = NULL, version = ${NEXT}, updated_at = ?1
      WHERE device_id = ?2 AND user_id = ?3 AND status IN ('works', 'failed')`).bind(Date.now(), clip(b?.deviceId, 40), user.id).run();
  return json({ ok: true, asked: Boolean(r.meta?.changes) });
}

export async function shareRemove(env, user) {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM network_share WHERE user_id = ?1').bind(user.id),
    env.DB.prepare('DELETE FROM network_share_devices WHERE user_id = ?1 AND sent_at IS NULL').bind(user.id),
    env.DB.prepare(`UPDATE network_share_devices SET action = 'remove', status = 'waiting', payload = NULL, problem = NULL, free_gb = NULL, version = ${NEXT}, updated_at = ?1
      WHERE user_id = ?2 AND action != 'remove'`).bind(now, user.id),
  ]);
  return json({ ok: true });
}
