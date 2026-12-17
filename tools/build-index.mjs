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

/* ---------- Empreintes ---------- */

async function hashImage(buf) {
  const { data } = await sharp(buf)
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
 */
function compact(metas) {
  const sets = [], setIdx = new Map();
  const cards = metas.map(([id, name, set, number, img]) => {
    if (!setIdx.has(set)) { setIdx.set(set, sets.length); sets.push(set); }
    const row = [id, name, setIdx.get(set), number];
    if (game === 'yugioh') { if (img) row.push(img); return row; } // img = id d'illustration alternative
    const cut = id.lastIndexOf('-');
    const derived = game === 'magic'
      ? `https://cards.scryfall.io/small/front/${id[0]}/${id[1]}/${id}.jpg`
      : `https://images.pokemontcg.io/${id.slice(0, cut)}/${id.slice(cut + 1)}.png`;
    if (img.split('?')[0] !== derived) row.push(img === `https://images.scrydex.com/pokemon/${id}/small` ? 1 : img);
    return row;
  });
  return { game, built: new Date().toISOString().slice(0, 10), words: WORDS, count: cards.length, sets, cards };
}

async function main() {
  if (!['pokemon', 'magic', 'yugioh'].includes(game)) throw new Error('Usage : node build-index.mjs pokemon|magic|yugioh [--limit N]');
  fs.mkdirSync(DATA, { recursive: true });
  console.log(`Liste des cartes ${game}…`);
  let cards = game === 'pokemon' ? await listPokemon() : game === 'magic' ? await listMagic() : await listYugioh();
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
  if (game === 'yugioh') fs.mkdirSync(THUMBS, { recursive: true });
  const thumbPath = (c) => path.join(THUMBS, `${c.thumb}.webp`);
  const CONC = game === 'yugioh' ? 8 : CONCURRENCY; // rester poli avec images.ygoprodeck.com

  let next = 0, done = 0, failed = 0;
  const t0 = Date.now();
  async function worker() {
    while (next < cards.length) {
      const c = cards[next++];
      const hit = cache.get(c.id);
      if (hit && hit.img === c.img && (!c.thumb || fs.existsSync(thumbPath(c)))) { c.hash = hit.h; done++; continue; }
      try {
        const buf = await get(c.img, 'buffer');
        if (buf) {
          c.hash = await hashImage(buf);
          out.write(JSON.stringify([c.id, c.img, c.hash]) + '\n');
          if (c.thumb) await sharp(buf).resize(100).webp({ quality: 45 }).toFile(thumbPath(c));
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
  console.log(`Terminé : ${ok.length} cartes indexées, ${failed} échecs.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
