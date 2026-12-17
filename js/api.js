// Accès aux prix Cardmarket.
// Cardmarket n'ouvre plus son API aux nouveaux développeurs : on passe par deux
// API publiques gratuites qui republient les prix Cardmarket (en euros) :
//  - Magic : Scryfall (prices.eur / eur_foil viennent de Cardmarket)
//  - Pokémon : pokemontcg.io (champ cardmarket.prices)
// Les deux renvoient aussi le lien direct vers la fiche Cardmarket.

const SCRYFALL = 'https://api.scryfall.com';
const POKEMON = 'https://api.pokemontcg.io/v2';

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
  const cmUrl = c.purchase_uris?.cardmarket
    || `https://www.cardmarket.com/fr/Magic/Products/Search?searchString=${encodeURIComponent(c.name)}`;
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
    trend: [], // Scryfall ne fournit qu'un prix instantané
  };
}

async function searchMagic(text) {
  let printsUrl = null;
  const named = await getJSON(`${SCRYFALL}/cards/named?fuzzy=${encodeURIComponent(text)}`);
  if (named?.object === 'card') {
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
    cardmarketUrl: c.cardmarket?.url
      || `https://www.cardmarket.com/fr/Pokemon/Products/Search?searchString=${encodeURIComponent(c.name)}`,
    updatedAt: c.cardmarket?.updatedAt,
    prices,
    mainPrice: main,
    trend,
  };
}

const PKM_SELECT = 'id,name,number,rarity,set,images,cardmarket';

async function pokemonQuery(q) {
  const url = `${POKEMON}/cards?q=${encodeURIComponent(q)}&orderBy=-set.releaseDate&pageSize=60&select=${PKM_SELECT}`;
  const data = await getJSON(url);
  return data?.data || [];
}

async function searchPokemon(text) {
  const clean = text.replace(/"/g, '').trim();
  let cards = await pokemonQuery(`name:"${clean}"`);
  if (!cards.length) {
    // Repli : le mot le plus long avec un joker (gère les erreurs d'OCR en fin de nom)
    const word = clean.split(/\s+/).sort((a, b) => b.length - a.length)[0];
    if (word && word.length >= 3) cards = await pokemonQuery(`name:${word}*`);
  }
  return cards.map(normalizePokemon);
}

/* ---------------- API publique ---------------- */

export async function searchCards(game, text) {
  if (!text || text.trim().length < 2) return [];
  return game === 'magic' ? searchMagic(text.trim()) : searchPokemon(text.trim());
}

export async function fetchCard(game, id) {
  if (game === 'magic') {
    const c = await getJSON(`${SCRYFALL}/cards/${encodeURIComponent(id)}`);
    return c ? normalizeMagic(c) : null;
  }
  const res = await getJSON(`${POKEMON}/cards/${encodeURIComponent(id)}?select=${PKM_SELECT}`);
  return res?.data ? normalizePokemon(res.data) : null;
}
