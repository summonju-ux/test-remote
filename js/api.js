// Accès aux prix Cardmarket.
// Cardmarket n'ouvre plus son API aux nouveaux développeurs : on passe par des API publiques gratuites
// qui republient les prix Cardmarket (en euros), ou par le « price guide » quotidien publié par Cardmarket :
//  - Magic : Scryfall (prices.eur / eur_foil viennent de Cardmarket, mis à jour chaque jour)
//  - Pokémon : price guide Cardmarket servi avec l'appli (data/pokemon-prices.json, relié carte par carte
//    par data/pokemon-cm.json) ; pokemontcg.io pour la recherche et les images. Ses propres cotes
//    (cardmarket.prices) ne servent qu'en dernier recours, datées et signalées comme anciennes.
//  - Yu-Gi-Oh! : YGOPRODeck (card_prices.cardmarket_price : le plus bas toutes éditions confondues)
//  - One Piece et Lorcana : price guide Cardmarket servi avec l'appli
// Toute fiche porte la date de ses prix : priceDate (AAAA-MM-JJ) ou priceLive (cote du jour d'une API),
// et priceStale quand la cote est ancienne (jamais présentée comme actuelle).

import { load, store } from './core.js';
import { LORCANA_FR, nearNames } from './names-fr.js';

const SCRYFALL = 'https://api.scryfall.com';
const POKEMON = 'https://api.pokemontcg.io/v2';
const YGO = 'https://db.ygoprodeck.com/api/v7/cardinfo.php';

/* ---------------- Liens et images sûrs ---------------- */
// Les URL viennent d'API tierces (et de la collection enregistrée) : on n'accepte que du https
// vers Cardmarket pour les liens, et des hôtes connus (ou les miniatures du site) pour les images.

const CM_PATH = { pokemon: 'Pokemon', magic: 'Magic', yugioh: 'YuGiOh', onepiece: 'OnePiece', lorcana: 'Lorcana', riftbound: 'Riftbound' };
const IMG_HOSTS = ['assets.tcgdex.net', 'optcgapi.com', 'images.pokemontcg.io', 'images.scrydex.com', 'cards.scryfall.io'];

export const cmSearchUrl = (game, q) =>
  `https://www.cardmarket.com/fr/${CM_PATH[game] || 'Pokemon'}/Products/Search?searchString=${encodeURIComponent(q || '')}`;

/** Page Cardmarket du produit exact (format des liens de Scryfall) ; à défaut, recherche par nom. */
const cmProductUrl = (game, idProduct, q) => (Number.isInteger(idProduct) && idProduct > 0
  ? `https://www.cardmarket.com/fr/${CM_PATH[game]}/Products?idProduct=${idProduct}` : cmSearchUrl(game, q));

export function safeUrl(url, card) {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:' && (u.hostname === 'cardmarket.com' || u.hostname.endsWith('.cardmarket.com'))) return u.href;
  } catch { /* URL invalide */ }
  return cmSearchUrl(card?.game, card?.name);
}

/** Grande image d'une carte de la base locale : hébergée avec l'appli (Lorcana) ou par la source (OPTCG API). */
function remoteLarge(game, id) {
  if (!id) return null;
  if (game === 'lorcana') return /^crd_[0-9a-f]+$/.test(id) ? `data/lorcana-hd/${id}.avif` : null; // tools/build-hd-images.mjs
  if (game === 'riftbound') return /^[a-z0-9-]{3,40}$/.test(id) ? `data/riftbound-hd/${id}.avif` : null; // tools/build-index.mjs
  if (game === 'onepiece') return `https://optcgapi.com/media/static/Card_Images/${encodeURIComponent(id)}.jpg`;
  return null;
}
/** Meilleure image connue d'une carte, y compris pour les cartes enregistrées avant l'ajout des grandes images. */
export function largeImage(card) {
  const m = typeof card?.image === 'string' && card.image.match(/^data\/(lorcana|onepiece|riftbound)\/([\w\-.]+)\.webp$/);
  // Lorcana : toujours l'image hébergée avec l'appli (les fiches enregistrées avant pointent vers Lorcast)
  const up = m && (m[1] === 'lorcana' || m[1] === 'riftbound' || !card.imageLarge || card.imageLarge === card.image) ? remoteLarge(m[1], m[2]) : null;
  if (up) return safeImage(up);
  // Yu-Gi-Oh! : image nette hébergée avec l'appli (tools/build-yugioh-hd.mjs), la miniature 100 px en secours
  const y = typeof card?.image === 'string' && card.image.match(/^data\/yugioh\/(\d+)\.webp$/);
  if (y) return `data/yugioh-hd/${y[1]}.avif`;
  // Magic : jamais la petite image Scryfall (146 px) en grand (carte tout juste scannée, anciennes fiches)
  const big = card?.imageLarge || card?.image;
  if (typeof big === 'string' && big.startsWith('https://cards.scryfall.io/small/')) return safeImage(big.replace('/small/', '/normal/'));
  return safeImage(card?.imageLarge);
}
export function safeImage(src) {
  if (typeof src !== 'string' || !src) return null;
  if (/^(data|demo)\/[\w\-/.]+\.(webp|jpg|avif)$/.test(src) && !src.includes('..')) return src;
  try {
    const u = new URL(src);
    if (u.protocol === 'https:' && IMG_HOSTS.includes(u.hostname)) return u.href;
  } catch { /* URL invalide */ }
  return null;
}

/** Versions d'une carte avec leur prix tendance (normale, reverse, foil…) ; seulement celles qui ont un prix. */
const finishes = (list) => list.filter(([, , v]) => Number.isFinite(v) && v > 0).map(([id, label, price]) => ({ id, label, price }));

const num = (v) => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? null : Number(v));

/* Prix TCGplayer (marché américain, en dollars), affichés en option dans la fiche (js/features/market.js).
   Champs facultatifs d'une carte normalisée : usd, usdFoil (nombres > 0), usdDate ('AAAA-MM-JJ', si la source
   date ses prix ; pokemontcg.io les republie parfois avec des mois de retard). Absents s'il n'y a pas de prix. */
function usdFields(usd, usdFoil, usdDate) {
  const o = {};
  const a = num(usd), b = num(usdFoil);
  if (a > 0) o.usd = a;
  if (b > 0) o.usdFoil = b;
  if ((o.usd || o.usdFoil) && usdDate) o.usdDate = usdDate;
  return o;
}

// Messages d'erreur en langage courant (jamais de code HTTP ni de nom d'API à l'écran)
export const MSG_DOWN = 'Service des prix indisponible, réessayez dans un instant.';
export const MSG_OFFLINE = 'Pas de connexion : vérifiez le Wi-Fi ou les données mobiles, puis réessayez.';
export const MSG_BUSY = 'Trop de recherches d\'un coup : réessayez dans quelques secondes.';

/** Erreur « service » (5xx, réseau) : les recherches peuvent se replier sur la base locale. */
class ServiceError extends Error {
  constructor(message, status) { super(message); this.name = 'ServiceError'; this.status = status; }
}

async function getJSON(url, retries = 3, body) {
  let res;
  const init = body === undefined ? { headers: { Accept: 'application/json' } }
    : { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  try {
    res = await fetch(url, init);
  } catch (e) {
    // Erreur réseau (ou 5xx sans en-têtes CORS, que le navigateur masque) : on retente
    if (retries > 0) { await new Promise((r) => setTimeout(r, 900)); return getJSON(url, retries - 1, body); }
    throw new ServiceError(navigator.onLine === false ? MSG_OFFLINE : MSG_DOWN, 0);
  }
  if (res.status >= 500 && retries > 0) {
    await new Promise((r) => setTimeout(r, 900));
    return getJSON(url, retries - 1, body);
  }
  if (res.status === 404) return null;
  if (res.status === 429) throw new ServiceError(MSG_BUSY, 429);
  if (!res.ok) throw new ServiceError(MSG_DOWN, res.status);
  return res.json();
}

/* ---------------- Classement des résultats ---------------- */

/** Texte « plié » : sans accents ni casse ni ponctuation (« Tony Tony.Chopper » -> « tony tony chopper »). */
export const fold = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Proximité d'un nom avec le texte tapé (plus petit = meilleur) :
 * 0 identique · 1 commence par · 2 tous les mots en début de mot · 3 contient tout · 4 le reste.
 */
export function nameRank(name, query) {
  const n = fold(name), q = fold(query);
  if (!q) return 4;
  if (n === q) return 0;
  if (n.startsWith(q)) return 1;
  const words = q.split(' ');
  if (words.every((w) => (' ' + n).includes(' ' + w))) return 2;
  if (words.every((w) => n.includes(w))) return 3;
  return 4;
}

/** Tri stable par proximité du nom (l'ordre d'origine départage). */
function byName(list, query, nameOf = (x) => x.name, extra = () => 0) {
  return list.map((x, i) => [nameRank(nameOf(x), query) + extra(x), i, x]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((t) => t[2]);
}

/* ---------------- Noms français appris des API (Magic, Yu-Gi-Oh!) ---------------- */
// Scryfall et YGOPRODeck connaissent les noms imprimés des versions françaises : on les retient sur
// l'appareil (« magic:<oracle_id> » / « yugioh:<id> » -> nom français ; '' = pas de version française connue)
// pour les remettre sur les fiches sans redemander, y compris quand une cote est rafraîchie.

const FR_CACHE_KEY = 'cardscan.names-fr.v1';
const FR_CACHE_MAX = 4000;
let frCache = null;
function frCacheMap() {
  if (!frCache) {
    const o = load(FR_CACHE_KEY, {}, (v) => v && typeof v === 'object' && !Array.isArray(v));
    frCache = new Map(Object.entries(o).filter(([, v]) => typeof v === 'string').map(([k, v]) => [k, v.slice(0, 200)]));
  }
  return frCache;
}
let frSaveTimer = 0;
function rememberFr(key, name) {
  const m = frCacheMap();
  m.delete(key); // le plus récent en dernier : les plus anciens partent d'abord
  m.set(key, String(name || '').slice(0, 200));
  while (m.size > FR_CACHE_MAX) m.delete(m.keys().next().value);
  clearTimeout(frSaveTimer);
  frSaveTimer = setTimeout(() => store(FR_CACHE_KEY, Object.fromEntries(m)), 500);
}
/** Nom français retenu : undefined = jamais cherché, '' = aucun. */
const cachedFr = (key) => frCacheMap().get(key);
/** Ajoute `nameFr` à une fiche s'il diffère du nom anglais. */
const setFr = (card, fr) => { if (fr && fold(fr) !== fold(card.name)) card.nameFr = fr; return card; };

/* ---------------- Magic (Scryfall) ---------------- */

/** Nom imprimé d'une impression française (cartes à deux faces : « Recto // Verso »). */
function frPrinted(c) {
  if (c?.lang !== 'fr') return '';
  const fr = String(c.printed_name || (c.card_faces || []).map((f) => f?.printed_name).filter(Boolean).join(' // ') || '');
  return fold(fr) === fold(c.name) ? '' : fr; // certaines impressions françaises gardent le nom anglais
}
/** Retient les noms français des impressions françaises d'une liste Scryfall. */
function learnMagicFr(list) {
  for (const c of list || []) {
    const fr = frPrinted(c);
    if (fr && c.oracle_id && cachedFr(`magic:${c.oracle_id}`) !== fr) rememberFr(`magic:${c.oracle_id}`, fr);
  }
}
/**
 * Cherche (une seule requête, au mieux) le nom français des cartes jamais cherchées.
 * La syntaxe de Scryfall plafonne une requête vers 1 000 caractères : 18 cartes au plus.
 */
async function lookupMagicFr(list) {
  const ids = [...new Set((list || []).map((c) => c.oracle_id).filter((id) => typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id)
    && cachedFr(`magic:${id}`) === undefined))].slice(0, 18);
  if (!ids.length) return;
  try {
    const q = encodeURIComponent(`lang:fr (${ids.map((id) => `oracleid:${id}`).join(' or ')})`);
    // toutes les impressions françaises (404 = aucune) : la première au nom traduit l'emporte
    const d = await getJSON(`${SCRYFALL}/cards/search?q=${q}&unique=prints&order=released&dir=desc`, 0);
    const found = new Map();
    for (const c of d?.data || []) { const fr = frPrinted(c); if (fr && !found.has(c.oracle_id)) found.set(c.oracle_id, fr); }
    for (const id of ids) rememberFr(`magic:${id}`, found.get(id) || '');
  } catch { /* nom français facultatif */ }
}

export function normalizeMagic(c) {
  const face = c.image_uris ? c : (c.card_faces && c.card_faces[0]) || {};
  const img = face.image_uris || {};
  const eur = num(c.prices?.eur);
  const foil = num(c.prices?.eur_foil);
  const prices = [];
  if (eur !== null) prices.push({ label: 'Cote (prix tendance)', value: eur, main: true });
  if (foil !== null) prices.push({ label: 'Cote foil (prix tendance)', value: foil, main: eur === null });
  const cmUrl = safeUrl(c.purchase_uris?.cardmarket, { game: 'magic', name: c.name });
  const card = {
    id: c.id,
    game: 'magic',
    // nom anglais (celui de Cardmarket) ; le français passe dans `nameFr`, les autres langues entre parenthèses
    name: c.printed_name && c.lang !== 'en' && c.lang !== 'fr' ? `${c.name} (${c.printed_name})` : c.name,
    set: c.set_name,
    setCode: (c.set || '').toUpperCase(),
    number: c.collector_number,
    rarity: c.rarity,
    released: c.released_at,
    image: img.small || img.normal || null,
    imageLarge: img.normal || img.large || img.small || null,
    cardmarketUrl: cmUrl,
    prices,
    mainPrice: eur ?? foil,
    idProduct: c.cardmarket_id || undefined,
    typeLine: c.type_line || face.type_line || '',
    finishes: finishes([['normal', 'Normale', eur], ['foil', 'Foil', foil]]),
    trend: [], // Scryfall ne fournit qu'un prix instantané
    priceLive: true, // Scryfall republie les prix Cardmarket chaque jour (pas de date par carte)
    priceSource: 'Scryfall',
    ...usdFields(c.prices?.usd, c.prices?.usd_foil ?? c.prices?.usd_etched),
  };
  return setFr(card, frPrinted(c) || (c.oracle_id ? cachedFr(`magic:${c.oracle_id}`) : ''));
}

// Impressions « courantes » d'abord : extension ou édition de base, cadre normal, sans promo.
// (Scryfall classe par date : la 1re ligne était souvent un Secret Lair ou une promo hors de prix.)
const SET_TIER = {
  core: 0, expansion: 0,
  masters: 1, draft_innovation: 1, commander: 1, starter: 1, duel_deck: 1, planechase: 1, archenemy: 1,
  from_the_vault: 2, spellbook: 2, premium_deck: 2, arsenal: 2, eternal: 2,
};
const SPECIAL_FRAME = /showcase|extendedart|inverted|etched|fullart|textless|borderless/;
const SPECIAL_PROMO = /boosterfun|surgefoil|galaxyfoil|textured|serialized|confettifoil|halofoil|rainbowfoil|poster|convention|stamped|prerelease|datestamped|promopack/;

function magicPrintRank(c) {
  let r = SET_TIER[c.set_type] ?? 3;
  if (c.promo || c.variation || c.full_art || c.border_color === 'borderless') r += 1;
  if ((c.frame_effects || []).some((f) => SPECIAL_FRAME.test(f))) r += 1;
  if ((c.promo_types || []).some((f) => SPECIAL_PROMO.test(f))) r += 1;
  if (c.lang && c.lang !== 'en') r += 1;                   // impression étrangère
  if (c.digital) r += 4;                                     // Arena / MTGO : pas de carte papier
  if (!c.prices?.eur && !c.prices?.eur_foil) r += 0.5;        // pas de cote Cardmarket
  return r;
}
/** Tri stable : impressions courantes puis le reste, chacun du plus récent au plus ancien. */
const rankMagicPrints = (list, preferSet) => list.map((c, i) => [
  (preferSet && c.set === preferSet ? -10 : 0) + magicPrintRank(c), i, c,
]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((t) => t[2]);

let magicSets = null; // Promise<[{ code, name, set_type, parent_set_code }]>
function loadMagicSets() {
  if (!magicSets) {
    magicSets = getJSON(`${SCRYFALL}/sets`, 1).then((d) => (d?.data || []).map((x) => ({
      code: String(x.code || '').toLowerCase(), name: String(x.name || ''), type: x.set_type, parent: x.parent_set_code, cards: x.card_count,
    }))).catch(() => { magicSets = null; return []; });
  }
  return magicSets;
}
/** Extension Magic désignée par son code (« MH2 ») ou son nom exact (« Modern Horizons 2 »). */
async function magicSetFor(text) {
  const t = fold(text);
  if (!t || t.length > 40) return null;
  const sets = await loadMagicSets();
  const code = t.replace(/ /g, '');
  return sets.find((x) => x.code === code && x.cards > 0)
    || sets.find((x) => fold(x.name) === t && x.cards > 0) || null;
}

async function magicSetCards(set) {
  const q = encodeURIComponent(`e:${set.code}`);
  const d = await getJSON(`${SCRYFALL}/cards/search?q=${q}&unique=prints&order=set&dir=asc`);
  const list = d?.data || [];
  list.setInfo = { code: set.code.toUpperCase(), name: set.name };
  return list;
}

async function searchMagic(text) {
  // « Lightning Bolt M11 » / « Lightning Bolt (2X2) » : le code d'extension en fin de texte privilégie cette version
  let preferSet = '';
  const tail = text.match(/^(.{2,}?)\s+\(?([A-Za-z0-9]{3,5})\)?$/);
  if (tail && (/\d/.test(tail[2]) || tail[2] === tail[2].toUpperCase())) {
    const set = await magicSetFor(tail[2]);
    if (set) { preferSet = set.code; text = tail[1]; }
  }
  let printsUrl = null;
  // Code ou nom exact d'extension (« MH2 », « Modern Horizons 2 ») : les cartes de l'extension, dans l'ordre
  if (!preferSet) {
    const set = await magicSetFor(text);
    if (set) return (await magicSetCards(set)).slice(0, 300).map(normalizeMagic);
  }
  // La recherche approchée de Scryfall connaît aussi les noms imprimés (« Foudre » -> Lightning Bolt, version française)
  const named = await getJSON(`${SCRYFALL}/cards/named?fuzzy=${encodeURIComponent(text)}`);
  learnMagicFr([named]);
  // « Ragavan » trouve le jeton du même nom : on préfère alors la vraie carte (« Ragavan, Nimble Pilferer »)
  const extra = named?.object === 'card' && (/token|emblem|art_series/.test(named.layout || '') || named.set_type === 'token');
  let oneCard = null; // carte retenue, pour chercher son nom français en même temps que ses versions
  if (named?.object === 'card' && !extra && String(named.prints_search_uri).startsWith(`${SCRYFALL}/`)) {
    printsUrl = named.prints_search_uri; // versions anglaises (celles qui ont une cote Cardmarket)
    oneCard = named;
  } else {
    // Nom partiel, en français (ou autre langue) : recherche multilingue puis retour au nom anglais
    const q = encodeURIComponent(text);
    // classées par proximité du nom (« commence par » et « mot qui commence par » à égalité),
    // puis par popularité (EDHREC) : « bolt » -> Lightning Bolt avant Bolt Bend
    const multi = await getJSON(`${SCRYFALL}/cards/search?q=${q}&include_multilingual=true&unique=cards&order=edhrec`);
    learnMagicFr(multi?.data);
    // l'élision compte comme une coupure de mot : « anneau » commence un mot de « L'Anneau Unique »
    const near = (c) => {
      const r = Math.min(nameRank(c.name, text), ...(c.printed_name ? [nameRank(c.printed_name, text), nameRank(c.printed_name.replace(/[’']/g, ' '), text)] : []));
      return r === 2 ? 1 : r;
    };
    const cards = (multi?.data || []).map((c, i) => [near(c), i, c]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((t) => t[2]);
    if (!cards.length) {
      if (!extra) return [];
      printsUrl = named.prints_search_uri; // seul le jeton porte ce nom
    } else if (cards.length > 1 && near(cards[0]) === near(cards[1])) {
      // plusieurs cartes possibles : une ligne par carte, en version anglaise (les impressions françaises n'ont
      // presque jamais de cote Cardmarket chez Scryfall)
      const top = await englishPrints(cards.slice(0, 60));
      await lookupMagicFr(top);
      return top.map(normalizeMagic);
    } else {
      // une seule carte nettement en tête : toutes ses versions
      printsUrl = `${SCRYFALL}/cards/search?q=${encodeURIComponent(`!"${cards[0].name}"`)}&unique=prints&order=released`;
      oneCard = cards[0];
    }
  }
  const [prints] = await Promise.all([getJSON(printsUrl), oneCard ? lookupMagicFr([oneCard]) : null]);
  return rankMagicPrints(prints?.data || [], preferSet).slice(0, 60).map(normalizeMagic);
}

/** Remplace les impressions étrangères par la version anglaise de la même carte (une requête, ordre conservé). */
async function englishPrints(list) {
  const ids = [...new Set(list.filter((c) => c.lang && c.lang !== 'en' && c.oracle_id).map((c) => c.oracle_id))].slice(0, 75);
  if (!ids.length) return list;
  try {
    const d = await getJSON(`${SCRYFALL}/cards/collection`, 1, { identifiers: ids.map((oracle_id) => ({ oracle_id })) });
    const en = new Map((d?.data || []).filter((c) => c.lang === 'en').map((c) => [c.oracle_id, c]));
    return list.map((c) => (c.lang !== 'en' && en.get(c.oracle_id)) || c);
  } catch (e) {
    if (e instanceof ServiceError && e.status === 429) throw e;
    return list; // à défaut : les impressions trouvées, telles quelles
  }
}

/* ---------------- Prix du price guide Cardmarket (servis avec l'appli) ---------------- */
// Ligne d'un produit (tools/build-index.mjs, writePrices) :
//   [moyenne, plus bas, tendance, moy. 1 j, moy. 7 j, moy. 30 j, tendance foil (Pokémon : reverse holo),
//    Pokémon seulement : moyenne, plus bas, moy. 1 j, moy. 7 j, moy. 30 j reverse holo]

/** Prix, cours et versions d'une fiche à partir d'une ligne du price guide. */
function guidePrices(row, alt) {
  const [avg, low, trendP, avg1, avg7, avg30, altTrend] = (row || []).map(num);
  const prices = [];
  const add = (label, v, main) => { if (v !== null && v !== undefined && (v > 0 || main)) prices.push({ label, value: v, main: !!main }); };
  add('Cote (prix tendance)', trendP, true);
  add('Prix de vente moyen', avg);
  add('Prix le plus bas', low);
  add('Moyenne 1 jour', avg1);
  add('Moyenne 7 jours', avg7);
  add('Moyenne 30 jours', avg30);
  const onlyAlt = !(trendP > 0 || avg7 > 0 || avg > 0) && altTrend > 0; // carte vendue seulement en foil
  add(alt.priceLabel, altTrend, onlyAlt);
  const trend = [['−30 j', avg30], ['−7 j', avg7], ['−1 j', avg1], ['Cote', trendP]]
    .filter(([, v]) => v > 0).map(([label, v]) => ({ label, v }));
  return {
    prices, trend,
    mainPrice: trendP || avg7 || avg || (onlyAlt ? altTrend : null),
    finishes: finishes([['normal', 'Normale', trendP || avg7 || avg], [alt.id, alt.label, altTrend]]),
  };
}

const isoDay = (d) => (typeof d === 'string' && /^\d{4}[-/]\d{2}[-/]\d{2}/.test(d) ? d.slice(0, 10).replace(/\//g, '-') : '');
/** Cote de plus de 4 jours : affichée comme ancienne, jamais comme le prix du jour (relevé quotidien). */
export const isStaleDate = (iso) => !!iso && Date.now() - Date.parse(`${iso}T00:00:00Z`) > 4 * 864e5;

/* ---------------- Pokémon (recherche pokemontcg.io + price guide Cardmarket) ---------------- */

let pkmGuide = null; // Promise<{ date, sets, prices } | null>
/** Price guide Pokémon : liens carte ↔ produit et prix du jour. null si indisponible (on retentera). */
export function loadPokemonGuide() {
  if (!pkmGuide) {
    const json = (u) => fetch(u).then((r) => { if (!r.ok) throw new Error(u); return r.json(); });
    pkmGuide = Promise.all([json('data/pokemon-cm.json'), json('data/pokemon-prices.json')])
      .then(([cm, pr]) => {
        if (!cm?.sets || !pr?.prices || !isoDay(pr.date)) throw new Error('price guide');
        return { date: isoDay(pr.date), sets: cm.sets, prices: pr.prices };
      })
      .catch(() => { pkmGuide = null; return null; });
  }
  return pkmGuide;
}

/** Ligne du price guide d'une carte pokemontcg.io : undefined = carte non reliée, null = reliée sans prix. */
const pokemonProduct = (guide, id) => { const cut = id.lastIndexOf('-'); return guide?.sets[id.slice(0, cut)]?.[id.slice(cut + 1)]; };
export function pokemonGuideRow(guide, id) {
  if (!guide || typeof id !== 'string') return undefined;
  const idProduct = pokemonProduct(guide, id);
  if (!idProduct) return undefined;
  return Object.hasOwn(guide.prices, idProduct) ? guide.prices[idProduct] : null;
}

const PKM_ALT = { id: 'reverse', label: 'Reverse holo', priceLabel: 'Cote reverse holo' };
/** Champs de prix d'une carte Pokémon reliée au price guide (null si elle ne l'est pas). */
function pokemonGuideFields(guide, id) {
  const row = pokemonGuideRow(guide, id);
  if (row === undefined) return null;
  return { ...guidePrices(row, PKM_ALT), cardmarketUrl: cmProductUrl('pokemon', pokemonProduct(guide, id)), priceDate: guide.date, priceStale: isStaleDate(guide.date) || undefined, priceSource: 'le relevé quotidien Cardmarket' };
}

const PKM_LABELS = [
  ['trendPrice', 'Prix tendance', true],
  ['averageSellPrice', 'Prix de vente moyen'],
  ['lowPrice', 'Prix le plus bas'],
  ['avg1', 'Moyenne 1 jour'],
  ['avg7', 'Moyenne 7 jours'],
  ['avg30', 'Moyenne 30 jours'],
  ['reverseHoloTrend', 'Tendance reverse holo'],
];

/** Repli : cotes republiées par pokemontcg.io (souvent vieilles de plusieurs mois), toujours datées. */
function pokemontcgFields(c) {
  const p = c.cardmarket?.prices || {};
  const prices = [];
  for (const [key, label, main] of PKM_LABELS) {
    const v = num(p[key]);
    if (v !== null && (v > 0 || main)) prices.push({ label, value: v, main: !!main });
  }
  const trend = [
    ['−30 j', num(p.avg30)],
    ['−7 j', num(p.avg7)],
    ['−1 j', num(p.avg1)],
    ['Tendance', num(p.trendPrice)],
  ].filter(([, v]) => v !== null && v > 0).map(([label, v]) => ({ label, v }));
  const date = isoDay(c.cardmarket?.updatedAt);
  const main = num(p.trendPrice) || num(p.averageSellPrice) || num(p.avg7) || null;
  return {
    prices, trend, mainPrice: main,
    finishes: finishes([['normal', 'Normale', num(p.trendPrice)], ['reverse', 'Reverse holo', num(p.reverseHoloTrend)]]),
    priceDate: date || undefined,
    priceStale: main !== null && (!date || isStaleDate(date)) ? true : undefined,
    priceSource: 'pokemontcg.io',
  };
}

/** Rare holo : la version de base est holographique (« Holo »), l'autre est la reverse holo. */
function holoLabel(f, rarity) {
  if (!/holo/i.test(rarity || '') || /reverse/i.test(rarity || '') || !Array.isArray(f.finishes)) return f;
  return { ...f, finishes: f.finishes.map((x) => (x.id === 'normal' ? { ...x, label: 'Holo' } : x)) };
}

function normalizePokemon(c, guide) {
  const f = holoLabel(pokemonGuideFields(guide, c.id) || pokemontcgFields(c), c.rarity);
  return {
    id: c.id,
    game: 'pokemon',
    name: c.name,
    set: c.set?.name,
    setCode: c.set?.ptcgoCode || c.set?.id?.toUpperCase(),
    number: c.number && c.set?.printedTotal ? `${c.number}/${c.set.printedTotal}` : c.number,
    rarity: c.rarity,
    released: c.set?.releaseDate,
    image: c.images?.small || null,
    imageLarge: c.images?.large || c.images?.small || null,
    cardmarketUrl: safeUrl(c.cardmarket?.url, { game: 'pokemon', name: c.name }),
    supertype: c.supertype,
    ...f,
    ...pokemonUsd(c.tcgplayer),
  };
}

/** TCGplayer via pokemontcg.io : prix « market » de la version de base (normale, sinon holo…) et du reverse holo. */
function pokemonUsd(t) {
  const p = t?.prices;
  if (!p || typeof p !== 'object') return {};
  const v = (k) => num(p[k]?.market) || num(p[k]?.mid);
  const base = ['normal', 'holofoil', '1stEditionHolofoil', 'unlimitedHolofoil', '1stEditionNormal'].map(v).find((x) => x > 0);
  return usdFields(base, v('reverseHolofoil'), isoDay(t.updatedAt));
}

const PKM_SELECT = 'id,name,number,rarity,set,images,cardmarket,tcgplayer,supertype';

async function pokemonQuery(q, orderBy = '-set.releaseDate', pageSize = 60) {
  const url = `${POKEMON}/cards?q=${encodeURIComponent(q)}&orderBy=${orderBy}&pageSize=${pageSize}&select=${PKM_SELECT}`;
  // une seule nouvelle tentative : si le service est en panne, on se replie vite sur la base locale
  const data = await getJSON(url, 1);
  return data?.data || [];
}

// pokemontcg.io tombe parfois (500 pendant des heures) : après un échec, on passe directement
// par la base locale pendant une minute au lieu de refaire attendre chaque recherche.
let pkmDownUntil = 0;
export const POKEMON_OFFLINE_NOTICE = 'Cotes Pokémon indisponibles pour l\'instant : résultats tirés de la liste intégrée à l\'appli, sans cote. Réessayez plus tard.';
const pokemonFallbackNotice = (date) => `Service Pokémon lent : résultats tirés de la liste intégrée à l'appli, cotes Cardmarket du ${date.split('-').reverse().join('/')}.`;

let pkmSets = null;
function pokemonSetFor(text) {
  if (!pkmSets) {
    pkmSets = getJSON(`${POKEMON}/sets?select=id,name,ptcgoCode&pageSize=250`, 1).then((d) => d?.data || [])
      .catch(() => { pkmSets = null; return []; });
  }
  const t = fold(text), code = t.replace(/ /g, '');
  return pkmSets.then((sets) => sets.find((x) => fold(x.ptcgoCode) === code || fold(x.id) === code)
    || sets.find((x) => fold(x.name) === t) || null);
}

/* ----- Noms français des Pokémon (data/pokemon-fr.json : { "Dracaufeu": "Charizard", … }) ----- */
// Les API ne connaissent que les noms anglais : une requête en français est traduite avant la recherche,
// et les résultats reçoivent un champ facultatif `nameFr` (« Dracaufeu ex ») pour l'affichage.
let frNames = null;
function loadFrNames() {
  if (!frNames) {
    const other = fetch('data/pokemon-fr-noms.json').then((r) => (r.ok ? r.json() : {})).catch(() => ({})); // Dresseurs, Objets, Énergies
    frNames = Promise.all([fetch('data/pokemon-fr.json').then((r) => { if (!r.ok) throw new Error('noms'); return r.json(); }), other])
      .then(([map, noms]) => {
        const fr = [], toFr = new Map(), en = new Set();
        for (const [f, e] of Object.entries(map)) {
          if (typeof f !== 'string' || typeof e !== 'string') continue;
          fr.push([fold(f), e, f]); toFr.set(fold(e), f); en.add(fold(e));
        }
        const cardFr = new Map(), byNom = new Map(); // nom entier de la carte : « Iono » -> « Mashynn »
        for (const [f, e] of Object.entries(noms)) {
          if (typeof e !== 'string') continue;
          if (!cardFr.has(fold(e))) cardFr.set(fold(e), f);
          byNom.set(fold(f), e); en.add(fold(e));
        }
        return { fr, byFr: new Map(fr.map(([k, e]) => [k, e])), toFr, cardFr, whole: byNom, en };
      })
      .catch(() => { frNames = null; return null; });
  }
  return frNames;
}

/** « dracaufeu ex » -> « Charizard ex », « Évoli » -> « Eevee », « Dracau » -> « Charizard » ; sinon le texte tel quel. */
async function frToEn(text) {
  const m = await loadFrNames();
  if (!m) return text;
  const q = fold(text);
  if (!q || m.en.has(q)) return text; // déjà un nom anglais
  if (m.whole.has(q)) return m.whole.get(q); // Dresseur, Objet, Énergie : « Mashynn » -> « Iono »
  const words = q.split(' ');
  for (let n = words.length; n >= 1; n--) { // nom français suivi d'un suffixe (« ex », « VMAX », « GX »…)
    const en = m.byFr.get(words.slice(0, n).join(' '));
    if (en) return [en, ...words.slice(n)].join(' ');
  }
  // début de nom français (« Dracau », « Salam ») s'il ne commence pas aussi un nom anglais
  if (words.length === 1 && q.length >= 4 && ![...m.en].some((e) => e.startsWith(q))) {
    const hits = m.fr.filter(([f]) => f.startsWith(q)).sort((a, b) => a[0].length - b[0].length);
    if (hits.length) return hits[0][1]; // le plus court : le plus proche de ce qui est tapé
  }
  return text;
}

/** Nom avec l'espèce traduite (« Charizard ex » -> « Dracaufeu ex », « Team Rocket's Mewtwo » -> « … Mewtwo ») ; '' sinon. */
function pokemonFrOf(m, name) {
  const whole = m.cardFr.get(fold(name));
  if (whole) return whole;
  const w = String(name || '').split(' ');
  for (let i = 0; i < w.length; i++) {
    for (let j = w.length; j > i; j--) {
      const fr = m.toFr.get(fold(w.slice(i, j).join(' ')));
      if (fr) return [...w.slice(0, i), fr, ...w.slice(j)].join(' ');
    }
  }
  return '';
}

/** Ajoute `nameFr` aux cartes dont le nom contient une espèce connue (« Charizard ex » -> « Dracaufeu ex »). */
async function withFrNames(cards) {
  const m = await loadFrNames();
  if (!m) return cards;
  for (const c of cards) {
    const fr = pokemonFrOf(m, c.name);
    if (fr) c.nameFr = fr;
  }
  return cards;
}

/**
 * Traducteur anglais -> français des noms Pokémon, pour les cartes enregistrées sans `nameFr`
 * (la liste data/pokemon-fr.json n'est chargée qu'au premier appel). null si la liste est indisponible.
 */
export async function pokemonFrNamer() {
  const m = await loadFrNames();
  return m ? (name) => pokemonFrOf(m, name) : null;
}

async function searchPokemonApi(clean) {
  const guide = await loadPokemonGuide();
  const norm = (c) => normalizePokemon(c, guide);
  let cards = await pokemonQuery(`name:"${clean}"`);
  if (!cards.length) {
    // Repli : le mot le plus long avec un joker (gère les erreurs d'OCR en fin de nom)
    const word = clean.split(/\s+/).sort((a, b) => b.length - a.length)[0];
    if (word && word.length >= 3) cards = await pokemonQuery(`name:${word}*`);
  }
  if (!cards.length && clean.length <= 40) {
    // Code ou nom d'extension (« PAF », « OBF », « sv3pt5 », « Paldean Fates ») : les cartes de l'extension, dans l'ordre
    const set = await pokemonSetFor(clean);
    if (set) return (await pokemonQuery(`set.id:${set.id}`, 'number', 250)).map(norm);
  }
  // à proximité égale : les cartes cotées d'abord (les toutes dernières sorties n'ont pas encore de prix)
  const priced = (c) => { const r = pokemonGuideRow(guide, c.id); return r === undefined ? c.cardmarket?.prices?.trendPrice > 0 : num(r?.[2]) > 0; };
  return byName(cards, clean, (c) => c.name, (c) => (priced(c) ? 0 : 0.5)).map(norm);
}

async function searchPokemon(text) {
  // la syntaxe de recherche de pokemontcg.io refuse certains caractères (\\, ", :, etc.)
  let clean = text.replace(/[^\p{L}\p{N} '.\-&]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (/[\u3040-\u30ff\u4e00-\u9fff]/.test(clean)) return searchPokemonJa(clean);
  clean = await frToEn(clean);
  if (Date.now() >= pkmDownUntil) {
    try {
      const found = await searchPokemonApi(clean);
      if (found.length) return await withFrNames(found);
      const near = await pokemonNear(clean); // faute de frappe : « charzard », « dracofeu »
      return near ? await withFrNames(await searchPokemonApi(near)) : [];
    } catch (e) {
      if (!(e instanceof ServiceError) || e.status === 429) throw e;
      pkmDownUntil = Date.now() + 60_000;
    }
  }
  // Repli : base de reconnaissance de l'appli (noms, extensions, numéros, images) + prix du price guide
  let local;
  const guide = await loadPokemonGuide();
  try {
    local = await searchPokemonLocal(clean, guide);
    if (!local.length) { const near = await pokemonNear(clean); if (near) local = await searchPokemonLocal(near, guide); }
    local = await withFrNames(local);
  } catch { throw new ServiceError(navigator.onLine === false ? MSG_OFFLINE : MSG_DOWN, 0); }
  if (guide) local.notice = pokemonFallbackNotice(guide.date);
  else { local.notice = POKEMON_OFFLINE_NOTICE; local.offline = true; }
  return local;
}

/** Nom anglais le plus proche d'un nom mal tapé, anglais ou français ('' si aucun). */
async function pokemonNear(text) {
  const [rows, m] = await Promise.all([loadPokemonLocal().catch(() => []), loadFrNames()]);
  const list = [...new Map([...(m?.fr || []).map(([k, e]) => [k, e]), ...(m?.whole || []), ...rows.map((r) => [r.fname, r.name])])];
  const i = nearNames(fold(text), list.map((x) => x[0]), 1)[0];
  return i === undefined ? '' : list[i][1];
}

/** Nom japonais (« リザードン ») : cartes japonaises de la base de l'appli, avec leur cote Cardmarket. */
async function searchPokemonJa(text) {
  const [base, jp] = await Promise.all([
    fetch('data/pokemon-ja-cards.json').then((r) => { if (!r.ok) throw new ServiceError(MSG_DOWN, 0); return r.json(); }),
    fetch('data/pokemon-ja-prices.json').then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
  ]);
  const q = text.replace(/\s/g, ''), ok = /^[\w.-]{1,40}$/;
  return base.cards.map((c, i) => [c, i]).filter(([c]) => String(c[1]).replace(/\s/g, '').includes(q))
    .sort((a, b) => a[0][1].length - b[0][1].length || b[1] - a[1]).slice(0, 60).map(([[n, name, si, id, src]]) => {
      const [sid, serie, setName] = base.sets[si] || [];
      if (!ok.test(sid || '') || !ok.test(serie || '') || !ok.test(String(n))) return null;
      const cid = id && ok.test(id) ? id : `${sid}-${n}`;
      const image = (hd) => (src === 1 ? `https://images.scrydex.com/pokemon/${sid.toLowerCase()}_ja-${/^\d+$/.test(n) ? Number(n) : n}/${hd ? 'large' : 'small'}`
        : `https://assets.tcgdex.net/ja/${serie}/${sid}/${encodeURIComponent(n)}/${hd ? 'high' : 'low'}.webp`);
      const [trend, avg30, low, holo] = jp.prices?.[cid] || [];
      return {
        id: `ja-${cid}`, game: 'pokemon', name: String(name), set: String(setName || sid), setCode: '', number: String(n), rarity: '', ja: true, printLang: 'ja',
        image: image(false), imageLarge: image(true), cardmarketUrl: cmSearchUrl('pokemon', name),
        ...guidePrices([null, low, trend, null, null, avg30, holo], { id: 'holo', label: 'Holo / reverse', priceLabel: 'Cote holo / reverse' }),
        priceDate: isoDay(jp.date) || undefined, priceStale: isStaleDate(isoDay(jp.date)) || undefined, priceSource: 'le relevé quotidien Cardmarket (carte japonaise)',
      };
    }).filter(Boolean);
}

let pkmLocal = null;
function loadPokemonLocal() {
  if (!pkmLocal) {
    pkmLocal = fetch('data/pokemon.json').then((r) => { if (!r.ok) throw new Error('base'); return r.json(); })
      .then((base) => base.cards.map(([id, name, set, number, img], i) => ({ id, name, set: base.sets[set], setIndex: set, number, img, fname: fold(name), i })))
      .catch((e) => { pkmLocal = null; throw e; });
  }
  return pkmLocal;
}

function pokemonLocalImage(id, img) {
  if (img === 1) return `https://images.scrydex.com/pokemon/${id}/small`;
  if (typeof img === 'string') return safeImage(img);
  const cut = id.lastIndexOf('-');
  return `https://images.pokemontcg.io/${id.slice(0, cut)}/${encodeURIComponent(id.slice(cut + 1))}.png`;
}

function normalizePokemonLocal(r, guide) {
  const image = safeImage(pokemonLocalImage(r.id, r.img));
  const large = image && image.includes('images.pokemontcg.io') ? image.replace(/\.png$/, '_hires.png') : image;
  const card = {
    id: r.id, game: 'pokemon', name: r.name, set: r.set, setCode: '', number: r.number, rarity: '',
    image, imageLarge: large,
    cardmarketUrl: cmSearchUrl('pokemon', r.name),
    prices: [], mainPrice: null, finishes: [], trend: [],
  };
  const f = pokemonGuideFields(guide, r.id);
  // tirée de la base locale pendant une panne de pokemontcg.io : sans prix si la carte n'est pas reliée au price guide
  return f ? { ...card, ...f } : { ...card, offline: true };
}

async function searchPokemonLocal(text, guide) {
  const rows = await loadPokemonLocal();
  const q = fold(text);
  const norm = (r) => normalizePokemonLocal(r, guide);
  const inSet = rows.filter((r) => fold(r.set) === q); // nom d'extension exact (« Paldean Fates »)
  if (inSet.length) return inSet.sort((x, y) => String(x.number).localeCompare(String(y.number), 'en', { numeric: true })).slice(0, 300).map(norm);
  const scored = [];
  for (const r of rows) {
    const s = nameRank(r.name, text);
    if (s < 4) scored.push([s, r.setIndex, r.i, r]); // à égalité : extension la plus récente d'abord
  }
  scored.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  return scored.slice(0, 60).map((t) => norm(t[3]));
}

/* ---------------- Yu-Gi-Oh! (YGOPRODeck) ---------------- */
// Règles YGOPRODeck : pas d'affichage direct de leurs images (miniatures hébergées dans data/yugioh/),
// 20 requêtes/s au maximum : on ne les appelle que pour la carte scannée ou cherchée.

export const ygoImage = (imageId) => `data/yugioh/${imageId}.webp`;

function normalizeYugioh(c, imageId) {
  const cm = num(c.card_prices?.[0]?.cardmarket_price);
  const sets = c.card_sets || [];
  const img = imageId || c.card_images?.[0]?.id || c.id;
  // réponse en français (language=fr) : name est le nom français, name_en l'anglais (celui de Cardmarket)
  const fr = typeof c.name_en === 'string' && c.name_en ? String(c.name || '') : '';
  const name = fr ? c.name_en : c.name;
  if (fr) rememberFr(`yugioh:${c.id}`, fr);
  const card = {
    id: String(c.id),
    game: 'yugioh',
    name,
    // le prix vaut pour la réédition la moins chère : on n'affiche donc pas une édition précise
    set: c.type,
    setCode: '',
    number: sets.length ? `${sets.length} édition${sets.length > 1 ? 's' : ''}` : '',
    rarity: '',
    priceFrom: true,
    image: ygoImage(img),
    imageLarge: ygoImage(img),
    imageId: String(img),
    cardmarketUrl: `https://www.cardmarket.com/fr/YuGiOh/Products/Search?searchString=${encodeURIComponent(name)}`,
    prices: cm ? [{ label: 'Cardmarket, à partir de (toutes éditions)', value: cm, main: true }] : [],
    mainPrice: cm || null,
    trend: [],
    editions: sets.map((e) => ({ name: e.set_name, code: e.set_code, rarity: e.set_rarity })),
    finishes: ygoFinishes(sets),
    finishNote: 'Prix par édition : cote TCGplayer de l\'édition, convertie en euros au taux BCE (indicatif). Repérez le code imprimé sous l\'illustration (ex. LOB-EN005) et la rareté.',
    priceLive: true, // YGOPRODeck : prix Cardmarket relevés chaque jour (pas de date par carte)
    priceSource: 'YGOPRODeck',
    ...usdFields(c.card_prices?.[0]?.tcgplayer_price), // TCGplayer : le moins cher, toutes éditions
  };
  return setFr(card, fr || cachedFr(`yugioh:${c.id}`));
}

// Taux BCE (data/fx.json, relevé chaque nuit) : convertit les cotes TCGplayer par édition (Yu-Gi-Oh!) en euros.
let ygoFx = null, ygoFxP = null;
const loadYgoFx = () => (ygoFxP ||= fetch('data/fx.json').then((r) => (r.ok ? r.json() : null)).catch(() => null).then((x) => {
  const day = isoDay(x?.date);
  ygoFx = day && x.usdPerEur > 0.5 && x.usdPerEur < 3 && Date.now() - Date.parse(`${day}T00:00:00Z`) < 60 * 864e5 ? x.usdPerEur : null; // cote indicative : un taux de quelques semaines suffit
  if (!ygoFx) ygoFxP = null; // on retentera
}));

/** Abréviation d'une rareté Yu-Gi-Oh! pour l'identifiant de version : « Ultra Rare » -> UlRa. */
const rarityCode = (r) => String(r || '').split(/\s+/).map((w) => w.slice(0, 2)).join('').replace(/[^A-Za-z0-9]/g, '');

/**
 * Versions d'une carte Yu-Gi-Oh! : une par édition (code imprimé + rareté), prix TCGplayer de cette édition
 * converti en euros (indicatif). Aucune si le taux du jour manque : on ne montre pas un prix faux.
 */
function ygoFinishes(sets) {
  if (!ygoFx || !Array.isArray(sets)) return [];
  const seen = new Set(), out = [];
  for (const e of sets) {
    const usd = num(e.set_price);
    const code = String(e.set_code || '').replace(/[^A-Za-z0-9-]/g, '');
    if (!(usd > 0) || !code) continue;
    const id = `${code}_${rarityCode(e.set_rarity)}`.slice(0, 24);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, label: `${code} · ${e.set_rarity || 'rareté ?'}`, price: Math.round((usd / ygoFx) * 100) / 100, approx: true });
  }
  return out.sort((a, b) => a.label.localeCompare(b.label, 'en', { numeric: true })).slice(0, 60);
}

async function ygoQuery(params) {
  await loadYgoFx();
  // YGOPRODeck répond 400 quand aucune carte ne correspond
  const res = await fetch(`${YGO}?${params}`, { headers: { Accept: 'application/json' } }).catch(() => null);
  if (!res) throw new ServiceError(navigator.onLine === false ? MSG_OFFLINE : MSG_DOWN, 0);
  if (res.status === 400) return [];
  if (res.status === 429) throw new ServiceError(MSG_BUSY, 429);
  if (!res.ok) throw new ServiceError(MSG_DOWN, res.status);
  return (await res.json()).data || [];
}

let ygoNames = null; // [id, nom plié] de la base de l'appli (noms anglais)
const loadYgoNames = () => (ygoNames ||= fetch('data/yugioh.json').then((r) => { if (!r.ok) throw new Error('base'); return r.json(); })
  .then((b) => { const seen = new Set(); return b.cards.filter((c) => !seen.has(c[0]) && seen.add(c[0])).map((c) => [c[0], fold(c[1])]); }).catch(() => { ygoNames = null; return []; }));

/** Aucun résultat : tirets oubliés (« Blue Eyes »), faute de frappe, ou nom français incomplet (« Force Miroir »). */
async function searchYugiohLoose(text) {
  const names = await loadYgoNames(), q = fold(text), words = q.split(' ').filter(Boolean);
  let ids = names.filter(([, n]) => words.every((w) => (' ' + n).includes(' ' + w))).sort((a, b) => a[1].length - b[1].length).slice(0, 40).map((x) => x[0]);
  if (!ids.length) {
    const word = text.split(/[\s-]+/).sort((a, b) => b.length - a.length)[0] || '';
    if (word.length >= 4) {
      const fr = (await ygoQuery(`fname=${encodeURIComponent(word)}&language=fr&num=200&offset=0`)).filter((c) => words.every((w) => fold(c.name).includes(w)));
      if (fr.length) return byName(fr, text).slice(0, 60);
    }
    ids = nearNames(q, names.map((x) => x[1]), 20).map((i) => names[i][0]);
  }
  if (!ids.length) return [];
  const rank = new Map(ids.map((id, i) => [String(id), i]));
  return (await ygoQuery(`id=${ids.join(',')}`)).sort((a, b) => (rank.get(String(a.id)) ?? 99) - (rank.get(String(b.id)) ?? 99));
}

async function searchYugioh(text) {
  const q = encodeURIComponent(text);
  let cards = await ygoQuery(`fname=${q}&num=60&offset=0`);
  if (!cards.length) {
    // nom français (« Magicien Sombre » -> Dark Magician) : classé sur le nom français tapé
    cards = await ygoQuery(`fname=${q}&language=fr&num=60&offset=0`);
    cards = cards.length ? byName(cards, text) : await searchYugiohLoose(text);
    await lookupYugiohFr(cards.filter((c) => !c.name_en).slice(0, 60));
    return cards.map((c) => normalizeYugioh(c));
  }
  cards = byName(cards, text);
  await lookupYugiohFr(cards.slice(0, 60));
  return cards.map((c) => normalizeYugioh(c));
}

/** Noms français des cartes jamais cherchées (une requête au plus, au mieux). */
async function lookupYugiohFr(list) {
  const ids = [...new Set(list.map((c) => String(c.id)).filter((id) => /^\d{1,12}$/.test(id) && cachedFr(`yugioh:${id}`) === undefined))];
  if (!ids.length) return;
  try {
    const found = await ygoQuery(`id=${ids.join(',')}&language=fr`);
    if (!found.length && ids.length > 1) return; // réponse vide douteuse : on ne retient rien
    const fr = new Map(found.map((c) => [String(c.id), typeof c.name_en === 'string' && c.name_en ? String(c.name || '') : '']));
    for (const id of ids) rememberFr(`yugioh:${id}`, fr.get(id) || '');
  } catch { /* nom français facultatif */ }
}

/* ---------------- One Piece et Lorcana (base locale + price guide Cardmarket) ---------------- */
// Aucune API publique ne republie ces prix avec CORS : on sert avec l'appli la liste des cartes
// (data/<jeu>.json) et le « price guide » quotidien publié par Cardmarket (data/<jeu>-prices.json),
// relié carte par carte lors de la construction (tools/build-index.mjs).

const LOCAL = { onepiece: 'OnePiece', lorcana: 'Lorcana', riftbound: 'Riftbound' };
const isLocal = (game) => Object.hasOwn(LOCAL, game);
const localData = {};

function loadLocal(game) {
  if (!localData[game]) {
    localData[game] = Promise.all([
      fetch(`data/${game}.json`).then((r) => { if (!r.ok) throw new Error('Base de cartes introuvable.'); return r.json(); }),
      fetch(`data/${game}-prices.json`).then((r) => (r.ok ? r.json() : { prices: {} })).catch(() => ({ prices: {} })),
    ]).then(([base, prices]) => ({
      date: prices.date,
      prices: prices.prices || {},
      // DON!! (One Piece) : [.., 0, fichier image source, cote USD, date] (tools/build-index.mjs)
      rows: base.cards.map(([id, name, set, number, idProduct, file, usd, usdDate]) => ({ id, name, set: base.sets[set], number, idProduct, file, usd, usdDate })),
    })).catch((e) => { delete localData[game]; throw e; });
  }
  return localData[game];
}

const FOIL_ALT = { id: 'foil', label: 'Foil', priceLabel: 'Cote foil' };

function normalizeLocal(game, r, data) {
  const row = (r.idProduct && data.prices[r.idProduct]) || [];
  const image = `data/${game}/${r.id}.webp`; // miniature locale (100 px) : listes, hors ligne
  // grande image pour la fiche et la grille : CDN de la source (Lorcast, OPTCG API)
  const don = game === 'onepiece' && typeof r.file === 'string' && /^[\w\-.%]+\.(jpg|png|webp)$/i.test(r.file);
  const large = (don ? `https://optcgapi.com/media/static/Card_Images/${encodeURIComponent(r.file)}` : remoteLarge(game, r.id)) || image;
  // One Piece : le code (OP01-077) identifie la carte dans la recherche Cardmarket ; DON!! : son nom
  const q = don ? r.name : game === 'onepiece' ? r.number.split(' ')[0] : r.name;
  return {
    id: r.id, game, name: r.name, set: r.set, setCode: '', number: r.number, rarity: '',
    image, imageLarge: large,
    cardmarketUrl: cmProductUrl(game, r.idProduct, q),
    ...guidePrices(row, FOIL_ALT),
    priceDate: isoDay(data.date) || undefined,
    priceStale: isStaleDate(isoDay(data.date)) || undefined,
    priceSource: 'le relevé quotidien Cardmarket',
    ...(don ? usdFields(r.usd, null, isoDay(r.usdDate)) : {}),
  };
}

// Codes d'extension Lorcana (ceux des listes de tournoi et de Cardmarket)
const LORCANA_CODES = {
  TFC: 'The First Chapter', ROF: 'Rise of the Floodborn', ROTF: 'Rise of the Floodborn', ITI: 'Into the Inklands',
  URS: 'Ursula\'s Return', UR: 'Ursula\'s Return', SSK: 'Shimmering Skies', AZS: 'Azurite Sea', ARI: 'Archazia\'s Island',
  ROJ: 'Reign of Jafar', FAB: 'Fabled', WITW: 'Whispers in the Well', WIW: 'Whispers in the Well', WIN: 'Winterspell',
  WU: 'Wilds Unknown', WUN: 'Wilds Unknown', AOV: 'Attack of the Vine!', AV: 'Attack of the Vine!', HC: 'Hyperia City', HYP: 'Hyperia City',
};
const pad = (n, w) => String(n).padStart(w, '0');
/** Ordre des numéros : « OP05-001 » < « OP05-002 » < « OP05-001 (parallèle) » ; « 4 » < « 4a » < « 12 ». */
const byNumber = (a, b) => (/\(/.test(a.number) - /\(/.test(b.number)) || a.number.localeCompare(b.number, 'en', { numeric: true });

/** Code tapé -> filtre de lignes : « OP-05 », « op5 », « OP05-077 », « ST-01 », « TFC », « TFC 12 ». */
function localCodeFilter(game, text, data) {
  const t = text.trim();
  if (game === 'onepiece') {
    const m = t.match(/^(OP|ST|EB|PRB)\s*-?\s*(\d{1,2})(?:\s*-\s*(\d{1,3}))?$/i);
    if (m) {
      const prefix = `${m[1].toUpperCase()}${pad(m[2], 2)}-${m[3] ? pad(m[3], 3) : ''}`;
      return { set: !m[3], test: (r) => r.number.toUpperCase().startsWith(prefix) };
    }
    const p = t.match(/^P\s*-\s*(\d{1,3})$/i);
    if (p) return { set: false, test: (r) => r.number.toUpperCase().startsWith(`P-${pad(p[1], 3)}`) };
    return null;
  }
  if (game === 'lorcana') {
    const m = t.match(/^([A-Za-z]{2,4})(?:\s*[-#/ ]\s*(\d{1,3}[a-z]?))?$/);
    if (!m) return null;
    const code = m[1].toUpperCase();
    const sets = Object.values(data.setNames);
    let name = LORCANA_CODES[code];
    // à défaut : initiales du nom (« TFC » = The First Chapter)
    if (!name) name = sets.find((s) => fold(s).split(' ').map((w) => w[0]).join('') === code.toLowerCase() && code.length >= 3);
    if (!name || !sets.includes(name)) return null;
    const num = m[2] ? m[2].toLowerCase() : '';
    return { set: !num, test: (r) => r.set === name && (!num || r.number.toLowerCase() === num) };
  }
  if (game === 'riftbound') { // « OGN », « OGN-12 », « SFD 045 », runes « RAD-R03 », jetons « T06 », spéciales « SP4 »
    const sp = t.match(/^(?:([A-Z]{3})\s*[-# ]?\s*)?(R|T|SP)\s*0*(\d{1,2})([a-z*]?)$/i);
    if (sp) {
      const [, set, kind, n, suf] = sp;
      const test = (r) => { const m = r.number.match(/^([A-Z]{3})-(R|T|SP)0*(\d+)([a-z*]?)/i); return !!m && (!set || m[1] === set.toUpperCase()) && m[2].toUpperCase() === kind.toUpperCase() && m[3] === n && (!suf || m[4] === suf.toLowerCase()); };
      if (data.rows.some(test)) return { set: false, test };
    }
    const m = t.match(/^(OGN|OGS|SFD|UNL|VEN|RAD|[A-Z]{3})(?:\s*[-# ]\s*(\d{1,3})([a-z*]?))?$/i);
    if (!m) return null;
    const prefix = `${m[1].toUpperCase()}-${m[2] ? pad(m[2], 3) + (m[3] || '').toLowerCase() : ''}`;
    if (!data.rows.some((r) => r.number.startsWith(prefix))) return null;
    return { set: !m[2], test: (r) => (m[2] && !m[3] ? r.number.split(/[a*\s]/)[0] === prefix : r.number.startsWith(prefix)) };
  }
  return null;
}

/** « Cendrillon » -> « Cinderella », « Blanche-Neige - … » -> « Snow White … » ; '' si rien à traduire. */
function lorcanaFr(q) {
  const words = q.split(' ');
  for (let n = Math.min(5, words.length); n >= 1; n--) {
    const en = Object.hasOwn(LORCANA_FR, words.slice(0, n).join(' ')) ? LORCANA_FR[words.slice(0, n).join(' ')] : '';
    if (en) return [en, ...words.slice(n)].join(' ');
  }
  return '';
}

async function searchLocal(game, text, retry = true) {
  const data = await loadLocal(game);
  if (!data.setNames) data.setNames = Object.fromEntries([...new Set(data.rows.map((r) => r.set))].map((x) => [fold(x), x]));
  const q = fold(text);
  const words = q.split(' ').filter(Boolean);

  // 1) Code d'extension ou de carte
  const code = localCodeFilter(game, text, data);
  if (code) {
    const rows = data.rows.filter(code.test);
    if (rows.length) {
      rows.sort(byNumber);
      return rows.slice(0, code.set ? 300 : 60).map((r) => normalizeLocal(game, r, data));
    }
  }
  // 2) Nom d'extension exact (« Awakening of the New Era », « the first chapter »)
  const setName = data.setNames[q];

  // 3) Nom de carte : identique, puis commence par, puis mots en début de mot, puis contient (accents et casse ignorés)
  const scored = [];
  for (const r of data.rows) {
    const name = r.fname || (r.fname = fold(r.name));
    if (!words.every((w) => name.includes(w))) continue;
    const s = nameRank(r.name, text);
    scored.push([s + (/\(/.test(r.number) ? 0.5 : 0), r]); // version de base avant les parallèles, manga…
  }
  if (setName && !scored.some(([s]) => s < 1)) {
    const rows = data.rows.filter((r) => r.set === setName).sort(byNumber);
    return rows.slice(0, 300).map((r) => normalizeLocal(game, r, data));
  }
  if (!scored.length && retry) { // nom français (Lorcana), puis faute de frappe
    const en = game === 'lorcana' ? lorcanaFr(fold(text.replace(/[’']/g, ' '))) : '';
    if (en) return searchLocal(game, en, false);
    return nearNames(q, data.rows.map((r) => r.fname), 60).map((i) => normalizeLocal(game, data.rows[i], data));
  }
  scored.sort((a, b) => a[0] - b[0] || a[1].name.length - b[1].name.length);
  return scored.slice(0, 60).map(([, r]) => normalizeLocal(game, r, data));
}

/* ---------------- API publique ---------------- */

export async function searchCards(game, text) {
  if (!text || text.trim().length < 2) throw new Error('Tapez au moins 2 caractères.');
  text = text.slice(0, 80);
  if (game === 'yugioh') return searchYugioh(text.trim());
  if (isLocal(game)) return searchLocal(game, text.trim());
  return game === 'magic' ? searchMagic(text.trim()) : searchPokemon(text.trim());
}

/** Fiche à jour d'une carte. imageId : illustration à garder (Yu-Gi-Oh!, illustrations alternatives). */
export async function fetchCard(game, id, imageId) {
  if (isLocal(game)) {
    const data = await loadLocal(game);
    const r = data.rows.find((x) => x.id === id);
    return r ? normalizeLocal(game, r, data) : null;
  }
  if (game === 'yugioh') {
    const [c] = await ygoQuery(`id=${encodeURIComponent(id)}`);
    return c ? normalizeYugioh(c, imageId) : null;
  }
  if (game === 'magic') {
    const c = await getJSON(`${SCRYFALL}/cards/${encodeURIComponent(id)}`);
    return c ? normalizeMagic(c) : null;
  }
  const guide = await loadPokemonGuide();
  let res;
  try {
    res = await getJSON(`${POKEMON}/cards/${encodeURIComponent(id)}?select=${PKM_SELECT}`, 1);
  } catch (e) {
    // pokemontcg.io en panne : fiche tirée de la base de l'appli, avec les prix du price guide si la carte y est reliée
    if (!(e instanceof ServiceError) || e.status === 429 || pokemonGuideRow(guide, id) === undefined) throw e;
    const r = (await loadPokemonLocal().catch(() => [])).find((x) => x.id === id);
    if (!r) throw e;
    return (await withFrNames([normalizePokemonLocal(r, guide)]))[0];
  }
  return res?.data ? (await withFrNames([normalizePokemon(res.data, guide)]))[0] : null;
}

const frPrints = new Map(); // nom -> Promise<Map « extension/numéro » -> impression française>
/** Magic : impressions françaises d'un nom qui ont une vraie image chez Scryfall, par « extension/numéro ». */
export function magicFrPrints(name) {
  const n = String(name || '').split(' // ')[0].replace(/"/g, '');
  if (!frPrints.has(n)) {
    const q = `!"${n}" lang:fr game:paper`;
    const p = getJSON(`${SCRYFALL}/cards/search?q=${encodeURIComponent(q)}&unique=prints&include_multilingual=true`, 1).then((d) => {
      learnMagicFr(d?.data);
      const out = new Map();
      for (const c of d?.data || []) {
        const face = c.image_uris ? c : c.card_faces?.[0] || {};
        const image = safeImage(face.image_uris?.small), imageLarge = safeImage(face.image_uris?.large || face.image_uris?.normal);
        if (c.lang !== 'fr' || ['placeholder', 'missing'].includes(c.image_status) || !image || !imageLarge) continue;
        out.set(`${c.set}/${c.collector_number}`, { magic: true, id: c.id, name: frPrinted(c), image, imageLarge });
      }
      return out;
    });
    p.catch(() => frPrints.delete(n));
    frPrints.set(n, p);
  }
  return frPrints.get(n);
}

/**
 * Magic : la base de reconnaissance n'a qu'une impression par illustration. Toutes les impressions papier de ce
 * nom qui partagent l'illustration de la carte reconnue (sameAsId, ou plusieurs quand deux illustrations sont
 * presque identiques), chez Scryfall : courantes d'abord, puis de la
 * moins chère à la plus chère (jamais Alpha ou une promo étrangère en tête), sans cote à la fin.
 */
export async function magicSameArt(name, sameAsId) {
  if (!name) return [];
  const q = `!"${String(name).split(' // ')[0].replace(/"/g, '')}" include:extras game:paper`;
  const res = await getJSON(`${SCRYFALL}/cards/search?q=${encodeURIComponent(q)}&unique=prints&order=released`, 1);
  const list = Array.isArray(res?.data) ? res.data : [];
  const ids = [sameAsId].flat();
  const art = (c) => c.illustration_id || c.card_faces?.[0]?.illustration_id;
  const arts = new Set(list.filter((c) => ids.includes(c.id)).map(art).filter(Boolean));
  if (!arts.size) return [];
  const price = (c) => num(c.prices?.eur) ?? num(c.prices?.eur_foil) ?? Infinity;
  const foreign = (c) => (c.lang && c.lang !== 'en' ? 1 : 0);
  return list.filter((c) => arts.has(art(c)))
    .sort((a, b) => foreign(a) - foreign(b) || (price(a) === price(b) ? 0 : price(a) - price(b))).map(normalizeMagic);
}
