// Accounts step 2: TVs linked to an account.
//
// Linking a TV (like signing in to a streaming app on a TV):
//   1. The TV (Settings › Account) calls POST /api/tv/link/start and shows the 8-character code it gets, with a QR
//      code for avidviewer.app/link/?c=<code>. It keeps the secret device code to itself.
//   2. The person, signed in on a phone or computer, enters or scans the code on /link/ and approves it
//      (POST /api/link/lookup, then /api/link/approve).
//   3. The TV polls POST /api/tv/link/poll with its device code every 5 seconds; once approved it gets its own
//      token (shown once, stored only as SHA-256 here) and is linked.
// A setup code made while signed in carries a one-time link token (POST /api/link/setup-token); the TV that
// redeems the setup code claims it with POST /api/tv/link/claim, so setup and linking happen in one step.
//
// The TV sends its token as "Authorization: Bearer <token>" to GET /api/tv/me (who it's linked to; also updates
// last seen and app version) and POST /api/tv/signout. Removing a TV on the Account page revokes its token.
// TV routes take no cookies and no Origin header (they come from the app, not a browser).

import { announcementsFor, tvAnnouncementSeen } from './announcements.js';
import { tvPostal, tvPostalSave } from './setup.js';
import { handlePlaylistTvApi, liveOrderFor } from './playlists.js';
import { handleProfileTvApi, accountProfileIds } from './profiles.js';
import { handleShareTvApi } from './share.js';
import { handleListsTvApi } from './lists.js';
import { handleHistoryTvApi } from './history.js';
import { json, randomToken, sha256hex, ipOf, body } from './auth.js';
import { mapsFor, handleMapsTv } from './maps.js';
import { betaFor } from './beta.js';
import { handleSoundTimingTv } from './sound.js';
import { handleGuideMatchesTv } from './guide.js';
import { checkEnding } from './licenses.js';
import { tvMeExtras, handleResellerTvApi } from './reseller.js';
import { tvReport, tvClaim as tvReportsClaim, wantsLog, tvReportForm, syncBugs, tvVerifyList, tvVerify } from './reports.js';

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // same as setup codes: no 0/O, 1/I/L
// Dec 27, 2026 (owner): an hour (was 10 minutes), so support can link a device from a code a person sends (linkForAdmin).
const TV_CODE_TTL = 60 * 60 * 1000;
const SETUP_LINK_TTL = 30 * 60 * 1000;
const STARTS_PER_IP = 20; // per hour
/** Nov 20, 2026 (owner): an account can have at most 4 linked devices. Remove one on the Devices page to add another. */
export const MAX_DEVICES = 4;
/** Dec 3, 2026 (owner): an admin can change one account's limit (users.device_limit; NULL is the usual [MAX_DEVICES]). */
export async function deviceLimit(env, userId) {
  if (!userId) return MAX_DEVICES;
  const u = await env.DB.prepare('SELECT device_limit FROM users WHERE id = ?1').bind(userId).first();
  return Number.isInteger(u?.device_limit) && u.device_limit > 0 ? u.device_limit : MAX_DEVICES;
}
const devs = (n) => `${n} device${n === 1 ? '' : 's'}`;
const limitText = (n) => `Your account already has ${devs(n)}, the most it can have. Remove one you no longer use to add this one.`;
const fullText = (n) => `This account already has ${devs(n)}. Remove one at avidviewer.app/devices, then link this one in Settings › Account.`;

export async function deviceCount(env, userId) {
  const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM devices WHERE user_id = ?1 AND revoked_at IS NULL').bind(userId).first();
  return r?.n || 0;
}

/** 409 for the website: the account is full. Carries its devices so the page can offer Remove right there. */
async function limitReached(env, userId) {
  const n = await deviceLimit(env, userId);
  return json({ error: limitText(n), code: 'device_limit', limit: n, devices: await devicesFor(env, userId) }, 409);
}

function newUserCode() {
  const out = [];
  const buf = new Uint8Array(1);
  while (out.length < 8) {
    crypto.getRandomValues(buf);
    if (buf[0] < 248) out.push(ALPHABET[buf[0] % 31]);
  }
  return out.join('');
}

export function normalizeCode(input) {
  const s = String(input || '').toUpperCase().split('').filter((c) => ALPHABET.includes(c)).join('');
  return s.length === 8 ? s : null;
}

function clip(v, n) { return typeof v === 'string' ? v.trim().slice(0, n) : ''; }

/** Adds a device to the account, or returns null when the account already has MAX_DEVICES (checked in the same statement). */
async function newDevice(env, userId, info) {
  const token = randomToken();
  const now = Date.now();
  const id = randomToken(12);
  const r = await env.DB.prepare(
    `INSERT INTO devices (id, user_id, token_hash, name, model, app_version, created_at, last_seen)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7 WHERE (SELECT COUNT(*) FROM devices WHERE user_id = ?2 AND revoked_at IS NULL) < ?8`
  ).bind(id, userId, await sha256hex(token), info.name || info.model || 'Device', info.model || null, info.appVersion || null, now, await deviceLimit(env, userId)).run();
  if (!r.meta?.changes) return null;
  // Profiles an admin chose while linking it (linkForAdmin); one removed since then is left out.
  if (info.profiles?.length) {
    const ids = await accountProfileIds(env, userId, info.profiles);
    if (ids.length) await env.DB.batch(ids.map((p) => env.DB.prepare('INSERT OR IGNORE INTO device_profiles (device_id, profile_id, user_id) VALUES (?1, ?2, ?3)').bind(id, p, userId)));
  }
  const u = await env.DB.prepare('SELECT email FROM users WHERE id = ?1').bind(userId).first();
  return { token, deviceId: id, name: info.name || info.model || 'Device', email: u?.email || '' };
}

function tvInfo(b) {
  return { name: clip(b?.name, 60), model: clip(b?.model, 80), appVersion: clip(b?.appVersion, 30) };
}

/** The linked device for a TV request (Authorization: Bearer <token>), or null. */
export async function deviceFor(request, env) {
  const m = (request.headers.get('authorization') || '').match(/^Bearer\s+([A-Za-z0-9_-]{20,})$/);
  if (!m) return null;
  return env.DB.prepare(
    `SELECT d.id, d.name, d.user_id, d.app_version, d.managed_at, u.email, u.status FROM devices d JOIN users u ON u.id = d.user_id
      WHERE d.token_hash = ?1 AND d.revoked_at IS NULL`
  ).bind(await sha256hex(m[1])).first();
}

// ---------------------------------------------------------------- TV side

async function tvStart(request, env, url) {
  const b = await body(request);
  const now = Date.now();
  await env.DB.prepare('DELETE FROM link_codes WHERE expires_at < ?1').bind(now - 3600_000).run();
  const ipHash = await sha256hex(ipOf(request) + new Date(now).toISOString().slice(0, 10));
  const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM link_codes WHERE kind = 'tv' AND ip_hash = ?1 AND created_at > ?2")
    .bind(ipHash, now - 3600_000).first();
  if ((recent?.n || 0) >= STARTS_PER_IP) return json({ error: 'Too many codes from this network. Try again in an hour.' }, 429);
  const info = tvInfo(b);
  const deviceCode = randomToken();
  let userCode;
  for (let i = 0; i < 5; i++) {
    userCode = newUserCode();
    const taken = await env.DB.prepare('SELECT 1 FROM link_codes WHERE user_code = ?1').bind(userCode).first();
    if (!taken) break;
  }
  await env.DB.prepare(
    `INSERT INTO link_codes (id, kind, user_code, secret_hash, status, device_name, device_model, app_version, created_at, expires_at, ip_hash)
     VALUES (?1, 'tv', ?2, ?3, 'pending', ?4, ?5, ?6, ?7, ?8, ?9)`
  ).bind(randomToken(12), userCode, await sha256hex(deviceCode), info.name, info.model, info.appVersion, now, now + TV_CODE_TTL, ipHash).run();
  return json({
    userCode, deviceCode, interval: 5, expiresIn: TV_CODE_TTL / 1000,
    // Nov 26, 2026: the QR code starts first-time setup, which links this TV as soon as you've signed in.
    verifyUrl: `${url.origin}/link/`, qrUrl: `${url.origin}/start/?c=${userCode}`,
  });
}

async function tvPoll(request, env) {
  const b = await body(request);
  const code = String(b?.deviceCode || '');
  if (!code) return json({ status: 'expired' }, 400);
  const hash = await sha256hex(code);
  const now = Date.now();
  const row = await env.DB.prepare("SELECT id, status, user_id, device_name, device_model, app_version, expires_at, full_at, profiles FROM link_codes WHERE kind = 'tv' AND secret_hash = ?1")
    .bind(hash).first();
  if (!row || row.status === 'used' || row.expires_at < now) return json({ status: 'expired' });
  await env.DB.prepare('UPDATE link_codes SET last_poll = ?1 WHERE id = ?2').bind(now, row.id).run();
  // full: the code was entered on an account that already has MAX_DEVICES (1.22.0 shows it; older versions just wait).
  if (row.status !== 'approved') return json(row.full_at ? { status: 'pending', full: true, limit: await deviceLimit(env, row.user_id) } : { status: 'pending' });
  const used = await env.DB.prepare("UPDATE link_codes SET status = 'used' WHERE id = ?1 AND status = 'approved'").bind(row.id).run();
  if (!used.meta?.changes) return json({ status: 'expired' });
  const d = await newDevice(env, row.user_id, { name: row.device_name, model: row.device_model, appVersion: row.app_version, profiles: row.profiles ? JSON.parse(row.profiles) : null });
  if (!d) {
    // The account filled up between Add this device and now (two approved at once): the code waits again, and the
    // website says why the next time it's entered.
    await env.DB.prepare("UPDATE link_codes SET status = 'pending', user_id = NULL, profiles = NULL, full_at = ?2 WHERE id = ?1").bind(row.id, now).run();
    return json({ status: 'pending', full: true, limit: await deviceLimit(env, row.user_id) });
  }
  return json({ status: 'approved', ...d });
}

async function tvClaim(request, env) {
  const b = await body(request);
  const token = String(b?.linkToken || '');
  if (!token) return json({ error: 'Missing link.' }, 400);
  const now = Date.now();
  const row = await env.DB.prepare("SELECT id, user_id, expires_at, status FROM link_codes WHERE kind = 'setup' AND secret_hash = ?1")
    .bind(await sha256hex(token)).first();
  if (!row || row.status !== 'approved' || row.expires_at < now) return json({ error: 'This setup code can no longer link a device. Link it in Settings › Account instead.' }, 410);
  const lim = await deviceLimit(env, row.user_id);
  if (await deviceCount(env, row.user_id) >= lim) return json({ error: fullText(lim), code: 'device_limit' }, 409);
  const used = await env.DB.prepare("UPDATE link_codes SET status = 'used' WHERE id = ?1 AND status = 'approved'").bind(row.id).run();
  if (!used.meta?.changes) return json({ error: 'This setup code already linked a device.' }, 410);
  const d = await newDevice(env, row.user_id, tvInfo(b));
  if (!d) return json({ error: fullText(lim), code: 'device_limit' }, 409);
  return json({ status: 'approved', ...d });
}

async function tvMe(request, env) {
  const d = await deviceFor(request, env);
  if (!d) return json({ error: 'This device is not linked.' }, 401);
  // A suspended account's TVs stay linked (403 changes nothing on the TV), so lifting the suspension restores them.
  if (d.status !== 'active') return json({ error: 'This account is suspended.' }, 403);
  const version = clip(request.headers.get('x-app-version') || '', 30);
  await env.DB.prepare('UPDATE devices SET last_seen = ?1, app_version = COALESCE(NULLIF(?2, \'\'), app_version) WHERE id = ?3')
    .bind(Date.now(), version, d.id).run();
  // Licenses ending within 3 days: the owner is emailed (at most one check an hour; never fails the check-in).
  await checkEnding(env).catch(() => {});
  // Nov 23, 2026: bug status and report links are read from GitHub here too (at most every 5 minutes, never longer
  // than 8 s and never failing the check-in), since the site has no scheduled jobs and no webhook yet.
  await Promise.race([syncBugs(env).catch(() => {}), new Promise((r) => setTimeout(r, 8000))]);
  // Nov 21: reseller addresses and renewals to carry out, and Reload channels / Check subscription from the website.
  const extras = await tvMeExtras(env, d).catch((e) => { console.error('tv me extras failed', e); return {}; });
  // Nov 26, 2026: the postal code set on the website (the TV uses it when it's newer than its own).
  const postal = await tvPostal(env, d.user_id).catch(() => null);
  // Nov 28, 2026: problems reported from this device that are fixed in the version it has now ("Is it fixed?").
  const verify = await tvVerifyList(env, { ...d, app_version: version || d.app_version }).catch(() => []);
  // Nov 28, 2026: the account's playlist order for live channels (account playlist ids, primary first).
  const liveOrder = await liveOrderFor(env, d.user_id).catch(() => []);
  // Nov 29, 2026: shared channel maps this account's playlists use (a TV with a map's source playlist may be asked to build it).
  const maps = await mapsFor(env, d).catch(() => []);
  // Dec 5, 2026: messages from the admin view ("New: movies on demand") this device hasn't shown yet.
  const announcements = await announcementsFor(env, d, version || d.app_version).catch((e) => { console.error('announcements failed', e); return []; });
  return json({ email: d.email, name: d.name, deviceId: d.id, beta: await betaFor(env, d.id), sendLog: await wantsLog(env, d.id), ...extras, ...(postal ? { postal } : {}), verify, liveOrder, maps, announcements });
}

// ---------------------------------------------------------------- backups: retired (Dec 3, 2026, owner)
// The account keeps playlists, profiles, lists and history for every device, so devices no longer back up. Apps before
// 1.32 still ask: they're told backups are retired (Back up now shows it) and find none to restore.
const RETIRED = 'Backups are retired: your account keeps your playlists, profiles and lists for every device. Link a new device and it gets them.';

/** No backups any more (kept for callers: the account page and admin view used to list them). */
export async function backupsFor() { return []; }

function tvBackupUpload() { return json({ error: RETIRED, retired: true }, 410); }
function tvBackupList() { return json({ backups: [] }); }
function tvBackupDownload() { return json({ error: RETIRED, retired: true }, 410); }

async function tvSignout(request, env) {
  const d = await deviceFor(request, env);
  if (d) await env.DB.prepare('UPDATE devices SET revoked_at = ?1 WHERE id = ?2').bind(Date.now(), d.id).run();
  return json({ ok: true });
}

/** /api/tv/*: requests from the app. Returns null for other paths. */
export async function handleTvApi(request, env, realUrl) {
  const url = env.SITE_ORIGIN ? new URL(realUrl.pathname + realUrl.search, env.SITE_ORIGIN) : realUrl; // local dev, as in auth.js
  const p = url.pathname;
  if (!p.startsWith('/api/tv/')) return null;
  const pl = (await handlePlaylistTvApi(request, env, p, url)) || (await handleProfileTvApi(request, env, p)) || (await handleShareTvApi(request, env, p)) || (await handleListsTvApi(request, env, p)) || (await handleHistoryTvApi(request, env, p));
  if (pl) return pl;
  if (p.startsWith('/api/tv/maps/')) {
    const d = await deviceFor(request, env);
    if (!d) return json({ error: 'This device is not linked.' }, 401);
    const r = await handleMapsTv(request, env, url, d);
    if (r) return r;
  }
  const s8 = await handleResellerTvApi(request, env, p);
  if (s8) return s8;
  if (p === '/api/tv/me') return request.method === 'GET' ? tvMe(request, env) : json({ error: 'Use GET.' }, 405);
  if (p === '/api/tv/sound-timing') return handleSoundTimingTv(request, env, await deviceFor(request, env));
  if (p === '/api/tv/guide-matches') return handleGuideMatchesTv(request, env, await deviceFor(request, env));
  if (p === '/api/tv/postal') return request.method === 'POST' ? tvPostalSave(request, env, await deviceFor(request, env)) : json({ error: 'Use POST.' }, 405);
  if (p === '/api/tv/backups') return request.method === 'GET' ? tvBackupList(request, env) : json({ error: 'Use GET.' }, 405);
  if (p === '/api/tv/backup' && request.method === 'GET') return tvBackupDownload(request, env, url);
  if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405);
  // Reports (reports.js): from linked devices and from devices that aren't linked yet (and the email relay).
  if (p === '/api/tv/reports') {
    const d = await deviceFor(request, env);
    return tvReport(request, env, d && d.status === 'active' ? d : null);
  }
  if (p === '/api/tv/announcements/seen') return tvAnnouncementSeen(request, env, await deviceFor(request, env));
  if (p === '/api/tv/reports/claim') return tvReportsClaim(request, env, await deviceFor(request, env));
  if (p === '/api/tv/reports/verify' && request.method === 'POST') return tvVerify(request, env, await deviceFor(request, env));
  if (p === '/api/tv/reports/form') {
    const d = await deviceFor(request, env);
    return tvReportForm(request, env, d && d.status === 'active' ? d : null);
  }
  switch (p) {
    case '/api/tv/link/start': return tvStart(request, env, url);
    case '/api/tv/link/poll': return tvPoll(request, env);
    case '/api/tv/link/claim': return tvClaim(request, env);
    case '/api/tv/signout': return tvSignout(request, env);
    case '/api/tv/backup': return tvBackupUpload(request, env);
  }
  return json({ error: 'Not found.' }, 404);
}

// ---------------------------------------------------------------- signed-in side (called from auth.js)

async function pendingTv(env, code) {
  const c = normalizeCode(code);
  if (!c) return null;
  return env.DB.prepare("SELECT id, device_name, device_model, app_version, last_poll FROM link_codes WHERE kind = 'tv' AND user_code = ?1 AND status = 'pending' AND expires_at >= ?2")
    .bind(c, Date.now()).first();
}

export async function linkLookup(request, env) {
  const b = await body(request);
  const row = await pendingTv(env, b?.code);
  if (!row) return json({ error: "That code wasn't found. Codes last an hour: check the device for the current one." }, 404);
  return json({ name: row.device_name || '', model: row.device_model || '', appVersion: row.app_version || '' });
}

export async function linkApprove(request, env, user) {
  const b = await body(request);
  const row = await pendingTv(env, b?.code);
  if (!row) return json({ error: "That code wasn't found. Codes last an hour: check the device for the current one." }, 404);
  if (await deviceCount(env, user.id) >= await deviceLimit(env, user.id)) {
    await env.DB.prepare('UPDATE link_codes SET full_at = ?1 WHERE id = ?2').bind(Date.now(), row.id).run();
    return limitReached(env, user.id);
  }
  const name = clip(b?.name, 60) || row.device_name || row.device_model || 'Device';
  await env.DB.prepare("UPDATE link_codes SET status = 'approved', user_id = ?1, device_name = ?2, full_at = NULL WHERE id = ?3 AND status = 'pending'")
    .bind(user.id, name, row.id).run();
  return json({ ok: true, name });
}

/** Admin › People › Devices: the device showing this code, before linking it. showing: it asked about the code just now. */
export async function lookupForAdmin(env, code) {
  const row = await pendingTv(env, code);
  if (!row) return null;
  return { name: row.device_name || '', model: row.device_model || '', appVersion: row.app_version || '', showing: Date.now() - (row.last_poll || 0) < 60_000 };
}

/** Admin: links the device showing this code to [userId], with [profiles] (the account's profile ids) on it once it links. {error, status}, or {name, model} once approved. */
export async function linkForAdmin(env, userId, code, newName, profiles) {
  const row = await pendingTv(env, code);
  if (!row) return { status: 404, error: "That code wasn't found or has already been used. Codes last an hour: ask for the one on the device now." };
  const limit = await deviceLimit(env, userId);
  if (await deviceCount(env, userId) >= limit) {
    return { status: 409, error: `This account already has ${devs(limit)}, the most it can have. Sign one out or change its limit first.` };
  }
  const name = clip(newName, 60) || row.device_name || row.device_model || 'Device';
  const ids = await accountProfileIds(env, userId, profiles);
  const r = await env.DB.prepare("UPDATE link_codes SET status = 'approved', user_id = ?1, device_name = ?2, profiles = ?4, full_at = NULL WHERE id = ?3 AND status = 'pending'")
    .bind(userId, name, row.id, ids.length ? JSON.stringify(ids) : null).run();
  if (!r.meta?.changes) return { status: 409, error: 'That code was just used.' };
  return { name, model: row.device_model || '', profiles: ids };
}

export async function linkSetupToken(env, user) {
  if (await deviceCount(env, user.id) >= await deviceLimit(env, user.id)) return limitReached(env, user.id);
  const token = randomToken();
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO link_codes (id, kind, secret_hash, status, user_id, created_at, expires_at) VALUES (?1, 'setup', ?2, 'approved', ?3, ?4, ?5)"
  ).bind(randomToken(12), await sha256hex(token), user.id, now, now + SETUP_LINK_TTL).run();
  return json({ linkToken: token });
}

export async function devicesFor(env, userId) {
  const r = await env.DB.prepare(
    'SELECT id, name, model, app_version, created_at, last_seen FROM devices WHERE user_id = ?1 AND revoked_at IS NULL ORDER BY last_seen DESC'
  ).bind(userId).all();
  return r.results.map((d) => ({ id: d.id, name: d.name, model: d.model, appVersion: d.app_version, linkedAt: d.created_at, lastSeen: d.last_seen }));
}

export async function deviceRename(request, env, user) {
  const b = await body(request);
  const name = clip(b?.name, 60);
  if (!name) return json({ error: 'Enter a name.' }, 400);
  await env.DB.prepare('UPDATE devices SET name = ?1 WHERE id = ?2 AND user_id = ?3').bind(name, String(b?.id || ''), user.id).run();
  return json({ ok: true });
}

export async function deviceRemove(request, env, user) {
  const b = await body(request);
  await env.DB.prepare('UPDATE devices SET revoked_at = ?1 WHERE id = ?2 AND user_id = ?3 AND revoked_at IS NULL')
    .bind(Date.now(), String(b?.id || ''), user.id).run();
  await env.DB.prepare('DELETE FROM device_profiles WHERE device_id = ?1 AND user_id = ?2').bind(String(b?.id || ''), user.id).run();
  await env.DB.prepare('DELETE FROM network_share_devices WHERE device_id = ?1 AND user_id = ?2').bind(String(b?.id || ''), user.id).run();
  await env.DB.prepare('DELETE FROM device_history_keys WHERE device_id = ?1 AND user_id = ?2').bind(String(b?.id || ''), user.id).run();
  await env.DB.prepare('DELETE FROM device_playlists WHERE device_id = ?1 AND user_id = ?2').bind(String(b?.id || ''), user.id).run();
  await env.DB.prepare('DELETE FROM reseller_line_devices WHERE device_id = ?1 AND user_id = ?2').bind(String(b?.id || ''), user.id).run();
  await env.DB.prepare('DELETE FROM device_load_status WHERE device_id = ?1 AND user_id = ?2').bind(String(b?.id || ''), user.id).run();
  return json({ ok: true });
}

export async function backupDelete(request, env, user) {
  const b = await body(request);
  await env.DB.prepare('DELETE FROM backups WHERE device_id = ?1 AND user_id = ?2').bind(String(b?.deviceId || ''), user.id).run();
  return json({ ok: true });
}

/** POST /api/account/backups/pin: retired with backups. */
export async function backupPin() { return json({ error: RETIRED, retired: true }, 410); }
