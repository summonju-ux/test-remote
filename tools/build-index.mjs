// Construit la base de reconnaissance visuelle d'un jeu.
//   node build-index.mjs pokemon [--limit 300]
//   node build-index.mjs magic   [--limit 300]
// Sorties : ../data/<jeu>.bin  (empreintes, WORDS × uint32 little-endian par carte)
//           ../data/<jeu>.json (métadonnées compactes, même ordre : voir compact())
// Reprise possible : les empreintes déjà calculées sont gardées dans ../data/.cache-<jeu>.jsonl

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import sharp from 'sharp';
import { cardHash, CARD_W, CARD_H, WORDS } from '../js/hash.js';
import { getGuide } from './cm-guide.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(here, '..', 'data');
const game = process.argv[2];
const limitArg = process.argv.indexOf('--limit');
const LIMIT = limitArg > 0 ? Number(process.argv[limitArg + 1]) : Infinity;
const CONCURRENCY = 24;
const UA = { 'User-Agent': 'CardScanIndexer/1.0', Accept: '*/*' };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url, type = 'json', tries = 5) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { headers: UA });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return type === 'json' ? await res.json() : Buffer.from(await res.arrayBuffer());
    } catch (e) {
      if (i >= tries) throw new Error(`${url}: ${e.message}`);
      await sleep(500 * 2 ** i);
    }
  }
}

/* ---------- Listes de cartes ---------- */

async function listPokemon() {
  const base = 'https://raw.githubusercontent.com/PokemonTCG/pokemon-tcg-data/master';
  const sets = await get(`${base}/sets/en.json`);
  sets.sort((a, b) => b.releaseDate.localeCompare(a.releaseDate)); // récentes d'abord
  const cards = [];
  for (const s of sets) {
    const list = (await get(`${base}/cards/en/${s.id}.json`)) || [];
    for (const c of list) {
      if (!c.images?.small) continue;
      const num = s.printedTotal ? `${c.number}/${s.printedTotal}` : c.number;
      cards.push({ id: c.id, meta: [c.id, c.name, s.name, num, c.images.small], img: c.images.small });
    }
  }
  return cards;
}

async function listMagic() {
  const bulk = await get('https://api.scryfall.com/bulk-data/unique-artwork');
  let all;
  if (bulk.download_uri) all = await get(bulk.download_uri);
  else {
    const gz = await get(bulk.jsonl_download_uri, 'buffer');
    all = zlib.gunzipSync(gz).toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  }
  const skip = new Set(['art_series', 'emblem', 'vanguard', 'planar', 'scheme']);
  const cards = [];
  all.sort((a, b) => (b.released_at || '').localeCompare(a.released_at || ''));
  for (const c of all) {
    if (c.digital || skip.has(c.layout)) continue;
    const img = c.image_uris?.small || c.card_faces?.[0]?.image_uris?.small;
    if (!img) continue;
    cards.push({ id: c.id, meta: [c.id, c.name, c.set_name, c.collector_number, img], img });
  }
  return cards;
}

async function listYugioh() {
  // YGOPRODeck : toutes les cartes en une requête (à garder en local, cf. leurs règles d'usage)
  const { data } = await get('https://db.ygoprodeck.com/api/v7/cardinfo.php');
  const cards = [];
  for (const c of data) {
    if (c.frameType === 'skill' || c.name === '???') continue; // « Skill » du Speed Duel, cartes pas encore révélées
    const firstSet = c.card_sets?.[0];
    for (const im of c.card_images || []) {
      cards.push({
        id: String(im.id),
        meta: [String(c.id), c.name, c.type, firstSet?.set_code || '', im.id === c.id ? null : String(im.id)],
        img: im.image_url_small,
        thumb: String(im.id),
      });
    }
  }
  return cards;
}

/* ---------- One Piece et Lorcana : cartes + prix du « price guide » public de Cardmarket ---------- */

const CM = 'https://downloads.s3.cardmarket.com/productCatalog';
const CM_GAME = { onepiece: 18, lorcana: 19, riftbound: 22 };
const sleepy = () => sleep(120); // rester poli avec les API

/**
 * Relie chaque carte (illustration) à son produit Cardmarket.
 * cards : [{ key, set, order, usd? }] — key : identifiant commun (code One Piece, « Nom - Version » Lorcana)
 * products : [{ idProduct, key, idExpansion, price }]
 * 1) chaque extension source est associée à une extension Cardmarket qui partage ses cartes. Cardmarket en a souvent
 *    deux (anglaise et japonaise) avec les mêmes cartes : on garde celle dont les cotes suivent la cote US de la source ;
 * 2) dans une extension, versions d'une même carte ↔ produits par rang de prix (voir align), sinon par ordre d'ajout.
 * Mieux vaut pas de prix qu'un prix d'une autre version.
 */
const MAX_GAP = Math.log(5); // écart de cote maximal entre la source (USD) et Cardmarket (€) pour une même version
const gapOf = (usd, eur) => Math.abs(Math.log(Math.max(usd, 0.25)) - Math.log(Math.max(eur, 0.25))); // sous 0,25 : prix plancher
/** Associe versions (triées par cote US) et produits (triés par cote €) sans croiser les rangs ; laisse de côté ce qui ne colle pas. */
function align(g, prods) {
  const a = [...g].sort((x, y) => x.usd - y.usd), b = [...prods].sort((x, y) => x.price - y.price);
  const n = a.length, m = b.length, cost = Array.from({ length: n + 1 }, () => new Float64Array(m + 1)), how = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1));
  for (let x = 1; x <= n; x++) { cost[x][0] = x * MAX_GAP; how[x][0] = 1; }
  for (let x = 1; x <= n; x++) for (let y = 1; y <= m; y++) {
    const pair = cost[x - 1][y - 1] + gapOf(a[x - 1].usd, b[y - 1].price), skipA = cost[x - 1][y] + MAX_GAP, skipB = cost[x][y - 1];
    const best = Math.min(pair, skipA, skipB);
    cost[x][y] = best; how[x][y] = best === pair ? 0 : best === skipA ? 1 : 2;
  }
  const out = [];
  for (let x = n, y = m; x > 0;) {
    if (y > 0 && how[x][y] === 0) { out.push([a[x - 1], b[y - 1]]); x--; y--; } else if (y === 0 || how[x][y] === 1) x--; else y--;
  }
  return out;
}
/** Nom comparable d'une source à l'autre : sans accents, tirets, apostrophes ni ponctuation (Cardmarket : « Fix‐It Felix », « Ursula's »). */
const plain = (n) => String(n).split(' // ')[0].normalize('NFD').toLowerCase().replace(/[^a-z0-9]/g, '');
const median = (l) => (l.length ? [...l].sort((a, b) => a - b)[l.length >> 1] : null);
function linkProducts(cards, products) {
  const byExp = new Map();
  for (const p of products) {
    if (!byExp.has(p.idExpansion)) byExp.set(p.idExpansion, new Map());
    const m = byExp.get(p.idExpansion);
    if (!m.has(p.key)) m.set(p.key, []);
    m.get(p.key).push(p);
  }
  for (const m of byExp.values()) for (const list of m.values()) list.sort((a, b) => a.idProduct - b.idProduct);
  const bySet = new Map();
  for (const c of cards) {
    if (!bySet.has(c.set)) bySet.set(c.set, []);
    bySet.get(c.set).push(c);
  }
  const stats = { cartes: cards.length, reliees: 0, ambigues: 0, sansProduit: 0, retirees: 0 };
  const used = new Set();
  for (const [set, list] of bySet) {
    const groups = new Map();
    for (const c of list) { if (!groups.has(c.key)) groups.set(c.key, []); groups.get(c.key).push(c); }
    for (const g of groups.values()) g.sort((a, b) => a.order - b.order);
    const cover = [...byExp].map(([exp, m]) => ({ exp, m, n: [...groups.keys()].filter((k) => m.has(k)).length })).sort((a, b) => b.n - a.n);
    // moins de 40 % des cartes en commun : autre produit (sinon une réédition prendrait le prix d'une autre série)
    if (!cover.length || cover[0].n < Math.max(Math.min(3, groups.size), 0.4 * groups.size)) { stats.sansProduit += list.length; continue; }
    // écart médian des cotes de chaque extension candidate (au moins 85 % des cartes de la meilleure)
    const cand = cover.filter((c) => c.n >= 0.85 * cover[0].n).map((c) => {
      let gaps = [];
      // petits decks : presque tout vaut moins de 0,50 $, on compare alors dès 0,10 $
      for (const min of [0.5, 0.1]) if (gaps.length < 5) { gaps = []; for (const [k, g] of groups) {
        const prods = (c.m.get(k) || []).filter((p) => p.price > 0), known = g.filter((x) => x.usd >= min);
        if (prods.length && known.length) for (const [x, p] of align(known, prods)) gaps.push(Math.abs(Math.log(x.usd / p.price)));
        if (known.length && !prods.length) gaps.push(MAX_GAP);
      } }
      return { ...c, gap: gaps.length >= 5 ? median(gaps) : null };
    });
    const priced = cand.filter((c) => c.gap !== null).sort((a, b) => a.gap - b.gap);
    const pick = priced[0] || cand[0];
    if (cand.length > 1) console.log(`  ${set} : ${cand.map((c) => `${c.exp}${c === pick ? '*' : ''} (${c.n}, écart ${c.gap === null ? '?' : `×${Math.exp(c.gap).toFixed(2)}`})`).join(' / ')}`);
    for (const [k, g] of groups) {
      const prods = pick.m.get(k);
      if (!prods) { stats.sansProduit += g.length; continue; }
      const sold = prods.filter((p) => p.price > 0);
      const link = (c, p) => { c.idProduct = p.idProduct; used.add(p.idProduct); stats.reliees++; };
      if (g.every((c) => c.usd > 0) && sold.length) {
        const pairs = align(g, sold);
        for (const [c, p] of pairs) link(c, p);
        stats.ambigues += g.length - pairs.length;
      } else if (g.length === prods.length) g.forEach((c, i) => link(c, prods[i]));
      else { link(g[0], prods[0]); stats.ambigues += g.length - 1; }
    }
    // Contrôle avec la cote US de la source : trop d'écarts aberrants dans l'extension -> tout le lien est retiré.
    const priceOf = new Map(); for (const ps of pick.m.values()) for (const p of ps) priceOf.set(p.idProduct, p.price);
    const bad = (c) => { const e = priceOf.get(c.idProduct); return e > 0 && (e / c.usd > 8 || c.usd / e > 8); };
    const checkable = list.filter((c) => c.idProduct && c.usd >= 1);
    const dropSet = checkable.length >= 3 && checkable.filter(bad).length / checkable.length > 1 / 3;
    for (const c of list) {
      if (c.idProduct && (dropSet || (c.usd >= 1 && bad(c)))) { delete c.idProduct; stats.reliees--; stats.retirees++; }
    }
  }
  console.log('Appariement Cardmarket :', JSON.stringify(stats));
}

async function cmProducts(game, keyOf) {
  const { products } = await get(`${CM}/productList/products_singles_${CM_GAME[game]}.json`);
  const { priceGuides } = await get(`${CM}/priceGuide/price_guide_${CM_GAME[game]}.json`);
  const price = new Map(priceGuides.map((p) => [p.idProduct, p.trend || p.avg || p['trend-foil'] || 0]));
  return products.map((p) => ({ idProduct: p.idProduct, idExpansion: p.idExpansion, key: keyOf(p.name), price: price.get(p.idProduct) }))
    .filter((p) => p.key);
}

// Une même série a parfois deux noms chez la source (« Kamis Island », « Kami's Island ») : un seul par code
const OP_SETS = { 'OP14-EB04': 'The Azure Sea\'s Seven', 'OP15-EB04': 'Adventure on Kami\'s Island', 'OP-17': 'The World\'s Strongest Warriors' };
// Version d'une carte, d'après le nom donné par la source ; la première qui correspond l'emporte
const OP_VERSIONS = [[/manga/i, 'manga'], [/wanted poster/i, 'avis de recherche'], [/^SPR?$/, 'SP'], [/^TR$/, 'TR'], [/super.*alt|red super|heroine leader/i, 'super parallèle'],
  [/^(gold|gem|silver)|gold.?stamped/i, 'spéciale'], [/alternate art|^parallel$|pandaman|kentaro/i, 'parallèle'], [/pirate foil/i, 'foil Pirate'], [/jolly roger/i, 'foil Jolly Roger'],
  [/textured/i, 'foil texturé'], [/full art/i, 'full art'], [/dash pack/i, 'Dash Pack'], [/box topper/i, 'box topper']];
export async function listOnePiece() {
  const all = [];
  for (const ep of ['allSetCards', 'allSTCards']) { all.push(...(await get(`https://optcgapi.com/api/${ep}/`)) || []); await sleepy(); }
  const seen = new Set();
  const cards = [];
  const names = new Map(); // code de série -> nom le plus fréquent
  for (const c of all) { const m = names.get(c.set_id) || names.set(c.set_id, new Map()).get(c.set_id); m.set(c.set_name, (m.get(c.set_name) || 0) + 1); }
  const setName = (id) => OP_SETS[id] || [...names.get(id)].sort((a, b) => b[1] - a[1])[0][0];
  for (const c of all) {
    if (!c.card_image || seen.has(c.card_image_id)) continue;
    seen.add(c.card_image_id);
    // le code de l'image prime : la source se trompe parfois de code (OP09-051_p2, « Buggy (051) », rangé sous OP05-067)
    const code = /^([A-Z]+\d*-\d{3})(?:[_-]|$)/.exec(c.card_image_id)?.[1] || c.card_set_id;
    const v = /[_-][pP](\d+)$/.exec(c.card_image_id), r = /[_-]r(\d+)$/.exec(c.card_image_id);
    const tags = [...String(c.card_name).matchAll(/\(([^)]*)\)/g)].map((m) => m[1].trim());
    const version = OP_VERSIONS.find(([re]) => tags.some((t) => re.test(t)))?.[1] || (v && !tags.some((t) => /reprint/i.test(t)) ? 'parallèle' : '');
    const name = c.card_name.replace(/\s*\([^)]*\)/g, '').replace(/\s+-\s+[A-Z]{1,4}\d{0,3}-\d{2,3}\s*$/, '').trim();
    cards.push({
      id: c.card_image_id, key: code, set: c.set_id, order: v ? Number(v[1]) : r ? 0.1 * Number(r[1]) : 0,
      name, setName: setName(c.set_id), code: c.set_id.replace(/^([A-Z]+)-(\d)/, '$1$2'), number: code + (version ? ` (${version})` : ''),
      img: c.card_image, thumb: c.card_image_id, usd: c.market_price,
    });
  }
  // « Roronoa Zoro (OP01-001) » -> OP01-001
  linkProducts(cards, await cmProducts('onepiece', (n) => /\(([A-Z0-9]+-[A-Z0-9]+)\)\s*$/.exec(n)?.[1]));
  const out = cards.map((c) => ({ ...c, meta: Object.assign([c.id, c.name, c.setName, c.number, null, c.idProduct || null], { code: c.code }) }));
  return out.concat((await listDon()).map((c) => { c.meta[2] = Object.values(OP_SETS).find((n) => n.replace(/'/g, '') === c.meta[2].replace(/'/g, '')) || c.meta[2].replace(/^[A-Z]+\d+: /, ''); return c; }));
}

/**
 * Cartes DON!! (187 versions : starters, boosters, promos, dorées…). Pas de code de carte : on ne les relie pas
 * à Cardmarket (noms trop différents, mieux vaut pas de prix qu'un prix d'une autre version) ; la cote US de
 * la source (TCGplayer) est gardée. extra = [nom du fichier image chez la source, cote USD, date de la cote].
 */
async function listDon() {
  const list = (await get('https://optcgapi.com/api/allDonCards/')) || [];
  const seen = new Set();
  const cards = [];
  for (const c of list) {
    const file = String(c.card_image || '').split('/media/static/Card_Images/')[1];
    if (!file || !/^[\w\-.%]+\.(jpg|png|webp)$/i.test(file) || seen.has(c.card_image_id)) continue;
    seen.add(c.card_image_id);
    // « DON!! Card (Sanji) » -> « DON!! (Sanji) » ; « DON!! Card // Green Compass » -> « DON!! (Green Compass) »
    const name = String(c.card_name).replace(/^DON!!\s*Card\b\s*/i, 'DON!! ').replace(/\/\/\s*(.+)$/, '($1)').replace(/\s+/g, ' ').trim();
    const usd = Number(c.market_price) > 0 ? Number(c.market_price) : 0;
    cards.push({
      id: c.card_image_id, name, setName: c.set_name || 'DON!!', number: 'DON!!', img: c.card_image, thumb: c.card_image_id,
      meta: [c.card_image_id, name, c.set_name || 'DON!!', 'DON!!', null, null, [file, usd, c.date_scraped || '']],
    });
  }
  console.log(`DON!! : ${cards.length} cartes`);
  return cards;
}

export async function listLorcana() {
  const { results: sets } = await get('https://api.lorcast.com/v0/sets');
  const cards = [];
  for (const s of sets) {
    const list = (await get(`https://api.lorcast.com/v0/sets/${encodeURIComponent(s.code)}/cards`)) || [];
    await sleepy();
    for (const c of list) {
      const img = c.image_uris?.digital?.small;
      if (!img) continue;
      const full = c.version ? `${c.name} - ${c.version}` : c.name;
      cards.push({
        id: c.id, key: plain(full).replace(/^russelfinding/, 'russellfinding'), set: s.code, order: parseInt(c.collector_number, 10) || 0,
        name: full, setName: s.name, number: c.collector_number, img, thumb: c.id, usd: Number(c.prices?.usd) || Number(c.prices?.usd_foil) || null,
      });
    }
  }
  linkProducts(cards, await cmProducts('lorcana', plain));
  return cards.map((c) => ({ ...c, meta: [c.id, c.name, c.setName, c.number, null, c.idProduct || null] }));
}

/**
 * Riftbound : liste officielle de la galerie Riot (republiée en JSON, licence MIT :
 * github.com/slimtreble/Riftbound-card-data). Cardmarket nomme les légendes « Champion, Titre » et les
 * sorts signature par leur seul nom : on cherche donc la clé (nom, nom de base, nom sans « (XX) », titre de
 * légende) qui existe chez Cardmarket. Variantes (illustration alternative « a », signée « * ») : même clé,
 * reliées par ordre d'ajout dans l'extension (voir linkProducts).
 */
export async function listRiftbound() {
  const src = (await get('https://cdn.jsdelivr.net/gh/slimtreble/Riftbound-card-data@HEAD/cards.json')) || [];
  const { products } = await get(`${CM}/productList/products_singles_${CM_GAME.riftbound}.json`);
  const { priceGuides } = await get(`${CM}/priceGuide/price_guide_${CM_GAME.riftbound}.json`);
  const price = new Map(priceGuides.map((p) => [p.idProduct, p.trend || p.avg || p['trend-foil'] || 0]));
  const low = (x) => String(x || '').toLowerCase().replace(/[’`]/g, "'").replace(/\s+/g, ' ').trim();
  const cmNames = new Set(products.map((p) => low(p.name)));
  const byPlain = new Map([...cmNames].map((n) => [plain(n), n])); // « Ziggs, Short-Fused » / « Ziggs, Short Fused »
  const byTitle = new Map(); // « daughter of the void » -> « kai'sa, daughter of the void » (si unique)
  for (const n of cmNames) { const i = n.indexOf(', '); if (i > 0) { const t = n.slice(i + 2); byTitle.set(t, byTitle.has(t) ? null : n); } }
  const keyOf = (c) => {
    for (const k of [c.name, c.baseName, String(c.name).replace(/\s*\([^)]*\)\s*$/, '')].map(low)) if (cmNames.has(k)) return k;
    return byTitle.get(low(c.name)) || byPlain.get(plain(c.name)) || byTitle.get(low(c.name).replace(/, starter$/, '')) || low(c.name);
  };
  const cards = [];
  for (const c of src) {
    if (!/^[a-z0-9-]{3,40}$/.test(String(c.id)) || !/^https:\/\/cmsassets\.rgpub\.io\//.test(String(c.imageUrl))) continue;
    const key = keyOf(c);
    const name = c.type === 'Legend' && key.endsWith(`, ${low(c.name)}`) ? products.find((p) => low(p.name) === key).name : c.name;
    const variant = c.isSigned ? ' (signée)' : c.isAltArt ? ' (alternative)' : '';
    cards.push({
      id: c.id, key, set: c.set, order: (/-SP\d/i.test(String(c.publicCode)) ? 1e5 : 0) + (Number(c.collectorNumber) || 0) * 4 + (c.isAltArt ? 1 : 0) + (c.isSigned ? 2 : 0),
      name, setName: c.setName, number: String(c.publicCode || '').replace(/\/\d+$/, '') + variant,
      img: c.imageUrl, thumb: c.id, landscape: c.orientation === 'landscape',
    });
  }
  linkProducts(cards, products.map((p) => ({ idProduct: p.idProduct, idExpansion: p.idExpansion, key: low(p.name), price: price.get(p.idProduct) })));
  // extensions dans l'ordre de sortie (la source les range par nom) : date d'arrivée des cartes chez Cardmarket
  const added = new Map(products.map((p) => [p.idProduct, String(p.dateAdded || '')]));
  const first = new Map();
  for (const c of cards) { const d = added.get(c.idProduct); if (d && (!first.has(c.set) || d < first.get(c.set))) first.set(c.set, d); }
  cards.sort((a, b) => (first.get(a.set) || '9').localeCompare(first.get(b.set) || '9') || a.order - b.order);
  return cards.map((c) => ({ ...c, meta: [c.id, c.name, c.setName, c.number, null, c.idProduct || null] }));
}

/**
 * Prix Cardmarket du jour pour les produits reliés (fichier séparé, rafraîchissable seul : build-prices.mjs).
 * Ligne par produit : [moyenne, plus bas, tendance, moy. 1 j, moy. 7 j, moy. 30 j, tendance foil]
 * Pokémon : la 7e colonne est la tendance « reverse holo », suivie de [moyenne, plus bas, moy. 1 j, moy. 7 j,
 * moy. 30 j] reverse holo — seulement pour les produits de `reverse` (cartes qui existent en reverse holo).
 * Les colonnes vides en fin de ligne sont omises.
 */
const PRICE_GAME = { pokemon: 6, onepiece: 18, lorcana: 19, riftbound: 22 };
export async function writePrices(game, ids, reverse = []) {
  const { createdAt, priceGuides } = await getGuide(PRICE_GAME[game]); // copie du jour partagée avec build-sealed / build-history
  if (!createdAt || !Array.isArray(priceGuides)) throw new Error(`${game} : price guide illisible`);
  const want = new Set(ids);
  const rev = new Set(reverse);
  const v = (x) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? Math.round(x * 100) / 100 : null);
  const prices = {};
  for (const p of priceGuides) {
    if (!want.has(p.idProduct)) continue;
    const row = [p.avg, p.low, p.trend, p.avg1, p.avg7, p.avg30].map(v);
    if (game === 'pokemon') {
      if (rev.has(p.idProduct)) row.push(...[p['trend-holo'], p['avg-holo'], p['low-holo'], p['avg1-holo'], p['avg7-holo'], p['avg30-holo']].map(v));
    } else row.push(v(p['trend-foil']));
    while (row.length && row[row.length - 1] === null) row.pop();
    if (row.length) prices[p.idProduct] = row;
  }
  const date = createdAt.slice(0, 10);
  fs.writeFileSync(path.join(DATA, `${game}-prices.json`), JSON.stringify({ date, prices }));
  console.log(`${game} : prix Cardmarket du ${date}, ${Object.keys(prices).length}/${want.size} produits`);
  return date;
}

/* ---------- Empreintes ---------- */

async function hashImage(buf, landscape = false) {
  const { data } = await sharp(buf).rotate(landscape ? 90 : 0) // champs de bataille Riftbound : à l'horizontale
    .flatten({ background: '#808080' })
    .resize(CARD_W, CARD_H, { fit: 'fill' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return Array.from(cardHash(new Uint8ClampedArray(data.buffer, data.byteOffset, data.length)));
}

/**
 * Format compact (voir js/recognizer.js, expandCard) :
 *   sets  : noms d'extensions, référencés par index
 *   cards : [id, nom, indexExtension, numéro, image?]
 *   image : absente = déduite de l'id ; 1 = images.scrydex.com ; sinon URL complète
 *           (Yu-Gi-Oh! : id de l'illustration alternative ; miniature dans data/yugioh/<id>.webp)
 *   One Piece / Lorcana : [id, nom, ext, numéro, idProduit Cardmarket?] ; prix dans data/<jeu>-prices.json
 */
function compact(metas) {
  const sets = [], setIdx = new Map(), codes = [];
  const cards = metas.map((meta) => {
    const [id, name, set, number, img, idProduct, extra] = meta;
    if (!setIdx.has(set)) { setIdx.set(set, sets.length); sets.push(set); }
    if (meta.code) codes[setIdx.get(set)] ||= meta.code; // One Piece : code de la série (« PRB01 »)
    const row = [id, name, setIdx.get(set), number];
    if (CM_GAME[game]) { // miniature : data/<jeu>/<id>.webp
      if (idProduct || extra) row.push(idProduct || 0);
      if (extra) row.push(...extra); // DON!! : [fichier image source, cote USD, date]
      return row;
    }
    if (game === 'yugioh') { if (img) row.push(img); return row; } // img = id d'illustration alternative
    const cut = id.lastIndexOf('-');
    const derived = game === 'magic'
      ? `https://cards.scryfall.io/small/front/${id[0]}/${id[1]}/${id}.jpg`
      : `https://images.pokemontcg.io/${id.slice(0, cut)}/${id.slice(cut + 1)}.png`;
    if (img.split('?')[0] !== derived) row.push(img === `https://images.scrydex.com/pokemon/${id}/small` ? 1 : img);
    return row;
  });
  return { game, built: new Date().toISOString().slice(0, 10), words: WORDS, count: cards.length, sets, ...(codes.length ? { codes: sets.map((_, i) => codes[i] || '') } : {}), cards };
}

async function main() {
  if (!['pokemon', 'magic', 'yugioh', 'onepiece', 'lorcana', 'riftbound'].includes(game)) throw new Error('Usage : node build-index.mjs pokemon|magic|yugioh|onepiece|lorcana|riftbound [--limit N]');
  fs.mkdirSync(DATA, { recursive: true });
  console.log(`Liste des cartes ${game}…`);
  const lists = { pokemon: listPokemon, magic: listMagic, yugioh: listYugioh, onepiece: listOnePiece, lorcana: listLorcana, riftbound: listRiftbound };
  let cards = await lists[game]();
  cards = cards.slice(0, LIMIT);
  console.log(`${cards.length} cartes à indexer`);

  const cacheFile = path.join(DATA, `.cache-${game}.jsonl`);
  const cache = new Map();
  if (fs.existsSync(cacheFile)) {
    for (const line of fs.readFileSync(cacheFile, 'utf8').split('\n')) {
      if (!line) continue;
      const [id, img, h] = JSON.parse(line);
      cache.set(id, { img, h });
    }
  }
  const out = fs.createWriteStream(cacheFile, { flags: 'a' });

  // Yu-Gi-Oh! : YGOPRODeck interdit l'affichage direct de ses images ; on héberge de petites miniatures
  const THUMBS = path.join(DATA, game);
  const HOSTED = ['yugioh', 'onepiece', 'lorcana', 'riftbound'].includes(game);
  const HD = game === 'riftbound' ? path.join(DATA, `${game}-hd`) : null; // image nette (fiche), faite au passage
  if (HD) fs.mkdirSync(HD, { recursive: true }); // miniatures hébergées avec l'appli
  if (HOSTED) fs.mkdirSync(THUMBS, { recursive: true });
  // les identifiants viennent d'API tierces : on refuse tout ce qui pourrait sortir du dossier
  const thumbPath = (c) => {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(String(c.thumb))) throw new Error(`Identifiant de miniature refusé : ${c.thumb}`);
    const p = path.resolve(THUMBS, `${c.thumb}.webp`);
    if (!p.startsWith(path.resolve(THUMBS) + path.sep)) throw new Error(`Chemin refusé : ${p}`);
    return p;
  };
  const invalid = cards.filter((c) => c.thumb && !/^[A-Za-z0-9_-]{1,80}$/.test(String(c.thumb)));
  if (invalid.length) {
    console.warn(`  ${invalid.length} carte(s) ignorée(s) : identifiant non sûr (${invalid.slice(0, 3).map((c) => c.thumb).join(', ')})`);
    cards = cards.filter((c) => !invalid.includes(c));
  }
  const CONC = HOSTED ? 8 : CONCURRENCY; // rester poli avec les petits hébergeurs d'images

  let next = 0, done = 0, failed = 0;
  const t0 = Date.now();
  async function worker() {
    while (next < cards.length) {
      const c = cards[next++];
      const hit = cache.get(c.id);
      const hdPath = HD && c.thumb ? thumbPath(c).replace(THUMBS, HD).replace(/\.webp$/, '.avif') : null;
      if (hit && hit.img === c.img && (!c.thumb || fs.existsSync(thumbPath(c))) && (!hdPath || fs.existsSync(hdPath))) { c.hash = hit.h; done++; continue; }
      try {
        let buf = await get(c.img, 'buffer');
        // champ de bataille fourni debout par la source (Spiritforged) : remis à l'horizontale comme les autres
        if (buf && c.landscape) { const m = await sharp(buf).metadata(); if (m.width < m.height) buf = await sharp(buf).rotate(90).png().toBuffer(); }
        if (buf) {
          c.hash = await hashImage(buf, c.landscape);
          out.write(JSON.stringify([c.id, c.img, c.hash]) + '\n');
          if (c.thumb) await sharp(buf).resize(c.landscape ? 140 : 100).webp({ quality: 45 }).toFile(thumbPath(c));
          if (hdPath) await sharp(buf).resize(c.landscape ? 560 : 400).avif({ quality: 45, effort: 2 }).toFile(hdPath);
        }
      } catch (e) { failed++; console.warn(`  échec ${c.id}: ${e.message}`); }
      if (++done % 500 === 0) {
        const rate = done / ((Date.now() - t0) / 1000);
        console.log(`  ${done}/${cards.length} (${rate.toFixed(0)}/s, ${failed} échecs)`);
      }
    }
  }
  await Promise.all(Array.from({ length: CONC }, worker));
  await new Promise((r) => out.end(r));

  const ok = cards.filter((c) => c.hash);
  const bin = new Uint32Array(ok.length * WORDS);
  ok.forEach((c, i) => bin.set(c.hash, i * WORDS));
  fs.writeFileSync(path.join(DATA, `${game}.bin`), Buffer.from(bin.buffer)); // little-endian (x86/arm)
  fs.writeFileSync(path.join(DATA, `${game}.json`), JSON.stringify(compact(ok.map((c) => c.meta))));
  if (CM_GAME[game]) await writePrices(game, ok.map((c) => c.idProduct).filter(Boolean));
  console.log(`Terminé : ${ok.length} cartes indexées, ${failed} échecs.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e); process.exit(1); });
