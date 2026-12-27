// Account profiles (1.15.0): the account's playlists go to profiles, profiles hide what they shouldn't see, and profiles
// go to devices. A device gets a playlist when any of its profiles has it (reconcile turns the assignments into the
// playlist_targets rows that devices already pick up from /api/tv/inbox).
//
// Device side (Bearer token):
//   POST /api/tv/report    {v:2, pubkey, profiles:[{id,name,kids,parent,color,pin}], visibility:{localProfileId:{playlistId:vis}}}
//                          the first time: the device's profiles are merged into the account by name → {profileMap}
//   GET  /api/tv/inbox?ph= also returns the device's profiles when they changed (see playlists.js)
//   POST /api/tv/catalog   {playlistId, live:[{n,c,ch:[[id,name]…]}], movie:[[n,c]…], series:[[n,c]…]}
//   POST /api/tv/playing   {playing, playlistId, playlistName, profileId, profileName, startedAt} → {stop}
//   POST /api/tv/visibility {profiles:[{id, changedAt, playlists:{playlistId:{hidden:{live,movie,series}, channels}}}]}
//                          what each profile hid on the device since linking (Dec 7, 2026) → {profiles:[{id, applied}]}
// Account side (signed in):
//   GET  /api/account/manage                  playlists, profiles, devices (with Watching now), pending logins
//   GET  /api/account/catalog?playlist=       one playlist's categories and channels, for a profile's visibility
//   POST /api/account/profiles/save           {id?, name, kids, parent, color, pin?, playlists:[], devices:[], pins:{id:pin}}
//   POST /api/account/profiles/remove         {id}
//   POST /api/account/profiles/visibility     {profileId, playlistId, data}
//   POST /api/account/devices/profiles        {deviceId, profiles:[]}
//   POST /api/account/devices/stop            {deviceId}
//   POST /api/account/vault/key               {credentialId, wrapped}
// What's being watched is never sent: Watching now has only the playlist, profile, device and start time.

import { shareSummary } from './share.js';
import { addressRewrite } from './reseller.js';
import { setupStatus } from './setup.js';
import { json, body, randomToken, sha256hex } from './auth.js';
import { deviceFor, deviceLimit } from './devices.js';
import { historySummary } from './history.js';
import { carryFixes, mapForNames } from './maps.js';

const clip = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const PIN = /^[0-9a-f]{8,64}:[0-9a-f]{64}$/;
const CATALOG_MAX = 1_900_000;
const PLAYING_FRESH = 45_000; // a device reports every 15 s while playing
const VIS_MAX = 400_000;

function strList(a, n = 5000, len = 200) {
  return Array.isArray(a) ? a.slice(0, n).map((x) => clip(String(x ?? ''), len)).filter(Boolean) : [];
}
/** A visibility record, cleaned: {hidden:{live,movie,series}, channels, allowed:{live,movie,series}}. */
export function cleanVis(v) {
  const kinds = (o) => ({ live: strList(o?.live), movie: strList(o?.movie), series: strList(o?.series) });
  return { hidden: kinds(v?.hidden), channels: strList(v?.channels, 20000), allowed: kinds(v?.allowed) };
}
const visEmpty = (v) => !v.channels.length && ['live', 'movie', 'series'].every((k) => !v.hidden[k].length && !v.allowed[k].length);

// ---------------------------------------------------------------- reconcile

/**
 * Brings playlist_targets in line with the assignments, for the account's devices that use account profiles (1.15.0+).
 * New (playlist, device) pairs wait for the login to be locked for that device in the browser ('needs_login'), or for
 * the app to be updated ('needs_update'). Returns the pairs waiting for a login.
 */
export async function reconcile(env, userId) {
  const devs = (await env.DB.prepare('SELECT id, pubkey FROM devices WHERE user_id = ?1 AND revoked_at IS NULL AND managed_at IS NOT NULL')
    .bind(userId).all()).results;
  const managed = new Map(devs.map((d) => [d.id, d]));
  const want = new Map(); // "pl|dev" → [profileIds]
  const rows = (await env.DB.prepare(
    `SELECT dp.device_id, pp.playlist_id, dp.profile_id FROM device_profiles dp
       JOIN profile_playlists pp ON pp.profile_id = dp.profile_id
       JOIN account_playlists p ON p.id = pp.playlist_id AND p.removing = 0
      WHERE dp.user_id = ?1 ORDER BY dp.profile_id`
  ).bind(userId).all()).results;
  for (const r of rows) {
    if (!managed.has(r.device_id)) continue;
    const k = r.playlist_id + '|' + r.device_id;
    if (!want.has(k)) want.set(k, []);
    want.get(k).push(r.profile_id);
  }
  const have = (await env.DB.prepare('SELECT playlist_id, device_id, profiles, action, status FROM playlist_targets WHERE user_id = ?1')
    .bind(userId).all()).results;
  const now = Date.now();
  const stmts = [];
  const seen = new Set();
  for (const t of have) {
    if (!managed.has(t.device_id)) continue; // older apps keep what 1.14.0 sent them
    const k = t.playlist_id + '|' + t.device_id;
    seen.add(k);
    const profs = want.get(k);
    const onDevice = t.action === 'remove' || t.action === 'update' || (t.action === 'add' && t.status === 'done');
    if (!profs) {
      if (t.action === 'remove') continue;
      stmts.push(onDevice
        ? env.DB.prepare(`UPDATE playlist_targets SET action = 'remove', payload = NULL, version = version + 1, status = 'waiting', error = NULL,
            updated_at = ?1 WHERE playlist_id = ?2 AND device_id = ?3`).bind(now, t.playlist_id, t.device_id)
        : env.DB.prepare('DELETE FROM playlist_targets WHERE playlist_id = ?1 AND device_id = ?2').bind(t.playlist_id, t.device_id));
      continue;
    }
    const pj = JSON.stringify(profs);
    if (t.action === 'remove') {
      // Still on the device: keep it, for these profiles.
      stmts.push(env.DB.prepare(`UPDATE playlist_targets SET action = 'update', profiles = ?1, version = version + 1, status = 'waiting',
        error = NULL, updated_at = ?2 WHERE playlist_id = ?3 AND device_id = ?4`).bind(pj, now, t.playlist_id, t.device_id));
    } else if (t.profiles !== pj) {
      stmts.push(onDevice && t.status !== 'needs_login'
        ? env.DB.prepare(`UPDATE playlist_targets SET action = 'update', profiles = ?1, version = version + 1, status = 'waiting', error = NULL,
            updated_at = ?2 WHERE playlist_id = ?3 AND device_id = ?4`).bind(pj, now, t.playlist_id, t.device_id)
        : env.DB.prepare('UPDATE playlist_targets SET profiles = ?1, version = version + 1, updated_at = ?2 WHERE playlist_id = ?3 AND device_id = ?4')
          .bind(pj, now, t.playlist_id, t.device_id));
    }
  }
  for (const [k, profs] of want) {
    if (seen.has(k)) continue;
    const [pl, dev] = k.split('|');
    stmts.push(env.DB.prepare(
      `INSERT INTO playlist_targets (playlist_id, device_id, user_id, profiles, action, payload, version, status, error, updated_at)
       VALUES (?1, ?2, ?3, ?4, 'add', NULL, 1, ?5, NULL, ?6)`
    ).bind(pl, dev, userId, JSON.stringify(profs), managed.get(dev).pubkey ? 'needs_login' : 'needs_update', now));
  }
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
  return pendingLogins(env, userId);
}

/** (playlist, device) pairs waiting for the login to be locked for the device in the browser. */
export async function pendingLogins(env, userId) {
  return (await env.DB.prepare(
    `SELECT t.playlist_id, t.device_id, d.pubkey, d.name AS device_name, p.name AS playlist_name, (p.vault IS NOT NULL) AS kept
       FROM playlist_targets t JOIN devices d ON d.id = t.device_id JOIN account_playlists p ON p.id = t.playlist_id
      WHERE t.user_id = ?1 AND t.status = 'needs_login' AND d.revoked_at IS NULL AND d.pubkey IS NOT NULL`
  ).bind(userId).all()).results.map((r) => ({
    playlistId: r.playlist_id, deviceId: r.device_id, pubkey: r.pubkey, device: r.device_name, playlist: r.playlist_name, kept: Boolean(r.kept),
  }));
}

// ---------------------------------------------------------------- device side

async function tvDevice(request, env) {
  const d = await deviceFor(request, env);
  if (!d) return [null, json({ error: 'This device is not linked.' }, 401)];
  if (d.status !== 'active') return [null, json({ error: 'This account is suspended.' }, 403)];
  return [d, null];
}

export function reportedProfilesFor(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 20).map((p) => ({
    id: clip(String(p?.id ?? ''), 60), name: clip(p?.name, 40) || 'Profile', kids: Boolean(p?.kids), parent: Boolean(p?.parent),
    color: Math.max(0, Math.min(20, Number(p?.color) || 0)), pin: typeof p?.pin === 'string' && PIN.test(p.pin) ? p.pin : null,
  })).filter((p) => p.id);
}

/**
 * The first report from a 1.15.0+ device: its profiles become account profiles (same name = same profile), they're put
 * on this device, and what 1.14.0 sent it becomes those profiles' playlists, so nothing changes on the device.
 * A device with only the untouched starting profile ("Me") and nothing from the account adds no profile.
 */
export async function mergeDevice(env, d, reported, visibility) {
  const legacy = (await env.DB.prepare(`SELECT t.playlist_id, t.profiles FROM playlist_targets t JOIN account_playlists p ON p.id = t.playlist_id
      WHERE t.device_id = ?1 AND t.action != 'remove' AND p.removing = 0`).bind(d.id).all()).results;
  const lone = reported.length === 1 && reported[0].name === 'Me' && !reported[0].kids && !reported[0].pin;
  const map = {};
  const now = Date.now();
  if (!(lone && !legacy.length)) {
    const acct = (await env.DB.prepare('SELECT id, name, pin, sort FROM profiles WHERE user_id = ?1').bind(d.user_id).all()).results;
    let sort = acct.reduce((m, p) => Math.max(m, p.sort), 0);
    const stmts = [];
    for (const p of reported) {
      const same = acct.find((a) => a.name.toLowerCase() === p.name.toLowerCase());
      if (same) {
        map[p.id] = same.id;
        if (!same.pin && p.pin) stmts.push(env.DB.prepare('UPDATE profiles SET pin = ?1, updated_at = ?2 WHERE id = ?3').bind(p.pin, now, same.id));
      } else {
        const id = randomToken(12);
        map[p.id] = id;
        acct.push({ id, name: p.name, pin: p.pin, sort: ++sort });
        stmts.push(env.DB.prepare(`INSERT INTO profiles (id, user_id, name, kids, parent, color, pin, sort, created_at, updated_at)
          VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)`).bind(id, d.user_id, p.name, p.kids ? 1 : 0, p.parent ? 1 : 0, p.color, p.pin, sort, now));
      }
      stmts.push(env.DB.prepare('INSERT OR IGNORE INTO device_profiles (device_id, profile_id, user_id) VALUES (?1, ?2, ?3)')
        .bind(d.id, map[p.id], d.user_id));
    }
    const mine = new Set((await env.DB.prepare('SELECT id FROM account_playlists WHERE user_id = ?1').bind(d.user_id).all()).results.map((r) => r.id));
    for (const t of legacy) {
      const ids = t.profiles ? JSON.parse(t.profiles).map((x) => map[x]).filter(Boolean) : Object.values(map);
      for (const pid of ids) {
        stmts.push(env.DB.prepare('INSERT OR IGNORE INTO profile_playlists (profile_id, playlist_id, user_id) VALUES (?1, ?2, ?3)')
          .bind(pid, t.playlist_id, d.user_id));
      }
    }
    // What each profile hid on the device (or, for Kids, could see) in the account's playlists, unless the account
    // already says otherwise for that profile.
    for (const [local, perPl] of Object.entries(visibility && typeof visibility === 'object' ? visibility : {})) {
      if (!map[local] || !perPl || typeof perPl !== 'object') continue;
      for (const [pl, v] of Object.entries(perPl)) {
        if (!mine.has(pl)) continue;
        const vis = cleanVis(v);
        if (visEmpty(vis)) continue;
        stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO profile_visibility (profile_id, playlist_id, user_id, data, updated_at)
          VALUES (?1, ?2, ?3, ?4, ?5)`).bind(map[local], pl, d.user_id, JSON.stringify(vis), now));
      }
    }
    for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
  }
  await env.DB.prepare('UPDATE devices SET managed_at = ?1 WHERE id = ?2').bind(now, d.id).run();
  await reconcile(env, d.user_id);
  return map;
}

/** The profiles on device [deviceId], in the account's order, as the device needs them; and their hash. */
export async function deviceProfiles(env, deviceId) {
  let ps = (await env.DB.prepare(
    `SELECT p.id, p.name, p.kids, p.parent, p.color, p.pin FROM device_profiles dp JOIN profiles p ON p.id = dp.profile_id
      WHERE dp.device_id = ?1 ORDER BY p.sort, p.created_at`
  ).bind(deviceId).all()).results;
  // Nov 22, 2026 (beta request): grown-up PINs are optional, so a Kids profile goes to devices straight away.
  const ids = ps.map((p) => p.id);
  const pls = ids.length ? (await env.DB.prepare(
    `SELECT pp.profile_id, pp.playlist_id FROM profile_playlists pp JOIN account_playlists a ON a.id = pp.playlist_id AND a.removing = 0
      WHERE pp.profile_id IN (SELECT profile_id FROM device_profiles WHERE device_id = ?1)`
  ).bind(deviceId).all()).results : [];
  const vis = ids.length ? (await env.DB.prepare(
    'SELECT profile_id, playlist_id, data FROM profile_visibility WHERE profile_id IN (SELECT profile_id FROM device_profiles WHERE device_id = ?1)'
  ).bind(deviceId).all()).results : [];
  const list = ps.map((p) => {
    const mine = pls.filter((x) => x.profile_id === p.id).map((x) => x.playlist_id).sort();
    const v = {};
    for (const r of vis) if (r.profile_id === p.id && mine.includes(r.playlist_id)) v[r.playlist_id] = JSON.parse(r.data);
    return { id: p.id, name: p.name, kids: Boolean(p.kids), parent: Boolean(p.parent), color: p.color, pin: p.pin || '', playlists: mine, visibility: v };
  });
  return { list, hash: (await sha256hex(JSON.stringify(list))).slice(0, 24) };
}

async function tvCatalog(request, env) {
  const [d, no] = await tvDevice(request, env); if (no) return no;
  const text = await request.text();
  if (text.length > CATALOG_MAX) return json({ error: 'Too big.' }, 413);
  let b; try { b = JSON.parse(text); } catch { return json({ error: 'Not JSON.' }, 400); }
  const pl = clip(b?.playlistId, 40);
  const own = await env.DB.prepare('SELECT 1 FROM account_playlists WHERE id = ?1 AND user_id = ?2').bind(pl, d.user_id).first();
  if (!own) return json({ ok: true, ignored: true });
  const cats = (a) => (Array.isArray(a) ? a.slice(0, 3000).map((x) => [clip(String(x?.[0] ?? ''), 200), Number(x?.[1]) || 0]).filter((x) => x[0]) : []);
  const live = Array.isArray(b?.live) ? b.live.slice(0, 3000).map((g) => ({
    n: clip(String(g?.n ?? ''), 200), c: Number(g?.c) || 0,
    ch: Array.isArray(g?.ch) ? g.ch.slice(0, 5000).map((x) => [clip(String(x?.[0] ?? ''), 120), clip(String(x?.[1] ?? ''), 120)]).filter((x) => x[0]) : [],
  })).filter((g) => g.n) : [];
  const data = JSON.stringify({ live, movie: cats(b?.movie), series: cats(b?.series), device: d.name });
  // Nov 29, 2026: a catalog like a shared map's uses that map.
  const mapId = await mapForNames(env, live.map((g) => g.n)).catch(() => null);
  // Dec 3, 2026: channel ids that changed keep their map fixes (see carryFixes).
  const prev = await env.DB.prepare('SELECT data, seen FROM playlist_catalogs WHERE playlist_id = ?1').bind(pl).first();
  if (prev?.data) await carryFixes(env, pl, prev.data, live).catch(() => {});
  await env.DB.prepare(`INSERT INTO playlist_catalogs (playlist_id, user_id, data, updated_at, map_id) VALUES (?1, ?2, ?3, ?4, ?5)
    ON CONFLICT(playlist_id) DO UPDATE SET data = ?3, updated_at = ?4, map_id = ?5`).bind(pl, d.user_id, data, Date.now(), mapId).run();
  if (prev?.data) await hideNewCategories(env, d.user_id, pl, prev.data, JSON.parse(data), prev.seen).catch(() => {});
  return json({ ok: true });
}

/** The category names of each kind in a catalog: {live, movie, series}. */
function catalogNames(c) {
  return {
    live: (c?.live || []).map((g) => g?.n).filter(Boolean),
    movie: (c?.movie || []).map((x) => x?.[0]).filter(Boolean),
    series: (c?.series || []).map((x) => x?.[0]).filter(Boolean),
  };
}

/**
 * Dec 16, 2026 (owner): categories new in playlist [pl] since its last catalog are hidden for the profiles with "New
 * categories start hidden" that see it. The account's change is newer than anything the TVs had, so they take it.
 */
export async function hideNewCategories(env, userId, pl, prevData, next, seenData) {
  let prev; try { prev = typeof prevData === 'string' ? JSON.parse(prevData) : prevData; } catch { return 0; }
  let seen; try { seen = seenData ? JSON.parse(seenData) : null; } catch { seen = null; }
  const was = catalogNames(prev), now = catalogNames(next);
  const added = {};
  const everSeen = {};
  let any = false;
  for (const k of ['live', 'movie', 'series']) {
    // Dec 21, 2026: "new" means never listed before, not just missing from the last catalog (a category that drops
    // out of one load and comes back was hidden as new).
    const old = new Set([...(seen?.[k] || []), ...was[k]]);
    // A kind the old catalog didn't have at all (movies switched on later) isn't "new categories".
    added[k] = old.size ? now[k].filter((n) => !old.has(n)) : [];
    everSeen[k] = [...new Set([...old, ...now[k]])].slice(-5000);
    if (added[k].length) any = true;
  }
  await env.DB.prepare('UPDATE playlist_catalogs SET seen = ?1 WHERE playlist_id = ?2').bind(JSON.stringify(everSeen), pl).run().catch(() => {});
  if (!any) return 0;
  // Live categories' channel ids, so a category holding channels the profile saved isn't hidden.
  const liveIds = new Map((next?.live || []).map((g) => [g?.n, (g?.ch || []).map((c) => String(c?.[0]))]));
  const profs = (await env.DB.prepare(`SELECT p.id FROM profiles p JOIN profile_playlists pp ON pp.profile_id = p.id
      WHERE p.user_id = ?1 AND p.hide_new = 1 AND p.kids = 0 AND pp.playlist_id = ?2`).bind(userId, pl).all()).results;
  const at = Date.now();
  const stmts = [];
  for (const { id } of profs) {
    const row = await env.DB.prepare('SELECT data FROM profile_visibility WHERE profile_id = ?1 AND playlist_id = ?2').bind(id, pl).first();
    let cur; try { cur = row ? JSON.parse(row.data) : null; } catch { cur = null; }
    const vis = cleanVis(cur);
    // Dec 21, 2026: channels this profile saved in My List or a list (in this playlist).
    const lists = await env.DB.prepare('SELECT data FROM profile_lists WHERE profile_id = ?1').bind(id).first();
    const saved = new Set();
    try {
      const l = lists ? JSON.parse(lists.data) : {};
      for (const k of [...(l.favorites || []), ...(l.lists || []).flatMap((x) => x?.keys || [])]) {
        if (typeof k === 'string' && k.startsWith(pl + ':')) saved.add(k.slice(pl.length + 1));
      }
    } catch { /* no lists */ }
    let changed = false;
    for (const k of ['live', 'movie', 'series']) {
      const have = new Set(vis.hidden[k]);
      for (const n of added[k]) {
        if (have.has(n)) continue;
        if (k === 'live' && (liveIds.get(n) || []).some((c) => saved.has(c))) continue;
        vis.hidden[k].push(n); changed = true;
      }
    }
    if (!changed) continue;
    stmts.push(env.DB.prepare(`INSERT INTO profile_visibility (profile_id, playlist_id, user_id, data, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
      ON CONFLICT(profile_id, playlist_id) DO UPDATE SET data = ?4, updated_at = ?5`).bind(id, pl, userId, JSON.stringify(vis), at));
  }
  if (stmts.length) await env.DB.batch(stmts);
  return stmts.length;
}

/** Dec 16, 2026: turns "New categories start hidden" on or off for a (grown-up) profile. */
export async function profileHideNew(request, env, user) {
  const b = await body(request);
  const id = clip(b?.profileId, 40);
  const p = await env.DB.prepare('SELECT kids FROM profiles WHERE id = ?1 AND user_id = ?2').bind(id, user.id).first();
  if (!p) return json({ error: 'That profile is no longer in your account.' }, 404);
  if (p.kids) return json({ error: 'A Kids profile only ever sees the categories you allow.' }, 400);
  await env.DB.prepare('UPDATE profiles SET hide_new = ?1, updated_at = ?2 WHERE id = ?3').bind(b?.on ? 1 : 0, Date.now(), id).run();
  return json({ ok: true, hideNew: Boolean(b?.on) });
}

async function tvPlaying(request, env) {
  const [d, no] = await tvDevice(request, env); if (no) return no;
  const b = await body(request);
  const now = Date.now();
  const row = await env.DB.prepare('SELECT stop_at FROM devices WHERE id = ?1').bind(d.id).first();
  const stop = Boolean(row?.stop_at);
  if (!b?.playing || stop) {
    await env.DB.prepare('UPDATE devices SET playing = NULL, playing_at = NULL, stop_at = NULL, last_seen = ?1 WHERE id = ?2').bind(now, d.id).run();
    return json({ ok: true, stop });
  }
  const playing = {
    playlistId: clip(b.playlistId, 40) || null, playlist: clip(b.playlistName, 60) || 'A playlist',
    profileId: clip(b.profileId, 60) || null, profile: clip(b.profileName, 40) || null,
    since: Math.min(now, Number(b.startedAt) || now),
  };
  await env.DB.prepare('UPDATE devices SET playing = ?1, playing_at = ?2, last_seen = ?2 WHERE id = ?3').bind(JSON.stringify(playing), now, d.id).run();
  return json({ ok: true, stop: false });
}

/**
 * Dec 16, 2026 (owner): the provider refused a stream with HTTP 458 (the subscription's streams are all in use). Which
 * other devices of this account are playing that playlist now (name and profile, never what), and with stop: true, asks
 * them to stop (as Watching now › Stop stream does). They stop at their next check, within about 15 s.
 */
async function tvInUse(request, env) {
  const [d, no] = await tvDevice(request, env); if (no) return no;
  const b = await body(request);
  const pl = clip(b?.playlistId, 40);
  const now = Date.now();
  const rows = (await env.DB.prepare(`SELECT id, name, playing, stop_at FROM devices
      WHERE user_id = ?1 AND id <> ?2 AND revoked_at IS NULL AND playing IS NOT NULL AND playing_at > ?3`)
    .bind(d.user_id, d.id, now - PLAYING_FRESH).all()).results;
  const others = [];
  for (const r of rows) {
    let pg; try { pg = JSON.parse(r.playing); } catch { continue; }
    if (!pl || pg?.playlistId !== pl) continue;
    others.push({ id: r.id, name: r.name || 'Another device', profile: pg.profile || null, stopping: Boolean(r.stop_at) });
  }
  let stopped = 0;
  if (b?.stop && others.length) {
    await env.DB.batch(others.map((o) => env.DB.prepare('UPDATE devices SET stop_at = ?1 WHERE id = ?2 AND user_id = ?3 AND playing IS NOT NULL').bind(now, o.id, d.user_id)));
    stopped = others.length;
  }
  return json({ ok: true, others: others.map(({ name, profile, stopping }) => ({ name, profile, stopping: stopping || Boolean(b?.stop) })), stopped });
}

const SEALED_MAX = 4000;
const sealedEnv = (x) => x && typeof x === 'object' && x.v === 1 && typeof x.epk === 'string' && typeof x.iv === 'string' && typeof x.ct === 'string'
  && JSON.stringify(x).length <= SEALED_MAX;

/** Every playlist on this device (1.15.1): replaces what it reported before. */
async function tvPlaylists(request, env) {
  const [d, no] = await tvDevice(request, env); if (no) return no;
  const b = await body(request);
  const list = Array.isArray(b?.playlists) ? b.playlists.slice(0, 100) : [];
  const now = Date.now();
  const stmts = [env.DB.prepare('DELETE FROM device_playlists WHERE device_id = ?1').bind(d.id)];
  for (const x of list) {
    const id = clip(String(x?.id ?? ''), 60);
    if (!id) continue;
    stmts.push(env.DB.prepare(`INSERT OR REPLACE INTO device_playlists (device_id, local_id, user_id, name, type, enabled, live, vod, remote_id, sealed, updated_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`).bind(d.id, id, d.user_id, clip(x?.name, 60) || 'Playlist', x?.type === 'm3u' ? 'm3u' : 'xtream',
      x?.enabled === false ? 0 : 1, x?.live === false ? 0 : 1, x?.vod === false ? 0 : 1, clip(x?.remoteId, 40) || null,
      sealedEnv(x?.sealed) ? JSON.stringify(x.sealed) : null, now));
  }
  await env.DB.batch(stmts);
  return json({ ok: true });
}

/**
 * Dec 7, 2026: what each profile hides on a device, sent every half hour or so when it changed there, so the website's
 * "What each profile sees" matches the TV. The most recent change wins: a profile's hides on the device replace the
 * account's for the playlists it sent, unless the account changed after (then the device takes the account's). A Kids
 * profile's allowed categories stay as the account has them.
 */
async function tvVisibility(request, env) {
  const [d, no] = await tvDevice(request, env); if (no) return no;
  const text = await request.text();
  if (text.length > VIS_MAX * 4) return json({ error: 'Too many items. Hide whole categories instead of single channels.' }, 413);
  let b; try { b = JSON.parse(text); } catch { return json({ error: 'Not JSON.' }, 400); }
  const sent = Array.isArray(b?.profiles) ? b.profiles.slice(0, 20) : [];
  const onDevice = new Set((await env.DB.prepare('SELECT profile_id FROM device_profiles WHERE device_id = ?1').bind(d.id).all()).results.map((r) => r.profile_id));
  const ownPls = new Set((await env.DB.prepare('SELECT id FROM account_playlists WHERE user_id = ?1 AND removing = 0').bind(d.user_id).all()).results.map((r) => r.id));
  const now = Date.now();
  const out = [];
  const stmts = [];
  for (const s of sent) {
    const pid = clip(s?.id, 40);
    if (!onDevice.has(pid)) { out.push({ id: pid, applied: false, reason: 'not on this device' }); continue; }
    // A device clock that runs ahead can't make its change newer than now.
    const at = Math.min(Number(s?.changedAt) || 0, now);
    const pls = s?.playlists && typeof s.playlists === 'object' ? Object.entries(s.playlists).filter(([pl]) => ownPls.has(pl)).slice(0, 50) : [];
    const rows = new Map((await env.DB.prepare('SELECT playlist_id, data, updated_at FROM profile_visibility WHERE profile_id = ?1 AND user_id = ?2')
      .bind(pid, d.user_id).all()).results.map((r) => [r.playlist_id, r]));
    // All or nothing per profile: if the account changed any of these playlists after the device did, the account wins.
    if (!at || pls.some(([pl]) => (rows.get(pl)?.updated_at || 0) >= at)) { out.push({ id: pid, applied: false, reason: 'the account changed after' }); continue; }
    let size = 0;
    const mine = [];
    for (const [pl, v] of pls) {
      const cur = rows.get(pl);
      const prev = cur ? (() => { try { return JSON.parse(cur.data); } catch { return null; } })() : null;
      const vis = cleanVis({ hidden: v?.hidden, channels: v?.channels, allowed: prev?.allowed });
      if (!cur && visEmpty(vis)) continue; // nothing hidden and nothing saved: nothing to keep
      const data = JSON.stringify(vis);
      size += data.length;
      if (cur && cur.data === data) continue;
      mine.push(env.DB.prepare(`INSERT INTO profile_visibility (profile_id, playlist_id, user_id, data, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
        ON CONFLICT(profile_id, playlist_id) DO UPDATE SET data = ?4, updated_at = ?5`).bind(pid, pl, d.user_id, data, at));
    }
    if (size > VIS_MAX * 4) { out.push({ id: pid, applied: false, reason: 'too many items' }); continue; }
    stmts.push(...mine);
    out.push({ id: pid, applied: true });
  }
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
  return json({ ok: true, profiles: out });
}

export async function handleProfileTvApi(request, env, p) {
  if (p === '/api/tv/visibility' && request.method === 'POST') return tvVisibility(request, env);
  if (p === '/api/tv/playlists' && request.method === 'POST') return tvPlaylists(request, env);
  if (p === '/api/tv/catalog' && request.method === 'POST') return tvCatalog(request, env);
  if (p === '/api/tv/playing' && request.method === 'POST') return tvPlaying(request, env);
  if (p === '/api/tv/in-use' && request.method === 'POST') return tvInUse(request, env);
  return null;
}

// ---------------------------------------------------------------- account side

export async function manage(env, user) {
  const uid = user.id;
  // Devices removed from the account no longer count.
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM playlist_targets WHERE user_id = ?1 AND device_id NOT IN (SELECT id FROM devices WHERE user_id = ?1 AND revoked_at IS NULL)`).bind(uid),
    env.DB.prepare(`DELETE FROM device_profiles WHERE user_id = ?1 AND device_id NOT IN (SELECT id FROM devices WHERE user_id = ?1 AND revoked_at IS NULL)`).bind(uid),
    env.DB.prepare(`DELETE FROM account_playlists WHERE user_id = ?1 AND removing = 1 AND id NOT IN (SELECT playlist_id FROM playlist_targets)`).bind(uid),
  ]);
  const now = Date.now();
  const [devs, pls, ts, profs, pp, dp, vis, cats, keys] = await Promise.all([
    env.DB.prepare(`SELECT id, name, model, app_version, pubkey, profiles, managed_at, last_seen, playing, playing_at, stop_at, beta_offer, beta_at FROM devices
      WHERE user_id = ?1 AND revoked_at IS NULL ORDER BY created_at`).bind(uid).all(),
    env.DB.prepare('SELECT id, name, type, updated_at, removing, live_rank, (vault IS NOT NULL) AS kept, (sealed IS NOT NULL AND vault IS NULL) AS waiting FROM account_playlists WHERE user_id = ?1 ORDER BY live_rank IS NULL, live_rank, name').bind(uid).all(),
    env.DB.prepare('SELECT playlist_id, device_id, profiles, action, status, error, updated_at FROM playlist_targets WHERE user_id = ?1').bind(uid).all(),
    env.DB.prepare('SELECT id, name, kids, parent, color, (pin IS NOT NULL) AS has_pin, sort, history_off, hide_new FROM profiles WHERE user_id = ?1 ORDER BY sort, created_at').bind(uid).all(),
    env.DB.prepare('SELECT profile_id, playlist_id FROM profile_playlists WHERE user_id = ?1').bind(uid).all(),
    env.DB.prepare('SELECT device_id, profile_id FROM device_profiles WHERE user_id = ?1').bind(uid).all(),
    env.DB.prepare('SELECT profile_id, playlist_id, data FROM profile_visibility WHERE user_id = ?1').bind(uid).all(),
    env.DB.prepare('SELECT playlist_id, updated_at FROM playlist_catalogs WHERE user_id = ?1').bind(uid).all(),
    env.DB.prepare('SELECT v.credential_id, v.wrapped, p.name FROM vault_keys v LEFT JOIN passkeys p ON p.id = v.credential_id WHERE v.user_id = ?1').bind(uid).all(),
  ]);
  const [dpl, akey, csum] = await Promise.all([
    env.DB.prepare(`SELECT device_id, local_id, name, type, enabled, live, vod, remote_id, sealed IS NOT NULL AS has_login, updated_at
      FROM device_playlists WHERE user_id = ?1 AND device_id IN (SELECT id FROM devices WHERE user_id = ?1 AND revoked_at IS NULL) ORDER BY name`).bind(uid).all(),
    env.DB.prepare('SELECT pubkey, wrapped FROM account_keys WHERE user_id = ?1').bind(uid).first(),
    env.DB.prepare(`SELECT playlist_id, updated_at, json_extract(data, '$.device') AS device, json_array_length(data, '$.live') AS live,
      (SELECT COALESCE(SUM(json_extract(value, '$.c')), 0) FROM json_each(data, '$.live')) AS channels,
      json_array_length(data, '$.movie') AS movie, json_array_length(data, '$.series') AS series FROM playlist_catalogs WHERE user_id = ?1`).bind(uid).all(),
  ]);
  return json({
    // Dec 5, 2026: provider addresses the website moves to the reseller address when it locks or sends a login.
    serverRewrite: await addressRewrite(env),
    deviceLimit: await deviceLimit(env, uid),
    devices: devs.results.map((d) => ({
      id: d.id, name: d.name, model: d.model, appVersion: d.app_version, pubkey: d.pubkey || null, managed: Boolean(d.managed_at),
      lastSeen: d.last_seen, ownProfiles: d.profiles ? JSON.parse(d.profiles) : [],
      profiles: dp.results.filter((x) => x.device_id === d.id).map((x) => x.profile_id),
      playing: d.playing && d.playing_at > now - PLAYING_FRESH ? { ...JSON.parse(d.playing), stopping: Boolean(d.stop_at) } : null,
      betaOffer: Boolean(d.beta_offer), inBeta: Boolean(d.beta_at),
    })),
    playlists: pls.results.map((p) => ({
      id: p.id, name: p.name, type: p.type, updatedAt: p.updated_at, removing: Boolean(p.removing), kept: Boolean(p.kept), accountSealed: Boolean(p.waiting), liveRank: p.live_rank ?? null,
      profiles: pp.results.filter((x) => x.playlist_id === p.id).map((x) => x.profile_id),
      catalogAt: cats.results.find((c) => c.playlist_id === p.id)?.updated_at || null,
      catalog: (({ playlist_id, ...c }) => c)(csum.results.find((c) => c.playlist_id === p.id) || { playlist_id: 0, none: true }),
      targets: ts.results.filter((t) => t.playlist_id === p.id).map((t) => ({
        deviceId: t.device_id, profiles: t.profiles ? JSON.parse(t.profiles) : null, action: t.action, status: t.status, error: t.error, updatedAt: t.updated_at,
      })),
    })),
    profiles: profs.results.map((p) => ({
      id: p.id, name: p.name, kids: Boolean(p.kids), parent: Boolean(p.parent), color: p.color, hasPin: Boolean(p.has_pin), historyOff: Boolean(p.history_off), hideNew: Boolean(p.hide_new),
      playlists: pp.results.filter((x) => x.profile_id === p.id).map((x) => x.playlist_id),
      devices: dp.results.filter((x) => x.profile_id === p.id).map((x) => x.device_id),
      visibility: Object.fromEntries(vis.results.filter((v) => v.profile_id === p.id).map((v) => [v.playlist_id, JSON.parse(v.data)])),
    })),
    vault: keys.results.map((k) => ({ credentialId: k.credential_id, wrapped: k.wrapped, name: k.name || '' })),
    passkeys: (await env.DB.prepare('SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?1').bind(uid).first())?.n || 0,
    accountKey: akey ? { pubkey: akey.pubkey, wrapped: akey.wrapped } : null,
    devicePlaylists: dpl.results.map((x) => ({
      deviceId: x.device_id, localId: x.local_id, name: x.name, type: x.type, enabled: Boolean(x.enabled), live: Boolean(x.live), vod: Boolean(x.vod),
      remoteId: x.remote_id || null, hasLogin: Boolean(x.has_login), updatedAt: x.updated_at,
    })),
    pending: await pendingLogins(env, uid),
    share: await shareSummary(env, uid),
    history: await historySummary(env, uid),
    watchHistory: Boolean((await env.DB.prepare('SELECT watch_history FROM users WHERE id = ?1').bind(uid).first())?.watch_history),
    // Nov 26, 2026: first-time setup (/start/), and each device's last channel load (to say when the TV has the channels).
    setup: await setupStatus(env, uid),
    loads: (await env.DB.prepare(`SELECT device_id, name, ok, channels, problem, at FROM device_load_status WHERE user_id = ?1`).bind(uid).all()).results
      .map((x) => ({ deviceId: x.device_id, name: x.name || '', ok: Boolean(x.ok), channels: x.channels, problem: x.problem, at: x.at })),
  });
}

export async function catalogFor(env, user, url) {
  const row = await env.DB.prepare('SELECT data, updated_at FROM playlist_catalogs WHERE playlist_id = ?1 AND user_id = ?2')
    .bind(url.searchParams.get('playlist') || '', user.id).first();
  if (!row) return json({ catalog: null });
  return json({ catalog: JSON.parse(row.data), updatedAt: row.updated_at });
}

async function ownIds(env, table, userId, ids) {
  if (!ids.length) return [];
  const r = await env.DB.prepare(`SELECT id FROM ${table} WHERE user_id = ?1`).bind(userId).all();
  const mine = new Set(r.results.map((x) => x.id));
  return ids.filter((i) => mine.has(i));
}

/** Nov 22, 2026: grown-up PINs are optional, Kids profile or not; nothing is ever missing. (Kept for callers.) */
async function missingPins() { return []; }

export async function profileSave(request, env, user) {
  const b = await body(request);
  const name = clip(b?.name, 40);
  if (!name) return json({ error: 'Give the profile a name.' }, 400);
  const kids = Boolean(b?.kids);
  const now = Date.now();
  let id = clip(b?.id, 40);
  const pins = b?.pins && typeof b.pins === 'object' ? b.pins : {};
  for (const v of Object.values(pins)) if (!(typeof v === 'string' && PIN.test(v))) return json({ error: 'A PIN wasn\'t made correctly. Reload the page.' }, 400);
  const pin = b?.pin === '' ? '' : (typeof b?.pin === 'string' && PIN.test(b.pin) ? b.pin : undefined);
  const others = (await env.DB.prepare('SELECT id, name, kids, pin FROM profiles WHERE user_id = ?1').bind(user.id).all()).results;
  if (others.some((p) => p.id !== id && p.name.toLowerCase() === name.toLowerCase())) return json({ error: `There's already a profile called ${name}.` }, 400);
  if (id && !others.some((p) => p.id === id)) return json({ error: 'That profile is no longer in your account.' }, 404);
  // Nov 22, 2026: no PIN rule for Kids profiles any more (PINs are each profile's own choice).
  const playlists = await ownIds(env, 'account_playlists', user.id, strList(b?.playlists, 100, 40));
  const managedDevs = new Set((await env.DB.prepare('SELECT id FROM devices WHERE user_id = ?1 AND revoked_at IS NULL AND managed_at IS NOT NULL')
    .bind(user.id).all()).results.map((r) => r.id));
  const devices = strList(b?.devices, 100, 40).filter((d) => managedDevs.has(d));
  const stmts = [];
  const color = Math.max(0, Math.min(5, Number(b?.color) || 0));
  if (id) {
    stmts.push(env.DB.prepare('UPDATE profiles SET name = ?1, kids = ?2, parent = ?3, color = ?4, updated_at = ?5 WHERE id = ?6')
      .bind(name, kids ? 1 : 0, !kids && b?.parent ? 1 : 0, color, now, id));
  } else {
    id = randomToken(12);
    const sort = others.length ? (await env.DB.prepare('SELECT MAX(sort) AS m FROM profiles WHERE user_id = ?1').bind(user.id).first()).m + 1 : 1;
    stmts.push(env.DB.prepare(`INSERT INTO profiles (id, user_id, name, kids, parent, color, pin, sort, created_at, updated_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, ?7, ?8, ?8)`).bind(id, user.id, name, kids ? 1 : 0, !kids && b?.parent ? 1 : 0, color, sort, now));
  }
  if (kids) stmts.push(env.DB.prepare('UPDATE profiles SET pin = NULL WHERE id = ?1').bind(id));
  else if (pin !== undefined) stmts.push(env.DB.prepare('UPDATE profiles SET pin = ?1 WHERE id = ?2').bind(pin || null, id));
  for (const [pid, v] of Object.entries(pins)) {
    if (others.some((p) => p.id === pid && !p.kids)) stmts.push(env.DB.prepare('UPDATE profiles SET pin = ?1, updated_at = ?2 WHERE id = ?3').bind(v, now, pid));
  }
  if (Array.isArray(b?.playlists)) {
    stmts.push(env.DB.prepare('DELETE FROM profile_playlists WHERE profile_id = ?1').bind(id));
    for (const pl of playlists) stmts.push(env.DB.prepare('INSERT INTO profile_playlists (profile_id, playlist_id, user_id) VALUES (?1, ?2, ?3)').bind(id, pl, user.id));
  }
  if (Array.isArray(b?.devices)) {
    stmts.push(env.DB.prepare('DELETE FROM device_profiles WHERE profile_id = ?1').bind(id));
    for (const dv of devices) stmts.push(env.DB.prepare('INSERT INTO device_profiles (device_id, profile_id, user_id) VALUES (?1, ?2, ?3)').bind(dv, id, user.id));
  }
  await env.DB.batch(stmts);
  return json({ ok: true, id, pending: await reconcile(env, user.id) });
}

export async function profileRemove(request, env, user) {
  const b = await body(request);
  const id = clip(b?.id, 40);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM profile_playlists WHERE profile_id = ?1 AND user_id = ?2').bind(id, user.id),
    env.DB.prepare('DELETE FROM device_profiles WHERE profile_id = ?1 AND user_id = ?2').bind(id, user.id),
    env.DB.prepare('DELETE FROM profile_visibility WHERE profile_id = ?1 AND user_id = ?2').bind(id, user.id),
    env.DB.prepare('DELETE FROM profiles WHERE id = ?1 AND user_id = ?2').bind(id, user.id),
  ]);
  return json({ ok: true, pending: await reconcile(env, user.id) });
}

export async function profilePin(request, env, user) {
  const b = await body(request);
  const id = clip(b?.id, 40);
  const pin = typeof b?.pin === 'string' && PIN.test(b.pin) ? b.pin : null;
  const p = await env.DB.prepare('SELECT kids FROM profiles WHERE id = ?1 AND user_id = ?2').bind(id, user.id).first();
  if (!p || p.kids) return json({ error: 'A Kids profile has no PIN.' }, 400);
  await env.DB.prepare('UPDATE profiles SET pin = ?1, updated_at = ?2 WHERE id = ?3').bind(pin, Date.now(), id).run();
  return json({ ok: true });
}

export async function profileVisibility(request, env, user) {
  if (request.method === 'GET') {
    // One profile's saved choices for one playlist, read fresh, so the editor never starts from another copy.
    const url = new URL(request.url);
    const prof = clip(url.searchParams.get('profile'), 40), pl = clip(url.searchParams.get('playlist'), 40);
    const row = await env.DB.prepare('SELECT data, updated_at FROM profile_visibility WHERE profile_id = ?1 AND playlist_id = ?2 AND user_id = ?3')
      .bind(prof, pl, user.id).first();
    return json({ profileId: prof, playlistId: pl, data: row ? JSON.parse(row.data) : null, updatedAt: row ? row.updated_at : null });
  }
  const text = await request.text();
  if (text.length > VIS_MAX) return json({ error: 'Too many items. Hide whole categories instead of single channels.' }, 413);
  let b; try { b = JSON.parse(text); } catch { return json({ error: 'Not JSON.' }, 400); }
  const prof = clip(b?.profileId, 40), pl = clip(b?.playlistId, 40);
  const ok = await env.DB.prepare(`SELECT 1 FROM profiles p, account_playlists a WHERE p.id = ?1 AND a.id = ?2 AND p.user_id = ?3 AND a.user_id = ?3`)
    .bind(prof, pl, user.id).first();
  if (!ok) return json({ error: 'That profile or playlist is no longer in your account.' }, 404);
  const vis = cleanVis(b?.data);
  const now = Date.now();
  await env.DB.prepare(`INSERT INTO profile_visibility (profile_id, playlist_id, user_id, data, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
    ON CONFLICT(profile_id, playlist_id) DO UPDATE SET data = ?4, updated_at = ?5`).bind(prof, pl, user.id, JSON.stringify(vis), now).run();
  return json({ ok: true, profileId: prof, playlistId: pl, data: vis, updatedAt: now });
}

/** Puts exactly [profiles] on a device of [userId]: {error, status}, or {name, ids, pending}. Also used by Admin. */
export async function setDeviceProfiles(env, userId, deviceId, profiles) {
  const dev = await env.DB.prepare('SELECT id, name, managed_at FROM devices WHERE id = ?1 AND user_id = ?2 AND revoked_at IS NULL').bind(clip(deviceId, 40), userId).first();
  if (!dev) return { status: 404, error: 'That device is no longer linked.' };
  if (!dev.managed_at) return { status: 400, error: 'Update Avid Viewer on this device to 1.15.0 or later and open it once, then choose its profiles.' };
  const ids = await accountProfileIds(env, userId, profiles);
  const stmts = [env.DB.prepare('DELETE FROM device_profiles WHERE device_id = ?1').bind(dev.id)];
  for (const id of ids) stmts.push(env.DB.prepare('INSERT INTO device_profiles (device_id, profile_id, user_id) VALUES (?1, ?2, ?3)').bind(dev.id, id, userId));
  await env.DB.batch(stmts);
  return { name: dev.name, ids, pending: await reconcile(env, userId) };
}

/** The ones of [profiles] that are this account's. */
export async function accountProfileIds(env, userId, profiles) {
  return [...new Set(await ownIds(env, 'profiles', userId, strList(profiles, 20, 40)))];
}

export async function deviceSetProfiles(request, env, user) {
  const b = await body(request);
  const r = await setDeviceProfiles(env, user.id, b?.deviceId, b?.profiles);
  return r.error ? json({ error: r.error }, r.status) : json({ ok: true, pending: r.pending });
}

export async function deviceStop(request, env, user) {
  const b = await body(request);
  const r = await env.DB.prepare('UPDATE devices SET stop_at = ?1 WHERE id = ?2 AND user_id = ?3 AND playing IS NOT NULL')
    .bind(Date.now(), clip(b?.deviceId, 40), user.id).run();
  return json({ ok: true, stopping: Boolean(r.meta?.changes) });
}

export async function vaultKey(request, env, user) {
  const b = await body(request);
  const cred = clip(b?.credentialId, 400), wrapped = clip(b?.wrapped, 400);
  if (!cred || !/^[A-Za-z0-9+/=]{40,400}$/.test(wrapped)) return json({ error: 'That key wasn\'t made correctly.' }, 400);
  await env.DB.prepare(`INSERT INTO vault_keys (user_id, credential_id, wrapped, created_at) VALUES (?1, ?2, ?3, ?4)
    ON CONFLICT(user_id, credential_id) DO NOTHING`).bind(user.id, cred, wrapped, Date.now()).run();
  return json({ ok: true });
}

export { missingPins };

/** The account's key pair, made in the browser at vault setup; only the first one is kept. */
export async function accountKeySave(request, env, user) {
  const b = await body(request);
  const pub = typeof b?.pubkey === 'string' && /^[A-Za-z0-9+/]{86}[A-Za-z0-9+/=]{2}$/.test(b.pubkey) ? b.pubkey : null;
  const wrapped = typeof b?.wrapped === 'string' && /^[A-Za-z0-9+/=]{100,2000}$/.test(b.wrapped) ? b.wrapped : null;
  if (!pub || !wrapped) return json({ error: "That key wasn't made correctly." }, 400);
  await env.DB.prepare('INSERT OR IGNORE INTO account_keys (user_id, pubkey, wrapped, created_at) VALUES (?1, ?2, ?3, ?4)')
    .bind(user.id, pub, wrapped, Date.now()).run();
  const row = await env.DB.prepare('SELECT pubkey, wrapped FROM account_keys WHERE user_id = ?1').bind(user.id).first();
  return json({ ok: true, accountKey: row });
}

/** The logins devices locked for the account key (opened only in the owner's browser). */
export async function deviceLogins(env, user) {
  // Nov 21, 2026: also lines the owner added (Admin › Add a line), locked for the account key, listed as from 'account'.
  const r = await env.DB.prepare(`SELECT device_id, local_id, remote_id, sealed FROM device_playlists WHERE user_id = ?1 AND sealed IS NOT NULL
      AND device_id IN (SELECT id FROM devices WHERE user_id = ?1 AND revoked_at IS NULL)
    UNION ALL SELECT 'account', id, id, sealed FROM account_playlists WHERE user_id = ?1 AND sealed IS NOT NULL AND vault IS NULL AND removing = 0`).bind(user.id).all();
  return json({ items: r.results.map((x) => ({ deviceId: x.device_id, localId: x.local_id, remoteId: x.remote_id, sealed: JSON.parse(x.sealed) })) });
}

/** Keeps logins for account playlists that had none (from a device, opened and locked again in the browser). */
export async function playlistsImport(request, env, user) {
  const b = await body(request);
  const items = Array.isArray(b?.items) ? b.items.slice(0, 100) : [];
  const stmts = [];
  for (const it of items) {
    if (typeof it?.vault !== 'string' || !/^[A-Za-z0-9+/=]{40,20000}$/.test(it.vault)) continue;
    stmts.push(env.DB.prepare('UPDATE account_playlists SET vault = ?1, sealed = NULL WHERE id = ?2 AND user_id = ?3 AND vault IS NULL')
      .bind(it.vault, clip(it.id, 40), user.id));
  }
  if (stmts.length) await env.DB.batch(stmts);
  return json({ ok: true, pending: await pendingLogins(env, user.id) });
}

/**
 * Dec 7, 2026 (owner): a playlist added on a device that has the same login as one already in the account (compared in
 * the browser, which alone can open logins) becomes that account playlist instead of a second copy. The device keeps
 * its copy and everything in it, and learns which account playlist it is (as with Add to account); its profiles get
 * the account playlist if they didn't have it.
 */
export async function playlistsJoin(request, env, user) {
  const b = await body(request);
  const devId = clip(b?.deviceId, 40), localId = clip(b?.localId, 60), pid = clip(b?.playlistId, 40);
  const row = await env.DB.prepare(`SELECT dp.remote_id FROM device_playlists dp JOIN devices d ON d.id = dp.device_id
      WHERE dp.device_id = ?1 AND dp.local_id = ?2 AND dp.user_id = ?3 AND d.revoked_at IS NULL AND d.managed_at IS NOT NULL`).bind(devId, localId, user.id).first();
  if (!row) return json({ error: 'That playlist is no longer on the device.' }, 404);
  if (row.remote_id) return json({ ok: true, already: true });
  const acct = await env.DB.prepare('SELECT id, name FROM account_playlists WHERE id = ?1 AND user_id = ?2 AND removing = 0').bind(pid, user.id).first();
  if (!acct) return json({ error: 'That playlist is no longer in your account.' }, 404);
  // The device already has the account's copy too: two playlists there with one login. Nothing to join from here;
  // the page asks the person to remove the device's own copy on the TV.
  if (await env.DB.prepare("SELECT 1 FROM playlist_targets WHERE playlist_id = ?1 AND device_id = ?2 AND action != 'remove'").bind(acct.id, devId).first()) {
    return json({ ok: true, both: true, name: acct.name });
  }
  const profs = (await env.DB.prepare('SELECT profile_id FROM device_profiles WHERE device_id = ?1').bind(devId).all()).results.map((r) => r.profile_id);
  const now = Date.now();
  const stmts = [];
  for (const p of profs) stmts.push(env.DB.prepare('INSERT OR IGNORE INTO profile_playlists (profile_id, playlist_id, user_id) VALUES (?1, ?2, ?3)').bind(p, acct.id, user.id));
  stmts.push(env.DB.prepare(`INSERT INTO playlist_targets (playlist_id, device_id, user_id, profiles, action, payload, version, status, error, updated_at, local_id)
    VALUES (?1, ?2, ?3, ?4, 'update', NULL, 1, 'waiting', NULL, ?5, ?6)`).bind(acct.id, devId, user.id, JSON.stringify(profs.slice().sort()), now, localId));
  stmts.push(env.DB.prepare('UPDATE device_playlists SET remote_id = ?1 WHERE device_id = ?2 AND local_id = ?3').bind(acct.id, devId, localId));
  await env.DB.batch(stmts);
  return json({ ok: true, name: acct.name, pending: await reconcile(env, user.id) });
}

/**
 * "Add to account": a playlist added on a device becomes an account playlist, given to that device's profiles. The device
 * keeps its copy (and everything about it) and just learns which account playlist it is; other devices with those
 * profiles then get it like any account playlist.
 */
export async function playlistsAdopt(request, env, user) {
  const b = await body(request);
  const devId = clip(b?.deviceId, 40), localId = clip(b?.localId, 60);
  const row = await env.DB.prepare(`SELECT dp.name, dp.type, dp.remote_id FROM device_playlists dp JOIN devices d ON d.id = dp.device_id
      WHERE dp.device_id = ?1 AND dp.local_id = ?2 AND dp.user_id = ?3 AND d.revoked_at IS NULL AND d.managed_at IS NOT NULL`).bind(devId, localId, user.id).first();
  if (!row) return json({ error: 'That playlist is no longer on the device, or the device needs Avid Viewer 1.15.1.' }, 404);
  if (row.remote_id) return json({ error: 'It is already in your account.' }, 400);
  if (typeof b?.vault !== 'string' || !/^[A-Za-z0-9+/=]{40,20000}$/.test(b.vault)) return json({ error: "The login wasn't locked correctly. Reload the page and try again." }, 400);
  const profs = (await env.DB.prepare('SELECT profile_id FROM device_profiles WHERE device_id = ?1').bind(devId).all()).results.map((r) => r.profile_id);
  if (!profs.length) return json({ error: 'Choose at least one profile for this device first (Devices page), so the playlist has profiles to go to.' }, 400);
  const name = clip(b?.name, 60) || row.name;
  const taken = await env.DB.prepare('SELECT 1 FROM account_playlists WHERE user_id = ?1 AND lower(name) = lower(?2) AND removing = 0').bind(user.id, name).first();
  if (taken) return json({ error: `Your account already has a playlist called ${name}. Rename one first.` }, 400);
  const id = randomToken(12);
  const now = Date.now();
  const stmts = [env.DB.prepare('INSERT INTO account_playlists (id, user_id, name, type, vault, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)')
    .bind(id, user.id, name, row.type, b.vault, now)];
  for (const pid of profs) stmts.push(env.DB.prepare('INSERT INTO profile_playlists (profile_id, playlist_id, user_id) VALUES (?1, ?2, ?3)').bind(pid, id, user.id));
  stmts.push(env.DB.prepare(`INSERT INTO playlist_targets (playlist_id, device_id, user_id, profiles, action, payload, version, status, error, updated_at, local_id)
    VALUES (?1, ?2, ?3, ?4, 'update', NULL, 1, 'waiting', NULL, ?5, ?6)`).bind(id, devId, user.id, JSON.stringify(profs.slice().sort()), now, localId));
  stmts.push(env.DB.prepare('UPDATE device_playlists SET remote_id = ?1 WHERE device_id = ?2 AND local_id = ?3').bind(id, devId, localId));
  await env.DB.batch(stmts);
  return json({ ok: true, id, pending: await reconcile(env, user.id) });
}
