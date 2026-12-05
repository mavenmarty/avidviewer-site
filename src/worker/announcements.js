// Messages to the app (Dec 5, 2026, owner): news about new features ("8K movies on demand are here") drafted in the
// admin view and shown on the TV in the same kind of window as "Service expires soon", once on each device.
//
//   Admin   GET  /api/admin/announcements                  drafts and sent messages, with who they reach and how many saw them
//           POST /api/admin/announcements/save   {id?, title, body, action, audience, userIds, minVersion, days}   a draft
//           POST /api/admin/announcements/send   {id}      sends a draft: devices show it at their next check-in
//           POST /api/admin/announcements/withdraw {id}    stops a sent message (devices that showed it already aren't affected)
//           POST /api/admin/announcements/delete {id}      deletes a draft
//   TV      GET  /api/tv/me  → announcements: [{id, title, body, action}]   unseen messages for this device, oldest first
//           POST /api/tv/announcements/seen {id, opened}   this device showed it (opened: its button was used)
//
// Audiences: everyone ('all'), accounts with a reseller line turned on ('reseller': the 8K service), or accounts chosen
// one by one ('chosen'). Suspended accounts never get messages. Nothing here knows what anyone watches.

import { json, body, randomToken } from './auth.js';

const DAY = 24 * 3600 * 1000;
export const ACTIONS = { movies: 'Movies', series: 'Series', live: 'Live TV', sports: 'Sports', discover: 'Discover', search: 'Search' };
const AUDIENCES = ['all', 'reseller', 'chosen'];
const MAX_TITLE = 60;
const MAX_BODY = 600;
const MAX_CHOSEN = 500;
const VERSION = /^\d+\.\d+(\.\d+)?$/;

/** True when app version [v] is older than [min] ("1.31.0"); an unknown version counts as older. */
function older(v, min) {
  if (!v) return true;
  const a = String(v).split(/[.\s-]/).map(Number), b = String(min).split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) < (b[i] || 0); }
  return false;
}

// ---------------------------------------------------------------- TV

/** For /api/tv/me: sent messages this device hasn't shown yet (at most 5, oldest first). */
export async function announcementsFor(env, d, appVersion, now = Date.now()) {
  const rows = (await env.DB.prepare(
    `SELECT a.id, a.title, a.body, a.action, a.min_version FROM announcements a
      WHERE a.sent_at IS NOT NULL AND a.withdrawn_at IS NULL AND (a.ends_at IS NULL OR a.ends_at > ?1)
        AND NOT EXISTS (SELECT 1 FROM announcement_seen s WHERE s.announcement_id = a.id AND s.device_id = ?2)
        AND (a.audience = 'all'
          OR (a.audience = 'reseller' AND EXISTS (SELECT 1 FROM reseller_lines r WHERE r.user_id = ?3 AND r.enabled = 1))
          OR (a.audience = 'chosen' AND EXISTS (SELECT 1 FROM announcement_users u WHERE u.announcement_id = a.id AND u.user_id = ?3)))
      ORDER BY a.sent_at LIMIT 5`
  ).bind(now, d.id, d.user_id).all()).results;
  return rows.filter((a) => !a.min_version || !older(appVersion, a.min_version))
    .map((a) => ({ id: a.id, title: a.title, body: a.body, action: a.action || null }));
}

/** POST /api/tv/announcements/seen {id, opened}. */
export async function tvAnnouncementSeen(request, env, d) {
  if (!d) return json({ error: 'This device is not linked.' }, 401);
  const b = await body(request);
  const id = String(b?.id || '').slice(0, 40);
  const a = await env.DB.prepare('SELECT id FROM announcements WHERE id = ?1 AND sent_at IS NOT NULL').bind(id).first();
  if (!a) return json({ ok: true }); // withdrawn or deleted since: nothing to record
  await env.DB.prepare(`INSERT INTO announcement_seen (announcement_id, device_id, user_id, seen_at, opened) VALUES (?1, ?2, ?3, ?4, ?5)
      ON CONFLICT(announcement_id, device_id) DO UPDATE SET opened = MAX(opened, excluded.opened)`)
    .bind(a.id, d.id, d.user_id, Date.now(), b?.opened ? 1 : 0).run();
  return json({ ok: true });
}

// ---------------------------------------------------------------- admin

/** How many active accounts and linked devices a message with this audience reaches. */
async function reach(env, a) {
  const who = a.audience === 'reseller'
    ? 'u.id IN (SELECT user_id FROM reseller_lines WHERE enabled = 1)'
    : a.audience === 'chosen' ? 'u.id IN (SELECT user_id FROM announcement_users WHERE announcement_id = ?1)' : '1 = 1';
  const q = env.DB.prepare(
    `SELECT COUNT(*) AS accounts, COALESCE(SUM((SELECT COUNT(*) FROM devices d WHERE d.user_id = u.id AND d.revoked_at IS NULL)), 0) AS devices
       FROM users u WHERE u.status = 'active' AND ${who}`
  );
  const r = await (a.audience === 'chosen' ? q.bind(a.id) : q).first();
  return { accounts: r?.accounts || 0, devices: r?.devices || 0 };
}

export async function adminAnnouncements(env) {
  const rows = (await env.DB.prepare(
    `SELECT a.*, (SELECT COUNT(*) FROM announcement_seen s WHERE s.announcement_id = a.id) AS seen,
            (SELECT COUNT(*) FROM announcement_seen s WHERE s.announcement_id = a.id AND s.opened = 1) AS opened
       FROM announcements a ORDER BY a.sent_at IS NOT NULL, COALESCE(a.sent_at, a.updated_at) DESC LIMIT 100`
  ).all()).results;
  const chosen = (await env.DB.prepare(
    `SELECT au.announcement_id, u.id, u.email FROM announcement_users au JOIN users u ON u.id = au.user_id
      WHERE au.announcement_id IN (SELECT id FROM announcements ORDER BY COALESCE(sent_at, updated_at) DESC LIMIT 100) ORDER BY u.email`
  ).all()).results;
  const byId = {};
  chosen.forEach((c) => { (byId[c.announcement_id] = byId[c.announcement_id] || []).push({ id: c.id, email: c.email }); });
  const now = Date.now();
  const list = [];
  for (const a of rows) {
    list.push({
      id: a.id, title: a.title, body: a.body, action: a.action, audience: a.audience, minVersion: a.min_version, days: a.days,
      users: byId[a.id] || [], createdAt: a.created_at, createdBy: a.created_by, updatedAt: a.updated_at,
      sentAt: a.sent_at, sentBy: a.sent_by, endsAt: a.ends_at, withdrawnAt: a.withdrawn_at,
      state: !a.sent_at ? 'draft' : a.withdrawn_at ? 'withdrawn' : a.ends_at && a.ends_at <= now ? 'ended' : 'showing',
      reach: await reach(env, a), seen: a.seen, opened: a.opened,
    });
  }
  const resellerAccounts = (await env.DB.prepare('SELECT COUNT(DISTINCT user_id) AS n FROM reseller_lines WHERE enabled = 1').first())?.n || 0;
  return json({ announcements: list, actions: ACTIONS, resellerAccounts });
}

export async function adminAnnouncementSave(request, env, admin, audit) {
  const b = await body(request);
  const title = String(b?.title || '').trim().replace(/\s+/g, ' ');
  const text = String(b?.body || '').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const action = b?.action && ACTIONS[b.action] ? b.action : null;
  const audience = AUDIENCES.includes(b?.audience) ? b.audience : 'all';
  const minVersion = String(b?.minVersion || '').trim() || null;
  const days = Number(b?.days || 30);
  if (!title) return json({ error: 'Give the message a title.' }, 400);
  if (title.length > MAX_TITLE) return json({ error: `Keep the title to ${MAX_TITLE} characters (it's ${title.length}).` }, 400);
  if (!text) return json({ error: 'Write the message.' }, 400);
  if (text.length > MAX_BODY) return json({ error: `Keep the message to ${MAX_BODY} characters so it fits on a TV screen (it's ${text.length}).` }, 400);
  if (minVersion && !VERSION.test(minVersion)) return json({ error: 'Write the app version like 1.32.0, or leave it empty.' }, 400);
  if (!(Number.isInteger(days) && days >= 1 && days <= 365)) return json({ error: 'Show it for 1 to 365 days.' }, 400);
  const userIds = [...new Set((Array.isArray(b?.userIds) ? b.userIds : []).map(String))].slice(0, MAX_CHOSEN);
  if (audience === 'chosen' && !userIds.length) return json({ error: 'Choose at least one account.' }, 400);

  const now = Date.now();
  let id = b?.id ? String(b.id) : null;
  if (id) {
    const a = await env.DB.prepare('SELECT sent_at FROM announcements WHERE id = ?1').bind(id).first();
    if (!a) return json({ error: 'That draft was deleted.' }, 404);
    if (a.sent_at) return json({ error: 'This message was already sent, so it can\'t change. Withdraw it and send a copy instead.' }, 409);
    await env.DB.prepare('UPDATE announcements SET title = ?1, body = ?2, action = ?3, audience = ?4, min_version = ?5, days = ?6, updated_at = ?7 WHERE id = ?8')
      .bind(title, text, action, audience, minVersion, days, now, id).run();
  } else {
    id = randomToken(12);
    await env.DB.prepare(`INSERT INTO announcements (id, title, body, action, audience, min_version, days, created_at, created_by, updated_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?8)`).bind(id, title, text, action, audience, minVersion, days, now, admin.email).run();
  }
  const stmts = [env.DB.prepare('DELETE FROM announcement_users WHERE announcement_id = ?1').bind(id)];
  if (audience === 'chosen') {
    for (const u of userIds) stmts.push(env.DB.prepare('INSERT OR IGNORE INTO announcement_users (announcement_id, user_id) SELECT ?1, id FROM users WHERE id = ?2').bind(id, u));
  }
  await env.DB.batch(stmts);
  return json({ ok: true, id, reach: await reach(env, { id, audience }) });
}

export async function adminAnnouncementSend(request, env, admin, audit) {
  const b = await body(request);
  const a = await env.DB.prepare('SELECT * FROM announcements WHERE id = ?1').bind(String(b?.id || '')).first();
  if (!a) return json({ error: 'That draft was deleted.' }, 404);
  if (a.sent_at) return json({ error: 'This message was already sent.' }, 409);
  const r = await reach(env, a);
  if (!r.accounts) return json({ error: 'No active account gets this message. Choose who should get it.' }, 400);
  const now = Date.now();
  await env.DB.prepare('UPDATE announcements SET sent_at = ?1, sent_by = ?2, ends_at = ?3 WHERE id = ?4 AND sent_at IS NULL')
    .bind(now, admin.email, now + a.days * DAY, a.id).run();
  await audit(env, admin, 'announce_send', null, `"${a.title}" to ${r.accounts} account(s), ${r.devices} device(s)`, String(b?.reason || '').trim() || null);
  return json({ ok: true, reach: r });
}

export async function adminAnnouncementWithdraw(request, env, admin, audit) {
  const b = await body(request);
  const a = await env.DB.prepare('SELECT id, title, sent_at, withdrawn_at FROM announcements WHERE id = ?1').bind(String(b?.id || '')).first();
  if (!a || !a.sent_at) return json({ error: 'Only a sent message can be withdrawn.' }, 404);
  if (!a.withdrawn_at) {
    await env.DB.prepare('UPDATE announcements SET withdrawn_at = ?1 WHERE id = ?2').bind(Date.now(), a.id).run();
    await audit(env, admin, 'announce_withdraw', null, `"${a.title}"`, String(b?.reason || '').trim() || null);
  }
  return json({ ok: true });
}

export async function adminAnnouncementDelete(request, env) {
  const b = await body(request);
  const a = await env.DB.prepare('SELECT id, sent_at FROM announcements WHERE id = ?1').bind(String(b?.id || '')).first();
  if (!a) return json({ ok: true });
  if (a.sent_at) return json({ error: 'A sent message stays in the list; withdraw it instead.' }, 409);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM announcement_users WHERE announcement_id = ?1').bind(a.id),
    env.DB.prepare('DELETE FROM announcements WHERE id = ?1').bind(a.id),
  ]);
  return json({ ok: true });
}
