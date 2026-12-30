// Accounts step 3: the admin view (/admin/) and its API, /api/admin/*.
//
// Who can use it: an account whose email is in the ADMIN_EMAILS secret (role 'admin'), in a browser session that
// was signed in with a passkey (an emailed link alone isn't enough), from this site's own pages (Origin check in
// auth.js). Cloudflare Access can be added in front of /admin/ as a second sign-in.
//
// Every action that changes something is written to admin_audit with the admin, the account, a reason and the time.
// An admin can't suspend, delete or sign out their own account here (use the Account page for your own).

import { json, body, randomToken, sendSignInLink } from './auth.js';
import { handleMapsAdmin } from './maps.js';
import { backupsFor, MAX_DEVICES, lookupForAdmin, linkForAdmin } from './devices.js';
import { removeAccountPlaylist, renameAccountPlaylist, addPlaylistForAdmin } from './playlists.js';
import { setDeviceProfiles } from './profiles.js';
import { adminLicense, licenseFor, licensesByUser, endingSoon } from './licenses.js';
import { adminReseller, adminLinesFor, handleResellerAdmin, adminPackages, hostsFor, configured as resellerOn } from './reseller.js';
import { adminBeta, adminBetaChoose, adminBetaOffer } from './beta.js';
import { adminAnnouncements, adminAnnouncementSave, adminAnnouncementSend, adminAnnouncementWithdraw, adminAnnouncementDelete } from './announcements.js';
import { adminReports, adminReport, adminTriage, adminBugNote, adminBugSync, adminUserReports } from './reports.js';

const DAY = 24 * 3600 * 1000;

async function audit(env, admin, action, target, detail = null, reason = null) {
  await env.DB.prepare(
    'INSERT INTO admin_audit (id, at, admin_id, admin_email, action, target_id, target_email, detail, reason) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)'
  ).bind(randomToken(12), Date.now(), admin.id, admin.email, action, target?.id || null, target?.email || null, detail, reason ? String(reason).slice(0, 500) : null).run();
}

async function target(env, id) {
  return env.DB.prepare('SELECT id, email, status, role, created_at, last_sign_in, watch_history, device_limit FROM users WHERE id = ?1').bind(String(id || '')).first();
}

function needReason(b) {
  const r = String(b?.reason || '').trim();
  return r.length >= 3 ? r : null;
}

// ---------------------------------------------------------------- reads

async function stats(env) {
  const now = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  const one = async (sql, ...args) => (await env.DB.prepare(sql).bind(...args).first())?.n || 0;
  const users = await one('SELECT COUNT(*) AS n FROM users');
  const new7 = await one('SELECT COUNT(*) AS n FROM users WHERE created_at > ?1', iso(now - 7 * DAY));
  const new30 = await one('SELECT COUNT(*) AS n FROM users WHERE created_at > ?1', iso(now - 30 * DAY));
  const active7 = await one('SELECT COUNT(*) AS n FROM users WHERE last_sign_in > ?1', iso(now - 7 * DAY));
  const suspended = await one("SELECT COUNT(*) AS n FROM users WHERE status = 'suspended'");
  const tvs = await one('SELECT COUNT(*) AS n FROM devices WHERE revoked_at IS NULL');
  const tvs7 = await one('SELECT COUNT(*) AS n FROM devices WHERE revoked_at IS NULL AND last_seen > ?1', now - 7 * DAY);
  const passkeys = await one('SELECT COUNT(DISTINCT user_id) AS n FROM passkeys');
  const playlists = await one('SELECT COUNT(*) AS n FROM account_playlists');
  const playlistsWaiting = await one("SELECT COUNT(*) AS n FROM playlist_targets WHERE status = 'waiting'");
  const launchNews = await one('SELECT COUNT(*) AS n FROM signups');
  const versions = (await env.DB.prepare(
    "SELECT COALESCE(app_version, 'unknown') AS v, COUNT(*) AS n FROM devices WHERE revoked_at IS NULL GROUP BY v ORDER BY n DESC LIMIT 12"
  ).all()).results;
  const daily = (await env.DB.prepare(
    'SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS n FROM users WHERE created_at > ?1 GROUP BY day ORDER BY day'
  ).bind(iso(now - 30 * DAY)).all()).results;
  // Dec 6, 2026 (owner): passkey set-ups and unlocks that failed in the last 7 days, any account.
  const passkeyProblems = (await env.DB.prepare(
    'SELECT f.user_id, u.email, f.at, f.browser, f.step, f.error, f.message FROM passkey_failures f LEFT JOIN users u ON u.id = f.user_id WHERE f.at > ?1 ORDER BY f.at DESC LIMIT 15'
  ).bind(now - 7 * DAY).all().catch(() => ({ results: [] }))).results.map((f) => ({ id: f.user_id, email: f.email, at: f.at, browser: f.browser, step: f.step, error: f.error, message: f.message }));
  const licensesEnding = (await endingSoon(env, now)).map((x) => ({ id: x.id, email: x.email, status: x.status, kind: x.kind, endsAt: x.endsAt }));
  return json({ users, new7, new30, active7, suspended, tvs, tvs7, passkeys, playlists, playlistsWaiting, launchNews, versions, daily, licensesEnding, passkeyProblems });
}

async function users(env, url) {
  const q = (url.searchParams.get('q') || '').trim().toLowerCase().slice(0, 100);
  const status = url.searchParams.get('status') || '';
  const where = []; const args = [];
  if (q) { where.push(`u.email LIKE ?${args.length + 1}`); args.push(`%${q}%`); }
  if (status === 'suspended' || status === 'active') { where.push(`u.status = ?${args.length + 1}`); args.push(status); }
  const rows = (await env.DB.prepare(
    `SELECT u.id, u.email, u.created_at, u.last_sign_in, u.role, u.status,
            (SELECT COUNT(*) FROM devices d WHERE d.user_id = u.id AND d.revoked_at IS NULL) AS tvs,
            -- Nov 20: playlists in the account (not being removed), and ones typed on a linked device but never added to it
            (SELECT COUNT(*) FROM account_playlists p WHERE p.user_id = u.id AND p.removing = 0) AS playlists,
            (SELECT COUNT(*) FROM device_playlists dp JOIN devices dv ON dv.id = dp.device_id AND dv.revoked_at IS NULL
              WHERE dp.user_id = u.id AND dp.remote_id IS NULL) AS device_only
       FROM users u ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY u.created_at DESC LIMIT 200`
  ).bind(...args).all()).results;
  const lic = await licensesByUser(env);
  return json({ users: rows.map((u) => ({ id: u.id, email: u.email, createdAt: u.created_at, lastSignIn: u.last_sign_in, role: u.role, status: u.status, tvs: u.tvs, playlists: u.playlists, deviceOnlyPlaylists: u.device_only, license: lic[u.id] || { status: 'none' } })) });
}

async function userDetail(env, url) {
  const u = await target(env, url.searchParams.get('id'));
  if (!u) return json({ error: 'No such account.' }, 404);
  const all = (sql) => env.DB.prepare(sql).bind(u.id).all().then((r) => r.results);
  const counts = await env.DB.prepare(`SELECT (SELECT COUNT(*) FROM account_playlists p WHERE p.user_id = ?1 AND p.removing = 0) AS playlists,
            (SELECT COUNT(*) FROM device_playlists dp JOIN devices dv ON dv.id = dp.device_id AND dv.revoked_at IS NULL
              WHERE dp.user_id = ?1 AND dp.remote_id IS NULL) AS device_only`).bind(u.id).first();
  const [devices, sessions, passkeys, notes, log, pkFails, profiles, onDevice] = await Promise.all([
    all('SELECT id, name, model, app_version, created_at, last_seen, revoked_at, managed_at, pubkey FROM devices WHERE user_id = ?1 ORDER BY revoked_at IS NOT NULL, last_seen DESC'),
    all('SELECT label, method, created_at, last_seen, expires_at FROM sessions WHERE user_id = ?1 ORDER BY last_seen DESC'),
    all('SELECT name, created_at, last_used FROM passkeys WHERE user_id = ?1 ORDER BY created_at'),
    all('SELECT admin_email, at, text FROM admin_notes WHERE user_id = ?1 ORDER BY at DESC'),
    all('SELECT at, admin_email, action, detail, reason FROM admin_audit WHERE target_id = ?1 ORDER BY at DESC LIMIT 50'),
    all('SELECT at, browser, step, error, message FROM passkey_failures WHERE user_id = ?1 ORDER BY at DESC LIMIT 10').catch(() => []),
    all('SELECT id, name, kids FROM profiles WHERE user_id = ?1 ORDER BY sort, created_at'),
    all('SELECT device_id, profile_id FROM device_profiles WHERE user_id = ?1'),
  ]);
  // Dec 7, 2026 (owner): each playlist in the account, so an admin can rename or remove one.
  const accountPlaylists = (await all(`SELECT p.id, p.name, p.type, p.created_at, p.removing, (p.sealed IS NOT NULL AND p.vault IS NULL) AS unkept,
      (SELECT COUNT(*) FROM profile_playlists pp WHERE pp.playlist_id = p.id) AS profiles,
      (SELECT COUNT(*) FROM playlist_targets t WHERE t.playlist_id = p.id AND t.status = 'done' AND t.action != 'remove') AS on_devices,
      (SELECT COUNT(*) FROM playlist_targets t WHERE t.playlist_id = p.id AND t.status NOT IN ('done', 'failed')) AS waiting,
      (SELECT COUNT(*) FROM playlist_targets t WHERE t.playlist_id = p.id AND t.status = 'failed') AS failed,
      (SELECT GROUP_CONCAT(r.line_id) FROM reseller_lines r WHERE r.playlist_id = p.id) AS line
    FROM account_playlists p WHERE p.user_id = ?1 ORDER BY p.created_at`)).map((p) => ({ id: p.id, name: p.name, type: p.type, createdAt: p.created_at,
      removing: Boolean(p.removing), profiles: p.profiles, onDevices: p.on_devices, waiting: p.waiting, failed: p.failed, unkept: Boolean(p.unkept), line: p.line || null }));
  return json({
    user: { id: u.id, email: u.email, status: u.status, role: u.role, createdAt: u.created_at, lastSignIn: u.last_sign_in, watchHistory: Boolean(u.watch_history), deviceLimit: u.device_limit || MAX_DEVICES, deviceLimitCustom: Boolean(u.device_limit), usualDeviceLimit: MAX_DEVICES, playlists: counts?.playlists || 0, deviceOnlyPlaylists: counts?.device_only || 0, license: await licenseFor(env, u.id) },
    licenses: (await env.DB.prepare('SELECT kind, starts_at, ends_at, source, granted_by, note, created_at, revoked_at FROM licenses WHERE user_id = ?1 ORDER BY created_at DESC').bind(u.id).all()).results
      .map((l) => ({ kind: l.kind, startsAt: l.starts_at, endsAt: l.ends_at, source: l.source, by: l.granted_by, note: l.note, revokedAt: l.revoked_at })),
    devices: devices.map((d) => ({ id: d.id, name: d.name, model: d.model, appVersion: d.app_version, linkedAt: d.created_at, lastSeen: d.last_seen, removedAt: d.revoked_at, managed: Boolean(d.managed_at), pubkey: d.revoked_at ? null : d.pubkey, profiles: onDevice.filter((x) => x.device_id === d.id).map((x) => x.profile_id) })),
    profiles: profiles.map((p) => ({ id: p.id, name: p.name, kids: Boolean(p.kids) })),
    sessions: sessions.filter((s) => s.expires_at > Date.now()).map((s) => ({ label: s.label, method: s.method, createdAt: s.created_at, lastSeen: s.last_seen })),
    passkeys: passkeys.map((p) => ({ name: p.name, createdAt: p.created_at, lastUsed: p.last_used })),
    accountPlaylists,
    // Public keys (here and on devices): Add playlist locks the link for them in the admin's browser.
    accountPubkey: (await env.DB.prepare('SELECT pubkey FROM account_keys WHERE user_id = ?1').bind(u.id).first())?.pubkey || null,
    passkeyFailures: pkFails.map((f) => ({ at: f.at, browser: f.browser, step: f.step, error: f.error, message: f.message })),
    notes: notes.map((n) => ({ by: n.admin_email, at: n.at, text: n.text })),
    backups: (await backupsFor(env, u.id)).map((x) => ({ name: x.name, createdAt: x.createdAt, size: x.size, removed: x.removed })),
    reseller: { ...(await adminLinesFor(env, u.id)), on: resellerOn(env), hosts: await hostsFor(env), accountKey: Boolean(await env.DB.prepare('SELECT 1 FROM account_keys WHERE user_id = ?1').bind(u.id).first()) },
    log: log.map((a) => ({ at: a.at, by: a.admin_email, action: a.action, detail: a.detail, reason: a.reason })),
    reports: await adminUserReports(env, u.id).catch(() => ({ reports: [], bugs: [] })),
  });
}

async function auditLog(env) {
  const rows = (await env.DB.prepare('SELECT at, admin_email, action, target_email, detail, reason FROM admin_audit ORDER BY at DESC LIMIT 200').all()).results;
  return json({ entries: rows.map((a) => ({ at: a.at, by: a.admin_email, action: a.action, target: a.target_email, detail: a.detail, reason: a.reason })) });
}

async function launchNews(env, url) {
  const rows = (await env.DB.prepare('SELECT email, created_at, source, country FROM signups ORDER BY created_at DESC').all()).results;
  if (url.searchParams.get('format') === 'csv') {
    const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = ['email,signed_up,source,country', ...rows.map((r) => [r.email, r.created_at, r.source, r.country].map(cell).join(','))].join('\n');
    return new Response(csv, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="avid-viewer-launch-news.csv"', 'cache-control': 'no-store' } });
  }
  return json({ signups: rows.map((r) => ({ email: r.email, at: r.created_at, source: r.source, country: r.country })) });
}

// ---------------------------------------------------------------- actions

async function playlistRename(request, env, admin) {
  const b = await body(request);
  const u = await target(env, b?.userId);
  const name = String(b?.name || '').trim().slice(0, 60);
  const reason = String(b?.reason || '').trim().slice(0, 500);
  if (!u || !name) return json({ error: 'Give the playlist a name.' }, 400);
  if (reason.length < 3) return json({ error: 'Give a reason; it goes in the audit log.' }, 400);
  const old = await env.DB.prepare('SELECT name FROM account_playlists WHERE id = ?1 AND user_id = ?2').bind(String(b?.id || ''), u.id).first();
  const err = await renameAccountPlaylist(env, u.id, String(b?.id || ''), name);
  if (err) return json({ error: err }, 400);
  await audit(env, admin, 'playlist_rename', u, `${old?.name ?? '?'} → ${name}`, reason);
  return json({ ok: true });
}

/** POST /api/admin/playlist/add {userId, name, profiles:[ids], seals:[{deviceId, payload}], sealed?, reason}: an M3U playlist. */
async function playlistAdd(request, env, admin) {
  const b = await body(request);
  const reason = needReason(b);
  const u = await target(env, b?.userId);
  if (!u) return json({ error: 'No such account.' }, 404);
  if (u.status !== 'active') return json({ error: 'This account is suspended.' }, 400);
  if (!reason) return json({ error: 'Give a reason; it goes in the audit log.' }, 400);
  const r = await addPlaylistForAdmin(env, u.id, b);
  if (r.error) return json({ error: r.error }, r.status);
  await audit(env, admin, 'playlist_add', u, `${r.name} (M3U), ${r.devices} device${r.devices === 1 ? '' : 's'}, profiles: ${await profileNames(env, u.id, r.profiles)}`, reason);
  return json({ ok: true, id: r.id, devices: r.devices });
}
async function playlistRemove(request, env, admin) {
  const b = await body(request);
  const u = await target(env, b?.userId);
  const reason = String(b?.reason || '').trim().slice(0, 500);
  if (!u) return json({ error: 'No such account.' }, 404);
  if (reason.length < 3) return json({ error: 'Give a reason; it goes in the audit log.' }, 400);
  const row = await env.DB.prepare('SELECT name FROM account_playlists WHERE id = ?1 AND user_id = ?2').bind(String(b?.id || ''), u.id).first();
  if (!row || !(await removeAccountPlaylist(env, u.id, String(b.id)))) return json({ error: 'That playlist is no longer in the account.' }, 404);
  await audit(env, admin, 'playlist_remove', u, row.name, reason);
  return json({ ok: true });
}

async function addNote(request, env, admin) {
  const b = await body(request);
  const u = await target(env, b?.userId);
  const text = String(b?.text || '').trim().slice(0, 2000);
  if (!u || !text) return json({ error: 'Write a note first.' }, 400);
  await env.DB.prepare('INSERT INTO admin_notes (id, user_id, at, admin_email, text) VALUES (?1, ?2, ?3, ?4, ?5)')
    .bind(randomToken(12), u.id, Date.now(), admin.email, text).run();
  await audit(env, admin, 'note', u);
  return json({ ok: true });
}

async function revokeTv(request, env, admin) {
  const b = await body(request);
  const reason = needReason(b);
  if (!reason) return json({ error: 'Give a reason (it goes in the audit log).' }, 400);
  const d = await env.DB.prepare('SELECT id, user_id, name FROM devices WHERE id = ?1 AND revoked_at IS NULL').bind(String(b?.deviceId || '')).first();
  if (!d) return json({ error: 'That device is already signed out.' }, 404);
  await env.DB.prepare('UPDATE devices SET revoked_at = ?1 WHERE id = ?2').bind(Date.now(), d.id).run();
  await audit(env, admin, 'revoke_tv', await target(env, d.user_id), d.name, reason);
  return json({ ok: true });
}

/** Dec 27, 2026 (owner): the device showing a code a person sent to support, to check before linking it. */
async function linkDeviceLookup(request, env) {
  const d = await lookupForAdmin(env, (await body(request))?.code);
  return d ? json(d) : json({ error: "That code wasn't found. Codes are 8 characters and last an hour: ask for the one on the device now." }, 404);
}

async function linkDevice(request, env, admin) {
  const b = await body(request);
  const reason = needReason(b);
  const u = await target(env, b?.userId);
  if (!u) return json({ error: 'No such account.' }, 404);
  if (u.status !== 'active') return json({ error: 'This account is suspended; lift the suspension first.' }, 400);
  if (!reason) return json({ error: 'Give a reason (it goes in the audit log).' }, 400);
  const r = await linkForAdmin(env, u.id, b?.code, b?.name, b?.profiles);
  if (r.error) return json({ error: r.error }, r.status);
  await audit(env, admin, 'link_device', u, r.name + (r.model && r.model !== r.name ? ` (${r.model})` : '') + (r.profiles.length ? ', profiles: ' + await profileNames(env, u.id, r.profiles) : ''), reason);
  return json({ ok: true, name: r.name });
}

async function profileNames(env, userId, ids) {
  const all = (await env.DB.prepare('SELECT id, name FROM profiles WHERE user_id = ?1 ORDER BY sort, created_at').bind(userId).all()).results;
  return all.filter((p) => ids.includes(p.id)).map((p) => p.name).join(', ') || 'none';
}

/** Dec 27, 2026 (owner): which of the account's profiles a linked device has, as on its Devices page. */
async function deviceProfilesSet(request, env, admin) {
  const b = await body(request);
  const reason = needReason(b);
  const u = await target(env, b?.userId);
  if (!u) return json({ error: 'No such account.' }, 404);
  if (!reason) return json({ error: 'Give a reason (it goes in the audit log).' }, 400);
  if (!Array.isArray(b?.profiles)) return json({ error: 'Choose the profiles.' }, 400);
  const r = await setDeviceProfiles(env, u.id, b?.deviceId, b.profiles);
  if (r.error) return json({ error: r.error }, r.status);
  await audit(env, admin, 'device_profiles', u, `${r.name}: ${await profileNames(env, u.id, r.ids)}`, reason);
  return json({ ok: true });
}

/** Dec 3, 2026 (owner): one account's device limit ([limit] empty or null: back to the usual). Devices already linked stay. */
async function setDeviceLimit(request, env, admin) {
  const b = await body(request);
  const reason = needReason(b);
  const u = await target(env, b?.userId);
  if (!u) return json({ error: 'No such account.' }, 404);
  if (!reason) return json({ error: 'Give a reason (it goes in the audit log).' }, 400);
  const raw = b?.limit;
  const n = raw === null || raw === '' || raw === undefined ? null : Number(raw);
  if (n !== null && !(Number.isInteger(n) && n >= 1 && n <= 50)) return json({ error: 'Choose a whole number from 1 to 50, or leave it empty for the usual ' + MAX_DEVICES + '.' }, 400);
  const value = n === MAX_DEVICES ? null : n;
  await env.DB.prepare('UPDATE users SET device_limit = ?1 WHERE id = ?2').bind(value, u.id).run();
  await audit(env, admin, 'device_limit', u, `${u.device_limit || MAX_DEVICES} → ${value || MAX_DEVICES}${value ? '' : ' (usual)'}`, reason);
  return json({ ok: true, limit: value || MAX_DEVICES });
}

async function suspend(request, env, admin) {
  const b = await body(request);
  const reason = needReason(b);
  const u = await target(env, b?.userId);
  if (!u) return json({ error: 'No such account.' }, 404);
  if (u.id === admin.id) return json({ error: "You can't suspend your own account." }, 400);
  if (!reason) return json({ error: 'Give a reason (it goes in the audit log).' }, 400);
  const on = b?.suspend !== false;
  await env.DB.prepare('UPDATE users SET status = ?1 WHERE id = ?2').bind(on ? 'suspended' : 'active', u.id).run();
  if (on) await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?1').bind(u.id).run();
  await audit(env, admin, on ? 'suspend' : 'unsuspend', u, null, reason);
  return json({ ok: true });
}

async function endSessions(request, env, admin) {
  const b = await body(request);
  const reason = needReason(b);
  const u = await target(env, b?.userId);
  if (!u) return json({ error: 'No such account.' }, 404);
  if (u.id === admin.id) return json({ error: 'Use your Account page to sign out your own browsers.' }, 400);
  if (!reason) return json({ error: 'Give a reason (it goes in the audit log).' }, 400);
  const r = await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?1').bind(u.id).run();
  await audit(env, admin, 'end_sessions', u, `${r.meta?.changes || 0} browser(s)`, reason);
  return json({ ok: true });
}

async function resendLink(request, env, url, admin) {
  const b = await body(request);
  const u = await target(env, b?.userId);
  if (!u) return json({ error: 'No such account.' }, 404);
  if (u.status !== 'active') return json({ error: 'This account is suspended; lift the suspension first.' }, 400);
  const r = await sendSignInLink(env, url, u.email);
  if (r.status !== 200) return r;
  await audit(env, admin, 'resend_link', u, null, String(b?.reason || '').trim() || null);
  return r;
}

async function deleteUser(request, env, admin) {
  const b = await body(request);
  const reason = needReason(b);
  const u = await target(env, b?.userId);
  if (!u) return json({ error: 'No such account.' }, 404);
  if (u.id === admin.id) return json({ error: 'Delete your own account from your Account page.' }, 400);
  if (!reason) return json({ error: 'Give a reason (it goes in the audit log).' }, 400);
  if (String(b?.confirm || '').trim().toLowerCase() !== u.email) return json({ error: "Type the account's email address exactly to confirm." }, 400);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM passkeys WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM webauthn_challenges WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM backups WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM playlist_targets WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM device_profiles WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM profile_playlists WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM profile_visibility WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM playlist_catalogs WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM profiles WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM network_share WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM network_share_devices WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM vault_keys WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM account_keys WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM attention_dismissed WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM profile_lists WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM profile_history WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM profile_discover WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM account_secrets WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM device_history_keys WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM playlist_order WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM device_playlists WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM account_playlists WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM devices WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM licenses WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM reseller_lines WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM reseller_line_devices WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM reseller_renewals WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM device_load_status WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM link_codes WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM admin_notes WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM announcement_users WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM announcement_seen WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM sign_in_links WHERE email = ?1').bind(u.email),
    // Reports stay for the bug history, no longer tied to the account (reports.js).
    env.DB.prepare('UPDATE reports SET user_id = NULL, device_id = NULL WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM report_notes WHERE user_id = ?1').bind(u.id),
    env.DB.prepare('DELETE FROM users WHERE id = ?1').bind(u.id),
  ]);
  await audit(env, admin, 'delete', u, null, reason);
  return json({ ok: true });
}

// ---------------------------------------------------------------- router (called from auth.js, signed in)

export async function handleAdminApi(request, env, url, user) {
  if (user.role !== 'admin') return json({ error: 'Not allowed.' }, 403);
  if (user.session_method !== 'passkey') return json({ error: 'Sign in with your passkey to use the admin view.', needPasskey: true }, 403);
  const p = url.pathname;
  // Nov 29, 2026: shared channel maps.
  if (p.startsWith('/api/admin/maps')) { const r = await handleMapsAdmin(request, env, url, user, audit); if (r) return r; }
  if (request.method === 'GET') {
    switch (p) {
      case '/api/admin/stats': return stats(env);
      case '/api/admin/users': return users(env, url);
      case '/api/admin/user': return userDetail(env, url);
      case '/api/admin/audit': return auditLog(env);
      case '/api/admin/launch-news': return launchNews(env, url);
      case '/api/admin/beta': return adminBeta(env);
      case '/api/admin/announcements': return adminAnnouncements(env);
      case '/api/admin/reports': return adminReports(env);
      case '/api/admin/reports/item': return adminReport(env, url);
      case '/api/admin/reseller': return adminReseller(env);
      case '/api/admin/reseller/packages': return adminPackages(env);
    }
    return json({ error: 'Not found.' }, 404);
  }
  if (p.startsWith('/api/admin/reseller/')) { const r = await handleResellerAdmin(request, env, p, user, audit); if (r) return r; }
  switch (p) {
    case '/api/admin/note': return addNote(request, env, user);
    case '/api/admin/playlist/rename': return playlistRename(request, env, user);
    case '/api/admin/playlist/add': return playlistAdd(request, env, user);
    case '/api/admin/playlist/remove': return playlistRemove(request, env, user);
    case '/api/admin/license': return adminLicense(request, env, user, audit, body);
    case '/api/admin/revoke-tv': return revokeTv(request, env, user);
    case '/api/admin/link-device/lookup': return linkDeviceLookup(request, env);
    case '/api/admin/device-profiles': return deviceProfilesSet(request, env, user);
    case '/api/admin/link-device': return linkDevice(request, env, user);
    case '/api/admin/suspend': return suspend(request, env, user);
    case '/api/admin/device-limit': return setDeviceLimit(request, env, user);
    case '/api/admin/end-sessions': return endSessions(request, env, user);
    case '/api/admin/resend-link': return resendLink(request, env, url, user);
    case '/api/admin/delete': return deleteUser(request, env, user);
    case '/api/admin/beta/choose': return adminBetaChoose(request, env, user, audit, url);
    case '/api/admin/beta/offer': return adminBetaOffer(request, env, user, audit);
    case '/api/admin/announcements/save': return adminAnnouncementSave(request, env, user, audit);
    case '/api/admin/announcements/send': return adminAnnouncementSend(request, env, user, audit);
    case '/api/admin/announcements/withdraw': return adminAnnouncementWithdraw(request, env, user, audit);
    case '/api/admin/announcements/delete': return adminAnnouncementDelete(request, env);
    case '/api/admin/reports/triage': return adminTriage(request, env, user, audit);
    case '/api/admin/bugs/note': return adminBugNote(request, env, user, audit);
    case '/api/admin/bugs/sync': return adminBugSync(env);
  }
  return json({ error: 'Not found.' }, 404);
}
