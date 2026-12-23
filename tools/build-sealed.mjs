// Catalogue des produits scellés (coffrets, displays, boosters, decks…) avec leur prix Cardmarket.
//   NODE_USE_ENV_PROXY=1 node build-sealed.mjs [pokemon|magic|yugioh|onepiece|lorcana|riftbound …]   (sans argument : les 6 jeux)
// Sources (fichiers publics Cardmarket, mis à jour chaque jour) :
//   productCatalog/productList/products_nonsingles_<n>.json  (produits hors cartes à l'unité)
//   productCatalog/priceGuide/price_guide_<n>.json          (prix de tous les produits du jeu)
// Sortie : ../data/sealed-<jeu>.json
//   { date: 'AAAA-MM-JJ' (price guide), source, categories: [categoryName…],
//     products: [[idProduct, nom, indexCatégorie, tendance, moy7j, moy30j, plusBas, 'AAAA-MM' (ajout Cardmarket), moyenne, idExpansion]] }
//   idExpansion : extension Cardmarket, relie le produit à son visuel (data/sealed-art.json, build-sealed-art.mjs)
// Remarques :
//   - Cardmarket ne publie PAS de moyennes 7 j / 30 j pour les produits scellés (toujours null à ce jour) :
//     les colonnes sont gardées (null) au cas où elles apparaîtraient ; la colonne « moyenne » (avg, prix de
//     vente moyen) est ajoutée en dernier.
//   - Exclus : lots de cartes en vrac, tickets d'évènements, pièces (Pokémon Coins), produits d'autres jeux
//     (« Miscellaneous »), sets complets de cartes à l'unité (« Common Set », « Full Set »…), produits sans aucun prix.
//   - Taille : ~0,2 à 0,5 Mo par jeu, sans filtre de date (la limite de 1,5 Mo n'est pas atteinte ; MAX_BYTES la vérifie).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getGuide } from './cm-guide.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(here, '..', 'data');
const CM = 'https://downloads.s3.cardmarket.com/productCatalog';
const CM_GAME = { magic: 1, yugioh: 3, pokemon: 6, onepiece: 18, lorcana: 19, riftbound: 22 };
const UA = { 'User-Agent': 'CardScanIndexer/1.0', Accept: 'application/json' };
const MAX_BYTES = 1.5e6;

/** Catégories Cardmarket à ignorer (pas des produits scellés de cartes). */
const EXCLUDE_CAT = /Event Tickets|\bLots?\b|Coins|Miscellaneous/i;
/** Catégories de « sets » : surtout des sets de cartes à l'unité ; on n'y garde que les vrais produits scellés. */
const SET_CAT = /^(MtG Set|PCG Set|Lorcana Sets)$/;
const SET_KEEP = /Secret Lair|From the Vault|Commander Collection|Duel Decks/i;   // sauf leurs « … Set » (cartes à l'unité)
const SET_SEALED = /Collector's (Promo )?Set|Surprise Calendar Set/i;            // coffrets vendus scellés

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url, tries = 4) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { headers: UA });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      if (i >= tries) throw new Error(`${url} : ${e.message}`);
      await sleep(800 * 2 ** i);
    }
  }
}

const price = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 1e7 ? Math.round(v * 100) / 100 : null);
const cleanName = (s) => String(s).replace(/""/g, '"').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);

function keep(p) {
  const cat = p.categoryName;
  if (EXCLUDE_CAT.test(cat)) return false;
  if (SET_CAT.test(cat)) return SET_SEALED.test(p.name) || (SET_KEEP.test(p.name) && !/\bset\b/i.test(p.name));
  return true;
}

async function build(game) {
  const n = CM_GAME[game];
  const list = await get(`${CM}/productList/products_nonsingles_${n}.json`);
  let guide = await getGuide(n); // gros fichier (jusqu'à ~27 Mo) : téléchargé une fois par jour (cm-guide.mjs)
  if (!Array.isArray(list?.products) || !Array.isArray(guide?.priceGuides)) throw new Error(`${game} : format inattendu`);
  const date = String(guide.createdAt || '').slice(0, 10);
  const prices = new Map();
  for (const g of guide.priceGuides) if (Number.isInteger(g?.idProduct)) prices.set(g.idProduct, g);
  guide = null; // libère la mémoire

  const categories = [];
  const catIdx = new Map();
  const rows = [];
  const skipped = {};
  for (const p of list.products) {
    if (!p || !Number.isInteger(p.idProduct) || p.idProduct <= 0 || typeof p.name !== 'string' || typeof p.categoryName !== 'string') continue;
    const name = cleanName(p.name);
    const cat = cleanName(p.categoryName);
    if (!name || !cat) continue;
    if (!keep({ ...p, name, categoryName: cat })) { skipped[cat] = (skipped[cat] || 0) + 1; continue; }
    const g = prices.get(p.idProduct) || {};
    const trend = price(g.trend), avg7 = price(g.avg7), avg30 = price(g.avg30), low = price(g.low), avg = price(g.avg);
    if (trend === null && avg7 === null && avg30 === null && low === null && avg === null) { skipped['(sans prix)'] = (skipped['(sans prix)'] || 0) + 1; continue; }
    if (!catIdx.has(cat)) { catIdx.set(cat, categories.length); categories.push(cat); }
    const added = /^\d{4}-\d{2}/.test(p.dateAdded || '') ? p.dateAdded.slice(0, 7) : '';
    rows.push([p.idProduct, name, catIdx.get(cat), trend, avg7, avg30, low, added, avg, Number.isInteger(p.idExpansion) ? p.idExpansion : 0]);
  }
  rows.sort((a, b) => b[7].localeCompare(a[7]) || b[0] - a[0]); // plus récents d'abord
  const out = JSON.stringify({ date, source: 'Cardmarket price guide', categories, products: rows });
  if (out.length > MAX_BYTES) console.warn(`  ! ${game} : ${(out.length / 1e6).toFixed(2)} Mo (au-delà de 1,5 Mo)`);
  fs.writeFileSync(path.join(DATA, `sealed-${game}.json`), out);
  console.log(`${game} : ${rows.length} produits scellés, ${categories.length} catégories, price guide du ${date}, ${(out.length / 1024).toFixed(0)} Ko`);
  console.log('  écartés :', JSON.stringify(skipped));
}

const games = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(CM_GAME);
for (const g of games) {
  if (!CM_GAME[g]) { console.error(`Jeu inconnu : ${g} (attendu : ${Object.keys(CM_GAME).join(', ')})`); process.exit(1); }
  await build(g);
}
