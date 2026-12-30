// Builds the static site into dist/.
// - Pages in src/pages/*.html are wrapped in the shared layout.
// - The user guide and release notes are pulled from the app repo's docs/USER_GUIDE.md,
//   so they always match the latest published app.
import { readFile, writeFile, mkdir, readdir, cp, rm } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { Marked } from 'marked';

const OUT = 'dist';
const GUIDE_RAW = 'https://raw.githubusercontent.com/mavenmarty/avid-viewer/main/docs';
const SITE = 'https://avidviewer.app';

const logo = `<svg width="34" height="34" viewBox="0 0 34 34" aria-hidden="true"><rect width="34" height="34" rx="9" fill="#E9A23B"/><path d="M5 17c3.5-6 7.5-9 12-9s8.5 3 12 9c-3.5 6-7.5 9-12 9s-8.5-3-12-9z" fill="none" stroke="#1A1208" stroke-width="2.4" stroke-linejoin="round"/><circle cx="17" cy="17" r="4.2" fill="#1A1208"/></svg>`;

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function layout({ title, description, nav, path, body, scripts = '', noindex = false }) {
  const cur = (k) => (nav === k ? ' aria-current="page"' : '');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
${noindex ? '<meta name="robots" content="noindex, nofollow, noarchive">' : `<link rel="canonical" href="${SITE}${path}">`}
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${SITE}${path}">
<meta property="og:type" content="website">
<meta name="theme-color" content="#14100D">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=Space+Grotesk:wght@500;600;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/site.css">
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="site-header">
  <div class="wrap">
    <a class="brand" href="/">${logo}<span>Avid Viewer</span></a>
    <nav class="nav" aria-label="Main">
      <div class="nav-links" id="nav-links">
        <a href="/#features">Features</a>
        <a href="/#devices">Get the app</a>
        <a href="/guide/"${cur('guide')} class="auth-only" hidden>User guide</a>
        <a href="/tools/"${cur('tools')} class="auth-only" hidden>Tools</a>
        <a href="/support/"${cur('support')} class="auth-only" hidden>Support</a>
      </div>
      <a class="btn btn-primary" id="hdr-account" href="/signin/"${cur('account')}>Sign up / Sign in</a>
      <button class="nav-toggle" type="button" aria-expanded="false" aria-controls="nav-links"><span aria-hidden="true">☰</span><span class="vh">Menu</span></button>
    </nav>
  </div>
</header>
<main id="main">
${body}
</main>
<footer class="site-footer">
  <div class="wrap">
    <nav aria-label="Footer">
      <a href="/guide/" class="auth-only" hidden>User guide</a>
      <a href="/tools/" class="auth-only" hidden>Tools</a>
      <a href="/support/" class="auth-only" hidden>Support</a>
      <a href="/privacy/">Privacy</a>
      <a href="/terms/">Terms</a>
    </nav>
    <p class="disclaimer">Avid Viewer is a player for playlists you supply. It includes no channels, streams or subscriptions to content. © ${new Date().getFullYear()} Avid Viewer.</p>
  </div>
</footer>
<script src="/header.js" defer></script>
${scripts}
</body>
</html>
`;
}

async function writePage(path, html) {
  const dir = join(OUT, path);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'index.html'), html);
}

function readMeta(src) {
  const m = src.match(/^<!--\s*(\{[\s\S]*?\})\s*-->\s*/);
  if (!m) throw new Error('page is missing its meta comment');
  return { meta: JSON.parse(m[1]), body: src.slice(m[0].length) };
}

// GitHub-style heading ids, so the guide's own #links keep working.
function slug(text) {
  return text.toLowerCase().trim()
    .replace(/<[^>]+>/g, '')
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

function makeMarked(toc) {
  const seen = new Map();
  const md = new Marked();
  md.use({
    renderer: {
      heading({ tokens, depth, text }) {
        const inner = this.parser.parseInline(tokens);
        let id = slug(text);
        const n = seen.get(id) || 0;
        seen.set(id, n + 1);
        if (n) id = `${id}-${n}`;
        if (toc && (depth === 2 || depth === 3)) toc.push({ depth, id, text: inner.replace(/<[^>]+>/g, '') });
        return `<h${depth} id="${id}">${inner}</h${depth}>\n`;
      },
    },
  });
  return md;
}

async function fetchText(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.text();
}

async function buildGuide() {
  const src = await fetchText(`${GUIDE_RAW}/USER_GUIDE.md`);
  const cut = src.search(/^## Release notes\s*$/m);
  if (cut < 0) throw new Error('USER_GUIDE.md has no "## Release notes" heading');
  let guide = src.slice(0, cut);
  // Release notes aren't on the website for now (owner, Nov 15, 2026): the guide stops before them.

  // Drop the title line and maintainer comments; the page has its own header.
  guide = guide.replace(/^# .*\n/, '').replace(/<!--[\s\S]*?-->\n?/g, '');
  const intro = guide.match(/^\s*(This guide covers[^\n]*)\n/);
  const version = intro && intro[1].match(/Avid Viewer ([\d.]+)/);
  guide = guide.replace(/^\s*This guide covers[^\n]*\n/, '').replace(/^\*\*Contents:\*\*[^\n]*\n/m, '');
  // Links to the release notes now live on their own page.
  // Links into the release notes become plain text.
  guide = guide.replace(/\[([^\]]+)\]\(#release-notes\)/g, '$1');

  // Images: copy every images/... the guide uses.
  const imgs = [...new Set([...guide.matchAll(/\]\((images\/[^)\s]+)\)/g)].map((m) => m[1]))];
  await mkdir(join(OUT, 'guide/images'), { recursive: true });
  for (const img of imgs) {
    const r = await fetch(`${GUIDE_RAW}/${img}`);
    if (!r.ok) { console.warn(`skipped ${img}: HTTP ${r.status}`); continue; }
    await writeFile(join(OUT, 'guide', img), Buffer.from(await r.arrayBuffer()));
  }

  const toc = [];
  const guideHtml = makeMarked(toc).parse(guide).replace(/<img /g, '<img loading="lazy" ');
  const tocHtml = toc.map((t) => `<a href="#${t.id}"${t.depth === 3 ? ' class="sub"' : ''}>${t.text}</a>`).join('\n');
  const v = version ? version[1] : '';
  await writePage('guide', layout({
    title: 'User guide — Avid Viewer',
    description: 'How to install and use Avid Viewer on Android TV and Fire TV.',
    nav: 'guide', path: '/guide/',
    body: `<div class="wrap">
<header class="page-head"><h1>User guide</h1><p>${v ? `For Avid Viewer ${esc(v)}. ` : ''}Always the latest version. Need a copy on paper? <button type="button" class="linklike" onclick="window.print()">Print this guide</button>.</p></header>
<div class="doc">
<nav class="toc" aria-label="Guide contents">${tocHtml}</nav>
<article class="prose">${guideHtml}</article>
</div></div>`,
  }));

  console.log(`guide: ${toc.length} headings, ${imgs.length} images${v ? `, version ${v}` : ''}`);
}

/**
 * Dec 7, 2026 (owner): /tools/, help with recommended and supplemental tools (EPGenius, Homestead to start). One
 * Markdown file per tool in src/tools/ (see its README), so a new tool is a new file. Signed-in only, like the guide.
 */
async function buildTools() {
  const tools = [];
  for (const f of (await readdir('src/tools')).sort()) {
    if (!f.endsWith('.md') || f.startsWith('_') || f === 'README.md') continue;
    const { meta, body } = readMeta(await readFile(join('src/tools', f), 'utf8'));
    if (!meta.benefit) console.warn(`tools: ${f} has no "benefit" (what it adds to Avid Viewer, shown on its card)`);
    tools.push({ id: basename(f, '.md'), ...meta, body });
  }
  tools.sort((a, b) => (a.order ?? 999) - (b.order ?? 999) || a.title.localeCompare(b.title));
  const cards = tools.map((t) => `<a class="tool-card" href="#${t.id}"><strong>${esc(t.title)}</strong>${t.for ? `<span class="tool-for">${esc(t.for)}</span>` : ''}<span>${esc(t.summary || '')}</span>${t.benefit ? `<span class="tool-benefit"><b>With Avid Viewer:</b> ${esc(t.benefit)}</span>` : ''}</a>`).join('\n');
  const sections = tools.map((t) => {
    const html = makeMarked([]).parse(t.body.replace(/^(#{2,5}) /gm, '#$1 ')).replace(/<h3 id="/g, `<h3 id="${t.id}-`);
    return `<section class="tool" id="${t.id}"><h2>${esc(t.title)}</h2>${t.for ? `<p class="tool-for">For: ${esc(t.for)}</p>` : ''}${t.benefit ? `<p class="tool-benefit"><b>With Avid Viewer:</b> ${esc(t.benefit)}</p>` : ''}${html}<p class="soft"><a href="#top">Back to the list of tools</a></p></section>`;
  }).join('\n');
  await writePage('tools', layout({
    title: 'Tools — Avid Viewer',
    description: 'Help setting up recommended tools that work alongside Avid Viewer.',
    nav: 'tools', path: '/tools/',
    body: `<div class="wrap" id="top">
<header class="page-head"><h1>Tools</h1><p>Free tools from other projects that work well alongside Avid Viewer. None is required, and none is made or supported by Avid Viewer; each adds something the app can't do on its own.</p></header>
<div class="tool-cards">${cards}</div>
<article class="prose tools">${sections}</article>
</div>`,
  }));
  console.log(`tools: ${tools.map((t) => t.id).join(', ')}`);
}

async function main() {
  await rm(OUT, { recursive: true, force: true });
  await cp('public', OUT, { recursive: true });
  // Passkeys in the browser: @simplewebauthn/browser's bundle (global SimpleWebAuthnBrowser).
  await mkdir(join(OUT, 'js'), { recursive: true });
  await cp('node_modules/@simplewebauthn/browser/dist/bundle/index.umd.min.js', join(OUT, 'js', 'webauthn.js'));

  for (const f of await readdir('src/pages')) {
    if (!f.endsWith('.html')) continue;
    const { meta, body } = readMeta(await readFile(join('src/pages', f), 'utf8'));
    const name = basename(f, '.html');
    const path = name === 'index' ? '/' : `/${name}/`;
    // Launch news (the /#notify form and notify.js) is parked (owner, Nov 19); /api/notify still answers.
    const scripts = name === 'playlists' || name === 'profiles' || name === 'devices' || name === 'start' ? '<script src="/js/webauthn.js" defer></script><script src="/passkey.js" defer></script><script src="/playlists.js" defer></script><script src="/manage.js" defer></script><script src="/attention.js" defer></script><script src="/tmdb.js" defer></script>'
      : name === 'report' ? '<script src="/report.js" defer></script>'
      : name === 'tmdb' ? '<script src="/tmdb.js" defer></script>'
      : name === 'passkey-check' ? '<script src="/passkey-check.js" defer></script>'
      : name === 'reports' ? '<script src="/reports.js" defer></script><script src="/attention.js" defer></script>'
      : name === 'signin' || name === 'account' || name === 'backups' || name === 'link' ? '<script src="/js/webauthn.js" defer></script><script src="/passkey.js" defer></script><script src="/account.js" defer></script>' + (name === 'account' || name === 'backups' ? '<script src="/attention.js" defer></script>' : '')
      : name === 'admin' ? '<script src="/js/webauthn.js" defer></script><script src="/passkey.js" defer></script><script src="/playlists.js" defer></script><script src="/admin.js" defer></script>' : '';
    const html = layout({ ...meta, path, body, scripts });
    if (name === 'index') await writeFile(join(OUT, 'index.html'), html);
    else if (name === '404') await writeFile(join(OUT, '404.html'), html);
    else await writePage(name, html);
  }

  await buildGuide();
  await buildTools();
  await stampAssets();
}

/**
 * Dec 3, 2026: each page's scripts and styles carry a tag from their content (/admin.js?v=1a2b3c4d5e), so a browser
 * fetches the new file after a deploy instead of keeping an old copy (an iPad showed retired admin tiles).
 */
async function stampAssets() {
  const { createHash } = await import('node:crypto');
  const tags = new Map();
  const tag = async (path) => {
    if (!tags.has(path)) tags.set(path, await readFile(join(OUT, path)).then((b) => createHash('sha1').update(b).digest('hex').slice(0, 10)).catch(() => null));
    return tags.get(path);
  };
  const walk = async (dir) => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { await walk(p); continue; }
      if (!e.name.endsWith('.html')) continue;
      const html = await readFile(p, 'utf8');
      const found = [...html.matchAll(/(src|href)="(\/[^"?#]+\.(?:js|css))"/g)];
      if (!found.length) continue;
      let out = html;
      for (const m of found) { const t = await tag(m[2]); if (t) out = out.split(`${m[1]}="${m[2]}"`).join(`${m[1]}="${m[2]}?v=${t}"`); }
      await writeFile(p, out);
    }
  };
  await walk(OUT);
}

main().catch((e) => { console.error(e); process.exit(1); });
