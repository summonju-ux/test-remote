// Accès aux prix Cardmarket.
// Cardmarket n'ouvre plus son API aux nouveaux développeurs : on passe par deux
// API publiques gratuites qui republient les prix Cardmarket (en euros) :
//  - Magic : Scryfall (prices.eur / eur_foil viennent de Cardmarket)
//  - Pokémon : pokemontcg.io (champ cardmarket.prices)
//  - Yu-Gi-Oh! : YGOPRODeck (card_prices.cardmarket_price : le plus bas toutes éditions confondues)
//  - One Piece et Lorcana : « price guide » quotidien publié par Cardmarket, servi avec l'appli
// Les trois API renvoient aussi le lien direct vers la fiche Cardmarket.

const SCRYFALL = 'https://api.scryfall.com';
const POKEMON = 'https://api.pokemontcg.io/v2';
const YGO = 'https://db.ygoprodeck.com/api/v7/cardinfo.php';

/* ---------------- Liens et images sûrs ---------------- */
// Les URL viennent d'API tierces (et de la collection enregistrée) : on n'accepte que du https
// vers Cardmarket pour les liens, et des hôtes connus (ou les miniatures du site) pour les images.

const CM_PATH = { pokemon: 'Pokemon', magic: 'Magic', yugioh: 'YuGiOh', onepiece: 'OnePiece', lorcana: 'Lorcana' };
const IMG_HOSTS = ['images.pokemontcg.io', 'images.scrydex.com', 'cards.scryfall.io'];

export const cmSearchUrl = (game, q) =>
  `https://www.cardmarket.com/fr/${CM_PATH[game] || 'Pokemon'}/Products/Search?searchString=${encodeURIComponent(q || '')}`;

export function safeUrl(url, card) {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:' && (u.hostname === 'cardmarket.com' || u.hostname.endsWith('.cardmarket.com'))) return u.href;
  } catch { /* URL invalide */ }
  return cmSearchUrl(card?.game, card?.name);
}

export function safeImage(src) {
  if (typeof src !== 'string' || !src) return null;
  if (/^(data|demo)\/[\w\-/.]+\.(webp|jpg)$/.test(src) && !src.includes('..')) return src;
  try {
    const u = new URL(src);
    if (u.protocol === 'https:' && IMG_HOSTS.includes(u.hostname)) return u.href;
  } catch { /* URL invalide */ }
  return null;
}

/** Versions d'une carte avec leur prix tendance (normale, reverse, foil…) ; seulement celles qui ont un prix. */
const finishes = (list) => list.filter(([, , v]) => Number.isFinite(v) && v > 0).map(([id, label, price]) => ({ id, label, price }));

const num = (v) => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? null : Number(v));

async function getJSON(url, retries = 3) {
  let res;
  try {
    res = await fetch(url, { headers: { Accept: 'application/json' } });
  } catch (e) {
    // Erreur réseau (ou 5xx sans en-têtes CORS, que le navigateur masque) : on retente
    if (retries > 0) { await new Promise((r) => setTimeout(r, 900)); return getJSON(url, retries - 1); }
    throw new Error('Service de prix injoignable. Vérifiez la connexion et réessayez.');
  }
  if (res.status >= 500 && retries > 0) {
    await new Promise((r) => setTimeout(r, 900));
    return getJSON(url, retries - 1);
  }
  if (res.status === 404) return null;
  if (res.status === 429) throw new Error('Trop de requêtes, réessayez dans quelques secondes.');
  if (!res.ok) throw new Error(`Le service de prix a répondu ${res.status}.`);
  return res.json();
}

/* ---------------- Magic (Scryfall) ---------------- */

function normalizeMagic(c) {
  const face = c.image_uris ? c : (c.card_faces && c.card_faces[0]) || {};
  const img = face.image_uris || {};
  const eur = num(c.prices?.eur);
  const foil = num(c.prices?.eur_foil);
  const prices = [];
  if (eur !== null) prices.push({ label: 'Prix tendance', value: eur, main: true });
  if (foil !== null) prices.push({ label: 'Prix tendance foil', value: foil, main: eur === null });
  const cmUrl = safeUrl(c.purchase_uris?.cardmarket, { game: 'magic', name: c.name });
  return {
    id: c.id,
    game: 'magic',
    name: c.printed_name && c.lang !== 'en' ? `${c.name} (${c.printed_name})` : c.name,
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
    typeLine: c.type_line || face.type_line || '',
    finishes: finishes([['normal', 'Normale', eur], ['foil', 'Foil', foil]]),
    trend: [], // Scryfall ne fournit qu'un prix instantané
  };
}

async function searchMagic(text) {
  let printsUrl = null;
  const named = await getJSON(`${SCRYFALL}/cards/named?fuzzy=${encodeURIComponent(text)}`);
  if (named?.object === 'card' && String(named.prints_search_uri).startsWith(`${SCRYFALL}/`)) {
    printsUrl = named.prints_search_uri;
  } else {
    // Nom en français (ou autre langue) : recherche multilingue puis retour au nom anglais
    const q = encodeURIComponent(text);
    const multi = await getJSON(`${SCRYFALL}/cards/search?q=${q}&include_multilingual=true&unique=cards`);
    const first = multi?.data?.[0];
    if (!first) return [];
    printsUrl = `${SCRYFALL}/cards/search?q=${encodeURIComponent(`!"${first.name}"`)}&unique=prints&order=released`;
  }
  const prints = await getJSON(printsUrl);
  return (prints?.data || []).slice(0, 60).map(normalizeMagic);
}

/* ---------------- Pokémon (pokemontcg.io) ---------------- */

const PKM_LABELS = [
  ['trendPrice', 'Prix tendance', true],
  ['averageSellPrice', 'Prix de vente moyen'],
  ['lowPrice', 'Prix le plus bas'],
  ['avg1', 'Moyenne 1 jour'],
  ['avg7', 'Moyenne 7 jours'],
  ['avg30', 'Moyenne 30 jours'],
  ['reverseHoloTrend', 'Tendance reverse holo'],
];

function normalizePokemon(c) {
  const p = c.cardmarket?.prices || {};
  const prices = [];
  for (const [key, label, main] of PKM_LABELS) {
    const v = num(p[key]);
    if (v !== null && (v > 0 || main)) prices.push({ label, value: v, main: !!main });
  }
  // Points du « cours » fournis par Cardmarket : moyennes 30 j, 7 j, 1 j, puis tendance
  const trend = [
    ['−30 j', num(p.avg30)],
    ['−7 j', num(p.avg7)],
    ['−1 j', num(p.avg1)],
    ['Tendance', num(p.trendPrice)],
  ].filter(([, v]) => v !== null && v > 0).map(([label, v]) => ({ label, v }));

  const main = num(p.trendPrice) || num(p.averageSellPrice) || num(p.avg7) || null;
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
    updatedAt: c.cardmarket?.updatedAt,
    prices,
    mainPrice: main,
    supertype: c.supertype,
    finishes: finishes([['normal', 'Normale', num(p.trendPrice)], ['reverse', 'Reverse holo', num(p.reverseHoloTrend)]]),
    trend,
  };
}

const PKM_SELECT = 'id,name,number,rarity,set,images,cardmarket,supertype';

async function pokemonQuery(q) {
  const url = `${POKEMON}/cards?q=${encodeURIComponent(q)}&orderBy=-set.releaseDate&pageSize=60&select=${PKM_SELECT}`;
  const data = await getJSON(url);
  return data?.data || [];
}

async function searchPokemon(text) {
  // la syntaxe de recherche de pokemontcg.io refuse certains caractères (\\, ", :, etc.)
  const clean = text.replace(/[^\p{L}\p{N} '.\-&]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  let cards = await pokemonQuery(`name:"${clean}"`);
  if (!cards.length) {
    // Repli : le mot le plus long avec un joker (gère les erreurs d'OCR en fin de nom)
    const word = clean.split(/\s+/).sort((a, b) => b.length - a.length)[0];
    if (word && word.length >= 3) cards = await pokemonQuery(`name:${word}*`);
  }
  return cards.map(normalizePokemon);
}

/* ---------------- Yu-Gi-Oh! (YGOPRODeck) ---------------- */
// Règles YGOPRODeck : pas d'affichage direct de leurs images (miniatures hébergées dans data/yugioh/),
// 20 requêtes/s au maximum : on ne les appelle que pour la carte scannée ou cherchée.

export const ygoImage = (imageId) => `data/yugioh/${imageId}.webp`;

function normalizeYugioh(c, imageId) {
  const cm = num(c.card_prices?.[0]?.cardmarket_price);
  const sets = c.card_sets || [];
  const img = imageId || c.card_images?.[0]?.id || c.id;
  return {
    id: String(c.id),
    game: 'yugioh',
    name: c.name,
    // le prix vaut pour la réédition la moins chère : on n'affiche donc pas une édition précise
    set: c.type,
    setCode: '',
    number: sets.length ? `${sets.length} édition${sets.length > 1 ? 's' : ''}` : '',
    rarity: '',
    priceFrom: true,
    image: ygoImage(img),
    imageLarge: ygoImage(img),
    imageId: String(img),
    cardmarketUrl: `https://www.cardmarket.com/fr/YuGiOh/Products/Search?searchString=${encodeURIComponent(c.name)}`,
    prices: cm ? [{ label: 'Cardmarket, à partir de (toutes éditions)', value: cm, main: true }] : [],
    mainPrice: cm || null,
    trend: [],
    editions: sets.map((e) => ({ name: e.set_name, code: e.set_code, rarity: e.set_rarity })),
  };
}

async function ygoQuery(params) {
  // YGOPRODeck répond 400 quand aucune carte ne correspond
  const res = await fetch(`${YGO}?${params}`, { headers: { Accept: 'application/json' } }).catch(() => null);
  if (!res) throw new Error('Service de prix injoignable. Vérifiez la connexion et réessayez.');
  if (res.status === 400) return [];
  if (!res.ok) throw new Error(`Le service de prix a répondu ${res.status}.`);
  return (await res.json()).data || [];
}

async function searchYugioh(text) {
  const q = encodeURIComponent(text);
  let cards = await ygoQuery(`fname=${q}&num=60&offset=0`);
  if (!cards.length) cards = await ygoQuery(`fname=${q}&language=fr&num=60&offset=0`); // nom français
  return cards.map((c) => normalizeYugioh(c));
}

/* ---------------- One Piece et Lorcana (base locale + price guide Cardmarket) ---------------- */
// Aucune API publique ne republie ces prix avec CORS : on sert avec l'appli la liste des cartes
// (data/<jeu>.json) et le « price guide » quotidien publié par Cardmarket (data/<jeu>-prices.json),
// relié carte par carte lors de la construction (tools/build-index.mjs).

const LOCAL = { onepiece: 'OnePiece', lorcana: 'Lorcana' };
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
      rows: base.cards.map(([id, name, set, number, idProduct]) => ({ id, name, set: base.sets[set], number, idProduct })),
    })).catch((e) => { delete localData[game]; throw e; });
  }
  return localData[game];
}

const fold = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const frDate = (d) => (d ? new Date(d).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' }) : '');

function normalizeLocal(game, r, data) {
  // [moyenne, plus bas, tendance, moy. 1 j, moy. 7 j, moy. 30 j, tendance foil]
  const p = (r.idProduct && data.prices[r.idProduct]) || [];
  const [avg, low, trendP, avg1, avg7, avg30, foil] = p.map(num);
  const prices = [];
  const add = (label, v, main) => { if (v !== null && v !== undefined && (v > 0 || main)) prices.push({ label, value: v, main: !!main }); };
  add('Prix tendance', trendP, true);
  add('Prix de vente moyen', avg);
  add('Prix le plus bas', low);
  add('Moyenne 1 jour', avg1);
  add('Moyenne 7 jours', avg7);
  add('Moyenne 30 jours', avg30);
  add('Tendance foil', foil);
  const trend = [['−30 j', avg30], ['−7 j', avg7], ['−1 j', avg1], ['Tendance', trendP]]
    .filter(([, v]) => v > 0).map(([label, v]) => ({ label, v }));
  const image = `data/${game}/${r.id}.webp`;
  // One Piece : le code (OP01-077) identifie la carte dans la recherche Cardmarket
  const q = game === 'onepiece' ? r.number.split(' ')[0] : r.name;
  return {
    id: r.id, game, name: r.name, set: r.set, setCode: '', number: r.number, rarity: '',
    image, imageLarge: image,
    cardmarketUrl: `https://www.cardmarket.com/fr/${LOCAL[game]}/Products/Search?searchString=${encodeURIComponent(q)}`,
    updatedAt: frDate(data.date) || undefined,
    prices,
    mainPrice: trendP || avg7 || avg || null,
    finishes: finishes([['normal', 'Normale', trendP], ['foil', 'Foil', foil]]),
    trend,
  };
}

async function searchLocal(game, text) {
  const data = await loadLocal(game);
  const q = fold(text);
  const words = q.split(' ').filter(Boolean);
  const code = text.trim().toUpperCase();
  const scored = [];
  for (const r of data.rows) {
    const name = fold(r.name);
    const byCode = r.number.toUpperCase().startsWith(code);
    // tous les mots tapés doivent apparaître (« mickey tailor », « luffy », « OP01-120 »)
    if (!byCode && !words.every((w) => name.includes(w))) continue;
    const s = byCode || name === q ? 0 : name.startsWith(q) ? 1
      : words.every((w) => (' ' + name).includes(' ' + w)) ? 2 : 3;
    scored.push([s + (/parall/.test(r.number) ? 0.5 : 0), r]); // version de base avant les parallèles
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
  const res = await getJSON(`${POKEMON}/cards/${encodeURIComponent(id)}?select=${PKM_SELECT}`);
  return res?.data ? normalizePokemon(res.data) : null;
}
