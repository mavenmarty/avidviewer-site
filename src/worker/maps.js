// Shared channel maps (Nov 29, 2026, owner: most playlists in Avid Viewer have the same catalog, so its channels and
// categories are worked out once, not on every TV).
//
// A map is created in Admin › Channel maps from a chosen account playlist: its live category names become the map's
// signature. Any account playlist whose catalog (sent by its TV, names and ids only, never logins) shares most of
// those category names uses the map. A TV of the account that has the chosen playlist builds the map with the TV's
// own rules and uploads it (only that account's TVs can, and only when asked); TVs
// then download it (GET /api/tv/maps/item) and look channels up by id instead of running the rules. The admin's fixes
// are kept as overrides and sent with the map.
import { json, body } from './auth.js';
import { suggestCategory, suggestSplit, country as countryOf, clean as cleanName } from './maprules.js';

function clip(v, n) { return typeof v === 'string' ? v.trim().slice(0, n) : ''; }

const MATCH = 0.6; // share of category names in common (of the smaller set) for a catalog to use a map
const MAP_MAX = 1_900_000;

/** How alike two sets of category names are: the share of the smaller set found in the other. */
function likeness(a, b) {
  if (!a.length || !b.length) return 0;
  const [small, big] = a.length <= b.length ? [a, new Set(b)] : [b, new Set(a)];
  let n = 0; for (const x of small) if (big.has(x)) n++;
  return n / small.length;
}

/** The map a catalog with these live category names uses, if any. */
export async function mapForNames(env, names) {
  if (!names.length) return null;
  const maps = (await env.DB.prepare('SELECT id, signature FROM channel_maps').all()).results;
  let best = null, score = 0;
  for (const m of maps) {
    let sig; try { sig = JSON.parse(m.signature); } catch { continue; }
    const s = likeness(names, sig);
    if (s >= MATCH && s > score) { best = m.id; score = s; }
  }
  return best;
}

/** Category names of a saved catalog, read by the database (not parsed here). */
async function namesOf(env, playlistId) {
  const r = await env.DB.prepare(`SELECT (SELECT json_group_array(json_extract(value, '$.n')) FROM json_each(data, '$.live')) AS names
    FROM playlist_catalogs WHERE playlist_id = ?1`).bind(playlistId).first();
  try { return JSON.parse(r?.names || '[]').filter(Boolean); } catch { return []; }
}

/** Matches every saved catalog against the maps again (after a map is created or removed). */
async function rematchAll(env) {
  const rows = (await env.DB.prepare(`SELECT playlist_id, (SELECT json_group_array(json_extract(value, '$.n')) FROM json_each(data, '$.live')) AS names
    FROM playlist_catalogs`).all()).results;
  for (const r of rows) {
    let names = []; try { names = JSON.parse(r.names || '[]').filter(Boolean); } catch {}
    const id = await mapForNames(env, names);
    await env.DB.prepare('UPDATE playlist_catalogs SET map_id = ?1 WHERE playlist_id = ?2').bind(id, r.playlist_id).run();
  }
}

/** For /api/tv/me: the maps this account's playlists use; [build] asks this TV to build one (its account has the source). */
export async function mapsFor(env, d) {
  const rows = (await env.DB.prepare(`SELECT c.playlist_id AS pl, m.id, m.version, m.updated_at, m.want_build, m.source
    FROM playlist_catalogs c JOIN channel_maps m ON m.id = c.map_id WHERE c.user_id = ?1`).bind(d.user_id).all()).results;
  return rows.map((r) => ({ pl: r.pl, id: r.id, v: r.version, rev: r.updated_at, build: Boolean((r.want_build || !r.version) && r.source === r.pl) }));
}

async function tvMap(env, url) {
  const id = clip(url.searchParams.get('id'), 40);
  const m = await env.DB.prepare('SELECT id, data, version, updated_at, overrides FROM channel_maps WHERE id = ?1').bind(id).first();
  if (!m || !m.data) return json({ error: 'No map yet.' }, 404);
  let overrides = {}; try { overrides = JSON.parse(m.overrides || '{}'); } catch {}
  // The map is sent as stored (text), with the overrides beside it.
  return new Response(`{"id":${JSON.stringify(m.id)},"v":${m.version},"rev":${m.updated_at},"overrides":${JSON.stringify(overrides)},"map":${m.data}}`,
    { headers: { 'content-type': 'application/json' } });
}

async function tvMapBuild(request, env, d) {
  const text = await request.text();
  if (text.length > MAP_MAX) return json({ error: 'Too big.' }, 413);
  let b; try { b = JSON.parse(text); } catch { return json({ error: 'Not JSON.' }, 400); }
  const id = clip(b?.id, 40);
  // Only a TV of the account with the map's source playlist, and only when a build is asked for.
  const m = await env.DB.prepare(`SELECT m.id FROM channel_maps m JOIN account_playlists a ON a.id = m.source
    WHERE m.id = ?1 AND a.user_id = ?2 AND (m.want_build = 1 OR m.version = 0)`).bind(id, d.user_id).first();
  if (!m) return json({ error: 'This TV isn\'t asked to build that map.' }, 403);
  // A build that failed on the TV: kept for the admin page.
  if (b?.error) {
    const name = (await env.DB.prepare('SELECT name, app_version FROM devices WHERE id = ?1').bind(d.id).first()) || {};
    await env.DB.prepare('UPDATE channel_maps SET build_error = ?1 WHERE id = ?2')
      .bind(clip(`${new Date().toISOString()} · ${name.name || 'a TV'} (${name.app_version || '?'}): ${String(b.error)}`, 400), id).run();
    return json({ ok: true });
  }
  const map = b?.map;
  if (!map || !Array.isArray(map.cats) || typeof map.ch !== 'object') return json({ error: 'Not a map.' }, 400);
  const now = Date.now();
  await env.DB.prepare('UPDATE channel_maps SET data = ?1, version = version + 1, built_at = ?2, built_by = ?3, want_build = 0, build_error = NULL, updated_at = ?2 WHERE id = ?4')
    .bind(JSON.stringify({ cats: map.cats.slice(0, 500).map((c) => clip(String(c), 80)), ch: map.ch }), now, d.id, id).run();
  return json({ ok: true });
}

/** /api/tv/maps/*, for a linked device. */
export async function handleMapsTv(request, env, url, d) {
  if (url.pathname === '/api/tv/maps/item' && request.method === 'GET') return tvMap(env, url);
  if (url.pathname === '/api/tv/maps/build' && request.method === 'POST') return tvMapBuild(request, env, d);
  return null;
}

// ---------------------------------------------------------------- admin
async function adminMaps(env, user) {
  const maps = (await env.DB.prepare(`SELECT m.id, m.label, m.version, m.built_at, m.want_build, m.source, m.overrides, m.updated_at, m.build_error,
      length(m.data) AS size, (SELECT count(*) FROM playlist_catalogs c WHERE c.map_id = m.id) AS used,
      (SELECT count(DISTINCT c.user_id) FROM playlist_catalogs c WHERE c.map_id = m.id) AS accounts
    FROM channel_maps m ORDER BY m.created_at`).all()).results
    .map((m) => { let o = {}; try { o = JSON.parse(m.overrides || '{}'); } catch {} return { ...m, overrides: undefined, fixes: ['cat', 'join', 'split', 'rename', 'name'].reduce((n, k) => n + Object.keys(o[k] || {}).length, 0) + (o.order ? 1 : 0) }; });
  // Account playlists with a catalog (live channels), to make a map from: biggest first.
  const mine = (await env.DB.prepare(`SELECT a.id, a.name, u.email, c.map_id, json_array_length(c.data, '$.live') AS cats
    FROM account_playlists a JOIN playlist_catalogs c ON c.playlist_id = a.id JOIN users u ON u.id = a.user_id
    WHERE a.removing = 0 AND json_array_length(c.data, '$.live') >= 5 ORDER BY cats DESC LIMIT 200`).all()).results;
  return json({ maps, mine });
}

async function adminMapCreate(request, env, user, audit) {
  const b = await body(request);
  const pl = clip(b?.playlistId, 40);
  const label = clip(String(b?.label || '').trim(), 60) || 'Shared map';
  const own = await env.DB.prepare('SELECT 1 FROM account_playlists WHERE id = ?1 AND removing = 0').bind(pl).first();
  if (!own) return json({ error: 'Choose a playlist.' }, 400);
  const names = await namesOf(env, pl);
  if (names.length < 5) return json({ error: 'That playlist\'s TV hasn\'t sent its channels yet.' }, 400);
  const id = 'map_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  const now = Date.now();
  await env.DB.prepare('INSERT INTO channel_maps (id, label, signature, source, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)')
    .bind(id, label, JSON.stringify(names), pl, now).run();
  await rematchAll(env);
  await audit(env, user, 'map.create', null, label);
  return json({ ok: true, id });
}

async function adminMapRebuild(request, env, user, audit) {
  const b = await body(request);
  const id = clip(b?.id, 40);
  await env.DB.prepare('UPDATE channel_maps SET want_build = 1, updated_at = ?1 WHERE id = ?2').bind(Date.now(), id).run();
  await audit(env, user, 'map.rebuild', null, id);
  return json({ ok: true });
}

async function adminMapRemove(request, env, user, audit) {
  const b = await body(request);
  const id = clip(b?.id, 40);
  await env.DB.batch([
    env.DB.prepare('UPDATE playlist_catalogs SET map_id = NULL WHERE map_id = ?1').bind(id),
    env.DB.prepare('DELETE FROM channel_maps WHERE id = ?1').bind(id),
  ]);
  await audit(env, user, 'map.remove', null, id);
  return json({ ok: true });
}

// ---------------------------------------------------------------- the map with the admin's fixes (Nov 29, 2026)
// Overrides: {cat: {id: category}, join: {id: id it joins}, split: {id: true}, rename: {old: new}, order: [categories]}.
// The TV applies the same rules (OneLive.ChannelMap); keep the two alike.

/** A map's channels as the guide shows them: for each channel id, the id it's shown as and its category. */
function effective(map, o) {
  const join = o.join || {}, split = o.split || {}, cat = o.cat || {}, rename = o.rename || {};
  const base = (id) => { const v = map.ch[id]; return v == null ? null : Array.isArray(v) ? map.cats[v[0]] : map.cats[v]; };
  const built = (id) => (Array.isArray(map.ch[id]) ? map.ch[id][1] : id);
  // Dec 7, 2026: like the TV (OneLive.ChannelMap.shownId), a chain that doesn't settle in 8 steps ends where it got
  // to, and a channel joined to itself is its own main. Before, the admin view gave up and showed the copies apart
  // (KCPQ Fox 13 Seattle looked impossible to join), while TVs showed them together.
  const shown = (id) => {
    let x = id;
    for (let i = 0; i < 8; i++) {
      if (split[x]) return x;
      if (join[x] && join[x] !== x) { x = join[x]; continue; }
      const b = built(x);
      if (b === x || split[x]) return x;
      x = b;
    }
    return x;
  };
  const catOf = (id) => {
    const sid = shown(id);
    const c = cat[sid] ?? cat[id] ?? base(sid) ?? base(id);
    return c == null ? null : (rename[c] ?? c);
  };
  return { shown, catOf, base, built };
}

/** The categories in the guide's order: the admin's order first, then the rest as built. */
function orderedCats(names, o) {
  const order = (o.order || []).filter((c) => names.includes(c));
  return order.concat(names.filter((c) => !order.includes(c)));
}

async function namesFor(env, source, ids) {
  if (!ids.length || !source) return {};
  const rows = (await env.DB.prepare(`SELECT json_extract(ch.value, '$[0]') AS id, json_extract(ch.value, '$[1]') AS name, json_extract(g.value, '$.n') AS grp
    FROM playlist_catalogs c, json_each(c.data, '$.live') g, json_each(g.value, '$.ch') ch
    WHERE c.playlist_id = ?1 AND json_extract(ch.value, '$[0]') IN (SELECT value FROM json_each(?2))`).bind(source, JSON.stringify(ids.slice(0, 2000))).all()).results;
  const out = {}; for (const r of rows) out[r.id] = { name: r.name, from: r.grp }; return out;
}

/**
 * A map's categories (with counts, in the guide's order) and channels: a search ([q]) or a category ([cat]). Each
 * channel says what it's shown as and its copies, and which fixes it has.
 */
async function adminMapView(env, url) {
  const id = clip(url.searchParams.get('id'), 40);
  const q = String(url.searchParams.get('q') || '').trim().toLowerCase().slice(0, 60);
  const inCat = url.searchParams.get('cat');
  const m = await env.DB.prepare('SELECT id, label, source, data, overrides, overrides_prev_note FROM channel_maps WHERE id = ?1').bind(id).first();
  if (!m) return json({ error: 'No such map.' }, 404);
  let map = null, o = {};
  try { map = m.data ? JSON.parse(m.data) : null; } catch {}
  try { o = JSON.parse(m.overrides || '{}'); } catch {}
  if (!map) return json({ id, label: m.label, built: false, categories: [], channels: [] });
  const { shown, catOf, base, built } = effective(map, o);
  const counts = {}, members = {};
  for (const k of Object.keys(map.ch)) {
    const s = shown(k);
    (members[s] = members[s] || []).push(k);
    if (s === k) { const c = catOf(k); if (c != null) counts[c] = (counts[c] || 0) + 1; }
  }
  // The channels asked for: a search's matches or a category's channels; shown as the guide's channels they're part of.
  let ids = [];
  if (q.length >= 2 && m.source) {
    ids = (await env.DB.prepare(`SELECT json_extract(ch.value, '$[0]') AS id FROM playlist_catalogs c, json_each(c.data, '$.live') g, json_each(g.value, '$.ch') ch
      WHERE c.playlist_id = ?1 AND lower(json_extract(ch.value, '$[1]')) LIKE ?2 LIMIT 150`).bind(m.source, '%' + q + '%').all()).results.map((r) => r.id);
  } else if (inCat != null) {
    ids = Object.keys(map.ch).filter((k) => shown(k) === k && catOf(k) === inCat).slice(0, 400);
  }
  const heads = [], notInMap = [];
  for (const k of ids) {
    if (!(k in map.ch)) { notInMap.push(k); continue; }
    const s = shown(k); if (!heads.includes(s)) heads.push(s);
  }
  const want = new Set(notInMap);
  for (const h of heads) { want.add(h); (members[h] || []).forEach((x) => want.add(x)); for (const x of members[h] || []) { if (o.split?.[x]) want.add(built(x)); } }
  const names = await namesFor(env, m.source, [...want]);
  const nm = (k) => names[k]?.name || k;
  const matched = new Set(ids);
  const channels = heads.map((h) => ({
    id: h, name: o.name?.[h] || nm(h), named: Boolean(o.name?.[h]), providerName: nm(h), category: catOf(h), builtCategory: base(h), moved: Boolean(o.cat?.[h]), movedByRules: Boolean(o.auto?.cat?.includes(h)),
    splitFrom: o.split?.[h] ? nm(built(h)) : null,
    versions: (members[h] || [h]).sort((a, b) => (a === h ? -1 : b === h ? 1 : 0)).map((x) => ({
      id: x, name: nm(x), from: names[x]?.from || '', builtCategory: base(x), match: matched.has(x),
      how: x === h ? (o.split?.[x] ? (o.auto?.split?.includes(x) ? 'autosplit' : 'split') : 'main') : o.join?.[x] ? (o.auto?.join?.includes(x) ? 'autojoin' : 'joined') : 'rules',
    })),
  }));
  const loose = notInMap.map((k) => ({ id: k, name: nm(k), from: names[k]?.from || '' }));
  const allCats = [...new Set(Object.keys(counts).concat(Object.values(o.cat || {}).map((c) => o.rename?.[c] ?? c)))];
  const categories = orderedCats(allCats, o).map((c) => ({ name: c, count: counts[c] || 0, renamedFrom: Object.keys(o.rename || {}).filter((k) => o.rename[k] === c) }));
  return json({ id, label: m.label, built: true, categories, channels, loose, restorable: m.overrides_prev_note || null });
}

// ---------------------------------------------------------------- suggested fixes (Nov 30, 2026)

/** The fixes the learned rules suggest for map [m] (channels the admin fixed by hand are left alone). */
async function suggestions(env, m) {
  let map = null, o = {};
  try { map = JSON.parse(m.data); } catch {}
  try { o = JSON.parse(m.overrides || '{}'); } catch {}
  if (!map || !m.source) return null;
  const rows = (await env.DB.prepare(`SELECT json_extract(ch.value, '$[0]') AS id, json_extract(ch.value, '$[1]') AS name, json_extract(g.value, '$.n') AS grp
    FROM playlist_catalogs c, json_each(c.data, '$.live') g, json_each(g.value, '$.ch') ch WHERE c.playlist_id = ?1`).bind(m.source).all()).results;
  const info = {}; for (const r of rows) info[r.id] = { name: r.name || r.id, from: r.grp || '' };
  const auto = o.auto || {};
  const mine = (k) => (o.cat?.[k] && !auto.cat?.includes(k)) || (o.join?.[k] && !auto.join?.includes(k)) || (o.split?.[k] && !auto.split?.includes(k));
  // Start from the admin's own fixes only (the last suggestions are worked out again).
  const own = { ...o, cat: { ...(o.cat || {}) }, join: { ...(o.join || {}) }, split: { ...(o.split || {}) } };
  for (const k of auto.cat || []) delete own.cat[k];
  for (const k of auto.join || []) delete own.join[k];
  for (const k of auto.split || []) delete own.split[k];
  const { shown, base } = effective(map, own);
  const split = {}, join = {}, cat = {}, why = {};
  // Copies that look like other channels stand apart; split-off copies that are one channel go together.
  const firstOf = {};
  for (const k of Object.keys(map.ch)) {
    const s = shown(k);
    if (s === k || mine(k) || !info[k] || !info[s]) continue;
    const r = suggestSplit(info[k], info[s]);
    if (!r) continue;
    const key = (countryOf(info[k].from, info[k].name) || 'US') + ':' + cleanName(info[k].name).replace(/\s/g, '');
    if (firstOf[key] && firstOf[key] !== s) { join[k] = firstOf[key]; why[k] = r; continue; }
    firstOf[key] = k; split[k] = true; why[k] = r;
  }
  const after = effective(map, { ...own, split: { ...own.split, ...split }, join: { ...own.join, ...join } });
  for (const k of Object.keys(map.ch)) {
    if (after.shown(k) !== k || mine(k) || !info[k]) continue;
    const now = own.cat[k] ?? base(k);
    const c = suggestCategory(info[k].name, info[k].from, base(k));
    if (c && c !== now) cat[k] = c;
  }
  return { o, info, split, join, cat, why, base };
}

/** A preview of the suggested fixes: moves by category, and the copies that would stand apart. */
async function adminMapSuggest(env, url) {
  const id = clip(url.searchParams.get('id'), 40);
  const m = await env.DB.prepare('SELECT id, source, data, overrides FROM channel_maps WHERE id = ?1').bind(id).first();
  if (!m) return json({ error: 'No such map.' }, 404);
  const s = await suggestions(env, m);
  if (!s) return json({ error: 'This map isn\'t built yet.' }, 400);
  const moves = {};
  for (const [k, c] of Object.entries(s.cat)) {
    const from = s.o.cat?.[k] && !s.o.auto?.cat?.includes(k) ? s.o.cat[k] : s.base(k) || '—';
    const g = (moves[from + '\u0000' + c] = moves[from + '\u0000' + c] || { from, to: c, n: 0, names: [] });
    g.n++; if (g.names.length < 8) g.names.push(s.info[k].name);
  }
  const apart = {};
  for (const k of [...Object.keys(s.split), ...Object.keys(s.join)]) {
    const g = (apart[s.why[k]] = apart[s.why[k]] || { why: s.why[k], n: 0, names: [] });
    g.n++; if (g.names.length < 8) g.names.push(s.info[k].name + (s.info[k].from ? ' (' + s.info[k].from + ')' : ''));
  }
  const a = s.o.auto || {};
  const fresh = Object.entries(s.cat).filter(([k, c]) => !(a.cat?.includes(k) && s.o.cat?.[k] === c)).length
    + Object.keys(s.split).filter((k) => !a.split?.includes(k)).length + Object.entries(s.join).filter(([k, t]) => !(a.join?.includes(k) && s.o.join?.[k] === t)).length;
  const applied = s.o.auto ? ['cat', 'join', 'split'].reduce((n, k) => n + (s.o.auto[k]?.length || 0), 0) : 0;
  return json({
    moves: Object.values(moves).sort((a, b) => b.n - a.n), apart: Object.values(apart).sort((a, b) => b.n - a.n),
    total: Object.keys(s.cat).length + Object.keys(s.split).length + Object.keys(s.join).length, fresh, applied,
  });
}

/** Applies the suggested fixes (replacing the last ones applied), or undoes them ([undo]). */
async function adminMapSuggestApply(request, env, user, audit) {
  const b = await body(request);
  const id = clip(b?.id, 40), undo = b?.undo === true;
  const m = await env.DB.prepare('SELECT id, source, data, overrides FROM channel_maps WHERE id = ?1').bind(id).first();
  if (!m) return json({ error: 'No such map.' }, 404);
  const s = undo ? null : await suggestions(env, m);
  if (!undo && !s) return json({ error: 'This map isn\'t built yet.' }, 400);
  let n = 0;
  await changeFixes(env, id, (o) => {
    const auto = o.auto || {};
    for (const k of auto.cat || []) delete o.cat?.[k];
    for (const k of auto.join || []) delete o.join?.[k];
    for (const k of auto.split || []) delete o.split?.[k];
    delete o.auto;
    if (undo) return;
    o.cat = o.cat || {}; o.join = o.join || {}; o.split = o.split || {};
    Object.assign(o.cat, s.cat); Object.assign(o.join, s.join); Object.assign(o.split, s.split);
    o.auto = { cat: Object.keys(s.cat), join: Object.keys(s.join), split: Object.keys(s.split) };
    n = o.auto.cat.length + o.auto.join.length + o.auto.split.length;
    // New categories go next to their kind in the admin's order (Local - CBS by Local - NBC, UK - News by UK - Sports).
    if (o.order?.length) {
      for (const c of new Set(Object.values(s.cat))) {
        if (o.order.includes(c)) continue;
        const kind = c.includes(' - ') ? c.split(' - ')[0] + ' - ' : null;
        let at = -1;
        o.order.forEach((x, i) => { if (kind && x.startsWith(kind)) at = i; });
        if (at < 0 && kind === 'Local - ') at = o.order.indexOf('Local stations');
        if (at < 0 && /\+$/.test(c)) o.order.forEach((x, i) => { if (/\+$|^Sports$/.test(x)) at = i; });
        if (at >= 0) o.order.splice(at + 1, 0, c);
      }
    }
  });
  await audit(env, user, 'map.suggest', null, undo ? `${id} undone` : `${id}: ${n} fixes`);
  return json({ ok: true, n });
}

/** Changes the admin's fixes of map [id] with [f] (overrides object) and saves them; TVs take them at their next check-in. */
async function changeFixes(env, id, f, ch = null) {
  const m = await env.DB.prepare('SELECT overrides FROM channel_maps WHERE id = ?1').bind(id).first();
  if (!m) return false;
  let o = {}; try { o = JSON.parse(m.overrides || '{}'); } catch {}
  f(o);
  // A channel the admin fixes by hand is the admin's from now on, not the suggestions'.
  if (ch && o.auto) for (const k of ['cat', 'join', 'split']) if (o.auto[k]) o.auto[k] = o.auto[k].filter((x) => x !== ch);
  for (const k of ['cat', 'join', 'split', 'rename', 'name']) if (o[k] && !Object.keys(o[k]).length) delete o[k];
  if (o.order && !o.order.length) delete o.order;
  await env.DB.prepare('UPDATE channel_maps SET overrides = ?1, updated_at = ?2 WHERE id = ?3').bind(JSON.stringify(o), Date.now(), id).run();
  return true;
}

async function adminMapFix(request, env, user, audit) {
  const b = await body(request);
  const id = clip(b?.id, 40), ch = clip(b?.ch, 120);
  const cat = b?.category == null ? null : clip(String(b.category).trim(), 80);
  if (!ch || !(await changeFixes(env, id, (o) => { o.cat = o.cat || {}; if (cat) o.cat[ch] = cat; else delete o.cat[ch]; }, ch))) return json({ error: 'No such map.' }, 404);
  await audit(env, user, 'map.fix', null, `${ch} → ${cat || '(as built)'}`);
  return json({ ok: true });
}

/** Joins channel [ch] (and its copies) into [into], or undoes a join ([into] null). */
async function adminMapJoin(request, env, user, audit) {
  const b = await body(request);
  const id = clip(b?.id, 40), ch = clip(b?.ch, 120), into = b?.into == null ? null : clip(b.into, 120);
  if (!ch || ch === into) return json({ error: 'Choose two different channels.' }, 400);
  let loop = false;
  const ok = await changeFixes(env, id, (o) => {
    o.join = o.join || {}; o.split = o.split || {};
    // Dec 7, 2026: never a channel joined to itself or a circle of joins; [into] joined to [ch] is turned round instead.
    if (into) {
      for (let x = into, i = 0; i < 20 && o.join[x]; i++) { if (o.join[x] === ch) { loop = true; break; } x = o.join[x]; }
      if (o.join[into] === ch) { delete o.join[into]; loop = false; }
      if (loop) return;
      o.join[ch] = into; delete o.split[ch];
    } else delete o.join[ch];
  }, ch);
  if (loop) return json({ error: 'That would join these channels in a circle. Undo one of their joins first.' }, 400);
  if (!ok) return json({ error: 'No such map.' }, 404);
  await audit(env, user, 'map.join', null, into ? `${ch} → ${into}` : `${ch} (undone)`);
  return json({ ok: true });
}

/** Makes copy [ch] its own channel again, or undoes that ([on] false). */
async function adminMapSplit(request, env, user, audit) {
  const b = await body(request);
  const id = clip(b?.id, 40), ch = clip(b?.ch, 120), on = b?.on !== false;
  const ok = ch && await changeFixes(env, id, (o) => {
    o.split = o.split || {}; o.join = o.join || {};
    if (on) { o.split[ch] = true; delete o.join[ch]; } else delete o.split[ch];
  }, ch);
  if (!ok) return json({ error: 'No such map.' }, 404);
  await audit(env, user, 'map.split', null, on ? ch : `${ch} (undone)`);
  return json({ ok: true });
}

/** Dec 4, 2026 (owner): names channel [ch] for every account using the map ([name] empty: the provider's name again). */
async function adminMapName(request, env, user, audit) {
  const b = await body(request);
  const id = clip(b?.id, 40), ch = clip(b?.ch, 120), name = clip(String(b?.name || '').trim(), 80);
  if (!ch || !(await changeFixes(env, id, (o) => { o.name = o.name || {}; if (name) o.name[ch] = name; else delete o.name[ch]; }))) return json({ error: 'No such map.' }, 404);
  await audit(env, user, 'map.name', null, `${ch} → ${name || '(provider name)'}`);
  return json({ ok: true });
}

/** Dec 4, 2026: puts back the fixes as they were before the last bulk change. */
async function adminMapRestore(request, env, user, audit) {
  const b = await body(request);
  const id = clip(b?.id, 40);
  const m = await env.DB.prepare('SELECT overrides_prev, overrides_prev_note FROM channel_maps WHERE id = ?1').bind(id).first();
  if (!m?.overrides_prev) return json({ error: 'Nothing to put back.' }, 400);
  await env.DB.prepare('UPDATE channel_maps SET overrides = overrides_prev, overrides_prev = NULL, overrides_prev_note = NULL, updated_at = ?1 WHERE id = ?2').bind(Date.now(), id).run();
  await audit(env, user, 'map.restore', null, `${id}: ${m.overrides_prev_note}`);
  return json({ ok: true });
}

/** Renames a category ([to] empty: back to its built name) or moves it ([move]: top, up, down, bottom). */
async function adminMapCategory(request, env, user, audit) {
  const b = await body(request);
  const id = clip(b?.id, 40), name = clip(String(b?.name || ''), 80);
  const to = b?.to == null ? undefined : clip(String(b.to).trim(), 80);
  const move = ['top', 'up', 'down', 'bottom'].includes(b?.move) ? b.move : null;
  const all = Array.isArray(b?.all) ? b.all.map((x) => clip(String(x), 80)).slice(0, 300) : [];
  if (!name) return json({ error: 'Choose a category.' }, 400);
  const ok = await changeFixes(env, id, (o) => {
    if (to !== undefined) {
      o.rename = o.rename || {};
      const orig = Object.keys(o.rename).find((k) => o.rename[k] === name) || name;
      if (!to || to === orig) delete o.rename[orig]; else o.rename[orig] = to;
      if (o.order) o.order = o.order.map((c) => (c === name ? (to || orig) : c));
    }
    if (move) {
      const list = orderedCats(all.length ? all : (o.order || []), o).filter((c, i, a) => a.indexOf(c) === i);
      const i = list.indexOf(name); if (i < 0) return;
      list.splice(i, 1);
      const j = move === 'top' ? 0 : move === 'bottom' ? list.length : move === 'up' ? Math.max(0, i - 1) : Math.min(list.length, i + 1);
      list.splice(j, 0, name);
      o.order = list;
    }
  });
  if (!ok) return json({ error: 'No such map.' }, 404);
  await audit(env, user, 'map.category', null, to !== undefined ? `${name} → ${to || '(as built)'}` : `${name} ${move}`);
  return json({ ok: true });
}

/** /api/admin/maps*, for an admin. */
export async function handleMapsAdmin(request, env, url, user, audit) {
  const p = url.pathname;
  if (request.method === 'GET') {
    if (p === '/api/admin/maps') return adminMaps(env, user);
    if (p === '/api/admin/maps/view') return adminMapView(env, url);
    if (p === '/api/admin/maps/suggest') return adminMapSuggest(env, url);
    return null;
  }
  switch (p) {
    case '/api/admin/maps/create': return adminMapCreate(request, env, user, audit);
    case '/api/admin/maps/rebuild': return adminMapRebuild(request, env, user, audit);
    case '/api/admin/maps/remove': return adminMapRemove(request, env, user, audit);
    case '/api/admin/maps/fix': return adminMapFix(request, env, user, audit);
    case '/api/admin/maps/join': return adminMapJoin(request, env, user, audit);
    case '/api/admin/maps/split': return adminMapSplit(request, env, user, audit);
    case '/api/admin/maps/category': return adminMapCategory(request, env, user, audit);
    case '/api/admin/maps/name': return adminMapName(request, env, user, audit);
    case '/api/admin/maps/restore': return adminMapRestore(request, env, user, audit);
    case '/api/admin/maps/suggest/apply': return adminMapSuggestApply(request, env, user, audit);
  }
  return null;
}

// ---------------------------------------------------------------- fixes kept when channel ids change (Dec 3, 2026)
/**
 * Avid Viewer 1.32 beta 12 numbers event slots apart from channels ("us1578947~e1"), so a channel no longer changes id
 * when a game shares its stream. A playlist's ids change once with that. When a device sends the source playlist's
 * channels and some fixed channels' ids are gone, each is found again by its name and category (same stream first),
 * the fixes move to the new id, and the map is asked to be built again.
 */
export async function carryFixes(env, pl, oldData, newLive) {
  let old; try { old = JSON.parse(oldData || '{}'); } catch { return; }
  if (!Array.isArray(old.live)) return;
  const maps = (await env.DB.prepare('SELECT id, overrides FROM channel_maps WHERE source = ?1').bind(pl).all()).results;
  if (!maps.length) return;
  const index = (live) => { const m = new Map(); for (const g of live) for (const [id, name] of g.ch || []) m.set(id, { name, group: g.n }); return m; };
  const before = index(old.live), after = index(newLive);
  const byNameGroup = new Map();
  for (const [id, x] of after) { const k = x.name + '\u0001' + x.group; (byNameGroup.get(k) || byNameGroup.set(k, []).get(k)).push(id); }
  const base = (id) => id.split('~')[0];
  for (const m of maps) {
    let o; try { o = JSON.parse(m.overrides || '{}'); } catch { continue; }
    const used = new Set(), memo = new Map();
    const move = (id) => {
      if (memo.has(id)) return memo.get(id);
      const r = find(id); memo.set(id, r); return r;
    };
    const find = (id) => {
      if (after.has(id) || !before.has(id)) return id;
      const x = before.get(id);
      const cands = (byNameGroup.get(x.name + '\u0001' + x.group) || []).filter((c) => !used.has(c));
      const pick = cands.find((c) => base(c) === base(id)) || (cands.length === 1 ? cands[0] : null);
      if (!pick) return id;
      used.add(pick); return pick;
    };
    let n = 0;
    const remap = (obj, values) => {
      if (!obj) return obj;
      const out = {};
      for (const [k, v] of Object.entries(obj)) {
        const nk = move(k); const nv = values ? move(v) : v;
        if (nk !== k || nv !== v) n++;
        out[nk] = nv;
      }
      return out;
    };
    o.cat = remap(o.cat, false); o.split = remap(o.split, false); o.join = remap(o.join, true); o.name = remap(o.name, false);
    if (o.auto) for (const k of ['cat', 'join', 'split']) if (o.auto[k]) o.auto[k] = o.auto[k].map((id) => move(id));
    if (!n) continue;
    await env.DB.prepare('UPDATE channel_maps SET overrides = ?1, want_build = 1, updated_at = ?2 WHERE id = ?3').bind(JSON.stringify(o), Date.now(), m.id).run();
  }
}
