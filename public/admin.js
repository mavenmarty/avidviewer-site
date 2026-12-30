// The admin view (/admin/). See src/worker/admin.js for the rules: an admin account signed in with a passkey.
(function () {
  var WA = window.SimpleWebAuthnBrowser;
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function get(path) { return fetch(path, { credentials: 'same-origin' }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { d._ok = r.ok; d._status = r.status; return d; }); }); }
  function post(path, data) {
    return fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(data || {}) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { d._ok = r.ok; d._status = r.status; return d; }); });
  }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }
  function when(v) {
    if (!v) return '—';
    var d = new Date(typeof v === 'number' ? v : Date.parse(v));
    return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) + ' ' + d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }
  function table(t, head, rows) {
    t.innerHTML = '';
    var tr = el('tr'); head.forEach(function (h) { tr.appendChild(el('th', null, h)); }); t.appendChild(tr);
    if (!rows.length) { var e = el('tr'); var td = el('td', 'soft', 'Nothing yet.'); td.colSpan = head.length; e.appendChild(td); t.appendChild(e); }
    rows.forEach(function (r) { var row = el('tr'); r.cells.forEach(function (c) { row.appendChild(el('td', null, c)); }); if (r.onclick) { row.tabIndex = 0; row.addEventListener('click', r.onclick); row.addEventListener('keydown', function (e) { if (e.key === 'Enter') r.onclick(); }); } t.appendChild(row); });
  }
  var ACTIONS = {
    'map.suggest': 'Applied or undid suggested fixes in a shared map',
    'map.join': 'Joined channels in a shared map', 'map.split': 'Split a copy off in a shared map', 'map.category': 'Changed a category in a shared map',
    'map.create': 'Made a shared channel map', 'map.rebuild': 'Asked for a channel map to be built again', 'map.remove': 'Removed a shared channel map', 'map.fix': 'Moved a channel in a shared map', suspend: 'Suspended', device_limit: 'Changed the device limit', unsuspend: 'Lifted suspension', 'delete': 'Deleted account', revoke_tv: 'Signed out device', playlist_add: 'Added a playlist', link_device: 'Linked a device by its code', device_profiles: 'Chose a device’s profiles', resend_link: 'Sent sign-in link', end_sessions: 'Signed out browsers', note: 'Added note', beta_choose: 'Chose for the beta', beta_remove: 'Took out of the beta', beta_offer: 'Offered beta build', announce_send: 'Sent a message to the app', announce_withdraw: 'Withdrew a message', report_add: 'Added a report to a bug', report_file: 'Filed a bug', report_not_app: 'Marked a report not an app problem', report_need_info: 'Asked for details', report_ignore: 'Ignored a report', report_undo: 'Undid an automatic match', report_reopen: 'Put a report back in the queue', bug_note: 'Changed what a bug says', license_grant: 'Granted a license', license_revoke: 'Revoked licenses', reseller_renew: 'Asked for a line renewal', reseller_renew_cancel: 'Cancelled a line renewal', reseller_renew_resolve: 'Resolved a line renewal', reseller_enable: 'Turned on a line', reseller_disable: 'Turned off a line', reseller_hosts: 'Changed the reseller addresses', reseller_add_new: 'Added a new line', reseller_add_existing: 'Added an existing line', playlist_rename: 'Renamed a playlist', playlist_remove: 'Removed a playlist' };
  var RSSTATUS = { pending: 'Waiting for a device', running: 'Renewing', done: 'Renewed', failed: 'Failed', unknown: 'Result unknown: check the panel', cancelled: 'Cancelled', expired: 'No device checked in' };
  // Nov 20, 2026: licenses. Lengths match LENGTHS in src/worker/licenses.js.
  var LENGTHS = [['7d', '7 days'], ['1m', '1 month'], ['3m', '3 months'], ['6m', '6 months'], ['1y', '1 year'], ['perpetual', 'Perpetual']];
  function day(ms) { return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); }
  function licText(l) {
    if (!l || l.status === 'none') return 'No license';
    var k = l.kind === 'comp' ? 'Complimentary' : l.kind === 'paid' ? 'Paid' : 'Trial';
    if (l.perpetual) return k + ' · perpetual';
    return k + (l.status === 'expired' ? ' · ended ' : ' · ends ') + day(l.endsAt) + (l.status === 'ending' ? ' (soon)' : '');
  }

  // ---------------------------------------------------------------- gate
  function start() {
    get('/api/me').then(function (me) {
      if (me._status === 401) { location.href = '/signin/?next=' + encodeURIComponent('/admin/'); return; }
      $('adm-who').textContent = 'Signed in as ' + me.email;
      if (!me.admin) { gate("This account isn't an administrator."); return; }
      if (!me.adminReady) {
        gate(me.passkeys.length ? 'For safety, the admin view needs a sign-in with your passkey, not just an email link.' : 'The admin view needs a passkey. Add one on your Account page first, then sign in with it here.');
        if (me.passkeys.length) $('adm-passkey').hidden = false; else { var a = el('a', 'btn btn-primary', 'Add a passkey'); a.href = '/account/'; $('adm-gate').insertBefore(a, $('adm-gate-err')); }
        return;
      }
      $('adm').hidden = false; tab('dash');
    });
  }
  function gate(text) { $('adm-gate').hidden = false; $('adm-gate-msg').textContent = text; }
  $('adm-passkey').addEventListener('click', async function () {
    var o = await post('/api/passkeys/login/options');
    var resp; try { resp = await WA.startAuthentication({ optionsJSON: o.options }); } catch (e) { $('adm-gate-err').textContent = 'Passkey sign-in was cancelled.'; return; }
    var v = await post('/api/passkeys/login/verify', { challengeId: o.challengeId, response: resp });
    if (!v._ok) { $('adm-gate-err').textContent = v.error || "That didn't work."; return; }
    location.reload();
  });

  // ---------------------------------------------------------------- tabs
  var loaded = {};
  function tab(name) {
    document.querySelectorAll('[role=tab]').forEach(function (b) { b.setAttribute('aria-selected', String(b.dataset.tab === name)); });
    document.querySelectorAll('[data-panel]').forEach(function (p) { p.hidden = p.dataset.panel !== name; });
    ({ dash: loadStats, reports: loadReports, people: loadUsers, audit: loadAudit, news: loadNews, beta: loadBeta, maps: loadMaps, msgs: loadMsgs })[name]();
  }
  document.querySelectorAll('[role=tab]').forEach(function (b) { b.addEventListener('click', function () { tab(b.dataset.tab); }); });

  function loadStats() {
    get('/api/admin/stats').then(function (s) {
      var box = $('adm-stats'); box.innerHTML = '';
      [['Accounts', s.users], ['New, 7 days', s.new7], ['New, 30 days', s.new30], ['Signed in, 7 days', s.active7], ['Linked devices', s.tvs],
       ['Devices seen, 7 days', s.tvs7], ['With a passkey', s.passkeys], ['Suspended', s.suspended], ['Playlists', s.playlists + (s.playlistsWaiting ? ' · ' + s.playlistsWaiting + ' waiting' : '')], ['Launch news', s.launchNews]]
        .forEach(function (k) { var c = el('div', 'adm-stat'); c.appendChild(el('span', 'n', String(k[1] || 0))); c.appendChild(el('span', 'l', k[0])); box.appendChild(c); });
      var bars = $('adm-daily'); bars.innerHTML = '';
      var byDay = {}; (s.daily || []).forEach(function (d) { byDay[d.day] = d.n; });
      var max = Math.max(1, Math.max.apply(null, Object.values(byDay).concat([1])));
      for (var i = 29; i >= 0; i--) {
        var day = new Date(Date.now() - i * 864e5).toISOString().slice(0, 10), n = byDay[day] || 0;
        var b = el('div', 'bar'); b.style.height = Math.max(2, Math.round(100 * n / max)) + '%'; b.title = day + ': ' + n; bars.appendChild(b);
      }
      table($('adm-versions'), ['App version', 'Devices'], (s.versions || []).map(function (v) { return { cells: [v.v, String(v.n)] }; }));
      loadReseller();
      var pp = s.passkeyProblems || [];
      $('adm-pk-none').hidden = pp.length > 0;
      table($('adm-pk'), ['Account', 'When', 'What', 'Why'], pp.map(function (x) {
        return { cells: [x.email || '—', when(x.at) + (x.browser ? ' · ' + x.browser : ''), x.step === 'unlock' ? 'Unlock' : 'Set-up (' + (x.step || '?') + ')', (x.error || 'error') + (x.message ? ' ' + x.message : '')],
          onclick: function () { var t = document.querySelector('[data-tab=people]'); if (t) t.click(); loadUser(x.id); } };
      }));
      var le = s.licensesEnding || [];
      $('adm-ending-none').hidden = le.length > 0;
      table($('adm-ending'), ['Account', 'License', ''], le.map(function (x) {
        return { cells: [x.email, licText(x), 'Open'], onclick: function () { var t = document.querySelector('[data-tab=people]'); if (t) t.click(); loadUser(x.id); } };
      }));
    });
  }

  // Nov 21, 2026: reseller lines (src/worker/reseller.js). Credits, addresses, renewals waiting or recent.
  function after(p) { return p.then(function (r) { if (r._ok) loadReseller(); return r; }); }
  function loadReseller() {
    get('/api/admin/reseller').then(function (d) {
      var st = $('adm-rs-state');
      if (!d._ok) { st.textContent = d.error || "Couldn't load."; return; }
      var bits = [d.configured ? 'Reseller key set' : 'OFF: RESELLER_API_KEY / RESELLER_API_BASE secrets missing'];
      if (d.reseller) bits.push(d.reseller.error ? d.reseller.error : d.reseller.refused ? 'The panel refused the key: ' + d.reseller.refused : 'Credits: ' + (d.reseller.credits == null ? '?' : d.reseller.credits) + (d.reseller.enabled === false ? ' (reseller account turned off)' : ''));
      bits.push(plural(d.lines || 0, 'confirmed line'));
      bits.push(d.hosts.length ? 'Addresses: ' + d.hosts.join(', ') + ((d.aliases || []).length ? ' (moved here: ' + d.aliases.join(', ') + ')' : '') : 'No server addresses yet');
      st.textContent = bits.join(' · ');
      st.className = !d.configured || !d.hosts.length || (d.reseller && (d.reseller.error || d.reseller.refused || (d.reseller.credits != null && Number(d.reseller.credits) < 5))) ? 'adm-warn' : 'soft';
      $('adm-rs-hosts-in').value = d.hosts.join(', ');
      $('adm-rs-aliases-in').value = (d.aliases || []).join(', ');
      var tr = d.trial || {};
      $('adm-rs-trial-state').textContent = '1-day trials added today: ' + (tr.today || 0) + ' of the panel\'s ' + (tr.perDay || 10) + ' (Mountain time). Make them in the panel (1 Day, no credits), then add them to an account as an Existing line with 1-day trial ticked.';
      table($('adm-rs-renewals'), ['Account', 'Line', 'Renewal', 'Status', ''], (d.renewals || []).map(function (r) {
        var act = r.status === 'pending' ? 'Cancel' : r.status === 'unknown' ? 'Resolve' : '';
        return { cells: [r.email || '—', r.name || '—', plural(r.months, 'month') + ' · ' + when(r.createdAt), (RSSTATUS[r.status] || r.status) + (r.message && r.status !== 'done' ? ' · ' + r.message : ''), act], onclick: act ? function () {
          ask(act === 'Cancel' ? 'Cancel this renewal?' : 'Mark this renewal resolved?', act === 'Cancel' ? 'No credits are spent.' : 'Check the line in the provider panel first. This closes it so the line can be renewed again.', false, false, function (reason) { return after(post('/api/admin/reseller/renewal', { id: r.id, action: act.toLowerCase(), reason: reason })); }, null);
        } : null };
      }));
    });
  }
  $('adm-rs-hosts').addEventListener('submit', function (e) {
    e.preventDefault();
    var v = $('adm-rs-hosts-in').value, al = $('adm-rs-aliases-in').value;
    var first = v.split(/[\s,]+/).filter(Boolean)[0];
    ask('Save the reseller addresses?', 'Devices check playlists on these addresses with the provider: ' + (v.trim() || '(none)') + (al.trim() && first ? '. Logins on ' + al.trim() + ' move to ' + first + '.' : ''), false, false, function (reason) { return after(post('/api/admin/reseller/hosts', { hosts: v, aliases: al, reason: reason })); }, null);
  });

  /**
   * Dec 30, 2026 (owner): Add playlist, an M3U link put in the account for the customer. The link is locked here, for each
   * device that gets it and for the account's own key (playlists.js), so it never leaves this page readable.
   */
  function addPlaylistForm(u, d, profileChecks, reloadId) {
    var f = el('form', 'adm-license adm-addpl'), msg = el('p', 'form-msg'), profs = d.profiles || [];
    msg.setAttribute('role', 'status');
    function field(label, wide) { var i = el('input', wide ? 'wide' : null); i.placeholder = label; i.setAttribute('aria-label', label); i.autocomplete = 'off'; i.spellcheck = false; f.appendChild(i); return i; }
    var name = field('Playlist name'); name.maxLength = 60;
    var link = field('M3U link', true), guide = field('Guide link (XMLTV), if separate', true);
    var checks = profileChecks(profs.map(function (p) { return p.id; }), 'Profiles for the new playlist');
    if (profs.length) { checks.insertBefore(el('span', 'soft', 'Profiles:'), checks.firstChild); f.appendChild(checks); }
    var go = el('button', 'btn btn-ghost', 'Add playlist'); go.type = 'submit'; f.appendChild(go); f.appendChild(msg);
    function say(t) { msg.className = 'form-msg err'; msg.textContent = t; }
    f.addEventListener('submit', function (e) {
      e.preventDefault(); msg.textContent = '';
      var n = name.value.trim(), m3u = link.value.trim(), epg = guide.value.trim(), chosen = checks.ids();
      if (!n) { say('Give the playlist a name.'); return name.focus(); }
      if (!webLink(m3u)) { say('Enter the M3U link, starting with http:// or https://.'); return link.focus(); }
      if (epg && !webLink(epg)) { say('The guide link should start with http:// or https://.'); return guide.focus(); }
      // As the server sends it: linked devices with one of these profiles, on an app that uses account profiles.
      var mine = d.devices.filter(function (t) { return !t.removedAt && t.managed && t.profiles.some(function (p) { return chosen.indexOf(p) >= 0; }); });
      var ready = mine.filter(function (t) { return t.pubkey; });
      if (!ready.length && !d.accountPubkey) return say('Nothing can keep the link yet: ' + (profs.length ? 'choose a profile that is on a linked device' : 'link a device first') + ', or ask them to set up a passkey on their Playlists page.');
      var names = ready.map(function (t) { return t.name; }).join(', ');
      ask('Add “' + n + '” to ' + u.email + '?',
        (ready.length ? 'Goes to ' + names + ' within about a minute while Avid Viewer is open there, without their passkey. ' : 'No linked device gets it yet. ') +
        (d.accountPubkey ? 'Devices that get it later need them to unlock their Playlists page with their passkey once.' : 'They have no passkey set up, so devices that get it later wait until they set one up on their Playlists page.') +
        ' The link is locked in this browser and can’t be shown again here.', false, false, async function (reason) {
          var full = { name: n, type: 'm3u', epgUrl: epg, m3uUrl: m3u }, P = window.AvidPlaylists, seals = [];
          for (var i = 0; i < ready.length; i++) seals.push({ deviceId: ready[i].id, payload: await P.seal(ready[i].pubkey, full) });
          return post('/api/admin/playlist/add', { userId: u.id, name: n, profiles: chosen, seals: seals, reason: reason,
            sealed: d.accountPubkey ? await P.seal(d.accountPubkey, full, P.ACCOUNT) : null });
        }, reloadId);
    });
    return f;
  }
  function webLink(s) { try { return /^https?:\/\//i.test(s) && Boolean(new URL(s).hostname); } catch (e) { return false; } }

  // Nov 21, 2026: Add a line to an account: a new one from the panel, or one that already exists there.
  var shownLogin = null, packages = null;
  function addLineForm(u, s8, reloadId) {
    var f = el('form', 'adm-license adm-addline');
    var mode = el('select'); mode.setAttribute('aria-label', 'New or existing');
    [['new', 'New line'], ['existing', 'Existing line']].forEach(function (x) { var o = el('option', null, x[1]); o.value = x[0]; mode.appendChild(o); });
    var name = el('input'); name.placeholder = 'Playlist name'; name.value = 'TV'; name.setAttribute('aria-label', 'Playlist name');
    var pack = el('select'); pack.setAttribute('aria-label', 'Package'); pack.appendChild(el('option', null, 'Loading packages…'));
    var months = el('select'); months.setAttribute('aria-label', 'Length');
    [1, 3, 6, 12].forEach(function (n) { var o = el('option', null, plural(n, 'month')); o.value = String(n); months.appendChild(o); });
    var server = el('input'); server.placeholder = 'Server, or the panel\'s M3U link'; server.setAttribute('aria-label', 'Server');
    if (s8.hosts.length) server.value = 'http://' + s8.hosts[0];
    var user = el('input'); user.placeholder = 'Username'; user.setAttribute('aria-label', 'Username'); user.autocomplete = 'off';
    var pass = el('input'); pass.type = 'password'; pass.placeholder = 'Password'; pass.setAttribute('aria-label', 'Password'); pass.autocomplete = 'new-password';
    // Nov 22 (owner): an existing line can go to a playlist the account already has, instead of a new one.
    var target = el('select'); target.setAttribute('aria-label', 'Playlist');
    var o0 = el('option', null, 'As a new playlist'); o0.value = ''; target.appendChild(o0);
    (s8.playlists || []).forEach(function (p) { var o = el('option', null, 'Link to “' + p.name + '”'); o.value = p.id; target.appendChild(o); });
    // Dec 7, 2026 (owner): 1-day trials are made in the panel and added here as an existing line.
    var trialBox = el('label', 'adm-check'); var trialIn = el('input'); trialIn.type = 'checkbox'; trialBox.appendChild(trialIn); trialBox.appendChild(document.createTextNode(' 1-day trial'));
    var go = el('button', 'btn btn-primary', 'Add a line'); go.type = 'submit';
    function show() {
      var n = mode.value === 'new', link = !n && target.value;
      pack.hidden = months.hidden = !n; server.hidden = user.hidden = pass.hidden = target.hidden = trialBox.hidden = n; name.hidden = !!link;
      go.textContent = link ? 'Link the line' : 'Add a line';
    }
    mode.addEventListener('change', show); target.addEventListener('change', show);
    [mode, target, name, pack, months, server, user, pass, trialBox, go].forEach(function (x) { f.appendChild(x); });
    show();
    (packages ? Promise.resolve(packages) : get('/api/admin/reseller/packages').then(function (r) { if (r._ok) packages = r.packages; return r._ok ? r.packages : r; })).then(function (list) {
      pack.innerHTML = '';
      if (!Array.isArray(list)) { pack.appendChild(el('option', null, list.error || 'No packages')); return; }
      list.forEach(function (p) { var o = el('option', null, p.name); o.value = p.id; pack.appendChild(o); });
    });
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      var n = mode.value === 'new';
      if (!n && target.value) {
        var pn = target.options[target.selectedIndex].text.replace(/^Link to /, '');
        ask('Link this line?', 'Checks the line ' + user.value + ' with the provider and links it to ' + pn + ' in ' + u.email + '’s account. No playlist is added and nothing is sent to their devices; the login is only used for the check.', false, false, function (reason) {
          return post('/api/admin/reseller/add-line', { userId: u.id, reason: reason, mode: 'existing', playlistId: target.value, server: server.value, username: user.value, password: pass.value, trial: trialIn.checked })
            .then(function (r) { if (r._ok) pass.value = ''; return r; });
        }, reloadId);
        return;
      }
      var trial = !n && trialIn.checked;
      var text = (n ? 'Makes a new ' + months.options[months.selectedIndex].text + ' line (' + ((pack.options[pack.selectedIndex] || {}).text || '?') + ') from your credits' : 'Attaches the ' + (trial ? '1-day trial ' : '') + 'line ' + (user.value || 'from the link') + ' (checked with the provider first)') +
        ' and puts it in ' + u.email + '’s account as “' + (name.value || 'TV') + '”. ' +
        (s8.accountKey ? 'Its login is locked for their passkey; they choose the profiles.' : 'They have no passkey set up, so its login is locked for each of their linked devices and every profile gets it.');
      ask(trial ? 'Add this 1-day trial?' : n ? 'Add a new line?' : 'Add this line?', text, false, false, function (reason) {
        var data = { userId: u.id, name: name.value, reason: reason, mode: mode.value };
        if (n) { data.months = Number(months.value); data.pack = pack.value; } else { data.server = server.value; data.username = user.value; data.password = pass.value; data.trial = trialIn.checked; }
        return post('/api/admin/reseller/add-line', data).then(function (r) { if (r._ok) { shownLogin = { userId: u.id, login: r.login, delivered: r.delivered, devices: r.devices, warning: r.warning }; pass.value = ''; } return r; });
      }, reloadId);
    });
    return f;
  }

  $('adm-user-close').addEventListener('click', function () { $('adm-user-dlg').close(); });
  // A click on the dimmed area around the window closes it too.
  $('adm-user-dlg').addEventListener('click', function (e) { if (e.target === e.currentTarget) e.currentTarget.close(); });
  var qTimer;
  $('adm-q').addEventListener('input', function () { clearTimeout(qTimer); qTimer = setTimeout(loadUsers, 250); });
  $('adm-status').addEventListener('change', loadUsers);
  function loadUsers() {
    get('/api/admin/users?q=' + encodeURIComponent($('adm-q').value) + '&status=' + $('adm-status').value).then(function (d) {
      table($('adm-users'), ['Email', 'Joined', 'Last sign-in', 'Devices', 'Playlists', 'License', 'Status'], (d.users || []).map(function (u) {
        // Playlists: in the account, plus "+N on devices" typed on a device and never added to the account.
        var pl = String(u.playlists || 0) + (u.deviceOnlyPlaylists ? ' + ' + u.deviceOnlyPlaylists + ' on devices' : '');
        return { cells: [u.email + (u.role === 'admin' ? ' (admin)' : ''), when(u.createdAt), when(u.lastSignIn), String(u.tvs), pl, licText(u.license), u.status], onclick: function () { loadUser(u.id); } };
      }));
    });
  }

  var shownUser = null;
  function loadUser(id) {
    shownUser = id;
    get('/api/admin/user?id=' + encodeURIComponent(id)).then(function (d) {
      var box = $('adm-user'); box.innerHTML = '';
      var dlg = $('adm-user-dlg'); if (!dlg.open) { dlg.showModal(); dlg.scrollTop = 0; }
      if (!d._ok) { box.appendChild(el('p', 'soft', d.error || 'Not found.')); return; }
      var u = d.user;
      box.appendChild(el('h2', null, u.email));
      box.appendChild(el('p', 'soft', [u.status === 'suspended' ? 'SUSPENDED' : 'Active', u.role === 'admin' ? 'administrator' : '', 'joined ' + when(u.createdAt), 'last sign-in ' + when(u.lastSignIn), plural(u.playlists || 0, 'playlist') + ' in the account' + (u.deviceOnlyPlaylists ? ' + ' + u.deviceOnlyPlaylists + ' only on devices' : ''), 'watch history ' + (u.watchHistory ? 'on' : 'off')].filter(Boolean).join(' · ')));

      var acts = el('div', 'btn-row');
      function act(label, cls, fn) { var b = el('button', 'btn ' + cls, label); b.type = 'button'; b.addEventListener('click', fn); acts.appendChild(b); }
      act('Send sign-in link', 'btn-ghost', function () { ask('Send a sign-in link?', 'Emails ' + u.email + ' a one-time sign-in link (15 minutes).', false, true, function (reason) { return post('/api/admin/resend-link', { userId: u.id, reason: reason }); }, id); });
      act('Sign out all browsers', 'btn-ghost', function () { ask('Sign out every browser?', u.email + ' will need to sign in again on the website. Linked devices stay linked.', false, false, function (reason) { return post('/api/admin/end-sessions', { userId: u.id, reason: reason }); }, id); });
      if (u.status === 'suspended') act('Lift suspension', 'btn-ghost', function () { ask('Lift the suspension?', u.email + ' can sign in again; their devices keep working.', false, false, function (reason) { return post('/api/admin/suspend', { userId: u.id, suspend: false, reason: reason }); }, id); });
      else act('Suspend', 'btn-danger', function () { ask('Suspend this account?', u.email + " can't sign in, and is signed out of every browser. Linked devices stay linked but can't use account features until the suspension is lifted.", false, false, function (reason) { return post('/api/admin/suspend', { userId: u.id, suspend: true, reason: reason }); }, id); });
      act('Delete account', 'btn-danger', function () { ask('Delete this account?', 'Deletes ' + u.email + ' with its passkeys, browsers, linked devices and notes. The audit log keeps a record. This cannot be undone.', true, false, function (reason, confirmText) { return post('/api/admin/delete', { userId: u.id, reason: reason, confirm: confirmText }); }, null); });
      box.appendChild(acts);

      // License: what the account has now, Grant or extend (from the current end, so no days are lost), Revoke, history.
      box.appendChild(el('h3', null, 'License'));
      box.appendChild(el('p', u.license && (u.license.status === 'ending' || u.license.status === 'expired') ? 'adm-warn' : 'soft', licText(u.license)));
      var lf = el('form', 'adm-license');
      var sel = el('select'); sel.setAttribute('aria-label', 'Length');
      LENGTHS.forEach(function (x) { var o = el('option', null, x[1]); o.value = x[0]; sel.appendChild(o); });
      var kind = el('select'); kind.setAttribute('aria-label', 'Kind');
      [['trial', 'Trial'], ['comp', 'Complimentary']].forEach(function (x) { var o = el('option', null, x[1]); o.value = x[0]; kind.appendChild(o); });
      sel.addEventListener('change', function () { if (sel.value === 'perpetual') kind.value = 'comp'; });
      var gb = el('button', 'btn btn-primary', u.license && u.license.status !== 'none' && u.license.status !== 'expired' ? 'Extend' : 'Grant'); gb.type = 'submit';
      lf.appendChild(sel); lf.appendChild(kind); lf.appendChild(gb);
      lf.addEventListener('submit', function (e) {
        e.preventDefault();
        var len = sel.options[sel.selectedIndex].text;
        ask((gb.textContent === 'Extend' ? 'Extend by ' : 'Grant ') + len.toLowerCase() + '?', len === 'Perpetual' ? u.email + ' gets a license that never ends.' : (gb.textContent === 'Extend' ? 'Adds ' + len.toLowerCase() + ' from the current end date for ' : 'Gives ') + u.email + (gb.textContent === 'Extend' ? '.' : ' a ' + len.toLowerCase() + ' ' + (kind.value === 'comp' ? 'complimentary license' : 'trial') + ', starting now.'), false, false, function (reason) { return post('/api/admin/license', { userId: u.id, length: sel.value, kind: kind.value, reason: reason }); }, id);
      });
      if (u.license && u.license.status !== 'none') { var rv = el('button', 'linkish', 'Revoke license'); rv.type = 'button'; rv.addEventListener('click', function () { ask('Revoke the license?', 'Ends every license on ' + u.email + ' now. Nothing is blocked on their devices for now.', false, false, function (reason) { return post('/api/admin/license', { userId: u.id, revoke: true, reason: reason }); }, id); }); lf.appendChild(rv); }
      box.appendChild(lf);
      if ((d.licenses || []).length) {
        var ll = el('ul', 'rows');
        d.licenses.forEach(function (l) { var li = el('li'); li.appendChild(el('span', null, (l.kind === 'comp' ? 'Complimentary' : l.kind === 'paid' ? 'Paid' : 'Trial') + ': ' + day(l.startsAt) + ' – ' + (l.endsAt ? day(l.endsAt) : 'perpetual') + (l.revokedAt ? ' (revoked ' + day(l.revokedAt) + ')' : ''))); li.appendChild(el('span', 'soft', (l.source === 'auto' ? 'automatic' : l.by || l.source) + (l.note ? ' · "' + l.note + '"' : ''))); ll.appendChild(li); });
        box.appendChild(ll);
      }

      // Dec 27, 2026 (owner): the account's profiles as checkboxes, for a linked device and for one being linked.
      var profs = d.profiles || [];
      function profileChecks(on, label) {
        var w = el('div', 'adm-profs'); w.setAttribute('role', 'group'); w.setAttribute('aria-label', label);
        profs.forEach(function (p) {
          var l = el('label'), c = el('input'); c.type = 'checkbox'; c.defaultChecked = on.indexOf(p.id) >= 0; c.dataset.id = p.id;
          l.appendChild(c); l.appendChild(document.createTextNode(' ' + p.name + (p.kids ? ' (Kids)' : ''))); w.appendChild(l);
        });
        w.ids = function () { return Array.prototype.filter.call(w.querySelectorAll('input'), function (c) { return c.checked; }).map(function (c) { return c.dataset.id; }); };
        return w;
      }
      function profileList(ids) { return profs.filter(function (p) { return ids.indexOf(p.id) >= 0; }).map(function (p) { return p.name; }).join(', '); }

      // Dec 7, 2026 (owner): every playlist in the account, with Rename and Remove. Logins stay locked; only names show.
      var apl = d.accountPlaylists || [];
      box.appendChild(el('h3', null, 'Playlists' + (apl.length ? ' · ' + apl.length : '')));
      var pul = el('ul', 'rows');
      if (!apl.length) pul.appendChild(el('li', 'soft', 'No playlists in the account.'));
      var seen = {};
      apl.forEach(function (p) { var k = p.name.toLowerCase(); seen[k] = (seen[k] || 0) + 1; });
      apl.forEach(function (p) {
        var li = el('li'); li.appendChild(el('span', seen[p.name.toLowerCase()] > 1 ? 'adm-warn' : null, p.name + (seen[p.name.toLowerCase()] > 1 ? ' (same name as another)' : '')));
        li.appendChild(el('span', 'soft', [p.type === 'm3u' ? 'M3U' : 'Xtream', 'added ' + when(p.createdAt), plural(p.profiles, 'profile'),
          p.onDevices ? 'on ' + plural(p.onDevices, 'device') : 'on no device yet', p.waiting ? p.waiting + ' waiting' : '', p.failed ? 'couldn’t be added on ' + plural(p.failed, 'device') : '',
          p.unkept ? 'waiting for their passkey to keep the login' : '', p.line ? 'reseller line ' + p.line : '',
          p.removing ? 'being removed' : ''].filter(Boolean).join(' · ')));
        if (!p.removing) {
          var rn = el('button', 'linkish', 'Rename'); rn.type = 'button';
          rn.addEventListener('click', function () {
            var v = prompt('New name for “' + p.name + '”', p.name);
            if (v === null || !v.trim() || v.trim() === p.name) return;
            ask('Rename this playlist?', '“' + p.name + '” becomes “' + v.trim() + '” in ' + u.email + '’s account and on its devices at their next check.', false, false, function (reason) {
              return post('/api/admin/playlist/rename', { userId: u.id, id: p.id, name: v.trim(), reason: reason });
            }, id);
          });
          var rm = el('button', 'linkish adm-danger', 'Remove'); rm.type = 'button';
          rm.addEventListener('click', function () {
            ask('Remove “' + p.name + '”?', 'Takes it out of ' + u.email + '’s account and every profile. ' + (p.onDevices ? 'The ' + plural(p.onDevices, 'device') + ' that have it remove it at their next check; it stays listed as being removed until they do.' : 'No device has it yet, so it goes at once.') + (p.line ? ' The reseller line stays; it just no longer points at this playlist.' : '') + ' This can\'t be undone.', false, false, function (reason) {
              return post('/api/admin/playlist/remove', { userId: u.id, id: p.id, reason: reason });
            }, id);
          });
          li.appendChild(rn); li.appendChild(rm);
        }
        pul.appendChild(li);
      });
      box.appendChild(pul);
      if (u.status === 'active') box.appendChild(addPlaylistForm(u, d, profileChecks, id));

      // lines confirmed in this account: renew (from your credits, at a device's next check-in), turn on/off.
      var s8 = d.reseller || { lines: [], renewals: [] };
      if (s8.lines.length || s8.renewals.length || s8.on) {
        box.appendChild(el('h3', null, 'Reseller lines'));
        // The login of a line just added, shown once (never stored by the website).
        if (shownLogin && shownLogin.userId === u.id) {
          var lg = el('div', 'setup-card');
          lg.appendChild(el('p', null, 'Added. Pass these on to the customer if they need them; they won\u2019t be shown again.'));
          [['Server', shownLogin.login.server], ['Username', shownLogin.login.username], ['Password', shownLogin.login.password], ['M3U link', shownLogin.login.m3u]]
            .forEach(function (x) { var p = el('p', 'mono'); p.appendChild(el('strong', null, x[0] + ': ')); p.appendChild(document.createTextNode(x[1])); lg.appendChild(p); });
          lg.appendChild(el('p', 'fineprint', shownLogin.delivered === 'account' ? 'It\u2019s in their account, locked for their passkey: their Playlists page keeps it the next time they unlock, and they choose the profiles.' : 'Sent to ' + plural(shownLogin.devices, 'linked device') + ' (every profile has it; they can change that on their Playlists page).'));
          if (shownLogin.warning) lg.appendChild(el('p', 'adm-warn', shownLogin.warning));
          box.appendChild(lg); shownLogin = null;
        }
        if (s8.on) box.appendChild(addLineForm(u, s8, id));
        var sl = el('ul', 'rows');
        s8.lines.forEach(function (l) {
          var li = el('li');
          var ended = l.expiresAt && l.expiresAt <= Date.now();
          li.appendChild(el('span', !l.enabled || ended ? 'adm-warn' : null, (l.name || 'line') + (l.trial ? ' (1-day trial)' : '') + ': ' + (!l.enabled ? 'turned off' : ended ? 'ended ' + day(l.expiresAt) : l.expiresAt ? 'until ' + day(l.expiresAt) : 'active')));
          li.appendChild(el('span', 'soft', 'line ' + l.lineId + ' · checked ' + when(l.checkedAt)));
          // Where it stands: the account's playlist, its profiles, and each device it goes to through them.
          var where = el('div', 'adm-line-where');
          var pl = l.playlist;
          where.appendChild(el('p', pl && pl.waitingForPasskey ? 'adm-warn' : 'soft', !pl ? 'Not in the account as a playlist (typed on a device).'
            : 'Playlist \u201c' + pl.name + '\u201d: ' + (pl.waitingForPasskey ? 'waiting for them to unlock their Playlists page with their passkey to keep the login' : pl.kept ? 'login kept in the account' : 'login sent to their devices')));
          where.appendChild(el('p', l.profiles.length ? 'soft' : 'adm-warn', 'Profiles: ' + (l.profiles.length ? l.profiles.join(', ') : 'none yet (they choose them on their Playlists page)')));
          where.appendChild(el('p', l.devices.length ? 'soft' : 'adm-warn', 'Devices: ' + (l.devices.length ? l.devices.map(function (d) { return d.name + ' (' + d.state + (d.error ? ': ' + d.error : '') + ')'; }).join(', ') : 'none yet (it reaches a device when a profile on it has the playlist)')));
          li.appendChild(where);
          var f = el('form', 'adm-license');
          var m = el('select'); m.setAttribute('aria-label', 'Months');
          [1, 3, 6, 12].forEach(function (n) { var o = el('option', null, plural(n, 'month')); o.value = String(n); m.appendChild(o); });
          var rb = el('button', 'btn btn-primary', 'Renew'); rb.type = 'submit';
          f.appendChild(m); f.appendChild(rb);
          f.addEventListener('submit', function (e) {
            e.preventDefault();
            ask('Renew for ' + plural(Number(m.value), 'month') + '?', 'Uses your reseller credits. It happens the next time a device with this line checks in' + (l.devices.length ? '' : ' (no device has it right now)') + '.', false, false, function (reason) { return post('/api/admin/reseller/renew', { userId: u.id, lineId: l.lineId, months: Number(m.value), reason: reason }); }, id);
          });
          var tb = el('button', 'linkish', l.enabled ? 'Turn off at the provider' : 'Turn on at the provider'); tb.type = 'button';
          tb.addEventListener('click', function () {
            ask(l.enabled ? 'Turn this line off?' : 'Turn this line on?', l.enabled ? 'Channels stop working on every device using this line until it is turned back on.' : 'Channels work again on devices using this line.', false, false, function (reason) { return post('/api/admin/reseller/line', { userId: u.id, lineId: l.lineId, enabled: !l.enabled, reason: reason }); }, id);
          });
          f.appendChild(tb);
          li.appendChild(f);
          sl.appendChild(li);
        });
        box.appendChild(sl);
        if (s8.renewals.length) {
          var rl = el('ul', 'rows');
          s8.renewals.forEach(function (r) {
            var li = el('li');
            li.appendChild(el('span', null, plural(r.months, 'month') + ': ' + (RSSTATUS[r.status] || r.status) + (r.expiresAfter ? ', now until ' + day(r.expiresAfter) : '')));
            li.appendChild(el('span', 'soft', (r.by || '') + ' · ' + when(r.createdAt) + (r.message && r.status !== 'done' ? ' · ' + r.message : '')));
            if (r.status === 'pending' || r.status === 'unknown') {
              var act = r.status === 'pending' ? 'cancel' : 'resolve';
              var cb = el('button', 'linkish', act === 'cancel' ? 'Cancel' : 'Mark resolved'); cb.type = 'button';
              cb.addEventListener('click', function () { ask(act === 'cancel' ? 'Cancel this renewal?' : 'Mark resolved?', act === 'cancel' ? 'No credits are spent.' : 'Check the line in the provider panel first.', false, false, function (reason) { return post('/api/admin/reseller/renewal', { id: r.id, action: act, reason: reason }); }, id); });
              li.appendChild(cb);
            }
            rl.appendChild(li);
          });
          box.appendChild(rl);
        }
      }

      box.appendChild(el('h3', null, 'Devices'));
      // Dec 3, 2026 (owner): this account's device limit, changeable (the usual is the same for everyone).
      var lim = el('p', u.deviceLimitCustom ? 'adm-warn' : 'soft', 'Device limit: ' + u.deviceLimit + (u.deviceLimitCustom ? ' (changed; the usual is ' + u.usualDeviceLimit + ')' : ' (the usual)') + ' · ' + d.devices.filter(function (t) { return !t.removedAt; }).length + ' linked. ');
      var limBtn = el('button', 'linkish', 'Change'); limBtn.type = 'button';
      limBtn.addEventListener('click', function () {
        var v = prompt('Device limit for ' + u.email + ' (1–50; empty for the usual ' + u.usualDeviceLimit + ')', String(u.deviceLimit));
        if (v === null) return;
        v = v.trim();
        ask('Change the device limit?', u.email + ' can then have ' + (v || u.usualDeviceLimit) + ' linked devices' + (v ? '' : ' (the usual)') + '. Devices already linked stay linked either way.', false, false, function (reason) { return post('/api/admin/device-limit', { userId: u.id, limit: v === '' ? null : Number(v), reason: reason }); }, id);
      });
      lim.appendChild(limBtn); box.appendChild(lim);
      var LOGINS = ' Playlists that are new to it may wait until they sign in on the website with their passkey.';
      // Dec 27, 2026 (owner): link a device from the code a person sends to support.
      if (u.status === 'active') {
        var kf = el('form', 'adm-license adm-link'), kc = el('input'), kn = el('input'), kb = el('button', 'btn btn-ghost', 'Find device'), km = el('p', 'form-msg'), kp = profileChecks([], 'Profiles for the new device');
        kb.type = 'submit'; km.setAttribute('role', 'status');
        kc.placeholder = 'Code on their device'; kc.maxLength = 12; kc.autocomplete = 'off'; kc.spellcheck = false; kc.setAttribute('aria-label', 'Code shown on the device');
        kn.placeholder = 'Device name (optional)'; kn.maxLength = 60; kn.autocomplete = 'off'; kn.setAttribute('aria-label', 'Name for the device (optional)');
        kf.addEventListener('submit', function (e) {
          e.preventDefault();
          var code = kc.value.trim();
          if (!code || kb.disabled) return;
          kb.disabled = true; km.className = 'form-msg'; km.textContent = 'Looking…';
          post('/api/admin/link-device/lookup', { code: code }).catch(function () { return { _ok: false }; }).then(function (r) {
            kb.disabled = false; km.textContent = '';
            if (!r._ok) { km.className = 'form-msg err'; km.textContent = r.error || "That didn't work."; return; }
            var chosen = kp.ids();
            var what = [r.name, r.model !== r.name ? r.model : '', r.appVersion ? 'Avid Viewer ' + r.appVersion : ''].filter(Boolean).join(' · ') || 'A device';
            ask('Link this device to ' + u.email + '?', what + '. ' + (r.showing ? 'It links itself within a few seconds.' : 'It isn’t showing this code right now, so it may not link. Ask for the code it shows now.') + (!profs.length ? '' : chosen.length ? ' Profiles: ' + profileList(chosen) + '.' : ' No profiles chosen: it gets no playlists from the account until it has one.') + LOGINS + ' Make sure the person who sent the code owns this account.', false, false,
              function (reason) { return post('/api/admin/link-device', { userId: u.id, code: code, name: kn.value, profiles: chosen, reason: reason }).then(function (x) { if (x._ok) setTimeout(function () { var typing = Array.prototype.some.call($('adm-user').querySelectorAll('input, textarea'), function (i) { return i.type === 'checkbox' ? i.checked !== i.defaultChecked : i.value; }); if ($('adm-user-dlg').open && shownUser === u.id && !$('adm-dialog').open && !typing) loadUser(u.id); }, 8000); return x; }); }, id);
          });
        });
        [kc, kn].forEach(function (x) { kf.appendChild(x); });
        if (profs.length) { kp.insertBefore(el('span', 'soft', 'Profiles:'), kp.firstChild); kf.appendChild(kp); }
        kf.appendChild(kb);
        box.appendChild(el('p', 'soft', 'Link a device: enter the 8-character code it shows (welcome screen, or Settings › Account). It must stay on with that code showing.'));
        if (!profs.length) box.appendChild(el('p', 'soft', 'This account has no profiles yet, so there are none to choose for its devices. They add one on the website’s Profiles page.'));
        box.appendChild(kf); box.appendChild(km);
      }
      var tvs = el('ul', 'rows');
      if (!d.devices.length) tvs.appendChild(el('li', 'soft', 'No devices linked.'));
      d.devices.forEach(function (t) {
        var li = el('li'); li.appendChild(el('span', null, t.name));
        li.appendChild(el('span', 'soft', [t.model, t.appVersion ? 'Avid Viewer ' + t.appVersion : '', 'linked ' + when(t.linkedAt), 'last seen ' + when(t.lastSeen), t.removedAt ? 'removed ' + when(t.removedAt) : ''].filter(Boolean).join(' · ')));
        if (!t.removedAt) { var x = el('button', 'linkish', 'Sign out this device'); x.type = 'button'; x.addEventListener('click', function () { ask('Sign out "' + t.name + '"?', 'The device unlinks itself the next time it checks in. Its playlists stay on the device.', false, false, function (reason) { return post('/api/admin/revoke-tv', { deviceId: t.id, reason: reason }); }, id); }); li.appendChild(x); }
        if (!t.removedAt && profs.length) {
          if (!t.managed) li.appendChild(el('span', 'soft adm-profs', 'Profiles: can be chosen once it has checked in (within a minute or so, app 1.15.0 or later).'));
          else {
            var pc = profileChecks(t.profiles, 'Profiles on ' + t.name), sv = el('button', 'linkish', 'Save profiles'); sv.type = 'button'; sv.hidden = true;
            pc.insertBefore(el('span', 'soft', t.profiles.length ? 'Profiles:' : 'No profiles, so no playlists from the account:'), pc.firstChild);
            pc.addEventListener('change', function () { sv.hidden = pc.ids().slice().sort().join() === t.profiles.slice().sort().join(); });
            sv.addEventListener('click', function () {
              var ids = pc.ids();
              ask('Change the profiles on “' + t.name + '”?', ids.length ? 'It will have: ' + profileList(ids) + '. It picks this up within about a minute while Avid Viewer is open, and playlists none of them has are removed from it.' + LOGINS : 'With no profiles, it gets no playlists from the account, and the ones it got from it are removed.', false, false,
                function (reason) { return post('/api/admin/device-profiles', { userId: u.id, deviceId: t.id, profiles: ids, reason: reason }); }, id);
            });
            pc.appendChild(sv); li.appendChild(pc);
          }
        }
        tvs.appendChild(li);
      });
      box.appendChild(tvs);

      box.appendChild(el('h3', null, 'Signed-in browsers'));
      var ss = el('ul', 'rows');
      if (!d.sessions.length) ss.appendChild(el('li', 'soft', 'None.'));
      d.sessions.forEach(function (s) { var li = el('li'); li.appendChild(el('span', null, s.label || 'A browser')); li.appendChild(el('span', 'soft', (s.method === 'passkey' ? 'passkey' : 'email link') + ' · signed in ' + when(s.createdAt) + ' · last active ' + when(s.lastSeen))); ss.appendChild(li); });
      box.appendChild(ss);
      box.appendChild(el('p', 'soft', 'Passkeys: ' + (d.passkeys.length ? d.passkeys.map(function (p) { return p.name; }).join(', ') : 'none')));
      (d.passkeyFailures || []).forEach(function (f) {
        box.appendChild(el('p', 'soft', (f.step === 'unlock' ? 'Passkey unlock failed ' : 'Passkey set-up failed ') + new Date(f.at).toLocaleString() + ' · ' + (f.browser || 'a browser') + ' · ' + (f.step || '') + ': ' + (f.error || 'error') + (f.message ? ' (' + f.message + ')' : '')));
      });

      // Nov 28, 2026 (owner): every report this account's devices sent, and the bugs they're on.
      var rh = (d.reports && d.reports.reports) || [], rb = (d.reports && d.reports.bugs) || [];
      box.appendChild(el('h3', null, 'Reports and bugs' + (rh.length ? ' · ' + plural(rh.length, 'report') : '')));
      if (!rh.length) box.appendChild(el('p', 'soft', 'No reports from this account.'));
      if (rb.length) {
        var bl = el('ul', 'rows');
        rb.forEach(function (b) {
          var li = el('li');
          var a = el('a', null, '#' + b.number + (b.title ? ' ' + b.title : '')); a.href = 'https://github.com/mavenmarty/avid-viewer/issues/' + b.number; a.target = '_blank'; a.rel = 'noopener';
          li.appendChild(a);
          li.appendChild(el('span', 'soft', (BUGST[b.status] || b.status) + (b.fixedIn ? ' in ' + b.fixedIn : '') + ' · ' + plural(b.reports, 'report') + ' from here, ' +
            (b.first === b.last ? when(b.first) : when(b.first) + ' to ' + when(b.last)) + (b.devices.length ? ' · ' + b.devices.join(', ') : '')));
          bl.appendChild(li);
        });
        box.appendChild(bl);
      }
      if (rh.length) {
        var rl2 = el('ul', 'rows');
        rh.slice(0, 50).forEach(function (r) {
          var li = el('li');
          li.appendChild(el('span', null, (KIND[r.kind] || r.kind) + ': ' + r.title));
          li.appendChild(el('span', 'soft', [r.device, r.appVersion, when(r.sentAt), RPSTATE[r.state] || r.state,
            r.bugs.length ? 'on #' + r.bugs.join(', #') : '', r.verifiedAt ? 'they confirmed it\u2019s fixed ' + when(r.verifiedAt) : '',
            r.verifyAnswer === 'still' ? 'they said it\u2019s still happening after the fix' : '', r.reopenedAt ? 'still happening ' + when(r.reopenedAt) : ''].filter(Boolean).join(' · ')));
          var o = el('button', 'linkish', 'Open ' + r.id); o.type = 'button';
          o.addEventListener('click', function () { $('adm-user-dlg').close(); var t = document.querySelector('[data-tab=reports]'); if (t) t.click(); showReport(r.id); });
          li.appendChild(o); rl2.appendChild(li);
        });
        if (rh.length > 50) rl2.appendChild(el('li', 'soft', (rh.length - 50) + ' older reports not shown.'));
        box.appendChild(rl2);
      }

      box.appendChild(el('h3', null, 'Notes'));
      var nf = el('form', 'adm-note');
      var ta = el('textarea'); ta.rows = 2; ta.maxLength = 2000; ta.placeholder = 'Add a private note (only admins see it)'; nf.appendChild(ta);
      var nb = el('button', 'btn btn-ghost', 'Add note'); nf.appendChild(nb);
      nf.addEventListener('submit', function (e) { e.preventDefault(); if (!ta.value.trim()) return; post('/api/admin/note', { userId: u.id, text: ta.value }).then(function () { loadUser(id); }); });
      box.appendChild(nf);
      var nl = el('ul', 'rows');
      d.notes.forEach(function (n) { var li = el('li'); li.appendChild(el('span', null, n.text)); li.appendChild(el('span', 'soft', n.by + ' · ' + when(n.at))); nl.appendChild(li); });
      box.appendChild(nl);

      box.appendChild(el('h3', null, 'History'));
      var hl = el('ul', 'rows');
      if (!d.log.length) hl.appendChild(el('li', 'soft', 'No admin actions yet.'));
      d.log.forEach(function (a) { var li = el('li'); li.appendChild(el('span', null, (ACTIONS[a.action] || a.action) + (a.detail ? ': ' + a.detail : ''))); li.appendChild(el('span', 'soft', a.by + ' · ' + when(a.at) + (a.reason ? ' · "' + a.reason + '"' : ''))); hl.appendChild(li); });
      box.appendChild(hl);
    });
  }

  // A confirmation with a reason (and, for deletes, the email typed again). reasonOptional for sending a link.
  function ask(title, text, needConfirm, reasonOptional, run, reloadId) {
    var dlg = $('adm-dialog');
    $('adm-d-title').textContent = title; $('adm-d-text').textContent = text; $('adm-d-err').textContent = '';
    $('adm-d-reason').value = ''; $('adm-d-confirm').value = ''; $('adm-d-confirm-wrap').hidden = !needConfirm;
    $('adm-d-reason').placeholder = reasonOptional ? 'Optional' : 'Required';
    dlg.showModal();
    // Dec 7, 2026: one run at a time; a second tap or Enter while it's working does nothing (it made nine playlists).
    var busy = false;
    $('adm-form').onsubmit = function (e) {
      if (e.submitter && e.submitter.value === 'cancel') return;
      e.preventDefault();
      if (busy) return;
      var reason = $('adm-d-reason').value.trim();
      if (!reasonOptional && reason.length < 3) { $('adm-d-err').textContent = 'Give a reason; it goes in the audit log.'; return; }
      busy = true;
      var btns = $('adm-form').querySelectorAll('button:not([value=cancel])');
      btns.forEach(function (x) { x.disabled = true; });
      $('adm-d-err').textContent = 'Working…';
      Promise.resolve(run(reason, $('adm-d-confirm').value)).catch(function (x) { return { _ok: false, error: String(x && x.message || x) }; }).then(function (r) {
        busy = false; btns.forEach(function (x) { x.disabled = false; }); $('adm-d-err').textContent = '';
        if (!r._ok) { $('adm-d-err').textContent = r.error || "That didn't work."; return; }
        dlg.close();
        loadUsers();
        if (reloadId) loadUser(reloadId); else { var ud = $('adm-user-dlg'); if (ud.open) ud.close(); }
      });
    };
  }

  function loadAudit() {
    get('/api/admin/audit').then(function (d) {
      table($('adm-audit'), ['When', 'Admin', 'Action', 'Account', 'Reason'], (d.entries || []).map(function (a) {
        return { cells: [when(a.at), a.by, (ACTIONS[a.action] || a.action) + (a.detail ? ': ' + a.detail : ''), a.target || '—', a.reason || ''] };
      }));
    });
  }
  function mask(e) { e = String(e || ''); var at = e.indexOf('@'); return at > 2 ? e.slice(0, 2) + '•••' + e.slice(at) : e; }
  // ---------------------------------------------------------------- shared channel maps (Nov 29, 2026)
  var mapOpen = null, mapCats = [];
  function loadMaps() {
    get('/api/admin/maps').then(function (d) {
      if (!d._ok) { $('adm-maps').textContent = d.error || 'Couldn\'t load the maps.'; return; }
      var t = el('table', 'adm-table');
      table(t, ['Map', 'Built', 'Used by', 'Fixes', ''], (d.maps || []).map(function (m) {
        return { cells: [m.label + (m.size ? ' · ' + Math.round(m.size / 1024) + ' KB' : ''),
          (m.version ? 'v' + m.version + ', ' + when(m.built_at) + (m.want_build ? ' (rebuild asked)' : '') : 'Waiting for a TV with the playlist (1.32.0 beta 6+)') + (m.build_error ? ' · last try failed: ' + m.build_error : ''),
          m.used + ' playlist' + (m.used === 1 ? '' : 's') + ' in ' + m.accounts + ' account' + (m.accounts === 1 ? '' : 's'), String(m.fixes), 'Open'],
          onclick: function () { openMap(m.id, m.label); } };
      }));
      var box = $('adm-maps'); box.innerHTML = '';
      if (!(d.maps || []).length) box.appendChild(el('p', 'soft', 'No maps yet.')); else box.appendChild(t);
      (d.maps || []).forEach(function (m) {
        var r = el('div', 'row-btns');
        var rb = el('button', 'btn btn-ghost', 'Build “' + m.label + '” again'); rb.type = 'button';
        rb.addEventListener('click', function () { post('/api/admin/maps/rebuild', { id: m.id }).then(loadMaps); });
        var rm = el('button', 'btn btn-ghost', 'Remove'); rm.type = 'button';
        rm.addEventListener('click', function () { if (confirm('Remove “' + m.label + '”? TVs go back to working channels out themselves.')) post('/api/admin/maps/remove', { id: m.id }).then(loadMaps); });
        r.appendChild(rb); r.appendChild(rm); box.appendChild(r);
      });
      var sel = $('adm-map-from'); sel.innerHTML = '';
      (d.mine || []).forEach(function (p) { var o = el('option', null, p.name + ' · ' + p.cats + ' categories · ' + mask(p.email) + (p.map_id ? ' (has a map)' : '')); o.value = p.id; sel.appendChild(o); });
    });
  }
  $('adm-map-make').addEventListener('click', function () {
    var id = $('adm-map-from').value; if (!id) return;
    post('/api/admin/maps/create', { playlistId: id, label: $('adm-map-label').value }).then(function (r) {
      $('adm-map-msg').textContent = r._ok ? 'Made. A TV with that playlist (on 1.32.0 beta 6 or newer) builds it at its next check-in, about a minute while the app is open.' : (r.error || 'That didn\'t work.');
      loadMaps();
    });
  });
  // The map view: categories (rename, order) and channels (move, join, split). Nov 29, 2026.
  var mapView = { q: '', cat: null, joining: null, cats: [] };
  function openMap(id, label) {
    mapOpen = id; $('adm-map-view').hidden = false; $('adm-map-title').textContent = label;
    mapView = { q: '', cat: null, joining: null, cats: [] }; $('adm-map-q').value = ''; $('adm-sug-out').innerHTML = ''; $('adm-map-sug').open = false;
    showMap();
    $('adm-map-view').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function mapPost(path, data) {
    data.id = mapOpen;
    return post(path, data).then(function (r) { if (!r._ok) alert(r.error || 'That didn\'t work.'); showMap(); loadMaps(); });
  }
  function mapBtn(text, onClick, cls) { var b = el('button', 'btn ' + (cls || 'btn-ghost') + ' btn-small', text); b.type = 'button'; b.addEventListener('click', onClick); return b; }
  function showMap() {
    var keepY = window.scrollY, box = $('adm-map-chs');
    if (box.offsetHeight) box.style.minHeight = box.offsetHeight + 'px'; // the page doesn't jump while it redraws
    var qs = '?id=' + encodeURIComponent(mapOpen) + (mapView.q ? '&q=' + encodeURIComponent(mapView.q) : mapView.cat != null ? '&cat=' + encodeURIComponent(mapView.cat) : '');
    get('/api/admin/maps/view' + qs).then(function (d) {
      var c = $('adm-map-cats'); c.innerHTML = '';
      if (!d.built) { c.appendChild(el('li', 'soft', 'Not built yet.')); return; }
      mapView.cats = (d.categories || []).map(function (x) { return x.name; });
      mapCats = mapView.cats;
      (d.categories || []).forEach(function (x) {
        var li = el('li', 'adm-map-cat' + (x.name === mapView.cat ? ' on' : ''));
        var open = el('button', 'linkish', x.name + (x.renamedFrom.length ? ' (was ' + x.renamedFrom.join(', ') + ')' : ''));
        open.type = 'button'; open.addEventListener('click', function () { mapView.cat = x.name; mapView.q = ''; $('adm-map-q').value = ''; mapView.jump = true; showMap(); });
        li.appendChild(open); li.appendChild(el('span', 'soft', ' ' + x.count));
        var tools = el('span', 'adm-map-tools');
        [['⤒', 'top', 'To the top'], ['▲', 'up', 'Up'], ['▼', 'down', 'Down'], ['⤓', 'bottom', 'To the bottom']].forEach(function (m) {
          var b = mapBtn(m[0], function () { mapPost('/api/admin/maps/category', { name: x.name, move: m[1], all: mapView.cats }); }); b.title = m[2]; b.setAttribute('aria-label', m[2] + ': ' + x.name); tools.appendChild(b);
        });
        var rn = mapBtn('Rename', function () {
          var to = prompt('New name for “' + x.name + '” (empty: its built name)', x.name); if (to === null) return;
          mapPost('/api/admin/maps/category', { name: x.name, to: to.trim() });
        }); rn.setAttribute('aria-label', 'Rename ' + x.name); tools.appendChild(rn);
        li.appendChild(tools); c.appendChild(li);
      });
      $('adm-map-where').textContent = mapView.q ? 'Channels matching “' + mapView.q + '”' : mapView.cat != null ? 'Channels in ' + mapView.cat + ' (first 500)' : 'Choose a category or search.';
      var j = $('adm-map-joining');
      if (mapView.joining) {
        var keepFocus = document.activeElement && document.activeElement.id === 'adm-join-q';
        j.hidden = false; j.textContent = '';
        j.appendChild(el('span', null, 'Adding a version to “' + mapView.joining.name + '”: find it here or in the list, then press “Add to ' + mapView.joining.name + '” on its card. '));
        var jq = el('input'); jq.id = 'adm-join-q'; jq.type = 'search'; jq.placeholder = 'Search channels'; jq.setAttribute('aria-label', 'Search channels to add'); jq.value = mapView.q;
        jq.addEventListener('input', function () { $('adm-map-q').value = jq.value; $('adm-map-q').dispatchEvent(new Event('input')); });
        j.appendChild(jq);
        j.appendChild(mapBtn('Cancel', function () { mapView.joining = null; showMap(); }));
        if (keepFocus) { jq.focus({ preventScroll: true }); jq.setSelectionRange(jq.value.length, jq.value.length); }
      } else j.hidden = true;
      var t = $('adm-map-chs'); t.innerHTML = '';
      // Dec 4, 2026: a bulk change (made outside these buttons) can be put back in one step.
      if (d.restorable) {
        var rb = el('div', 'adm-map-acts'); rb.appendChild(el('span', 'soft', 'Last bulk change: ' + d.restorable + ' '));
        rb.appendChild(mapBtn('Put the fixes back as before it', function () { if (confirm('Put every fix back as it was before “' + d.restorable + '”? Fixes made since then are lost too.')) mapPost('/api/admin/maps/restore', {}); }));
        t.appendChild(rb);
      }
      if (!mapView.q && mapView.cat == null) return;
      var HOW = { main: 'Main version', rules: 'Combined when built', joined: 'Joined by you', split: 'Split off by you', autojoin: 'Joined by your rules', autosplit: 'Split off by your rules' };
      (d.channels || []).forEach(function (ch) {
        var card = el('div', 'adm-ch-card');
        var head = el('div', 'adm-ch-head');
        var title = el('div'); title.appendChild(el('strong', null, ch.name));
        var sub = ch.versions.length > 1 ? ch.versions.length + ' versions combined' : 'One version';
        if (ch.named) sub += ' · named by you (provider: ' + ch.providerName + ')';
        if (ch.splitFrom) sub += ' · split off from ' + ch.splitFrom;
        title.appendChild(el('div', 'soft', sub)); head.appendChild(title);
        var catBox = el('div', 'adm-ch-cat');
        var s = el('select'); s.setAttribute('aria-label', 'Category for ' + ch.name);
        mapCats.concat(mapCats.indexOf(ch.category) < 0 && ch.category ? [ch.category] : []).forEach(function (n) { var o = el('option', null, n); o.value = n; if (n === ch.category) o.selected = true; s.appendChild(o); });
        var nw = el('option', null, 'New category…'); nw.value = '\u0000new'; s.appendChild(nw);
        s.addEventListener('change', function () {
          var v = s.value;
          if (v === '\u0000new') { v = (prompt('New category name') || '').trim(); if (!v) { s.value = ch.category; return; } }
          mapPost('/api/admin/maps/fix', { ch: ch.id, category: v });
        });
        catBox.appendChild(s);
        if (ch.moved) { catBox.appendChild(el('div', 'soft', 'Moved by ' + (ch.movedByRules ? 'your rules' : 'you') + ' (built: ' + (ch.builtCategory || '—') + ')')); catBox.appendChild(mapBtn('Undo move', function () { mapPost('/api/admin/maps/fix', { ch: ch.id, category: null }); })); }
        else catBox.appendChild(el('div', 'soft', 'As built'));
        head.appendChild(catBox);
        var acts = el('div', 'adm-map-acts');
        // Dec 3, 2026 (owner): the channel being added to can cancel from its own card too (and Esc anywhere).
        if (mapView.joining && mapView.joining.id === ch.id) acts.appendChild(mapBtn('Cancel adding', function () { mapView.joining = null; showMap(); }));
        if (mapView.joining && mapView.joining.id !== ch.id) acts.appendChild(mapBtn('Add to ' + mapView.joining.name, function () { var into = mapView.joining.id; mapView.joining = null; mapPost('/api/admin/maps/join', { ch: ch.id, into: into }); }, 'btn-primary'));
        // Dec 3, 2026 (owner): the page stays where it is (the list too); the bar pinned at the top has a search box.
        else if (!mapView.joining) acts.appendChild(mapBtn('Add a version…', function () { mapView.joining = { id: ch.id, name: ch.name }; showMap(); }));
        if (ch.splitFrom) acts.appendChild(mapBtn('Undo split', function () { mapPost('/api/admin/maps/split', { ch: ch.id, on: false }); }));
        // Dec 4, 2026 (owner): a channel's name for every account (empty: the provider's name again).
        acts.appendChild(mapBtn('Rename…', function () {
          var v = prompt('Name for every account (leave empty for the provider\'s name)', ch.named ? ch.name : ch.providerName);
          if (v === null) return;
          mapPost('/api/admin/maps/name', { ch: ch.id, name: v.trim() });
        }));
        head.appendChild(acts);
        card.appendChild(head);
        var tbl = el('table', 'adm-table adm-ch-versions');
        var tr = el('tr'); ['Version', 'In the playlist', 'Built category', 'How', ''].forEach(function (h) { tr.appendChild(el('th', null, h)); }); tbl.appendChild(tr);
        ch.versions.forEach(function (v) {
          var r = el('tr', v.match ? 'adm-ch-match' : null);
          r.appendChild(el('td', null, v.name));
          r.appendChild(el('td', 'soft', v.from));
          r.appendChild(el('td', 'soft', v.builtCategory || '—'));
          r.appendChild(el('td', v.how === 'main' || v.how === 'rules' ? 'soft' : 'adm-ch-you', HOW[v.how]));
          var a = el('td');
          if (v.how === 'joined' || v.how === 'autojoin') a.appendChild(mapBtn('Undo join', function () { mapPost('/api/admin/maps/join', { ch: v.id, into: null }); }));
          if (v.how === 'rules') a.appendChild(mapBtn('Split off', function () { mapPost('/api/admin/maps/split', { ch: v.id, on: true }); }));
          r.appendChild(a); tbl.appendChild(r);
        });
        card.appendChild(tbl);
        t.appendChild(card);
      });
      if ((d.loose || []).length) {
        var lc = el('div', 'adm-ch-card');
        lc.appendChild(el('strong', null, 'Not in the map'));
        lc.appendChild(el('div', 'soft', 'Event slots and channels added since the map was built. The TV places these with its rules; build the map again to include newer channels.'));
        var ul = el('ul', 'soft'); d.loose.forEach(function (x) { ul.appendChild(el('li', null, x.name + (x.from ? ' · ' + x.from : ''))); }); lc.appendChild(ul);
        t.appendChild(lc);
      }
      if (!(d.channels || []).length && !(d.loose || []).length) t.appendChild(el('p', 'soft', 'No channels.'));
    }).then(function () { box.style.minHeight = ''; if (!mapView.jump) window.scrollTo(0, keepY); else if (mapView.joining) $('adm-map-where').scrollIntoView({ block: 'start' }); mapView.jump = false; });
  }
  function showSuggestions() {
    var out = $('adm-sug-out'); out.innerHTML = ''; out.appendChild(el('p', 'soft', 'Working them out…'));
    get('/api/admin/maps/suggest?id=' + encodeURIComponent(mapOpen)).then(function (d) {
      out.innerHTML = '';
      if (d.error) { out.appendChild(el('p', 'form-msg', d.error)); return; }
      out.appendChild(el('p', null, (d.applied ? d.applied + ' suggested fixes are applied. ' : '') + (d.fresh ? d.fresh + ' new or changed fixes suggested' + (d.applied ? ' (applying replaces the applied ones; the list shows them all).' : '.') : 'Nothing new to suggest.')));
      var row = el('div', 'row-btns');
      if (d.fresh) row.appendChild(mapBtn('Apply ' + d.total + ' fixes', function () { if (confirm('Apply ' + d.total + ' suggested fixes? Channels you fixed yourself stay as they are; Undo takes these back.')) post('/api/admin/maps/suggest/apply', { id: mapOpen }).then(function (r) { if (!r._ok) alert(r.error || 'That didn\'t work.'); showSuggestions(); showMap(); }); }, 'btn-primary'));
      if (d.applied) row.appendChild(mapBtn('Undo the applied suggestions', function () { if (confirm('Take back the ' + d.applied + ' applied suggestions? Your own fixes stay.')) post('/api/admin/maps/suggest/apply', { id: mapOpen, undo: true }).then(function () { showSuggestions(); showMap(); }); }));
      out.appendChild(row);
      if (d.moves.length) {
        out.appendChild(el('h3', null, 'Category moves'));
        var tb = el('table', 'adm-table adm-ch-versions'); var h = el('tr'); ['From', 'To', 'Channels', 'For example'].forEach(function (x) { h.appendChild(el('th', null, x)); }); tb.appendChild(h);
        d.moves.forEach(function (m) { var r = el('tr'); r.appendChild(el('td', 'soft', m.from)); r.appendChild(el('td', null, m.to)); r.appendChild(el('td', null, String(m.n))); r.appendChild(el('td', 'soft', m.names.join(' · ') + (m.n > m.names.length ? ' …' : ''))); tb.appendChild(r); });
        out.appendChild(tb);
      }
      if (d.apart.length) {
        out.appendChild(el('h3', null, 'Versions that would stand apart'));
        var ta = el('table', 'adm-table adm-ch-versions'); var h2 = el('tr'); ['Why', 'Versions', 'For example'].forEach(function (x) { h2.appendChild(el('th', null, x)); }); ta.appendChild(h2);
        d.apart.forEach(function (m) { var r = el('tr'); r.appendChild(el('td', null, m.why)); r.appendChild(el('td', null, String(m.n))); r.appendChild(el('td', 'soft', m.names.join(' · ') + (m.n > m.names.length ? ' …' : ''))); ta.appendChild(r); });
        out.appendChild(ta);
      }
    });
  }
  $('adm-sug-show').addEventListener('click', showSuggestions);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && mapView.joining && !$('adm-map-view').hidden) { e.preventDefault(); mapView.joining = null; showMap(); }
  });
  var mapQTimer = null;
  $('adm-map-q').addEventListener('input', function () { clearTimeout(mapQTimer); var q = this.value.trim(); mapQTimer = setTimeout(function () { if (q.length >= 2 || !q) { mapView.q = q; mapView.jump = true; showMap(); } }, 300); });

  // ---------------------------------------------------------------- beta channel
  function loadBeta() {
    get('/api/admin/beta').then(function (b) {
      if (!b._ok) { $('adm-beta-offered').textContent = b.error || 'Couldn\'t load the beta.'; return; }
      $('adm-beta-offered').textContent = b.offered ? 'Offered now: ' + b.offered.name + ' (since ' + when(b.offered.at) + ', by ' + b.offered.by + ')' : 'No beta build offered yet.';
      var sel = $('adm-beta-build'); sel.innerHTML = '';
      b.builds.forEach(function (x) { var o = el('option', null, x.name + ' · ' + when(x.publishedAt)); o.value = x.tag; if (b.offered && b.offered.tag === x.tag) o.selected = true; sel.appendChild(o); });
      if (!b.builds.length) { var o = el('option', null, b.buildsError || 'No beta builds yet'); o.value = ''; sel.appendChild(o); }
      $('adm-beta-offer').disabled = !b.builds.length;
      $('adm-beta-mail').textContent = b.mail ? 'Choosing a device emails its owner.' : 'Email isn\'t set up, so owners see it only on the website and TV.';
      var t = $('adm-beta-devices'); t.innerHTML = '';
      var tr = el('tr'); ['Beta', 'Device', 'Model', 'App version', 'Last check-in', 'Account'].forEach(function (h) { tr.appendChild(el('th', null, h)); }); t.appendChild(tr);
      if (!b.devices.length) { var e = el('tr'); var td = el('td', 'soft', 'No devices offered yet.'); td.colSpan = 6; e.appendChild(td); t.appendChild(e); }
      b.devices.forEach(function (d) {
        var row = el('tr'); var c = el('td'); var box = el('input'); box.type = 'checkbox'; box.checked = !!d.chosenAt;
        box.setAttribute('aria-label', 'Beta for ' + d.name);
        box.addEventListener('change', function () {
          box.disabled = true;
          post('/api/admin/beta/choose', { deviceId: d.id, on: box.checked }).then(function (r) {
            if (!r._ok) alert(r.error || 'That didn\'t work.');
            loadBeta();
          });
        });
        c.appendChild(box); row.appendChild(c);
        [d.name, d.model || '—', d.appVersion || '—', when(d.lastSeen), d.email].forEach(function (v) { row.appendChild(el('td', null, v)); });
        t.appendChild(row);
      });
    });
  }
  $('adm-beta-offer').addEventListener('click', function () {
    var tag = $('adm-beta-build').value; if (!tag) return;
    var name = $('adm-beta-build').selectedOptions[0].textContent.split(' · ')[0];
    if (!confirm('Offer ' + name + ' to every device in the beta?')) return;
    post('/api/admin/beta/offer', { tag: tag }).then(function (r) { if (!r._ok) alert(r.error || 'That didn\'t work.'); loadBeta(); });
  });

  // ---------------------------------------------------------------- reports (src/worker/reports.js)
  var KIND = { crash: 'Crash report', playback: 'Playback log', security: 'Security alert', problem: 'Report a problem (from the QR code)' };
  var BUGST = { open: 'Being fixed', need_info: 'Needs details', fixed: 'Fixed', closed: 'Closed' };
  var RPSTATE = { new: 'waiting in the queue', triaged: 'filed', need_info: 'needs details', not_app: 'not an app problem', ignored: 'ignored (hidden from the account)' };
  function openUser(id) { var t = document.querySelector('[data-tab=people]'); if (t) t.click(); loadUser(id); }
  function rpAct(id, action, extra) {
    var d = Object.assign({ id: id, action: action }, extra || {});
    return post('/api/admin/reports/triage', d).then(function (r) {
      if (!r._ok) { alert(r.error || 'That didn\'t work.'); return; }
      if (r.openUrl) window.open(r.openUrl, '_blank', 'noopener');
      loadReports();
    });
  }
  function btn(text, cls, fn) { var b = el('button', 'btn ' + (cls || 'btn-ghost'), text); b.type = 'button'; b.addEventListener('click', fn); return b; }
  function reportRow(r, auto) {
    var box = el('div', 'adm-rp-row');
    var head = el('div', 'adm-rp-top');
    head.appendChild(el('strong', null, KIND[r.kind] || r.kind));
    head.appendChild(el('span', 'soft', r.device + (r.email ? ' (' + r.email + ')' : '') + ' · ' + (r.deviceInfo || 'device not given') + ' · ' + r.appVersion + ' · ' + when(r.sentAt) + (r.source === 'relay' ? ' · by email relay' : r.source === 'form' ? ' · written on avidviewer.app' : '')));
    box.appendChild(head);
    box.appendChild(el('div', null, r.summary || r.title));
    if (r.reopenedAt) box.appendChild(el('div', 'adm-rp-flag', (r.verifyAnswer === 'still' ? 'Asked on the TV after the fix: “It’s still happening”' : 'Back from the account: “It’s still happening”') + ' (' + when(r.reopenedAt) + ')'));
    if (r.bugs.length) box.appendChild(el('div', 'adm-rp-sugg', (auto ? 'Added by itself to ' : 'On ') + r.bugs.map(function (b) { return '#' + b.number + (b.title ? ' ' + b.title : ''); }).join(', ')));
    else if (r.suggestions.length) box.appendChild(el('div', 'adm-rp-sugg', 'Suggested: ' + r.suggestions.map(function (b) { return '#' + b.bug + (b.title ? ' ' + b.title : ''); }).join(', ')));
    else if (r.signatures.length && r.signatures.every(function (k) { return k.indexOf('provider|') === 0; })) box.appendChild(el('div', 'adm-rp-sugg', 'Suggested: not an app problem (only provider or network trouble)'));
    var acts = el('div', 'adm-rp-acts');
    if (auto) {
      acts.appendChild(btn('Undo', 'btn-ghost', function () { rpAct(r.id, 'undo'); }));
    } else {
      if (r.suggestions.length) {
        var nums = r.suggestions.map(function (b) { return b.bug; });
        acts.appendChild(btn('Add to #' + nums.join(', #'), 'btn-primary', function () { rpAct(r.id, 'add', { bugs: nums }); }));
      }
      acts.appendChild(btn('Add to bug…', 'btn-ghost', function () {
        var n = prompt('Add ' + r.id + ' to which bug? (number, or several separated by commas)'); if (!n) return;
        rpAct(r.id, 'add', { bugs: n.split(/[ ,#]+/).filter(Boolean).map(Number) });
      }));
      acts.appendChild(btn('File new bug', 'btn-ghost', function () {
        var t = prompt('Title for the new bug', r.summary || r.title); if (t == null) return;
        rpAct(r.id, 'file', { title: t });
      }));
      acts.appendChild(btn('Not an app problem', 'btn-ghost', function () { rpAct(r.id, 'not_app'); }));
      acts.appendChild(btn('Need details', 'btn-ghost', function () { rpAct(r.id, 'need_info'); }));
      acts.appendChild(btn('Ignore', 'btn-ghost', function () { if (confirm('Ignore ' + r.id + '? It disappears from the account\'s Reports page.')) rpAct(r.id, 'ignore'); }));
    }
    acts.appendChild(btn('Open', 'btn-ghost', function () { showReport(r.id); }));
    box.appendChild(acts);
    return box;
  }
  function showReport(id) {
    get('/api/admin/reports/item?id=' + encodeURIComponent(id)).then(function (r) {
      var c = $('adm-rp-item'); c.innerHTML = ''; c.hidden = false;
      c.appendChild(el('h2', null, r.id + ' · ' + (KIND[r.kind] || r.kind)));
      c.appendChild(el('p', 'soft', 'Keys: ' + (r.signatures.join(' · ') || 'none') + (r.bugs.length ? ' · on #' + r.bugs.map(function (b) { return b.number; }).join(', #') : '')));
      var from = el('p', 'soft', 'From ' + r.device + (r.email ? ' · ' + r.email + ' ' : ''));
      if (r.userId) { var ob = el('button', 'linkish', 'Open the account'); ob.type = 'button'; ob.addEventListener('click', function () { openUser(r.userId); }); from.appendChild(ob); }
      c.appendChild(from);
      (r.notes || []).forEach(function (n) { c.appendChild(el('p', null, 'Note from the account (' + when(n.at) + '): ' + n.text)); });
      if (r.state !== 'new') c.appendChild(btn('Put back in the queue', 'btn-ghost', function () { rpAct(r.id, 'reopen'); }));
      var pre = el('pre', 'adm-rp-pre', r.body); c.appendChild(pre);
      c.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }
  function loadReports() {
    get('/api/admin/reports').then(function (d) {
      if (!d._ok) { $('adm-rp-new').textContent = d.error || 'Couldn\'t load reports.'; return; }
      $('adm-rp-sync').textContent = 'GitHub last read ' + (d.syncedAt ? when(d.syncedAt) : 'never') + '. ' +
        (d.webhook ? 'The webhook updates bugs as they change.' : 'No webhook yet (GITHUB_WEBHOOK_SECRET): bugs are read every few minutes while this page or a Reports page is open.') + ' ' +
        (d.canFile ? 'File new bug files it on GitHub directly.' : 'File new bug opens GitHub\'s new-issue page, filled in (no GITHUB_TOKEN); the report links itself once it\'s submitted.');
      $('adm-rp-new-h').textContent = 'New · ' + d.queue.length;
      var nb = $('adm-rp-new'); nb.innerHTML = '';
      if (!d.queue.length) nb.appendChild(el('p', 'soft', 'Nothing waiting.'));
      d.queue.forEach(function (r) { nb.appendChild(reportRow(r, false)); });
      $('adm-rp-auto-h').textContent = 'Added by themselves (last 24 hours) · ' + d.auto.length;
      var ab = $('adm-rp-auto'); ab.innerHTML = '';
      if (!d.auto.length) ab.appendChild(el('p', 'soft', 'None.'));
      d.auto.forEach(function (r) { ab.appendChild(reportRow(r, true)); });
      var bb = $('adm-rp-bugs'); bb.innerHTML = '';
      if (!d.bugs.length) bb.appendChild(el('p', 'soft', 'No bugs read from GitHub yet.'));
      d.bugs.forEach(function (b) {
        var row = el('div', 'adm-rp-bug');
        var top = el('div', 'adm-rp-top');
        var a = el('a', null, '#' + b.number); a.href = 'https://github.com/mavenmarty/avid-viewer/issues/' + b.number; a.target = '_blank'; a.rel = 'noopener';
        top.appendChild(a); top.appendChild(el('strong', null, b.title));
        top.appendChild(el('span', 'adm-rp-st', (BUGST[b.status] || b.status) + (b.fixed_in ? ' in ' + b.fixed_in : '')));
        row.appendChild(top);
        row.appendChild(el('div', 'soft', b.reports + (b.reports === 1 ? ' report' : ' reports') + ' · ' + b.devices + (b.devices === 1 ? ' device' : ' devices') + (b.latest ? ' · latest from ' + b.latest : '')));
        // Nov 28, 2026 (owner): who reported it (here only; GitHub says "beta tester").
        if ((b.reporters || []).length) {
          var who = el('div', 'adm-rp-who'); who.appendChild(el('span', 'soft', 'Reported by: '));
          b.reporters.forEach(function (w, i) {
            if (i) who.appendChild(document.createTextNode(', '));
            var label = (w.email || 'a device not linked') + ' (' + plural(w.reports, 'report') + (w.devices.length ? ', ' + w.devices.join(', ') : '') + ')';
            if (w.userId) { var l = el('button', 'linkish', label); l.type = 'button'; l.addEventListener('click', function () { openUser(w.userId); }); who.appendChild(l); }
            else who.appendChild(el('span', null, label));
          });
          row.appendChild(who);
        }
        var note = el('textarea'); note.rows = 2; note.value = b.public_note || ''; note.placeholder = 'What the account\'s Reports page says (“What we found”). Empty: the bug\'s title.';
        note.setAttribute('aria-label', 'What people see about bug ' + b.number);
        var save = btn('Save', 'btn-ghost', function () { post('/api/admin/bugs/note', { number: b.number, note: note.value }).then(function (r) { save.textContent = r._ok ? 'Saved' : 'Failed'; }); });
        row.appendChild(note); row.appendChild(save);
        bb.appendChild(row);
      });
    });
  }
  $('adm-rp-sync-now').addEventListener('click', function () {
    var b = $('adm-rp-sync-now'); b.disabled = true;
    post('/api/admin/bugs/sync', {}).then(function (r) { b.disabled = false; if (r.error) alert(r.error); loadReports(); });
  });


  // ---------------------------------------------------------------- messages to the app (Dec 5, 2026)
  // Drafted here, shown on the TV like "Service expires soon", once on each device of the chosen accounts.
  var MSG = { id: null, state: null, chosen: {} };   // chosen: account id -> email
  var MSG_AUD = { all: 'Everyone', reseller: 'Reseller line', chosen: 'Chosen accounts' };
  var MSG_STATE = { draft: 'Draft', showing: 'Showing', ended: 'Ended', withdrawn: 'Withdrawn' };
  var msgActions = null, msgList = [], msgQTimer = null;
  function msgAud() { var r = document.querySelector('input[name=adm-msg-aud]:checked'); return r ? r.value : 'all'; }
  function msgSetAud(v) { document.querySelectorAll('input[name=adm-msg-aud]').forEach(function (r) { r.checked = r.value === v; }); $('adm-msg-pick').hidden = v !== 'chosen'; }
  function msgData() {
    return { id: MSG.id, title: $('adm-msg-title').value, body: $('adm-msg-body').value, action: $('adm-msg-action').value || null, audience: msgAud(),
      userIds: Object.keys(MSG.chosen), minVersion: $('adm-msg-ver').value.trim(), days: Number($('adm-msg-days').value || 30) };
  }
  function msgCount(input, out, max) { var n = input.value.length; out.textContent = n + ' / ' + max; out.classList.toggle('over', n > max * 0.9); }
  function msgPreview() {
    msgCount($('adm-msg-title'), $('adm-msg-title-n'), 60); msgCount($('adm-msg-body'), $('adm-msg-body-n'), 600);
    $('adm-pv-title').textContent = $('adm-msg-title').value.trim() || $('adm-msg-title').placeholder;
    $('adm-pv-body').textContent = $('adm-msg-body').value.trim() || $('adm-msg-body').placeholder;
    var act = $('adm-msg-action').value;
    $('adm-pv-ok').textContent = act && msgActions ? 'Go to ' + msgActions[act] : 'OK';
    $('adm-pv-close').hidden = !act;
  }
  function msgChosen() {
    var box = $('adm-msg-chosen'); box.innerHTML = '';
    var ids = Object.keys(MSG.chosen);
    $('adm-msg-chosen-n').textContent = ids.length ? plural(ids.length, 'account') + ' chosen' + (MSG.state && MSG.state !== 'draft' ? '.' : ' (choose one to take it out).') : 'No accounts chosen.';
    ids.forEach(function (id) {
      var b = el('button', null, MSG.chosen[id] + (MSG.state && MSG.state !== 'draft' ? '' : ' ✕')); b.type = 'button';
      b.disabled = Boolean(MSG.state && MSG.state !== 'draft');
      b.addEventListener('click', function () { delete MSG.chosen[id]; msgChosen(); msgSearch(); });
      box.appendChild(b);
    });
  }
  function msgSearch() {
    var q = $('adm-msg-q').value.trim(), out = $('adm-msg-results');
    if (!q) { out.innerHTML = ''; return; }
    get('/api/admin/users?status=active&q=' + encodeURIComponent(q)).then(function (d) {
      out.innerHTML = '';
      (d.users || []).slice(0, 30).forEach(function (u) {
        var l = el('label'); var c = el('input'); c.type = 'checkbox'; c.checked = Boolean(MSG.chosen[u.id]);
        c.addEventListener('change', function () { if (c.checked) MSG.chosen[u.id] = u.email; else delete MSG.chosen[u.id]; msgChosen(); });
        l.appendChild(c); l.appendChild(el('span', null, u.email + ' · ' + plural(u.tvs, 'device'))); out.appendChild(l);
      });
      if (!out.children.length) out.appendChild(el('label', 'soft', 'No active account matches.'));
    });
  }
  function msgButtons() {
    var row = $('adm-msg-btns'); row.innerHTML = '';
    function b(label, cls, fn) { var x = el('button', 'btn ' + cls, label); x.type = 'button'; x.addEventListener('click', fn); row.appendChild(x); }
    var sent = MSG.state && MSG.state !== 'draft';
    if (!sent) { b('Save draft', 'btn-ghost', msgSave); b('Send…', 'btn-primary', msgSend); }
    if (MSG.state === 'showing') b('Withdraw…', 'btn-danger', msgWithdraw);
    if (sent) b('Copy to a new draft', 'btn-ghost', function () { MSG.id = null; MSG.state = null; msgLock(false); $('adm-msg-h').textContent = 'New message'; $('adm-msg-state').textContent = 'A copy: change it, then send.'; });
    if (MSG.state === 'draft') b('Delete draft', 'btn-ghost', function () {
      if (!confirm('Delete this draft?')) return;
      post('/api/admin/announcements/delete', { id: MSG.id }).then(function (r) { if (!r._ok) { $('adm-msg-err').textContent = r.error || "That didn't work."; return; } msgClear(); loadMsgs(); });
    });
    if (MSG.id || MSG.state) b('New message', 'btn-ghost', function () { msgClear(); });
  }
  function msgLock(on) {
    ['adm-msg-title', 'adm-msg-body', 'adm-msg-action', 'adm-msg-ver', 'adm-msg-days', 'adm-msg-q'].forEach(function (i) { $(i).disabled = on; });
    document.querySelectorAll('input[name=adm-msg-aud]').forEach(function (r) { r.disabled = on; });
    if (on) $('adm-msg-results').innerHTML = '';
    msgChosen(); msgButtons();
  }
  function msgClear() {
    MSG = { id: null, state: null, chosen: {} };
    $('adm-msg-title').value = ''; $('adm-msg-body').value = ''; $('adm-msg-action').value = ''; $('adm-msg-ver').value = ''; $('adm-msg-days').value = '30'; $('adm-msg-q').value = '';
    $('adm-msg-h').textContent = 'New message'; $('adm-msg-err').textContent = ''; $('adm-msg-err').className = 'form-msg';
    $('adm-msg-state').textContent = 'Shown on each device of the accounts you choose, once, the next time the app opens or checks in (within about a minute of starting, then every 10 minutes). It looks like the "Service expires soon" window and closes with OK or Back.';
    msgSetAud('all'); msgLock(false); msgPreview();
  }
  function msgOpen(a) {
    MSG = { id: a.id, state: a.state, chosen: {} };
    a.users.forEach(function (u) { MSG.chosen[u.id] = u.email; });
    $('adm-msg-title').value = a.title; $('adm-msg-body').value = a.body; $('adm-msg-action').value = a.action || '';
    $('adm-msg-ver').value = a.minVersion || ''; $('adm-msg-days').value = String(a.days || 30); $('adm-msg-err').textContent = '';
    msgSetAud(a.audience);
    $('adm-msg-h').textContent = a.state === 'draft' ? 'Draft' : MSG_STATE[a.state] + ': ' + a.title;
    $('adm-msg-state').textContent = a.state === 'draft'
      ? 'Saved ' + when(a.updatedAt) + ' by ' + a.createdBy + '. Reaches ' + plural(a.reach.accounts, 'account') + ' (' + plural(a.reach.devices, 'linked device') + ') right now.'
      : 'Sent ' + when(a.sentAt) + ' by ' + a.sentBy + ' to ' + plural(a.reach.accounts, 'account') + '. Seen on ' + plural(a.seen, 'device') + (a.action ? ', opened on ' + a.opened : '') + '. '
        + (a.state === 'withdrawn' ? 'Withdrawn ' + when(a.withdrawnAt) + '.' : (a.state === 'ended' ? 'Ended ' : 'Shown until ') + day(a.endsAt) + '.') + ' A sent message can\'t change: withdraw it and send a copy instead.';
    msgLock(a.state !== 'draft'); msgPreview();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function msgSave() {
    $('adm-msg-err').className = 'form-msg'; $('adm-msg-err').textContent = 'Saving…';
    return post('/api/admin/announcements/save', msgData()).then(function (r) {
      if (!r._ok) { $('adm-msg-err').className = 'form-msg err'; $('adm-msg-err').textContent = r.error || "That didn't work."; return null; }
      MSG.id = r.id; MSG.state = 'draft'; msgButtons();
      $('adm-msg-err').textContent = 'Draft saved. It reaches ' + plural(r.reach.accounts, 'account') + ' (' + plural(r.reach.devices, 'linked device') + ') right now.';
      $('adm-msg-h').textContent = 'Draft';
      loadMsgs(true);
      return r;
    });
  }
  function msgSend() {
    msgSave().then(function (r) {
      if (!r) return;
      if (!r.reach.accounts) { $('adm-msg-err').className = 'form-msg err'; $('adm-msg-err').textContent = 'No active account gets this message. Choose who should get it.'; return; }
      var title = $('adm-msg-title').value.trim();
      ask('Send “' + title + '”?', 'It shows once on each of ' + plural(r.reach.devices, 'linked device') + ' in ' + plural(r.reach.accounts, 'account') + ' (' + MSG_AUD[msgAud()].toLowerCase() + '), the next time each opens or checks in, for ' + plural(Number($('adm-msg-days').value || 30), 'day') + '. It can be withdrawn but not changed once sent.', false, true, function (reason) {
        return post('/api/admin/announcements/send', { id: MSG.id, reason: reason }).then(function (x) {
          if (x._ok) { msgClear(); loadMsgs(); $('adm-msg-err').textContent = 'Sent to ' + plural(x.reach.accounts, 'account') + '.'; }
          return x;
        });
      }, null);
    });
  }
  function msgWithdraw() {
    ask('Withdraw this message?', 'Devices that haven\'t shown it yet won\'t. Devices that already showed it aren\'t affected.', false, true, function (reason) {
      return post('/api/admin/announcements/withdraw', { id: MSG.id, reason: reason }).then(function (x) { if (x._ok) { msgClear(); loadMsgs(); } return x; });
    }, null);
  }
  function loadMsgs(keep) {
    get('/api/admin/announcements').then(function (d) {
      if (!d._ok) { $('adm-msg-err').className = 'form-msg err'; $('adm-msg-err').textContent = d.error || "Couldn't load the messages."; return; }
      if (!msgActions) {
        msgActions = d.actions || {};
        Object.keys(msgActions).forEach(function (k) { var o = el('option', null, 'Go to ' + msgActions[k]); o.value = k; $('adm-msg-action').appendChild(o); });
        msgClear();
      }
      $('adm-msg-rs').textContent = 'Accounts with a reseller line · ' + plural(d.resellerAccounts || 0, 'account');
      msgList = d.announcements || [];
      table($('adm-msgs'), ['Title', 'State', 'Who', 'Seen', 'When'], msgList.map(function (a) {
        var who = a.audience === 'chosen' ? plural(a.users.length, 'account') : MSG_AUD[a.audience];
        var seen = a.state === 'draft' ? '—' : a.seen + ' of ' + a.reach.devices + (a.action ? ' · ' + a.opened + ' opened' : '');
        return { cells: [a.title, MSG_STATE[a.state] || a.state, who, seen, when(a.sentAt || a.updatedAt)], onclick: function () { msgOpen(a); } };
      }));
      if (!msgList.length) { var tr = el('tr'); var td = el('td', 'soft', 'No messages yet.'); td.colSpan = 5; tr.appendChild(td); $('adm-msgs').appendChild(tr); }
      if (!keep && MSG.id) { var cur = msgList.filter(function (a) { return a.id === MSG.id; })[0]; if (cur) msgOpen(cur); }
    });
  }
  ['adm-msg-title', 'adm-msg-body'].forEach(function (i) { $(i).addEventListener('input', msgPreview); });
  $('adm-msg-action').addEventListener('change', msgPreview);
  document.querySelectorAll('input[name=adm-msg-aud]').forEach(function (r) { r.addEventListener('change', function () { msgSetAud(msgAud()); }); });
  $('adm-msg-q').addEventListener('input', function () { clearTimeout(msgQTimer); msgQTimer = setTimeout(msgSearch, 250); });

  function loadNews() {
    get('/api/admin/launch-news').then(function (d) {
      table($('adm-news'), ['Email', 'Signed up', 'Source', 'Country'], (d.signups || []).map(function (s) { return { cells: [s.email, when(s.at), s.source || '', s.country || ''] }; }));
    });
  }

  start();
})();
