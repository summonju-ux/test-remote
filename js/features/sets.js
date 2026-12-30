// Module « sets » : séries à compléter.
// Onglet « Séries » : liste des extensions d'un jeu (celles où l'on possède des cartes en tête, avec leur
// progression), puis le détail d'une extension carte par carte : ce que l'on a, ce qui manque, ce que ça vaut.
// Sources : Pokémon → pokemontcg.io (cartes) + price guide Cardmarket (prix, voir api.js) ; Magic → Scryfall ; Yu-Gi-Oh! → YGOPRODeck ;
// One Piece et Lorcana → base locale (data/<jeu>.json) + price guide Cardmarket (data/<jeu>-prices.json).
import { esc, eur, GAME_LABEL, CM_GAME, isGame, keyOf, itemValue, load, store, on, hooks } from '../core.js';
import { expandFr, frPrint } from '../fr-cards.js';
import { setJapanesePriority } from '../recognizer.js';
import { safeUrl, safeImage, largeImage, ygoImage, fold, nameRank, loadPokemonGuide, pokemonGuideRow } from '../api.js';
import { renderBuyPanel, ICON_CART } from './cm-export.js';

const SCRYFALL = 'https://api.scryfall.com';
const PTCG = 'https://api.pokemontcg.io/v2';
const YGO = 'https://db.ygoprodeck.com/api/v7';
const TCGDEX = 'https://api.tcgdex.net/v2';
const PREFS_KEY = 'cardscan.sets.v1';
const PAGE = 120;        // cartes affichées d'un coup (puis « Afficher plus »)
const LIST_PAGE = 60;    // extensions affichées d'un coup
const SPACING = 120;     // ms minimum entre deux appels au même service
const MAGIC_TYPES = new Set(['expansion', 'core', 'masters', 'draft_innovation', 'commander', 'funny', 'starter',
  'duel_deck', 'from_the_vault', 'premium_deck', 'spellbook', 'arsenal', 'box', 'masterpiece', 'planechase', 'archenemy', 'eternal']);
const SOURCE = {
  pokemon: 'Cotes : relevé quotidien Cardmarket',
  'pokemon-ja': 'Cotes : relevé quotidien Cardmarket (cartes japonaises, reliées par TCGdex)',
  magic: 'Cotes Cardmarket via Scryfall (version normale, sinon foil).',
  yugioh: 'Yu-Gi-Oh! : cote Cardmarket de la réédition la moins chère, via YGOPRODeck. Une carte possédée compte dans chaque série où elle a été imprimée (l\'édition exacte n\'est pas enregistrée).',
  onepiece: 'Cotes : relevé quotidien Cardmarket',
  lorcana: 'Cotes : relevé quotidien Cardmarket',
  riftbound: 'Cotes : relevé quotidien Cardmarket',
};

const CHEVRON = '<svg class="sets-chev" aria-hidden="true" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>';
const BACK = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg>';
const TICK = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const GRID_ICO = '<svg aria-hidden="true" viewBox="0 0 24 24"><rect x="4" y="4" width="6.5" height="6.5" rx="1"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1"/></svg>';
const BINDER_ICO = '<svg aria-hidden="true" viewBox="0 0 24 24"><rect x="5" y="3.5" width="15" height="17" rx="2"/><path d="M9 3.5v17M3 7.5h3M3 12h3M3 16.5h3"/></svg>';
const PREV_ICO = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg>';
const NEXT_ICO = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>';
const LIST_ICO = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M9 6h11M9 12h11M9 18h11M4 6h1M4 12h1M4 18h1"/></svg>';

/* ---------------- Utilitaires ---------------- */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const pos = (v) => { const n = num(v); return n !== null && n > 0 ? n : null; };
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const isoDate = (d) => (typeof d === 'string' && /^\d{4}[-/]\d{2}[-/]\d{2}/.test(d) ? d.slice(0, 10).replace(/\//g, '-') : '');
const todayIso = () => new Date().toISOString().slice(0, 10);
function frMonth(iso) {
  if (!iso) return '';
  const d = new Date(`${iso}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('fr-FR', { month: 'short', year: 'numeric' });
}
const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;

class NetError extends Error {}

/** Appel JSON poli : espacement par service, nouvelles tentatives sur erreur réseau ou 5xx. */
const nextSlot = {};
async function getJSON(url, { retries = 3, empty400 = false } = {}) {
  const u = new URL(url);
  // Scryfall limite ses recherches (/cards/search) à 2 requêtes par seconde
  const slow = u.host === 'api.scryfall.com' && u.pathname.startsWith('/cards/');
  const host = slow ? 'scryfall-search' : u.host;
  const at = Math.max(Date.now(), nextSlot[host] || 0);
  nextSlot[host] = at + (slow ? 550 : SPACING);
  if (at > Date.now()) await sleep(at - Date.now());
  let res;
  try {
    res = await fetch(url, { headers: { Accept: 'application/json' } });
  } catch {
    if (retries > 0) { await sleep(900); return getJSON(url, { retries: retries - 1, empty400 }); }
    throw new NetError('Service injoignable. Vérifiez la connexion et réessayez.');
  }
  if ((res.status >= 500 || res.status === 429) && retries > 0) { await sleep(res.status === 429 ? 2000 : 900); return getJSON(url, { retries: retries - 1, empty400 }); }
  if (res.status === 404 || (empty400 && res.status === 400)) return null;
  if (res.status === 429) throw new NetError('Trop de requêtes : réessayez dans quelques secondes.');
  if (!res.ok) throw new NetError(`Le service a répondu ${res.status}. Réessayez dans un instant.`);
  return res.json();
}

/* ---------------- Bases locales (One Piece, Lorcana, secours Pokémon) ---------------- */

const localCache = {};
function loadLocal(game) {
  if (!localCache[game]) {
    localCache[game] = Promise.all([
      fetch(`data/${game}.json`).then((r) => { if (!r.ok) throw new NetError('Base de cartes introuvable.'); return r.json(); }),
      game === 'pokemon' ? Promise.resolve({}) : fetch(`data/${game}-prices.json`).then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
    ]).then(([base, prices]) => {
      if (!base || !Array.isArray(base.sets) || !Array.isArray(base.cards)) throw new NetError('Base de cartes illisible.');
      const bySet = base.sets.map(() => []);
      const setOf = new Map();
      for (const row of base.cards) {
        if (!Array.isArray(row) || typeof row[0] !== 'string' || !bySet[row[2]]) continue;
        bySet[row[2]].push(row);
        setOf.set(row[0], row[2]);
      }
      return { sets: base.sets.map(String), codes: Array.isArray(base.codes) ? base.codes : null, bySet, setOf, prices: (prices && typeof prices.prices === 'object' && prices.prices) || {}, date: isoDate(prices?.date) };
    }).catch((e) => { delete localCache[game]; throw e instanceof NetError ? e : new NetError('Pas de connexion : la base de cartes n\'a pas pu être téléchargée.'); });
  }
  return localCache[game];
}

/** Code d'extension One Piece le plus fréquent parmi ses cartes (OP01, ST10, EB02…). */
function opCode(rows) {
  const n = {};
  for (const r of rows) { const m = /^([A-Z]+\d+)-/.exec(String(r[3])); if (m) n[m[1]] = (n[m[1]] || 0) + 1; }
  return Object.entries(n).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
}

/** Riftbound : code de l'extension d'après les numéros (« OGN-001 » -> OGN). */
const rbCode = (rows) => /^([A-Z]{2,4})-/.exec(String(rows[0]?.[3] || ''))?.[1] || '';

/* ---------------- Langue des séries (full set FR, EN ou JP) ---------------- */
// Choix par jeu (cardscan.sets.v1 : lang). « Toutes » : comme avant. Une langue : seuls les exemplaires de cette
// langue comptent (item.lang). Pokémon FR : noms d'extensions et de cartes, visuels français (TCGdex, base de l'appli).
// Pokémon JP : les extensions japonaises (TCGdex), qui ne sont pas les mêmes que les anglaises. Magic FR / JP :
// noms imprimés et visuels de la langue (Scryfall). Les autres jeux gardent les noms anglais (pas de source).
const SET_LANGS = [['', 'Toutes les langues'], ['fr', 'Français'], ['en', 'Anglais'], ['ja', 'Japonais']];
const LANG_WORD = { fr: 'françaises', en: 'anglaises', ja: 'japonaises' };

/** Correspondances françaises Pokémon (data/pokemon-fr-cards.json) : extensions et cartes, par id anglais. */
let frPoke = null;
function loadFrPoke() {
  frPoke ||= fetch('data/pokemon-fr-cards.json').then((r) => { if (!r.ok) throw new NetError('Noms français indisponibles.'); return r.json(); })
    .then((j) => {
      const sets = new Map();
      for (const row of j.sets || []) if (Array.isArray(row) && row[3] && row[2]) sets.set(String(row[3]), String(row[2]));
      const cards = new Map(expandFr(j).map((x) => [x.enId, frPrint(x)]));
      return { sets, cards };
    }).catch((e) => { frPoke = null; throw e; });
  return frPoke;
}

/** Magic : impressions d'une extension dans une langue (Scryfall), par numéro de collection. */
const magicLang = new Map(); // 'set|lang' -> Promise<Map numéro -> { name, image, imageLarge }>
function loadMagicLang(set, lang) {
  const k = `${set.id}|${lang}`;
  if (!magicLang.has(k)) {
    magicLang.set(k, (async () => {
      const out = new Map();
      let url = `${SCRYFALL}/cards/search?q=${encodeURIComponent(`e:${set.id} lang:${lang}`)}&unique=prints&include_extras=true&include_variations=true&order=set`;
      for (let guard = 0; url && guard < 30; guard++) {
        const d = await getJSON(url);
        if (!d) break;
        for (const c of d.data || []) {
          const face = c.image_uris ? c : (c.card_faces && c.card_faces[0]) || {};
          const img = face.image_uris || {};
          out.set(String(c.collector_number), { name: face.printed_name || c.printed_name || '', image: safeImage(img.small || img.normal), imageLarge: safeImage(img.normal || img.large) });
        }
        url = d.has_more && typeof d.next_page === 'string' && d.next_page.startsWith(`${SCRYFALL}/cards/search?`) ? d.next_page : null;
      }
      return out;
    })().catch((e) => { magicLang.delete(k); throw e; }));
  }
  return magicLang.get(k);
}

/* ---------------- Listes d'extensions ---------------- */
// Extension : { id, name, code, date (AAAA-MM-JJ ou ''), total, symbol?, main (affichée par défaut) }

const setsCache = {};
/** Catalogue d'extensions : celui du jeu, ou les extensions japonaises Pokémon. */
const variant = (game, lang) => (game === 'pokemon' && lang === 'ja' ? 'pokemon-ja' : game);
function loadSets(game, lang = '') {
  const v = variant(game, lang);
  if (!setsCache[v]) setsCache[v] = SET_LOADERS[v]().catch((e) => { delete setsCache[v]; throw e; });
  return setsCache[v];
}

// ordre des séries japonaises (de la plus ancienne à la plus récente), d'après le préfixe des codes TCGdex
const JA_SERIES = [/^PMCG/, /^neo/, /^VS/, /^web/i, /^E\d/, /^ADV/, /^PCG/, /^L+\d?/, /^BW/, /^XY/, /^SM/, /^S\d|^S[A-Z]/, /^SV/, /^M\d|^M[A-Z]/];
const jaRank = (id) => { const i = JA_SERIES.findIndex((re) => re.test(id)); return i < 0 ? -1 : i; };

const SET_LOADERS = {
  async pokemon() {
    try {
      const d = await getJSON(`${PTCG}/sets?orderBy=-releaseDate&pageSize=250&select=id,name,series,releaseDate,total,printedTotal,images`);
      const list = (d?.data || []).filter((s) => s && typeof s.id === 'string' && /^[\w.-]+$/.test(s.id)).map((s) => ({
        id: s.id, name: String(s.name || s.id), code: s.id.toUpperCase(), date: isoDate(s.releaseDate), series: String(s.series || ''),
        total: Number.isInteger(s.total) ? s.total : num(s.printedTotal) || 0, symbol: safeImage(s.images?.symbol), main: true,
      }));
      if (list.length) return list;
    } catch (e) { console.warn('Séries Pokémon :', e); }
    // Secours : liste tirée de la base locale (pas de dates, totaux = cartes connues)
    const loc = await loadLocal('pokemon');
    return loc.sets.map((name, i) => {
      const rows = loc.bySet[i];
      const id = rows[0] ? rows[0][0].slice(0, rows[0][0].lastIndexOf('-')) : '';
      return { id, name, code: id.toUpperCase(), date: '', total: rows.length, main: true, offline: true };
    }).filter((s) => s.id);
  },
  async magic() {
    const d = await getJSON(`${SCRYFALL}/sets`);
    if (!d?.data) throw new NetError('Liste des extensions indisponible.');
    return d.data.filter((s) => s && !s.digital && s.card_count > 0 && typeof s.code === 'string').map((s) => ({
      id: s.code, name: String(s.name || s.code), code: s.code.toUpperCase(), date: isoDate(s.released_at), total: s.card_count,
      main: MAGIC_TYPES.has(s.set_type),
      searchUri: typeof s.search_uri === 'string' && s.search_uri.startsWith(`${SCRYFALL}/cards/search?`) ? s.search_uri : null,
    })).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  },
  async yugioh() {
    const d = await getJSON(`${YGO}/cardsets.php`);
    if (!Array.isArray(d)) throw new NetError('Liste des extensions indisponible.');
    const seen = new Set();
    return d.filter((s) => s && typeof s.set_name === 'string' && s.num_of_cards > 0 && !seen.has(s.set_name) && seen.add(s.set_name)).map((s) => ({
      id: s.set_name, name: s.set_name, code: String(s.set_code || ''), date: isoDate(s.tcg_date), total: Number(s.num_of_cards) || 0, main: true,
    })).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  },
  onepiece: () => localSets('onepiece'),
  lorcana: () => localSets('lorcana'),
  riftbound: () => localSets('riftbound'),
  async 'pokemon-ja'() {
    const d = await getJSON(`${TCGDEX}/ja/sets`);
    if (!Array.isArray(d)) throw new NetError('Liste des extensions japonaises indisponible.');
    return d.filter((s) => s && typeof s.id === 'string' && /^[\w.-]{1,20}$/.test(s.id) && (s.cardCount?.total || 0) > 0)
      .map((s, i) => ({ id: `ja-${s.id}`, tid: s.id, name: String(s.name || s.id), code: s.id, date: '', total: Number(s.cardCount.total) || 0, main: true, ja: true, i }))
      .sort((a, b) => jaRank(b.tid) - jaRank(a.tid) || collator.compare(b.tid, a.tid));
  },
};

async function localSets(game) {
  const loc = await loadLocal(game);
  // la base suit à peu près l'ordre de sortie : les plus récentes d'abord, decks de démarrage après les boosters
  const list = loc.sets.map((name, i) => ({ id: String(i), name, code: game === 'onepiece' ? String(loc.codes?.[i] || opCode(loc.bySet[i])) : game === 'riftbound' ? rbCode(loc.bySet[i]) : '', date: '', total: loc.bySet[i].length, main: true, idx: i }))
    .filter((s) => s.total > 0).reverse();
  if (game === 'onepiece') {
    const deck = (s) => /^(Starter|Ultra) Deck/i.test(s.name);
    return [...list.filter((s) => !deck(s)), ...list.filter(deck)];
  }
  return list;
}

/* ---------------- Cartes d'une extension (cartes « légères ») ---------------- */

const searchUrl = (game, q) => `https://www.cardmarket.com/fr/${CM_GAME[game]}/Products/Search?searchString=${encodeURIComponent(q || '')}`;
function light(game, o) {
  const price = Number.isFinite(o.mainPrice) && o.mainPrice > 0 ? o.mainPrice : null;
  return {
    id: o.id, game, name: String(o.name || ''), set: String(o.set || ''), setCode: o.setCode || '', number: String(o.number || ''),
    rarity: o.rarity || '', image: o.image || null, imageLarge: o.imageLarge || o.image || null, imageId: o.imageId,
    mainPrice: price, prices: price !== null ? [{ label: o.priceLabel || 'Prix tendance', value: price, main: true }] : [],
    trend: [], cardmarketUrl: o.cardmarketUrl || searchUrl(game, o.name), priceFrom: o.priceFrom || undefined, light: true,
  };
}

const CARD_LOADERS = {
  async pokemon(set, onPage) {
    const out = [];
    // Prix : price guide Cardmarket du jour. Carte non reliée : pas de prix plutôt que la cote
    // pokemontcg.io, figée depuis des mois (la fiche de la carte l'affiche, datée et signalée).
    const guide = await loadPokemonGuide();
    const guidePrice = (id) => { const r = pokemonGuideRow(guide, id); return r ? pos(r[2]) ?? pos(r[4]) ?? pos(r[0]) : null; };
    try {
      for (let page = 1; page <= 8; page++) {
        const q = encodeURIComponent(`set.id:${set.id}`);
        const d = await getJSON(`${PTCG}/cards?q=${q}&pageSize=250&page=${page}&select=id,name,number,rarity,images,cardmarket`);
        const data = d?.data || [];
        for (const c of data) {
          if (!c || typeof c.id !== 'string') continue;
          out.push(light('pokemon', {
            id: c.id, name: c.name, set: set.name, setCode: set.code, number: c.number, rarity: c.rarity,
            image: safeImage(c.images?.small), imageLarge: safeImage(c.images?.large || c.images?.small),
            mainPrice: guidePrice(c.id),
            cardmarketUrl: safeUrl(c.cardmarket?.url, { game: 'pokemon', name: c.name }),
          }));
        }
        onPage?.(out, d?.totalCount || out.length);
        if (!d || data.length < 250 || out.length >= (d.totalCount || 0)) break;
      }
      return { cards: out, priceDate: guide?.date };
    } catch (e) {
      // pokemontcg.io tombe parfois : on montre quand même la liste des cartes (base locale), avec les prix du price guide
      const loc = await loadLocal('pokemon').catch(() => null);
      const idx = loc ? loc.bySet.findIndex((rows) => rows[0] && rows[0][0].startsWith(`${set.id}-`) && rows[0][0].lastIndexOf('-') === set.id.length) : -1;
      if (idx < 0) throw e;
      const cards = loc.bySet[idx].map(([id, name, , number, img]) => {
        const cut = id.lastIndexOf('-');
        const image = typeof img === 'string' ? safeImage(img) : img === 1 ? `https://images.scrydex.com/pokemon/${id}/small`
          : `https://images.pokemontcg.io/${id.slice(0, cut)}/${encodeURIComponent(id.slice(cut + 1))}.png`;
        return light('pokemon', { id, name, set: set.name, setCode: set.code, number: String(number).split('/')[0], image, mainPrice: guidePrice(id) });
      });
      return guide ? { cards, priceDate: guide.date } : { cards, noPrices: e.message || 'Prix indisponibles.' };
    }
  },
  async magic(set, onPage) {
    const out = [];
    let url = set.searchUri || `${SCRYFALL}/cards/search?q=${encodeURIComponent(`e:${set.id}`)}&unique=prints&include_extras=true&include_variations=true&order=set`;
    let total = set.total;
    for (let guard = 0; url && guard < 60; guard++) {
      const d = await getJSON(url);
      if (!d) break; // 404 : aucune carte
      total = d.total_cards || total;
      for (const c of d.data || []) {
        if (!c || typeof c.id !== 'string') continue;
        const face = c.image_uris ? c : (c.card_faces && c.card_faces[0]) || {};
        const img = face.image_uris || {};
        out.push(light('magic', {
          id: c.id, name: c.printed_name && c.lang !== 'en' ? `${c.name} (${c.printed_name})` : c.name, set: c.set_name || set.name,
          setCode: set.code, number: c.collector_number, rarity: c.rarity,
          image: safeImage(img.small || img.normal), imageLarge: safeImage(img.normal || img.large || img.small),
          mainPrice: pos(c.prices?.eur) ?? pos(c.prices?.eur_foil),
          cardmarketUrl: safeUrl(c.purchase_uris?.cardmarket, { game: 'magic', name: c.name }),
        }));
      }
      onPage?.(out, total);
      url = d.has_more && typeof d.next_page === 'string' && d.next_page.startsWith(`${SCRYFALL}/cards/search?`) ? d.next_page : null;
    }
    return { cards: out };
  },
  async yugioh(set) {
    const d = await getJSON(`${YGO}/cardinfo.php?cardset=${encodeURIComponent(set.name)}`, { empty400: true });
    const out = [];
    const seen = new Set();
    for (const c of d?.data || []) {
      if (!c || !Number.isFinite(Number(c.id)) || seen.has(c.id)) continue;
      seen.add(c.id);
      const prints = (c.card_sets || []).filter((e) => e && e.set_name === set.name);
      const code = (prints.find((e) => /-EN/.test(e.set_code)) || prints[0] || {}).set_code || '';
      const rarity = [...new Set(prints.map((e) => e.set_rarity).filter(Boolean))].join(' / ');
      const imageId = String(c.card_images?.[0]?.id || c.id).replace(/\D/g, '');
      out.push(light('yugioh', {
        id: String(c.id), name: c.name, set: c.type, number: String(code), rarity, imageId,
        image: ygoImage(imageId), mainPrice: pos(c.card_prices?.[0]?.cardmarket_price), priceFrom: true,
        priceLabel: 'Cardmarket, à partir de (toutes éditions)',
      }));
    }
    return { cards: out };
  },
  onepiece: (set) => localCards('onepiece', set),
  lorcana: (set) => localCards('lorcana', set),
  riftbound: (set) => localCards('riftbound', set),
  async 'pokemon-ja'(set) {
    const d = await getJSON(`${TCGDEX}/ja/sets/${encodeURIComponent(set.tid)}`);
    if (!d) throw new NetError('Extension introuvable.');
    const jp = await loadJaPrices().catch(() => null);
    const cards = (d.cards || []).filter((c) => c && typeof c.id === 'string' && /^[\w.-]{1,30}$/.test(c.id)).map((c) => {
      const base = typeof c.image === 'string' && c.image.startsWith('https://assets.tcgdex.net/ja/') ? c.image : '';
      // pas d'image chez TCGdex : celle de Scrydex (même code d'extension)
      const n = String(c.localId || '');
      const sx = /^[\w.-]{1,20}$/.test(n) ? `https://images.scrydex.com/pokemon/${set.tid.toLowerCase()}_ja-${/^\d+$/.test(n) ? Number(n) : n}` : '';
      return jaCard({ id: `ja-${c.id}`, name: String(c.name || ''), set: set.name, setCode: set.code, number: n,
        image: base ? `${base}/low.webp` : sx ? `${sx}/small` : null, imageLarge: base ? `${base}/high.webp` : sx ? `${sx}/large` : null }, jp);
    });
    return jp ? { cards, priceDate: jp.date } : { cards, noPrices: 'cotes des cartes japonaises indisponibles (hors ligne ?).' };
  },
};

/* Cotes des cartes japonaises : relevé quotidien Cardmarket (data/pokemon-ja-prices.json, tools/build-pokemon-ja.mjs) */
let jaPrices = null, jaPricesAt = 0;
const JA_PRICES_TTL = 3600e3; // relevé quotidien : relu au plus une fois par heure
export function loadJaPrices() {
  if (jaPrices && Date.now() - jaPricesAt > JA_PRICES_TTL) jaPrices = null;
  if (!jaPrices) jaPricesAt = Date.now();
  jaPrices ||= fetch('data/pokemon-ja-prices.json').then((r) => { if (!r.ok) throw new NetError('Cotes japonaises introuvables.'); return r.json(); })
    .then((j) => ({ date: isoDate(j?.date), prices: j && typeof j.prices === 'object' ? j.prices : {} }))
    .catch((e) => { jaPrices = null; throw e; });
  return jaPrices;
}

/** Applique les cotes japonaises (tendance, sinon moyenne 30 j, sinon plus bas ; version holo à part). */
function jaPriced(card, jp) {
  const row = jp?.prices[card.id.slice(3)];
  const trend = pos(row?.[0]), avg30 = pos(row?.[1]), low = pos(row?.[2]), holo = pos(row?.[3]);
  const main = trend ?? avg30 ?? low;
  const prices = [];
  if (trend !== null) prices.push({ label: 'Cote (prix tendance)', value: trend, main: true });
  if (avg30 !== null) prices.push({ label: 'Moyenne 30 jours', value: avg30, main: trend === null });
  if (low !== null) prices.push({ label: 'Prix le plus bas', value: low, main: trend === null && avg30 === null });
  const finishes = main !== null && holo !== null ? [{ id: 'normal', label: 'Normale', price: main }, { id: 'holo', label: 'Holo / reverse', price: holo }] : [];
  return { ...card, mainPrice: main, prices, finishes, priceDate: jp?.date || undefined,
    priceSource: main !== null ? 'le relevé quotidien Cardmarket (carte japonaise)' : 'TCGdex (carte japonaise sans cote Cardmarket)' };
}

/** Carte japonaise (catalogue TCGdex) : fiche complète, cote Cardmarket du jour, ajoutable en langue japonaise. */
function jaCard(o, jp) {
  return jaPriced({ ...light('pokemon', { ...o, mainPrice: null, cardmarketUrl: searchUrl('pokemon', o.name) }), light: false, printLang: 'ja', ja: true }, jp);
}

async function localCards(game, set) {
  const loc = await loadLocal(game);
  const cards = (loc.bySet[set.idx] || []).map(([id, name, , number, idProduct]) => {
    // [moyenne, plus bas, tendance, moy. 1 j, moy. 7 j, moy. 30 j, tendance foil]
    const p = (idProduct && loc.prices[idProduct]) || [];
    const image = /^[\w-]+$/.test(id) ? `data/${game}/${id}.webp` : null;
    const q = game === 'onepiece' ? String(number).split(' ')[0] : name;
    const normal = pos(p[2]) ?? pos(p[4]) ?? pos(p[0]);
    const foil = normal === null ? pos(p[6]) : null; // vendue seulement en foil
    return light(game, { id, name, set: set.name, number, image, mainPrice: normal ?? foil, priceLabel: foil !== null ? 'Cote foil' : undefined, cardmarketUrl: searchUrl(game, q) });
  });
  return { cards, priceDate: loc.date };
}

/* Cache en mémoire des cartes par extension : { status, cards, total, error, noPrices, priceDate } */
const cardsCache = new Map();
function loadCards(game, set, onUpdate) {
  const k = `${game}|${set.id}`;
  const loader = CARD_LOADERS[set.ja ? 'pokemon-ja' : game];
  let entry = cardsCache.get(k);
  if (entry && entry.status !== 'error') return entry;
  entry = { status: 'loading', cards: [], total: set.total, error: null };
  cardsCache.set(k, entry);
  loader(set, (cards, total) => { entry.cards = cards.slice(); entry.total = total; onUpdate(entry); })
    .then((r) => { Object.assign(entry, r, { status: 'done' }); entry.total = entry.cards.length; })
    .catch((e) => { entry.status = 'error'; entry.error = e instanceof NetError ? e.message : 'Chargement impossible. Vérifiez la connexion et réessayez.'; console.warn(e); })
    .finally(() => onUpdate(entry));
  return entry;
}

/* ---------------- Possession ---------------- */

/** Exemplaire compté dans la langue choisie (« Toutes » : tous). */
const inLang = (it) => !ui.lang || it.lang === ui.lang;
function ownedMap(game) {
  const m = new Map();
  for (const it of app.state.collection) if (it.card?.game === game && inLang(it)) m.set(it.key, it);
  return m;
}

/** Nombre de cartes possédées (distinctes) par extension, pour la liste. */
async function ownedBySet(game, sets) {
  const items = app.state.collection.filter((it) => it.card?.game === game && it.card.kind !== 'sealed' && inLang(it));
  const count = new Map();
  if (!items.length) return count;
  const add = (id, n = 1) => { if (id !== undefined && id !== null) count.set(String(id), (count.get(String(id)) || 0) + n); };
  const byName = new Map(sets.map((s) => [fold(s.name), s.id]));
  if (game === 'pokemon') {
    const ids = new Set(sets.map((s) => s.id));
    for (const it of items) { const id = it.card.id; const p = id.slice(0, id.lastIndexOf('-')); add(ids.has(p) ? p : byName.get(fold(it.card.set))); }
  } else if (game === 'magic') {
    const ids = new Set(sets.map((s) => s.id));
    for (const it of items) { const c = String(it.card.setCode || '').toLowerCase(); add(ids.has(c) ? c : byName.get(fold(it.card.set))); }
  } else if (game === 'yugioh') {
    for (const it of items) {
      const names = new Set((Array.isArray(it.card.editions) ? it.card.editions : []).map((e) => e && e.name).filter((n) => typeof n === 'string'));
      for (const n of names) add(n);
    }
  } else {
    const loc = await loadLocal(game).catch(() => null);
    for (const it of items) { const i = loc?.setOf.get(it.card.id); add(i !== undefined ? String(i) : byName.get(fold(it.card.set))); }
  }
  return count;
}

/* ---------------- Interface ---------------- */

let app;
const ui = {
  root: null, mounted: false, game: null, screen: 'list', query: '', listLimit: LIST_PAGE,
  set: null, filter: 'all', limit: PAGE, gridSig: '', listScroll: 0, dirty: false, busyKey: null, seq: 0, buyOpen: false,
};
const prefs = load(PREFS_KEY, {}, (v) => v && typeof v === 'object' && !Array.isArray(v));
ui.view = ['list', 'binder'].includes(prefs.view) ? prefs.view : 'grid';
ui.sort = ['number', 'price-desc', 'price-asc'].includes(prefs.sort) ? prefs.sort : 'number';
ui.binderCols = prefs.binder === 4 ? 4 : 3;   // classeur : 3×3 (9 pochettes) ou 4×3 (12)
ui.page = 0;                                  // page du classeur affichée
ui.langs = prefs.lang && typeof prefs.lang === 'object' && !Array.isArray(prefs.lang) ? { ...prefs.lang } : {}; // jeu -> langue des séries
ui.lang = '';
const savePrefs = () => store(PREFS_KEY, { view: ui.view, sort: ui.sort, binder: ui.binderCols, lang: ui.langs });
const langFor = (game) => (['fr', 'en', 'ja'].includes(ui.langs[game]) ? ui.langs[game] : '');
/** Nom affiché d'une extension : français en mode FR quand il est connu. */
const setName = (s) => (ui.lang === 'fr' && s.nameFr ? s.nameFr : s.name);

// visible = onglet Explorer affiché et segment « Séries » choisi (fourni par js/features/explore.js)
export const pane = { mount: mountPane, show: showPane, isVisible: () => false };
const isActive = () => !!ui.root && pane.isVisible();

function render() {
  if (!ui.root) return;
  ui.dirty = false;
  if (ui.screen === 'set' && ui.set) renderSet(); else renderList();
}

/* ----- Écran 1 : liste des extensions ----- */

// Le jeu se choisit uniquement avec le sélecteur global de la barre du haut (visible sur Explorer).

function renderList() {
  const r = ui.root;
  const seq = ++ui.seq;
  r.innerHTML = `<div class="sets-wrap">
    <p class="screen-sub sets-intro">Chaque extension ${esc(GAME_LABEL[ui.game])} carte par carte, en grille, en liste ou page par page comme dans un classeur : ce qui vous manque, ce que vaut ce que vous avez.</p>
    <form class="sets-search xp-search" role="search" data-sform>
      <label class="visually-hidden" for="sets-q">Rechercher une extension</label>
      <svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>
      <input id="sets-q" class="input" type="search" placeholder="Nom ou code d'extension" autocomplete="off" enterkeyhint="search" maxlength="60" value="${esc(ui.query)}">
    </form>
    <div class="field sets-lang"><label class="field__label" for="sets-lang">Langue de mes séries</label>
      <select id="sets-lang" class="select" data-lang>${SET_LANGS.map(([k, l]) => `<option value="${k}"${k === ui.lang ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
    <div class="sets-list-body" data-body><p class="sets-status" role="status" aria-live="polite"><span class="sets-spin" aria-hidden="true"></span>Chargement des extensions ${esc(GAME_LABEL[ui.game])}…</p></div>
  </div>`;
  const game = ui.game, lang = ui.lang;
  loadSets(game, lang).then(async (sets) => {
    if (game === 'pokemon' && lang === 'fr') {
      const fr = await loadFrPoke().catch(() => null);
      if (fr) for (const s of sets) { const n = fr.sets.get(s.id); if (n) s.nameFr = n; }
    }
    const owned = await ownedBySet(game, sets);
    if (seq !== ui.seq || ui.screen !== 'list' || ui.game !== game || ui.lang !== lang) return;
    ui.sets = sets; ui.owned = owned;
    fillList();
  }).catch((e) => {
    if (seq !== ui.seq || ui.screen !== 'list') return;
    const body = r.querySelector('[data-body]');
    if (body) body.innerHTML = errorBox(e instanceof NetError ? e.message : 'Liste des extensions indisponible.', 'sets');
  });
}

function setRow(s, owned) {
  const n = owned.get(s.id) || 0;
  const future = s.date && s.date > todayIso();
  const meta = [s.code && s.code !== s.name ? s.code : '', ui.lang === 'fr' && s.nameFr && s.nameFr !== s.name ? s.name : '',
    s.date ? (future ? `sortie ${frMonth(s.date)}` : frMonth(s.date)) : '', s.total ? plural(s.total, 'carte') : ''].filter(Boolean).join(' · ');
  const sym = s.symbol ? `<img src="${esc(s.symbol)}" alt="" loading="lazy" decoding="async">`
    : `<span>${esc((s.code || s.name).replace(/-.*/, "").slice(0, 5))}</span>`;
  const pct = s.total ? Math.min(100, Math.round((n / s.total) * 100)) : 0;
  return `<li><button type="button" class="sets-row${n ? ' has-owned' : ''}" data-set="${esc(s.id)}">
    <span class="sets-sym">${sym}</span>
    <span class="sets-row-main">
      <span class="sets-row-name"${s.ja ? ' lang="ja"' : ui.lang === 'fr' && s.nameFr ? ' lang="fr"' : ''}>${esc(setName(s))}</span>
      <span class="sets-row-meta">${esc(meta)}</span>
      ${n ? `<span class="sets-row-prog"><progress max="${s.total || n}" value="${Math.min(n, s.total || n)}" aria-label="Progression : ${n} sur ${s.total}"></progress><span>${n}/${s.total || '?'} · ${pct} %</span></span>` : ''}
    </span>${CHEVRON}</button></li>`;
}

function fillList() {
  const body = ui.root.querySelector('[data-body]');
  if (!body) return;
  const sets = ui.sets || [];
  const owned = ui.owned || new Map();
  const q = fold(ui.query);
  // « OP-05 », « op05 », « mh2 »… : comparaison aussi sans espaces ni tirets
  const qc = q.replace(/ /g, '');
  const match = (s) => { if (!q) return true; const h = fold(`${s.name} ${s.nameFr || ''} ${s.code} ${s.series || ''}`); return h.includes(q) || h.replace(/ /g, '').includes(qc); };
  // pertinence : code exact (« MH2 »), puis proximité du nom (identique, début, mots…), puis l'ordre d'origine
  const score = (s) => (fold(s.code).replace(/ /g, '') === qc ? 0 : 1 + Math.min(nameRank(s.name, ui.query), s.nameFr ? nameRank(s.nameFr, ui.query) : Infinity));
  const mine = sets.filter((s) => owned.get(s.id) && match(s))
    .sort((a, b) => (owned.get(b.id) / (b.total || 1)) - (owned.get(a.id) / (a.total || 1)) || owned.get(b.id) - owned.get(a.id));
  const mineIds = new Set(mine.map((s) => s.id));
  // sans recherche : extensions principales ; avec recherche : toutes
  let rest = sets.filter((s) => !mineIds.has(s.id) && (q ? match(s) : s.main));
  if (q) rest = rest.map((s, i) => [score(s), i, s]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
  const shown = rest.slice(0, ui.listLimit);
  const offline = sets[0]?.offline;
  body.innerHTML = `
    <p class="visually-hidden" role="status" aria-live="polite">${q ? `${plural(mine.length + rest.length, 'extension')} pour « ${esc(ui.query)} »` : ''}</p>
    ${offline ? '<p class="note sets-warn">pokemontcg.io ne répond pas : liste tirée de la base de l\'appli (sans dates). <button type="button" class="btn" data-retry="sets">Réessayer</button></p>' : ''}
    ${mine.length ? `<section class="sets-group" aria-labelledby="sets-mine-h"><h3 id="sets-mine-h">Mes séries en cours <span>${mine.length}</span></h3><ul class="sets-rows">${mine.map((s) => setRow(s, owned)).join('')}</ul></section>`
      : !q ? `<p class="sets-hint">Aucune carte ${esc(GAME_LABEL[ui.game])} dans votre collection pour l'instant : ouvrez une extension pour voir ce qu'elle contient et ajouter vos cartes.</p>` : ''}
    ${rest.length ? `<section class="sets-group" aria-labelledby="sets-all-h"><h3 id="sets-all-h">${q ? 'Résultats' : 'Toutes les extensions'} <span>${rest.length}</span></h3>
      <ul class="sets-rows">${shown.map((s) => setRow(s, owned)).join('')}</ul>
      ${rest.length > shown.length ? `<button type="button" class="btn ghost sets-more" data-more-sets>Afficher ${Math.min(LIST_PAGE, rest.length - shown.length)} extensions de plus <span>(${rest.length - shown.length} restantes)</span></button>` : ''}</section>`
      : q && !mine.length ? `<p class="empty">Aucune extension ne correspond à « ${esc(ui.query)} ».</p>` : ''}
    ${ui.game === 'magic' && !q ? '<p class="note">Jetons, promos et produits numériques sont masqués : cherchez-les par leur nom.</p>' : ''}
    ${langNote()}`;
}

/** Rappel sous la liste : ce que change la langue choisie, et les exemplaires sans langue (non comptés). */
function langNote() {
  if (!ui.lang) return '';
  const g = ui.game;
  const none = app.state.collection.filter((it) => it.card?.game === g && it.card.kind !== 'sealed' && !it.lang).length;
  const names = g === 'pokemon' ? (ui.lang === 'ja' ? 'Extensions japonaises (noms japonais, via TCGdex) : ce ne sont pas les mêmes que les anglaises. Cotes : relevé quotidien Cardmarket, quand la carte y est vendue.' : ui.lang === 'fr' ? 'Noms et visuels français (TCGdex).' : '')
    : g === 'magic' && ui.lang !== 'en' ? 'Noms d\'extensions en anglais ; noms des cartes et visuels de la langue dans chaque extension (Scryfall).'
    : ui.lang !== 'en' ? `Noms en anglais : pas de source publique des noms ${LANG_WORD[ui.lang]} pour ${GAME_LABEL[g]}.` : '';
  return `<p class="note sets-langnote">Seuls vos exemplaires en ${esc(SET_LANGS.find(([k]) => k === ui.lang)[1].toLowerCase())} comptent dans la progression. ${esc(names)}${none ? ` ${esc(plural(none, 'carte'))} sans langue précisée ${none > 1 ? 'ne sont pas comptées' : 'n\'est pas comptée'} : réglez la langue dans ${none > 1 ? 'leur' : 'sa'} fiche (Mon exemplaire).` : ''}</p>`;
}

/* ----- Écran 2 : une extension ----- */

const byNumber = (a, b) => collator.compare(a.number, b.number) || collator.compare(a.name, b.name);
function sortCards(cards) {
  const byNum = byNumber;
  const list = cards.slice();
  if (ui.sort === 'number') return list.sort(byNum);
  const dir = ui.sort === 'price-desc' ? -1 : 1;
  return list.sort((a, b) => {
    const pa = a.mainPrice, pb = b.mainPrice;
    if (pa === null && pb === null) return byNum(a, b);
    if (pa === null) return 1;
    if (pb === null) return -1;
    return (pa - pb) * dir || byNum(a, b);
  });
}

function ring(pct) {
  const R = 26, C = 2 * Math.PI * R;
  const on = (Math.max(0, Math.min(100, pct)) / 100) * C;
  return `<svg class="sets-ring" viewBox="0 0 64 64" aria-hidden="true">
    <circle cx="32" cy="32" r="${R}" class="sets-ring-bg"/>
    ${on > 0 ? `<circle cx="32" cy="32" r="${R}" class="sets-ring-fg" stroke-dasharray="${on.toFixed(2)} ${C.toFixed(2)}" transform="rotate(-90 32 32)"/>` : ''}
  </svg>`;
}

function renderSet() {
  const s = ui.set;
  const game = ui.game;
  const entry = loadCards(game, s, (e) => { if (ui.screen === 'set' && ui.set === s && cardsCache.get(`${game}|${s.id}`) === e) scheduleUpdate(); });
  const future = s.date && s.date > todayIso();
  const meta = [s.code && s.code !== s.name ? s.code : '', ui.lang === 'fr' && s.nameFr && s.nameFr !== s.name ? s.name : '', s.date ? (future ? `sortie prévue ${frMonth(s.date)}` : `sortie ${frMonth(s.date)}`) : '', s.series || '']
    .filter(Boolean).join(' · ');
  ui.root.innerHTML = `<div class="sets-wrap">
    <div class="sets-nav"><button type="button" class="btn btn--ghost sets-back" data-back aria-label="Retour à la liste des séries">${BACK}<span>Séries</span></button><span class="sets-game" data-game="${esc(game)}"><span class="game-dot" aria-hidden="true"></span>${esc(GAME_LABEL[game])}</span></div>
    <header class="sets-title"><h2 tabindex="-1" data-title${s.ja ? ' lang="ja"' : ''}>${esc(setName(s))}</h2>${meta ? `<p>${esc(meta)}</p>` : ''}${ui.lang ? `<p class="sets-langtag">Série ${esc(LANG_WORD[ui.lang].replace(/s$/, ''))} : seuls vos exemplaires en ${esc(SET_LANGS.find(([k]) => k === ui.lang)[1].toLowerCase())} comptent</p>` : ''}</header>
    <div data-summary></div>
    <div class="sets-buy" data-buy hidden></div>
    <div class="sets-tools">
      <div class="seg seg--block sets-seg" role="group" aria-label="Afficher" data-filters></div>
      <div class="sets-tools-row">
        <p class="sets-bnd-lead" data-bnd-lead>Vue classeur : toutes les cartes dans l'ordre des numéros.</p>
        <label class="sets-sort"><span class="visually-hidden">Trier les cartes</span>
          <select class="select" data-sort>
            <option value="number"${ui.sort === 'number' ? ' selected' : ''}>Par numéro</option>
            <option value="price-desc"${ui.sort === 'price-desc' ? ' selected' : ''}>Prix décroissant</option>
            <option value="price-asc"${ui.sort === 'price-asc' ? ' selected' : ''}>Prix croissant</option>
          </select></label>
        <div class="seg sets-viewtog" role="group" aria-label="Présentation">
          <button type="button" data-view-mode="grid" aria-pressed="${ui.view === 'grid'}" aria-label="Grille">${GRID_ICO}</button>
          <button type="button" data-view-mode="list" aria-pressed="${ui.view === 'list'}" aria-label="Liste">${LIST_ICO}</button>
          <button type="button" data-view-mode="binder" aria-pressed="${ui.view === 'binder'}" aria-label="Classeur">${BINDER_ICO}</button>
        </div>
      </div>
    </div>
    <p class="sets-status" role="status" aria-live="polite" data-status></p>
    <div data-cards></div>
    <div data-foot></div>
  </div>`;
  ui.gridSig = '';
  updateSet(entry);
}

let updTimer = null;
function scheduleUpdate() {
  if (updTimer) return;
  updTimer = setTimeout(() => { updTimer = null; if (ui.screen === 'set' && ui.set) updateSet(cardsCache.get(`${ui.game}|${ui.set.id}`)); }, 250);
}

/**
 * Cartes dans la langue choisie : noms et visuels français (Pokémon, Magic) ou japonais (Magic), quand ils sont connus.
 * Copies : les cartes du cache gardent leurs données d'origine (nom anglais pour Cardmarket, fiche).
 */
function localize(entry) {
  const game = ui.game, lang = ui.lang, set = ui.set;
  if (!set || set.ja || !lang || lang === 'en' || !(game === 'pokemon' || game === 'magic')) return entry.cards;
  if (game === 'pokemon' && lang !== 'fr') return entry.cards;
  const k = `${game}|${set.id}|${lang}`;
  if (entry.loc?.k !== k) {
    entry.loc = { k, map: null };
    const p = game === 'pokemon' ? loadFrPoke().then((fr) => fr.cards) : loadMagicLang(set, lang);
    p.then((map) => { if (entry.loc?.k === k) { entry.loc.map = map; ui.gridSig = ''; scheduleUpdate(); } }).catch(() => {});
  }
  const map = entry.loc.map;
  if (!map) return entry.cards;
  return entry.cards.map((c) => {
    const t = game === 'pokemon' ? map.get(c.id) : map.get(String(c.number));
    if (!t) return c;
    return { ...c, nameEn: c.name, name: t.name || c.name, image: t.image || c.image, imageLarge: t.imageLarge || t.image || c.imageLarge, locLang: lang };
  });
}

/** Met à jour l'écran d'une extension sans le reconstruire (progression du chargement, collection, filtres). */
function updateSet(entry) {
  const r = ui.root;
  if (!entry || !r.querySelector('[data-cards]')) return;
  const owned = ownedMap(ui.game);
  const cards = localize(entry);
  const loading = entry.status === 'loading';
  const ownedCards = cards.filter((c) => owned.has(keyOf(c)));
  const missing = cards.filter((c) => !owned.has(keyOf(c)));
  const total = loading ? Math.max(entry.total || 0, cards.length) : cards.length;
  const have = ownedCards.length;
  const pct = total ? (have / total) * 100 : 0;
  const ownedValue = ownedCards.reduce((sum, c) => sum + itemValue(owned.get(keyOf(c))), 0);
  const missPriced = missing.filter((c) => c.mainPrice !== null);
  const missValue = missPriced.reduce((sum, c) => sum + c.mainPrice, 0);
  const unpriced = missing.length - missPriced.length;
  const pctTxt = total ? `${pct < 10 && pct > 0 ? pct.toFixed(1).replace('.', ',') : Math.round(pct)} %` : '—';
  const done = !loading && total > 0 && have >= total;

  r.querySelector('[data-summary]').innerHTML = entry.status === 'error' && !cards.length ? '' : `<section class="sets-summary${done ? ' is-done' : ''}" aria-label="Progression">
    <div class="sets-prog">
      <div class="sets-ring-wrap">${ring(pct)}<span class="sets-ring-txt">${esc(pctTxt)}</span></div>
      <div><p class="sets-big"><strong>${have}</strong><span> / ${total || '?'}</span></p>
      <p class="sets-sub">${done ? 'Série complète' : loading ? 'cartes possédées (chargement…)' : `${plural(total - have, 'carte')} à trouver`}</p></div>
    </div>
    <dl class="sets-stats">
      <div><dt>Valeur de mes cartes</dt><dd>${loading ? '<span class="sets-wait">calcul…</span>' : eur(ownedValue)}</dd></div>
      <div><dt>Pour compléter</dt><dd>${loading ? '<span class="sets-wait">calcul…</span>' : entry.noPrices || (missing.length && !missPriced.length) ? '—' : eur(missValue)}</dd>${unpriced && !loading && !entry.noPrices && missing.length ? `<dd class="sets-fine">${plural(unpriced, 'carte')} sans prix</dd>` : ''}</div>
    </dl>
    ${!loading && missing.length ? `<button type="button" class="btn sets-buy-btn" data-buy-toggle aria-expanded="${ui.buyOpen}" aria-controls="sets-buy">${ICON_CART}<span>${ui.buyOpen ? 'Masquer l\'achat' : 'Acheter sur Cardmarket'}</span></button>` : ''}
  </section>`;

  // panneau « Acheter sur Cardmarket » : cartes manquantes de la série
  const buy = r.querySelector('[data-buy]');
  buy.id = 'sets-buy';
  const showBuy = ui.buyOpen && !loading && missing.length > 0;
  buy.hidden = !showBuy;
  const buySig = showBuy ? `${missing.length}|${missing.map((c) => c.id).join(',')}` : '';
  if (showBuy && buy.dataset.sig !== buySig) {
    buy.dataset.sig = buySig;
    const sorted = missing.slice().sort(byNumber);
    renderBuyPanel(buy, {
      game: ui.game, title: ui.set.name, count: missing.length,
      lines: sorted.map((c) => ({ qty: 1, name: c.nameEn || c.name, number: c.number })),
      plain: sorted.map((c) => `1 ${c.nameEn || c.name}${c.number ? ` (${ui.set.code && !c.number.startsWith(ui.set.code) ? `${ui.set.code} ` : ''}${c.number})` : ''}`).join('\n'),
      cost: entry.noPrices || !missPriced.length ? '' : `${eur(missValue)}${unpriced ? ` <small>(${plural(unpriced, 'carte')} sans prix)</small>` : ''}`,
    });
  } else if (!showBuy) { buy.dataset.sig = ''; buy.innerHTML = ''; }

  const counts = { all: cards.length, owned: have, missing: missing.length };
  r.querySelector('[data-filters]').innerHTML = [['all', 'Toutes'], ['owned', 'Possédées'], ['missing', 'Manquantes']].map(([id, label]) =>
    `<button type="button" data-filter="${id}" aria-pressed="${ui.filter === id}">${label} <span class="count">${counts[id]}</span></button>`).join('');

  const binder = ui.view === 'binder';
  r.querySelector('[data-filters]').hidden = binder;
  r.querySelector('.sets-sort').hidden = binder;
  r.querySelector('[data-bnd-lead]').hidden = !binder;

  const status = r.querySelector('[data-status]');
  status.innerHTML = loading ? `<span class="sets-spin" aria-hidden="true"></span>Chargement des cartes${cards.length ? ` : ${cards.length} / ${entry.total || '?'}` : '…'}` : '';

  const pool = binder ? [] : ui.filter === 'owned' ? ownedCards : ui.filter === 'missing' ? missing : cards;
  const sorted = sortCards(pool);
  const shown = sorted.slice(0, ui.limit);
  const sig = `${ui.view}|${ui.sort}|${ui.filter}|${shown.map((c) => `${c.id}${owned.has(keyOf(c)) ? '+' + owned.get(keyOf(c)).qty : ''}`).join(',')}`;
  const box = r.querySelector('[data-cards]');
  if (entry.status === 'error' && !cards.length) {
    box.innerHTML = errorBox(entry.error, 'cards'); ui.gridSig = '';
  } else if (binder) {
    ui.gridSig = '';
    updateBinder(box, cards, owned, loading);
  } else if (sig !== ui.gridSig) {
    ui.gridSig = sig;
    const tag = ui.view === 'grid' ? 'sets-grid' : 'sets-lines';
    box.innerHTML = shown.length ? `<ul class="${tag}">${shown.map((c) => (ui.view === 'grid' ? tile(c, owned.get(keyOf(c))) : line(c, owned.get(keyOf(c))))).join('')}</ul>`
      : loading ? '' : `<p class="empty">${ui.filter === 'owned' ? 'Aucune carte de cette série dans votre collection.' : ui.filter === 'missing' ? 'Rien ne manque : série complète.' : 'Aucune carte connue pour cette extension.'}</p>`;
  }

  const rest = sorted.length - shown.length;
  const srcNote = ui.game === 'onepiece' || ui.game === 'lorcana' || ui.game === 'riftbound' || (ui.game === 'pokemon' && entry.priceDate)
    ? `${SOURCE[ui.set?.ja ? 'pokemon-ja' : ui.game]}${entry.priceDate ? ` du ${new Date(`${entry.priceDate}T12:00:00Z`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })}` : ''}.` : SOURCE[ui.game];
  r.querySelector('[data-foot]').innerHTML = `
    ${rest > 0 ? `<button type="button" class="btn ghost sets-more" data-more>Afficher ${Math.min(PAGE, rest)} cartes de plus <span>(${rest} restantes)</span></button>` : ''}
    ${entry.status === 'error' && cards.length ? errorBox(`Chargement interrompu (${cards.length} cartes reçues). ${entry.error}`, 'cards') : ''}
    ${entry.noPrices ? `<div class="sets-error" role="alert"><p>Prix indisponibles : ${esc(entry.noPrices)} Liste des cartes tirée de la base de l'appli.</p><button type="button" class="btn" data-retry="cards">Réessayer</button></div>` : ''}
    <p class="note">${esc(srcNote)} « Valeur de mes cartes » tient compte de vos quantités, versions et états ; « Pour compléter » additionne la cote d'un exemplaire de chaque carte manquante dont le prix est connu. Touchez une carte pour sa fiche.${binder ? ' Classeur : changez de page avec les flèches, en glissant ou avec les touches ← et →.' : ''}</p>`;
}

function errorBox(msg, what) {
  return `<div class="sets-error" role="alert"><p>${esc(msg)}</p><button type="button" class="btn" data-retry="${what}">Réessayer</button></div>`;
}

/**
 * Image d'une carte : grande image (net en grille et dans le classeur), petite en secours (data-fallback, repris
 * par l'écouteur global de js/app.js) ; en liste, petite image et grande en 2x.
 */
function cardImg(c, { big = true, extra = '' } = {}) {
  const small = safeImage(c.image), large = largeImage(c);
  const src = big ? (large || small) : (small || large);
  if (!src) return '';
  const hd = !big && large && small && large !== small ? ` srcset="${esc(small)} 1x, ${esc(large)} 2x"` : '';
  const fb = small && (src !== small || hd) ? ` data-fallback="${esc(small)}" data-hd="${esc(src !== small ? src : large)}"` : '';
  return `<img src="${esc(src)}"${hd}${fb} alt="" loading="lazy" decoding="async"${extra}>`;
}
function thumb(c, big = true) {
  return cardImg(c, { big }) || '<span class="sets-noimg"></span>';
}
function priceHtml(c) {
  if (c.mainPrice === null) return '<span class="sets-noprice">sans prix</span>';
  return `${c.priceFrom ? '<small>dès </small>' : ''}${eur(c.mainPrice)}`;
}
function tile(c, item) {
  const has = !!item;
  return `<li><button type="button" class="sets-card ${has ? 'is-owned' : 'is-missing'}" data-key="${esc(keyOf(c))}">
    <span class="sets-thumb">${thumb(c)}${has ? `<span class="sets-badge">${TICK}${item.qty > 1 ? `<span>×${item.qty}</span>` : ''}</span>` : ''}</span>
    <span class="sets-num">${esc(c.number || '—')}</span>
    <span class="sets-name"${c.locLang ? ` lang="${c.locLang}"` : c.ja ? ' lang="ja"' : ''}>${esc(c.name)}</span>
    <span class="sets-price">${priceHtml(c)}</span>
    <span class="visually-hidden">${has ? `possédée${item.qty > 1 ? `, ${item.qty} exemplaires` : ''}` : 'manquante'}</span>
  </button></li>`;
}
function line(c, item) {
  const has = !!item;
  return `<li><button type="button" class="card-row sets-line ${has ? 'is-owned' : 'is-missing'}" data-key="${esc(keyOf(c))}">
    <span class="sets-thumb">${thumb(c, false)}</span>
    <span class="meta"><span class="name"${c.locLang ? ` lang="${c.locLang}"` : c.ja ? ' lang="ja"' : ''}>${esc(c.name)}</span><span class="set">${esc(c.number || '—')}${c.rarity ? ' · ' + esc(c.rarity) : ''}</span></span>
    <span class="price">${priceHtml(c)}<small class="${has ? 'sets-have' : ''}">${has ? `${TICK}Possédée${item.qty > 1 ? ` ×${item.qty}` : ''}` : 'Manquante'}</small></span>
  </button></li>`;
}

/* ----- Vue « Classeur » : pages de 9 (3×3) ou 12 (4×3) pochettes, dans l'ordre des numéros ----- */
// Seules la page affichée et ses deux voisines sont dans le DOM (images lazy) ; on change de page avec les
// boutons, la liste des pages, un glisser horizontal ou les touches ←/→ (Début/Fin, Page préc./suiv.).

const bnd = { cards: [], owned: new Map(), sig: '', drag: null, anim: null, pending: false, swallow: false };
const perPage = () => ui.binderCols * 3;
const reduceMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function slot(c, item) {
  const num = c.number || '—';
  // « OP01-013 (parallèle) » : numéro court en filigrane, la précision passe sous le nom
  const cut = num.indexOf(' ');
  let short = cut > 0 ? num.slice(0, cut) : num;
  // « OP01-077 », « ST10-005 » : seul le numéro dans la série tient en filigrane (le code est le même sur toute la page)
  const m = /^[A-Z]{1,4}\d{1,3}-(\d+[A-Z]?)$/.exec(short);
  if (m) short = m[1];
  const extra = cut > 0 ? num.slice(cut + 1).replace(/^\((.*)\)$/, '$1') : '';
  const txt = `<span class="sets-slot-num">${esc(short)}</span><span class="sets-slot-name">${esc(c.name)}${extra ? ` <em>${esc(extra)}</em>` : ''}</span>`;
  if (item) {
    const img = cardImg(c, { extra: ' draggable="false"' });
    return `<li><button type="button" class="sets-slot is-owned" data-key="${esc(keyOf(c))}" aria-label="N° ${esc(num)}, ${esc(c.name)}, possédée${item.qty > 1 ? `, ${item.qty} exemplaires` : ''}">
      ${img || `<span class="sets-slot-txt">${txt}</span>`}
      ${item.qty > 1 ? `<span class="sets-slot-qty" aria-hidden="true">×${item.qty}</span>` : ''}</button></li>`;
  }
  return `<li><button type="button" class="sets-slot is-missing" data-key="${esc(keyOf(c))}" aria-label="N° ${esc(num)}, ${esc(c.name)}, manquante">
    <span class="sets-slot-txt" aria-hidden="true">${txt}</span></button></li>`;
}

function pageHtml(p, current) {
  const n = perPage();
  const list = bnd.cards.slice(p * n, p * n + n);
  const fill = Array.from({ length: n - list.length }, () => '<li class="sets-slot is-empty" aria-hidden="true"></li>').join('');
  const off = p !== current;
  return `<ol class="sets-bnd-page cols-${ui.binderCols}" data-bpage="${p}"${off ? ' aria-hidden="true" inert' : ` aria-label="Page ${p + 1}"`}>${list.map((c) => slot(c, bnd.owned.get(keyOf(c)))).join('')}${fill}</ol>`;
}

function pageCount() { return Math.max(1, Math.ceil(bnd.cards.length / perPage())); }

function updateBinder(box, cards, owned, loading) {
  bnd.cards = cards.slice().sort(byNumber);
  bnd.owned = owned;
  bnd.loading = loading;
  if (!cards.length) {
    bnd.sig = '';
    box.innerHTML = loading ? '' : '<p class="empty">Aucune carte connue pour cette extension.</p>';
    return;
  }
  if (!box.querySelector('.sets-binder')) {
    bnd.sig = '';
    box.innerHTML = `<section class="sets-binder" data-game="${esc(ui.game)}" aria-roledescription="classeur" aria-label="Classeur de la série">
      <div class="sets-bnd-bar">
        <button type="button" class="btn sets-bnd-nav" data-bgo="-1" aria-label="Page précédente">${PREV_ICO}</button>
        <label class="sets-bnd-pick"><span class="visually-hidden">Aller à la page</span><select class="select" data-bjump></select></label>
        <button type="button" class="btn sets-bnd-nav" data-bgo="1" aria-label="Page suivante">${NEXT_ICO}</button>
      </div>
      <div class="sets-bnd-view" data-bview><div class="sets-bnd-track" data-btrack></div></div>
      <div class="sets-bnd-foot">
        <p class="sets-bnd-count" data-bcount aria-live="polite"></p>
        <div class="seg sets-bnd-size" role="group" aria-label="Pochettes par page">
          <button type="button" data-bcols="3" aria-pressed="${ui.binderCols === 3}">3×3</button>
          <button type="button" data-bcols="4" aria-pressed="${ui.binderCols === 4}">4×3</button>
        </div>
      </div>
    </section>`;
  }
  drawBinder();
}

/** Redessine les pages (courante ± 1), la liste des pages et le compteur si quelque chose a changé. */
function drawBinder(force = false) {
  const b = ui.root.querySelector('.sets-binder');
  if (!b) return;
  if (bnd.drag || bnd.anim) { bnd.pending = true; return; }
  const total = pageCount();
  ui.page = Math.max(0, Math.min(ui.page, total - 1));
  const p = ui.page, n = perPage();
  const from = Math.max(0, p - 1), to = Math.min(total - 1, p + 1);
  const ownSig = (i) => bnd.cards.slice(i * n, i * n + n).map((c) => `${c.id}${bnd.owned.has(keyOf(c)) ? '+' + bnd.owned.get(keyOf(c)).qty : ''}`).join(',');
  const sig = `${ui.binderCols}|${p}|${total}|${ownSig(from)}|${ownSig(p)}|${ownSig(to)}`;
  if (sig === bnd.sig && !force) return;
  bnd.sig = sig;

  const track = b.querySelector('[data-btrack]');
  let html = '';
  for (let i = from; i <= to; i++) html += pageHtml(i, p);
  track.innerHTML = html;
  track.style.transition = 'none';
  track.style.transform = `translateX(${-(p - from) * 100}%)`;
  track.dataset.base = String(p - from);

  // liste des pages : « Page 3 / 23 », avec les possédées de chaque page
  const sel = b.querySelector('[data-bjump]');
  const opts = [];
  for (let i = 0; i < total; i++) {
    const list = bnd.cards.slice(i * n, i * n + n);
    const have = list.filter((c) => bnd.owned.has(keyOf(c))).length;
    // libellé court (tient à 320 px) ; le nom accessible commence par ce texte visible (commande vocale), puis les possédées
    opts.push(`<option value="${i}"${i === p ? ' selected' : ''} aria-label="Page ${i + 1} / ${total}, ${have} possédée${have > 1 ? 's' : ''} sur ${list.length}">Page ${i + 1} / ${total}${bnd.loading && i === total - 1 ? "…" : ""}</option>`);
  }
  sel.innerHTML = opts.join('');
  sel.value = String(p);

  const cur = bnd.cards.slice(p * n, p * n + n);
  const have = cur.filter((c) => bnd.owned.has(keyOf(c))).length;
  const short = (c) => String(c?.number || '').split(' ')[0];
  const first = short(cur[0]), last = short(cur[cur.length - 1]);
  b.querySelector('[data-bcount]').innerHTML = `<strong>Page ${p + 1} / ${total}</strong> · ${have}/${cur.length} possédée${have > 1 ? 's' : ''}${first ? ` <span>(n° ${esc(first)}${last && last !== first ? ` à ${esc(last)}` : ''})</span>` : ''}`;
  const prev = b.querySelector('[data-bgo="-1"]'), next = b.querySelector('[data-bgo="1"]');
  // bouton désactivé alors qu'il a le focus (première / dernière page) : le focus passe à la liste des pages
  const lost = (p === 0 && document.activeElement === prev) || (p >= total - 1 && document.activeElement === next);
  prev.disabled = p === 0; next.disabled = p >= total - 1;
  if (lost) sel.focus();
}

/** Va à la page `to` (animée si c'est la voisine). */
function goPage(to, { focus } = {}) {
  const total = pageCount();
  to = Math.max(0, Math.min(total - 1, to));
  const b = ui.root.querySelector('.sets-binder');
  if (!b || to === ui.page || bnd.anim) return;
  const track = b.querySelector('[data-btrack]');
  const dir = to > ui.page ? 1 : -1;
  const finish = () => {
    bnd.anim = null; ui.page = to; drawBinder(true); bnd.pending = false;
    if (focus) b.querySelector(focus)?.focus();
  };
  if (Math.abs(to - ui.page) === 1 && !reduceMotion()) {
    const base = Number(track.dataset.base || 0);
    track.style.transition = 'transform .24s cubic-bezier(.2, .7, .3, 1)';
    track.style.transform = `translateX(${-(base + dir) * 100}%)`;
    bnd.anim = setTimeout(finish, 250);
  } else finish();
}

function bindBinder(root) {
  root.addEventListener('pointerdown', (e) => {
    const view = e.target.closest('[data-bview]');
    if (!view || !e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0) || bnd.anim) return;
    bnd.drag = { x: e.clientX, y: e.clientY, id: e.pointerId, on: false, w: view.clientWidth, view, t: performance.now() };
  });
  root.addEventListener('pointermove', (e) => {
    const d = bnd.drag;
    if (!d || e.pointerId !== d.id) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.on) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { bnd.drag = null; flush(); return; }
      if (Math.abs(dx) < 8) return;
      d.on = true;
      try { d.view.setPointerCapture(e.pointerId); } catch { /* déjà relâché */ }
    }
    const track = d.view.querySelector('[data-btrack]');
    const base = Number(track.dataset.base || 0);
    // résistance au bord (première / dernière page)
    const edge = (dx > 0 && ui.page === 0) || (dx < 0 && ui.page >= pageCount() - 1);
    const off = edge ? dx / 3 : dx;
    track.style.transition = 'none';
    track.style.transform = `translateX(calc(${-base * 100}% + ${off}px))`;
  });
  const end = (e) => {
    const d = bnd.drag;
    if (!d || e.pointerId !== d.id) return;
    bnd.drag = null;
    if (!d.on) { flush(); return; }
    bnd.swallow = true; setTimeout(() => { bnd.swallow = false; }, 50);
    const dx = e.clientX - d.x;
    const fast = Math.abs(dx) > 30 && performance.now() - d.t < 250;
    const dir = dx < 0 ? 1 : -1;
    const target = ui.page + dir;
    if (e.type !== 'pointercancel' && (Math.abs(dx) > d.w * 0.2 || fast) && target >= 0 && target < pageCount()) goPage(target);
    else {
      const track = d.view.querySelector('[data-btrack]');
      track.style.transition = reduceMotion() ? 'none' : 'transform .2s ease-out';
      track.style.transform = `translateX(${-Number(track.dataset.base || 0) * 100}%)`;
      flush();
    }
  };
  root.addEventListener('pointerup', end);
  root.addEventListener('pointercancel', end);
  // un glisser ne doit pas ouvrir la fiche de la carte sous le doigt
  root.addEventListener('click', (e) => { if (bnd.swallow && e.target.closest('[data-bview]')) { e.stopPropagation(); e.preventDefault(); } }, true);
  // clavier : écouté sur le document (le focus peut être sur la page elle-même), seulement si le volet est affiché
  document.addEventListener('keydown', (e) => {
    if (!isActive() || ui.screen !== 'set' || ui.view !== 'binder' || e.altKey || e.ctrlKey || e.metaKey || e.defaultPrevented) return;
    const t = e.target instanceof Element ? e.target : document.body;
    if (t.closest('input, select, textarea, [contenteditable], dialog, [role="dialog"]') || document.querySelector('dialog[open]')) return;
    if (t !== document.body && !root.contains(t)) return;
    const moves = { ArrowLeft: ui.page - 1, ArrowRight: ui.page + 1, PageUp: ui.page - 1, PageDown: ui.page + 1, Home: 0, End: pageCount() - 1 };
    if (!(e.key in moves)) return;
    if (!ui.root.querySelector('.sets-binder')) return;
    e.preventDefault();
    // focus sur une pochette : il reste sur la page (première pochette de la nouvelle page)
    const inPage = !!e.target.closest('.sets-bnd-page');
    goPage(moves[e.key], { focus: inPage ? '.sets-bnd-page:not([inert]) .sets-slot:not(.is-empty)' : null });
  });
  root.addEventListener('change', (e) => {
    if (e.target.matches('[data-bjump]')) { const v = Number(e.target.value); if (Number.isInteger(v)) { ui.page = v; drawBinder(true); } }
  });
}
function flush() { if (bnd.pending) { bnd.pending = false; drawBinder(); } }

/* ----- Actions ----- */

function openSet(id) {
  const s = (ui.sets || []).find((x) => x.id === id);
  if (!s) return;
  ui.listScroll = window.scrollY;
  ui.lastSet = id;
  ui.set = s; ui.screen = 'set'; ui.filter = 'all'; ui.limit = PAGE; ui.page = 0; ui.buyOpen = false;
  render();
  window.scrollTo(0, 0);
  ui.root.querySelector('[data-title]')?.focus({ preventScroll: true });
}

function backToList() {
  ui.screen = 'list'; ui.set = null;
  render();
  // la liste est remplie de façon asynchrone (depuis le cache) : on rend ensuite la position et le focus
  loadSets(ui.game, ui.lang).then(() => setTimeout(() => {
    window.scrollTo(0, ui.listScroll);
    const b = ui.root.querySelector(`[data-set="${CSS.escape(ui.lastSet || '')}"]`);
    (b || ui.root.querySelector('#sets-q'))?.focus({ preventScroll: true });
  }, 30)).catch(() => {});
}

async function openCard(key, btn) {
  const entry = ui.set && cardsCache.get(`${ui.game}|${ui.set.id}`);
  const card = entry?.cards.find((c) => keyOf(c) === key);
  if (!card || ui.busyKey) return;
  const item = app.findItem(card);
  if (card.ja) { // catalogue japonais : la cote du jour est déjà là, rien à recharger
    if (item) {
      Object.assign(item.card, { mainPrice: card.mainPrice, prices: card.prices, finishes: card.finishes, priceDate: card.priceDate, priceSource: card.priceSource });
      app.saveCollection();
      app.openDetail(item.card);
    } else app.openDetail(card);
    return;
  }
  if (item && !item.card.light) { app.openDetail(item.card); return; }
  // fiche complète (tous les prix, cours) : un seul appel, à l'ouverture
  ui.busyKey = key;
  btn.setAttribute('aria-busy', 'true'); btn.classList.add('is-busy');
  let full = null;
  try {
    full = await Promise.race([app.refreshCard(card), sleep(8000).then(() => null)]);
  } catch (e) { console.warn(e); }
  ui.busyKey = null;
  btn.removeAttribute('aria-busy'); btn.classList.remove('is-busy');
  app.openDetail(full && full.id === card.id ? full : card);
}

function bind(root) {
  root.addEventListener('click', (e) => {
    const t = e.target;
    const row = t.closest('[data-set]');
    if (row) { openSet(row.dataset.set); return; }
    if (t.closest('[data-back]')) { backToList(); return; }
    if (t.closest('[data-more-sets]')) { ui.listLimit += LIST_PAGE; fillList(); return; }
    const card = t.closest('[data-key]');
    if (card) { openCard(card.dataset.key, card); return; }
    const go = t.closest('[data-bgo]');
    if (go) { goPage(ui.page + Number(go.dataset.bgo), { focus: go.disabled ? null : `[data-bgo="${go.dataset.bgo}"]` }); return; }
    const cols = t.closest('[data-bcols]');
    if (cols) {
      const c = Number(cols.dataset.bcols) === 4 ? 4 : 3;
      if (c !== ui.binderCols) {
        // garde la première carte de la page en vue
        const first = ui.page * perPage();
        ui.binderCols = c; savePrefs();
        ui.page = Math.floor(first / perPage());
        root.querySelectorAll('[data-bcols]').forEach((x) => x.setAttribute('aria-pressed', String(Number(x.dataset.bcols) === c)));
        drawBinder(true);
      }
      return;
    }
    if (t.closest('[data-buy-toggle]')) {
      ui.buyOpen = !ui.buyOpen; refreshSet();
      if (ui.buyOpen) root.querySelector('[data-buy] .cmx-title')?.scrollIntoView({ block: 'nearest', behavior: reduceMotion() ? 'auto' : 'smooth' });
      root.querySelector('[data-buy-toggle]')?.focus();
      return;
    }
    const f = t.closest('[data-filter]');
    if (f) { ui.filter = f.dataset.filter; ui.limit = PAGE; refreshSet(); return; }
    const v = t.closest('[data-view-mode]');
    if (v) {
      ui.view = v.dataset.viewMode; savePrefs();
      root.querySelectorAll('[data-view-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.viewMode === ui.view)));
      refreshSet(); return;
    }
    if (t.closest('[data-more]')) {
      const before = ui.limit; ui.limit += PAGE; refreshSet();
      root.querySelectorAll('.sets-grid > li, .sets-lines > li')[before]?.querySelector('button')?.focus();
      return;
    }
    const retry = t.closest('[data-retry]');
    if (retry) {
      if (retry.dataset.retry === 'sets') { delete setsCache[variant(ui.game, ui.lang)]; render(); }
      else if (ui.set) { cardsCache.delete(`${ui.game}|${ui.set.id}`); render(); }
    }
  });
  root.addEventListener('change', (e) => {
    if (e.target.matches('[data-sort]')) { ui.sort = e.target.value; ui.limit = PAGE; savePrefs(); refreshSet(); }
    if (e.target.matches('[data-lang]')) {
      ui.lang = ['fr', 'en', 'ja'].includes(e.target.value) ? e.target.value : '';
      if (ui.lang) ui.langs[ui.game] = ui.lang; else delete ui.langs[ui.game];
      savePrefs();
      setJapanesePriority(langFor('pokemon') === 'ja'); // le scanner favorise les cartes japonaises
      ui.sets = null; ui.owned = null; ui.listLimit = LIST_PAGE;
      render();
      ui.root.querySelector('#sets-lang')?.focus();
    }
  });
  root.addEventListener('input', (e) => {
    if (e.target.id === 'sets-q') { ui.query = e.target.value.slice(0, 60); ui.listLimit = LIST_PAGE; if (ui.sets) fillList(); }
  });
  root.addEventListener('submit', (e) => { e.preventDefault(); e.target.querySelector('input')?.blur(); });
  bindBinder(root);
  // image absente (carte trop récente pour les miniatures de l'appli…) : simple emplacement vide
  root.addEventListener('error', (e) => {
    const img = e.target;
    if (img.tagName !== 'IMG') return;
    // grande image en échec : js/app.js vient de passer à la petite (data-fallback) ; on n'abandonne qu'ensuite
    if (img.dataset.hd) { const hd = img.dataset.hd; delete img.dataset.hd; if (img.getAttribute('src') !== hd || img.dataset.fallback) return; }
    const span = document.createElement('span');
    span.className = img.closest('.sets-sym') ? 'sets-sym-fallback' : 'sets-noimg';
    img.replaceWith(span);
  }, true);
}

function refreshSet() {
  if (ui.screen === 'set' && ui.set) updateSet(cardsCache.get(`${ui.game}|${ui.set.id}`));
}

function resetForGame() {
  ui.lang = langFor(ui.game);
  setJapanesePriority(langFor('pokemon') === 'ja');
  ui.screen = 'list'; ui.set = null; ui.sets = null; ui.owned = null; ui.query = ''; ui.listLimit = LIST_PAGE; ui.listScroll = 0;
}

function mountPane(el) {
  ui.root = el;
  el.classList.add('sets-view');
  bind(el);
}
function showPane() {
  const g = isGame(app?.state?.game) ? app.state.game : 'pokemon';
  if (!ui.mounted || ui.game !== g) { ui.mounted = true; ui.game = g; resetForGame(); render(); return; }
  if (ui.dirty) render();
}

/** Le volet est affiché par l'onglet Explorer (js/features/explore.js) : ici, seulement les évènements. */
export function init(a) {
  app = a;
  setJapanesePriority(langFor('pokemon') === 'ja');
  // cartes japonaises (catalogue TCGdex) : cote relue dans le relevé du jour (data/pokemon-ja-prices.json)
  hooks.priceProviders.push({
    test: (c) => c?.game === 'pokemon' && typeof c.id === 'string' && c.id.startsWith('ja-'),
    fetch: async (c) => { return jaPriced({ ...c, ja: true, printLang: 'ja', light: false }, await loadJaPrices()); },
  });
  on('game:change', ({ game } = {}) => {
    if (!ui.mounted || !isGame(game) || game === ui.game) return;
    ui.game = game; resetForGame();
    if (isActive()) render(); else ui.dirty = true;
  });
  on('collection:change', () => {
    if (!ui.mounted) return;
    if (!isActive()) { ui.dirty = true; return; }
    if (ui.screen === 'set') refreshSet();
    else if (ui.sets) ownedBySet(ui.game, ui.sets).then((o) => { ui.owned = o; if (ui.screen === 'list') fillList(); });
  });
}
