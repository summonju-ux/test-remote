// Visuels des produits scellés (onglet Explorer > Scellés) : data/sealed-art.json.
//   NODE_USE_ENV_PROXY=1 node build-sealed-art.mjs            (après build-sealed.mjs ; incrémental ; fait chaque nuit par `npm run prices`)
// Cardmarket ne publie pas de photos de produits dans ses fichiers publics. Chaque produit scellé y est
// rangé dans une extension (idExpansion) : son visuel est l'illustration de la carte la plus chère de cette
// extension (la « carte phare », cote du jour), que l'appli place dans une silhouette du type de produit
// (booster, display, tin…) avec la mention « visuel indicatif ».
// Yu-Gi-Oh! : l'image officielle du booster de l'extension (YGOPRODeck, hébergée avec l'appli à sa demande).
// Format : { v: 1, built, games: { <jeu>: { arts: [[image, nom de la carte, 'set'|'card']], e: { idExpansion: i }, p: { idProduct: i } } } }
//   image : chemin local (data/…) ou URL d'un hôte déjà permis par la politique de sécurité de l'appli.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { getGuide, CM, CM_GAME } from './cm-guide.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(here, '..', 'data');
const OUT = path.join(DATA, 'sealed-art.json');
const UA = { 'User-Agent': 'CardScanIndexer/1.0', Accept: '*/*' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (f) => JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8'));
const readIf = (f) => { try { return read(f); } catch { return null; } };
async function get(url, type = 'json', tries = 4) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { headers: UA });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return type === 'json' ? await r.json() : Buffer.from(await r.arrayBuffer());
    } catch (e) { if (i >= tries) throw new Error(`${url} : ${e.message}`); await sleep(600 * 2 ** i); }
  }
}
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;

const prev = readIf('sealed-art.json')?.games || {};

/** Extensions des produits scellés d'un jeu (fichier de build-sealed). */
// Au-delà de MAX_PER_EXP produits, une extension Cardmarket est un fourre-tout (Secret Lair, promos, produits
// divers) : une seule illustration n'y représenterait pas chaque produit, ils gardent leur icône.
const MAX_PER_EXP = 40;
function sealedExpansions(game) {
  const s = readIf(`sealed-${game}.json`);
  const n = new Map();
  for (const r of s?.products || []) if (Number.isInteger(r[9]) && r[9] > 0) n.set(r[9], (n.get(r[9]) || 0) + 1);
  return new Set([...n].filter(([, k]) => k <= MAX_PER_EXP).map(([e]) => e));
}

/** Par extension, les cartes à l'unité les plus chères d'abord : Map(idExpansion -> [{ id, t, name }…]) (10 au plus). */
async function topSingles(game, wanted) {
  const n = CM_GAME[game];
  const { products } = await get(`${CM}/productList/products_singles_${n}.json`);
  const guide = await getGuide(n);
  const trend = new Map(guide.priceGuides.map((g) => [g.idProduct, g.trend || g['trend-foil'] || 0]));
  const best = new Map();
  for (const p of products) {
    if (!wanted.has(p.idExpansion)) continue;
    const t = trend.get(p.idProduct) || 0;
    if (!t) continue;
    if (!best.has(p.idExpansion)) best.set(p.idExpansion, []);
    best.get(p.idExpansion).push({ id: p.idProduct, t, name: p.name });
  }
  for (const [k, list] of best) best.set(k, list.sort((a, b) => b.t - a.t).slice(0, 10));
  return best;
}

/** Jeux à base locale : idProduct -> [image, nom] d'après data/<jeu>.json. */
function localImages(game) {
  const base = read(`${game}.json`);
  const m = new Map();
  for (const [id, name, , , idProduct] of base.cards) {
    if (!idProduct || m.has(idProduct) || !SAFE_ID.test(id)) continue;
    const img = game === 'onepiece' ? `https://optcgapi.com/media/static/Card_Images/${encodeURIComponent(id)}.jpg` : `data/${game}-hd/${id}.avif`;
    m.set(idProduct, [img, name]);
  }
  return m;
}

function pokemonImages() {
  // images de la base de reconnaissance (celles qui existent vraiment : pokemontcg.io, sinon Scrydex pour les
  // extensions récentes), même règle que expandCard dans js/recognizer.js
  const cm = read('pokemon-cm.json');
  const base = read('pokemon.json');
  const img = new Map();
  for (const [id, name, , , im] of base.cards) {
    const cut = id.lastIndexOf('-');
    const url = typeof im === 'string' ? im : im === 1 ? `https://images.scrydex.com/pokemon/${id}/small`
      : `https://images.pokemontcg.io/${id.slice(0, cut)}/${encodeURIComponent(id.slice(cut + 1))}.png`;
    if (/^https:\/\/(images\.pokemontcg\.io|images\.scrydex\.com)\//.test(url)) img.set(id, [url, name]);
  }
  const m = new Map();
  for (const [set, nums] of Object.entries(cm.sets)) {
    for (const [num, idProduct] of Object.entries(nums)) {
      const a = img.get(`${set}-${num}`);
      if (a && !m.has(idProduct)) m.set(idProduct, a);
    }
  }
  return m;
}

/** Magic : carte Cardmarket -> Scryfall (illustration seule, « art_crop »), en gardant les réponses déjà connues. */
async function magicImage(idProduct, known) {
  if (known.has(idProduct)) return known.get(idProduct);
  const c = await get(`https://api.scryfall.com/cards/cardmarket/${idProduct}`);
  await sleep(110);
  const art = c?.image_uris?.art_crop || c?.card_faces?.[0]?.image_uris?.art_crop;
  const v = art && art.startsWith('https://cards.scryfall.io/') ? [art, String(c.name || '')] : null;
  known.set(idProduct, v);
  return v;
}

/** Yu-Gi-Oh! : image officielle du booster, par nom d'extension contenu dans le nom du produit. */
async function yugiohSets() {
  const list = (await get('https://db.ygoprodeck.com/api/v7/cardsets.php')) || [];
  const seen = new Set();
  return list.filter((s) => s?.set_name && s.set_image && SAFE_ID.test(String(s.set_code)) && !seen.has(s.set_code) && seen.add(s.set_code))
    .map((s) => ({ key: norm(s.set_name), code: s.set_code, name: s.set_name, url: s.set_image }))
    .filter((s) => s.key.length >= 5 && /^https:\/\/images\.ygoprodeck\.com\//.test(s.url))
    .sort((a, b) => b.key.length - a.key.length);
}
async function hostYugioh(set) {
  const dir = path.join(DATA, 'sealed-art', 'yugioh');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${set.code}.webp`);
  // relevé nocturne (GitHub Actions) : il ne publie que les fichiers de données, pas de nouvelles images ;
  // une nouvelle image officielle attend le prochain déploiement (lancer l'outil en local)
  if (!fs.existsSync(file) && process.env.CI) return null;
  if (!fs.existsSync(file)) {
    const buf = await get(set.url, 'buffer');
    if (!buf) return null;
    await sharp(buf).resize({ width: 240, height: 360, fit: 'inside', withoutEnlargement: true }).webp({ quality: 70 }).toFile(file);
    await sleep(150);
  }
  return `data/sealed-art/yugioh/${set.code}.webp`;
}

async function build(game) {
  const wanted = sealedExpansions(game);
  const arts = [], idx = new Map(), e = {}, p = {};
  const add = (img, name, kind) => {
    const k = `${img}|${kind}`;
    if (!idx.has(k)) { idx.set(k, arts.length); arts.push([img, String(name || '').slice(0, 80), kind]); }
    return idx.get(k);
  };
  const best = await topSingles(game, wanted);
  let images = null;
  const known = new Map();
  if (game === 'magic') for (const [id, a] of Object.entries(prev.magic?.byProduct || {})) known.set(Number(id), a);
  if (game === 'pokemon') images = pokemonImages();
  else if (game === 'onepiece' || game === 'lorcana' || game === 'riftbound') images = localImages(game);
  else if (game === 'yugioh') images = new Map(read('yugioh.json').cards.map((c) => [norm(c[1]), [`data/yugioh-hd/${c[4] || c[0]}.avif`, c[1]]]));
  const byProduct = {};
  for (const [exp, list] of best) {
    // la plus chère qui a une image (variante signée ou numérotée sans image : la suivante)
    for (const b of list) {
      let a = null;
      if (game === 'magic') { a = await magicImage(b.id, known).catch(() => null); if (a) byProduct[b.id] = a; }
      else if (game === 'yugioh') a = images.get(norm(b.name.replace(/\s*\([^)]*\)\s*$/, ''))) || null;
      else a = images.get(b.id) || null;
      if (a) { e[exp] = add(a[0], a[1], 'card'); break; }
    }
  }
  if (game === 'yugioh') { // image officielle du booster quand le nom du produit cite l'extension
    const sets = await yugiohSets();
    const s = readIf('sealed-yugioh.json');
    for (const r of s?.products || []) {
      const n = norm(r[1]);
      const set = sets.find((x) => n.includes(x.key));
      if (!set) continue;
      const img = await hostYugioh(set).catch(() => null);
      if (img) p[r[0]] = add(img, set.name, 'set');
    }
  }
  const covered = (readIf(`sealed-${game}.json`)?.products || []).filter((r) => p[r[0]] !== undefined || e[r[9]] !== undefined).length;
  console.log(`${game} : ${arts.length} visuels, ${Object.keys(e).length}/${wanted.size} extensions, ${Object.keys(p).length} produits à visuel officiel, ${covered} produits couverts`);
  return { arts, e, p, ...(game === 'magic' ? { byProduct } : {}) };
}

const games = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(CM_GAME);
const out = { v: 1, built: new Date().toISOString().slice(0, 10), games: { ...prev } };
for (const g of games) {
  try { out.games[g] = await build(g); } catch (err) { console.warn(`  ! ${g} : ${err.message} (visuels de la veille gardés)`); }
}
fs.writeFileSync(OUT, JSON.stringify(out));
console.log(`data/sealed-art.json : ${(fs.statSync(OUT).size / 1024).toFixed(0)} Ko`);
