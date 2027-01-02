// Base d'empreintes des cartes Pokémon JAPONAISES (extensions japonaises de TCGdex), cherchée par le scanner
// en plus des bases anglaise et française. Ces cartes ont leurs propres extensions : une carte reconnue est
// une carte japonaise à part entière (id « ja-<id TCGdex> », cote : data/pokemon-ja-prices.json).
//   node build-pokemon-ja-cards.mjs [--limit N]
// Source : TCGdex (api.tcgdex.net/v2/ja, images assets.tcgdex.net/ja/<série>/<extension>/<numéro>/low.webp) ;
//          carte sans image chez TCGdex : image Scrydex (images.scrydex.com/pokemon/<extension>_ja-<numéro>/small),
//          gardée seulement si ce n'est pas l'image « inconnue » de Scrydex.
// Sorties : ../data/pokemon-ja-cards.bin  (empreintes, WORDS × uint32 little-endian par carte, js/hash.js)
//           ../data/pokemon-ja-cards.json (même ordre) :
//   { built, words, count, sets: [[idExtension, série, nom japonais]], cards: [[numéro, nom, indexExtension, id?, source?]] }
//   id absent ou '' = `${idExtension}-${numéro}` ; source 1 = Scrydex, sinon TCGdex ; image déduite (js/recognizer.js).
// Reprise : empreintes déjà calculées gardées dans ../data/.cache-pokemon-ja-cards.jsonl (ignoré par git).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import crypto from 'node:crypto';
import { cardHash, CARD_W, CARD_H, WORDS } from '../js/hash.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(here, '..', 'data');
const OUT = 'pokemon-ja-cards';
const API = 'https://api.tcgdex.net/v2/ja';
const ASSETS = 'https://assets.tcgdex.net/ja';
const SCRYDEX = 'https://images.scrydex.com/pokemon';
export const scrydexId = (setId, localId) => `${setId.toLowerCase()}_ja-${/^\d+$/.test(localId) ? String(Number(localId)) : localId}`;
const md5 = (b) => crypto.createHash('md5').update(b).digest('hex');
const limitArg = process.argv.indexOf('--limit');
const LIMIT = limitArg > 0 ? Number(process.argv[limitArg + 1]) : Infinity;
const CONC = 12;
const UA = { 'User-Agent': 'CardScanIndexer/1.0', Accept: '*/*' };
const SAFE = /^[A-Za-z0-9._-]{1,40}$/;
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
      await sleep(400 * 2 ** i);
    }
  }
}

async function hashImage(buf) {
  const { data } = await sharp(buf).flatten({ background: '#808080' }).resize(CARD_W, CARD_H, { fit: 'fill' })
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return Array.from(cardHash(new Uint8ClampedArray(data.buffer, data.byteOffset, data.length)));
}

async function main() {
  const list = await get(`${API}/sets`);
  if (!Array.isArray(list)) throw new Error('TCGdex : liste des extensions illisible');
  const sets = [], cards = [];
  for (const s of list) {
    if (!s || !SAFE.test(s.id || '')) continue;
    const d = await get(`${API}/sets/${encodeURIComponent(s.id)}`).catch(() => null);
    const serie = d?.serie?.id;
    if (!d || !SAFE.test(serie || '')) continue;
    const si = sets.length;
    sets.push([s.id, serie, String(d.name || s.name || s.id)]);
    for (const c of d.cards || []) {
      if (!c || !SAFE.test(c.id || '') || !SAFE.test(String(c.localId || ''))) continue;
      const img = `${ASSETS}/${serie}/${s.id}/${encodeURIComponent(c.localId)}`;
      if (typeof c.image === 'string') {
        if (c.image !== img) continue; // image ailleurs que prévu : laissée de côté (l'appli déduit l'adresse)
        cards.push({ id: c.id, localId: String(c.localId), name: String(c.name || ''), set: si, img: `${img}/low.webp` });
      } else {
        cards.push({ id: c.id, localId: String(c.localId), name: String(c.name || ''), set: si, img: `${SCRYDEX}/${scrydexId(s.id, String(c.localId))}/small`, src: 1 });
      }
    }
  }
  console.log(`TCGdex : ${sets.length} extensions japonaises, ${cards.length} cartes (${cards.filter((c) => c.src).length} images Scrydex)`);
  // image « inconnue » de Scrydex (servie pour un identifiant qu'il n'a pas)
  const unknown = md5(await get(`${SCRYDEX}/zzzz_ja-99999/small`, 'buffer'));
  const todo = cards.slice(0, LIMIT);

  const cacheFile = path.join(DATA, `.cache-${OUT}.jsonl`);
  const cache = new Map();
  if (fs.existsSync(cacheFile)) for (const line of fs.readFileSync(cacheFile, 'utf8').split('\n')) { if (line) { const [img, h] = JSON.parse(line); cache.set(img, h); } }
  const out = fs.createWriteStream(cacheFile, { flags: 'a' });
  let next = 0, done = 0, failed = 0;
  const t0 = Date.now();
  async function worker() {
    while (next < todo.length) {
      const c = todo[next++];
      const hit = cache.get(c.img);
      if (hit) { if (hit !== 'none') c.hash = hit; done++; continue; }
      try {
        const buf = await get(c.img, 'buffer');
        if (buf && c.src && md5(buf) === unknown) out.write(JSON.stringify([c.img, 'none']) + '\n');
        else if (buf) { c.hash = await hashImage(buf); out.write(JSON.stringify([c.img, c.hash]) + '\n'); }
      } catch (e) { failed++; if (failed < 20) console.warn(`  échec ${c.img}: ${e.message}`); }
      if (++done % 1000 === 0) console.log(`  ${done}/${todo.length} (${(done / ((Date.now() - t0) / 1000)).toFixed(0)}/s, ${failed} échecs)`);
    }
  }
  await Promise.all(Array.from({ length: CONC }, worker));
  await new Promise((r) => out.end(r));

  const ok = todo.filter((c) => c.hash);
  const bin = new Uint32Array(ok.length * WORDS);
  ok.forEach((c, i) => bin.set(c.hash, i * WORDS));
  fs.writeFileSync(path.join(DATA, `${OUT}.bin`), Buffer.from(bin.buffer));
  const json = {
    built: new Date().toISOString().slice(0, 10), source: 'TCGdex (ja)', words: WORDS, count: ok.length, sets,
    cards: ok.map((c) => {
      const id = c.id === `${sets[c.set][0]}-${c.localId}` ? '' : c.id;
      return c.src ? [c.localId, c.name, c.set, id, 1] : id ? [c.localId, c.name, c.set, id] : [c.localId, c.name, c.set];
    }),
  };
  fs.writeFileSync(path.join(DATA, `${OUT}.json`), JSON.stringify(json));
  console.log(`Terminé : ${ok.length} cartes japonaises indexées, ${failed} échecs.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
