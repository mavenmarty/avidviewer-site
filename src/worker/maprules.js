// Suggested fixes for a shared channel map, learned from the owner's own fixes (Nov 30, 2026).
// They're proposals: the admin previews them and applies them (or undoes the last apply). The admin's own fixes always
// win, and channels the admin has fixed are never touched.

const SUP = /[ᴬ-ᵪᶜ-ᶿ⁰-₟²³¹]+/g; // ᴿᴬᵂ ᴴᴰ ᶜᶦᵗʸ ³⁸⁴⁰ᴾ …

/** A name without quality and feed tags, lower-case. */
export function clean(name) {
  return String(name || '').replace(SUP, ' ').toLowerCase()
    .replace(/\((?:\d{3,4}p\d*|[a-z]{1,2})\)/g, ' ') // (720p) (1080p50) (D) (H) (A) (PC)
    .replace(/\b(?:\d{3,4}p\d*|\d+fps|uhd|fhd|hd|sd|4k|8k|raw|backup|east|west|\+1)\b/g, ' ')
    .replace(/[^a-z0-9+&' ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

const STOP = new Set(['the', 'tv', 'channel', 'channels', 'network', 'and', 'of', 'de', 'la', 'el', 'us', 'usa']);

/** Words and numbers that tell two channels apart (a city, a team, a region, a channel number). */
function marks(name) {
  const words = new Set(), nums = new Set();
  for (const t of clean(name).replace(/\+/g, ' plus ').split(' ')) {
    if (!t) continue;
    const d = t.replace(/[^0-9]/g, ''), w = t.replace(/[0-9]/g, '');
    if (d) nums.add(String(Number(d)));
    if (w.length >= 3 && !STOP.has(w)) words.add(w);
  }
  return { words, nums };
}

/** Whether a copy and the channel it's combined with look like different channels. */
/** The name as one run of letters and numbers (ESPNU = ESPN U, Espnews = ESPN News). */
function compact(name) {
  return clean(name).replace(/\b(?:overflow|alternate)\b/g, 'alt').split(' ').filter((t) => t && !STOP.has(t)).join('').replace(/(.)\1+/g, '$1');
}
const STATE = /^(?:a[klrz]|c[aot]|d[ce]|fl|ga|hi|i[adln]|k[sy]|la|m[adeinost]|n[cdehjmvy]|o[hkr]|pa|ri|s[cd]|t[nx]|ut|v[at]|w[aivy])$/;

export function differ(a, b) {
  // "ME (D)", "GA (D)": a state's placeholder, never another channel.
  if ((STATE.test(clean(a)) || STATE.test(clean(b))) && clean(a) !== clean(b)) return true;
  if (compact(a) === compact(b)) return false;
  const x = marks(a), y = marks(b);
  const cx = [...x.words].join(''), cy = [...y.words].join('');
  // ESPNU vs ESPN U, Bloomberg TV vs Bloomberg: the same letters once spaces go.
  const same = cx === cy || cx.replace(/s$/, '') === cy.replace(/s$/, '');
  if (!same) {
    const onlyX = [...x.words].filter((w) => !y.words.has(w) && !cy.includes(w));
    const onlyY = [...y.words].filter((w) => !x.words.has(w) && !cx.includes(w));
    if (onlyX.length || onlyY.length) return true;
  }
  if ([...x.nums].join() !== [...y.nums].join()) return true; // FOX News 4 is not FOX News
  return false;
}

/** The country a channel is meant for, from its playlist category (null: the US, the default). */
export function country(group, name = '') {
  const g = String(group || '');
  if (/^\s*(?:UK|GB)\s*[|:-]/i.test(g) || g.includes('🇬🇧')) return 'UK';
  if (/^\s*AU\s*[|:-]/i.test(g) || g.includes('🇦🇺')) return 'AU';
  if (/^\s*CA\s*[|:-]/i.test(g) || g.includes('🇨🇦')) return 'CA';
  if (/^\s*(?:IE|IR)\s*[|:-]/i.test(g) || g.includes('🇮🇪')) return 'IE';
  if (/^\s*NZ\s*[|:-]/i.test(g) || g.includes('🇳🇿')) return 'NZ';
  if (/^\s*(?:AR|ARAB)\s*[|:-]/i.test(g) || /\barabi(?:c|a)\b/i.test(name)) return 'AR';
  return null;
}

const NETWORKS = [['abc', 'ABC'], ['cbs', 'CBS'], ['nbc', 'NBC'], ['fox', 'FOX'], ['cw', 'CW'], ['me ?tv', 'Me TV']];
/** A local affiliate's network: a network's local-affiliate category, or a network, channel number and call sign. */
function affiliate(name, group) {
  const g = clean(group), n = String(name || '');
  for (const [re, label] of NETWORKS) {
    if (new RegExp(`\\b${re}\\b.*\\baffiliates?\\b|\\baffiliates?\\b.*\\b${re}\\b`).test(g) || new RegExp(`^${re}\\b`).test(g)) {
      if (/telemundo/i.test(n)) return null;
      return label;
    }
    if (new RegExp(`^\\s*${re}\\s*\\d*\\s*\\((?:[KW][A-Z]{2,3})\\)`, 'i').test(n)) return label;
  }
  if (/^\s*me ?tv\s*$/i.test(clean(n))) return 'Me TV';
  return null;
}

const CALL = /\b[KW][A-Z]{2,3}\b/;
/** A local station's news channel (News 12, Spectrum News, "CBS News Boston", "ABC Denver News (KMGH)"). */
function localNews(name) {
  const c = clean(name), raw = String(name || '');
  if (/\bnews 12\b|\bspectrum (?:bay )?news\b|\beyewitness news\b|\bnews first\b|\bnews plus\b/.test(c)) return true;
  if (/^(?:abc|cbs|nbc|fox|cw)\b/.test(c) && /\bnews\b/.test(c)) {
    const m = marks(name);
    const rest = [...m.words].filter((w) => !['abc', 'cbs', 'nbc', 'fox', 'news', 'business', 'live', 'now'].includes(w));
    return rest.length > 0 || CALL.test(raw.replace(/\(([a-z]{4})\)/i, (x, y) => y.toUpperCase()));
  }
  if (/\bnews\b/.test(c) && /^\s*[kw][a-z]{2,3}\b/i.test(raw) && !INTL_NEWS.test(c)) return true; // WSMV 4 News
  return /\bnews\b/.test(c) && CALL.test(raw.replace(/\(([a-z]{3,4})\)/gi, (x, y) => ' ' + y.toUpperCase() + ' ')) && !/\bbusiness\b/.test(c);
}

const INTL_NEWS = /\b(?:al jazeera|dw news|france 24|euronews|rt news|rt uk|trt world|cnn international|cnn headlines|i24|press tv|sky news|bbc news|bbc world|nhk world|arirang|cgtn|wion|ndtv|tvc news|arise news|gb news|talk ?tv)\b/;

/** A topic for a channel from its name (for countries' channels). */
function topic(name, built) {
  const c = clean(name);
  if (/\bsport|\bbein\b|\bespn|\bfootball|\bsoccer|\bracing\b|\bgolf\b|\bf1\b|\bnfl\b|\bnba\b|\bnhl\b|\bmlb\b|\btnt sports|\bpremier\b/.test(c)) return 'Sports';
  if (/\bnews\b|\bparliament\b|\bbloomberg\b|\bcnbc\b/.test(c)) return 'News';
  if (/\bkids?\b|\bnick|\bcartoon|\bdisney\b|\bboomerang\b|\bpop\b|\bcbeebies\b|\bcbbc\b/.test(c)) return 'Kids';
  if (/\bmovies?\b|\bcinema\b|\bfilm/.test(c)) return 'Movies';
  if (['Sports', 'News', 'Kids', 'Movies'].includes(built)) return built;
  return 'Entertainment';
}

/** The category the owner's rules give a channel, or null to leave it as built. */
export function suggestCategory(name, group, built) {
  const c = clean(name), g = String(group || ''), gc = clean(group);
  // Services and brands with their own categories.
  if (/espn\s*\+|espn plus/i.test(name) || /espn\s*\+/i.test(g)) return /college basketball/.test(c) && !/espn\s*\+/i.test(g) ? null : 'ESPN+';
  if (/\bbtn\s*\+|\bbtn plus\b/i.test(g)) return 'BTN+';
  if (/^canal\s*\+/i.test(String(name).trim())) return /formula 1/i.test(name) ? null : 'Canal +';
  if (/\bdazn\b/.test(c)) return 'DAZN';
  if (/^(?:filmrise|filmex)\b/.test(c)) return 'Filmrise';
  // Countries: "UK - Sports", "AU - Sports", international news with the UK's.
  const cc = country(g, name);
  if (cc === 'AR' && /\bnews\b|jazeera|arabiya/.test(c)) return 'AR - News';
  if (cc && cc !== 'AR') {
    if (/apple tv/.test(c)) return `${cc} - Apple TV+`;
    return `${cc} - ${topic(name, built)}`;
  }
  if (/\b(?:al arabiya|al jazeera arabic|sky news arabia)\b/.test(c)) return 'AR - News';
  if (INTL_NEWS.test(c) && built === 'News') return 'UK - News';
  // Local affiliates by network, local news with the locals.
  if (/telemundo|univision|unimas/.test(c)) return 'En español';
  const net = affiliate(name, g);
  if (net) return `Local - ${net}`;
  if ((built === 'News' || built === 'Entertainment' || built === 'United States') && localNews(name)) return 'Local stations';
  // Sports networks and teams.
  if (/\bpac ?12\b|\bbig ten network\b|\bbtn\b(?!\s*\+)|\bsec network\b|\bacc network\b|\blonghorn network\b/.test(c)) return 'College sports';
  if (/\bfight\b/.test(c) && built === 'Sports') return 'UFC & MMA';
  if (/^ring\b/.test(c)) return 'Boxing';
  if (/^racing\b|\bracing tv\b/.test(c) && built === 'Sports') return 'Horse racing';
  if (/\bespn\b/.test(c) && built === 'United States') return 'Sports';
  // Movies channels that are really entertainment; kids' music with Music.
  if (built === 'Movies' && /\b(?:lifetime|hallmark|fxm)\b/.test(c)) return 'Entertainment';
  if (/music streaming/.test(gc) && built !== 'Music') return 'Music';
  return null;
}

/** Whether a copy should stand apart from the channel it was combined with. */
export function suggestSplit(copy, main) {
  const a = copy.name, b = main.name;
  if (/\b(?:at|vs\.?|v)\b|@/i.test(clean(a)) && /\b(?:at|vs\.?)\b|@/i.test(clean(b)) && clean(a) !== clean(b)) return 'a different event';
  if (country(copy.from, a) !== country(main.from, b)) return 'another country';
  if (/espn\s*\+/i.test(a) !== /espn\s*\+/i.test(b)) return 'ESPN+ is its own service';
  if (/\b(?:overflow|alternate|alt)\b/i.test(a) !== /\b(?:overflow|alternate|alt)\b/i.test(b)) return 'an overflow feed';
  if (/\b(?:overflow|alternate|alt)\b/i.test(a) && compact(a) !== compact(b)) return 'another overflow feed';
  if (differ(a, b)) return 'a different name';
  return null;
}
