// Construit la base d'empreintes des cartes Pokémon imprimées EN FRANÇAIS, en complément de la base
// anglaise (data/pokemon.bin) : le recognizer cherche dans les deux et sait ainsi qu'une carte filmée est
// française (nom et visuel français), tout en gardant l'id pokemontcg.io de la même carte anglaise
// (même extension, même numéro) pour le prix Cardmarket (data/pokemon-cm.json).
//   NODE_USE_ENV_PROXY=1 node build-pokemon-fr-cards.mjs [--limit N]     (ou npm run pokemon-fr-cards)
// Source : TCGdex (api.tcgdex.net/v2/fr, images assets.tcgdex.net/fr/<série>/<extension>/<numéro>/low.webp),
//          liste des extensions pokemon-tcg-data (GitHub) pour la correspondance des extensions.
// Sorties : ../data/pokemon-fr-cards.bin  (empreintes, WORDS × uint32 little-endian par carte, js/hash.js)
//           ../data/pokemon-fr-cards.json (même ordre) :
//   { built, words, count, sets: [[idTcgdex, série, nom FR, idPokemontcg]], cards: [[numéro, nom FR, indexExtension, idEN?]] }
//   idEN absent = `${idPokemontcg}-${numéro sans zéros de tête}` ; image FR déduite (voir js/fr-cards.js).
// Reprise possible : empreintes déjà calculées gardées dans ../data/.cache-pokemon-fr-cards.jsonl (ignoré par git).
//
// Correspondance carte FR -> carte EN, prudente (une carte non reliée est laissée hors de la base) :
//   1. extension TCGdex <-> extension pokemontcg : identifiant normalisé (sv03.5 -> sv3pt5), code officiel
//      (abbreviation.official / tcgOnline = ptcgoCode), date de sortie, nombre de cartes ; score >= 5 exigé ;
//      les extensions TCG Pocket (jeu mobile) sont exclues ;
//   2. même numéro dans l'extension reliée, et la carte EN doit exister dans data/pokemon.json ;
//   3. contrôle du nom : si le nom FR contient une espèce connue (data/pokemon-fr.json), le nom EN doit contenir
//      l'espèce anglaise correspondante ; sinon (Dresseurs, Énergies, espèces au même nom) le numéro suffit ;
//   4. extension écartée entière si plus de 15 % de ses cartes contrôlables échouent (numérotation différente).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { cardHash, CARD_W, CARD_H, WORDS } from '../js/hash.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(here, '..', 'data');
const OUT = 'pokemon-fr-cards';
const API = 'https://api.tcgdex.net/v2/fr';
const ASSETS = 'https://assets.tcgdex.net/fr';
const PTCG_SETS = 'https://raw.githubusercontent.com/PokemonTCG/pokemon-tcg-data/master/sets/en.json';
const limitArg = process.argv.indexOf('--limit');
const LIMIT = limitArg > 0 ? Number(process.argv[limitArg + 1]) : Infinity;
const CONC = 12; // rester poli avec TCGdex
const UA = { 'User-Agent': 'CardScanIndexer/1.0', Accept: '*/*' };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url, type = 'json', tries = 6) {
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

// les identifiants viennent d'une API tierce : ils finissent dans des URL d'images, on les borne
const SAFE = /^[A-Za-z0-9._-]{1,40}$/;
const fold = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const day = (s) => Date.parse(String(s).replace(/\//g, '-')) / 864e5;

// Promos dont les codes diffèrent entre les deux sources (PR-SV / SVP) : relié par numéro, contrôlé par le nom
const SET_OVERRIDES = { svp: 'svp' };

/** Extension TCGdex -> extension pokemontcg (ou null). */
function matchSet(s, ptcgSets) {
  if (SET_OVERRIDES[s.id]) return SET_OVERRIDES[s.id];
  const norm = s.id.replace(/(?<=[a-z])0+(?=\d)/g, '');
  const ids = new Set([norm, norm.replace('.5', 'pt5'), norm.replace('.', '')]);
  const code = s.abbreviation?.official, tco = s.tcgOnline;
  let best = null, bestScore = 0, second = 0;
  for (const p of ptcgSets) {
    let sc = 0;
    if (ids.has(p.id)) sc += 3;
    if (p.ptcgoCode && (p.ptcgoCode === code || p.ptcgoCode === tco)) sc += 2;
    if (Math.abs(day(s.releaseDate) - day(p.releaseDate)) <= 10) sc += 1;
    if (p.total === s.cards.length) sc += 1;
    if (p.printedTotal === s.cardCount?.official) sc += 1;
    if (sc > bestScore) { second = bestScore; bestScore = sc; best = p; } else if (sc > second) second = sc;
  }
  return bestScore >= 5 && bestScore > second ? best.id : null;
}

async function hashImage(buf) {
  const { data } = await sharp(buf).flatten({ background: '#808080' }).resize(CARD_W, CARD_H, { fit: 'fill' })
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return Array.from(cardHash(new Uint8ClampedArray(data.buffer, data.byteOffset, data.length)));
}

async function main() {
  const en = JSON.parse(fs.readFileSync(path.join(DATA, 'pokemon.json'), 'utf8'));
  const enName = new Map(en.cards.map((c) => [c[0], c[1]]));
  const species = new Map(Object.entries(JSON.parse(fs.readFileSync(path.join(DATA, 'pokemon-fr.json'), 'utf8')))
    .map(([fr, e]) => [fold(fr), fold(e)]));
  const ptcgSets = await get(PTCG_SETS);
  const list = await get(`${API}/sets`);
  console.log(`${list.length} extensions TCGdex (fr)`);

  const sets = [], cards = [];
  const stats = { extensions: 0, sansCorrespondance: [], ecartees: [], cartes: 0, sansImage: 0, sansCarteEN: 0, nomDifferent: 0 };
  for (const brief of list) {
    if (!SAFE.test(brief.id)) continue;
    const s = await get(`${API}/sets/${encodeURIComponent(brief.id)}`);
    await sleep(60);
    if (!s?.cards?.length || s.serie?.id === 'tcgp' || !SAFE.test(s.serie?.id || '')) continue; // TCG Pocket : jeu mobile
    const withImg = s.cards.filter((c) => c.image && SAFE.test(c.localId));
    if (!withImg.length) continue;
    const ptcg = matchSet(s, ptcgSets);
    if (!ptcg) { stats.sansCorrespondance.push(s.id); continue; }
    const rows = [];
    let checked = 0, bad = 0;
    for (const c of withImg) {
      const num = /^\d+$/.test(c.localId) ? String(Number(c.localId)) : c.localId;
      const enId = `${ptcg}-${num}`;
      if (!enName.has(enId)) { stats.sansCarteEN++; continue; }
      const want = fold(c.name).split(/[^a-z0-9.'-]+/).flatMap((t) => [t, ...t.split('-')]).map((t) => species.get(t)).filter(Boolean);
      if (want.length) {
        checked++;
        const e = fold(enName.get(enId));
        if (!want.some((w) => e.includes(w))) { bad++; stats.nomDifferent++; continue; }
      }
      rows.push({ localId: c.localId, name: c.name, enId, derived: enId === `${ptcg}-${num}` });
    }
    if (checked >= 5 && bad / checked > 0.15) { stats.ecartees.push(`${s.id} (${bad}/${checked})`); continue; }
    if (!rows.length) continue;
    const idx = sets.length;
    sets.push([s.id, s.serie.id, s.name, ptcg]);
    for (const r of rows) cards.push({ ...r, set: idx, img: `${ASSETS}/${s.serie.id}/${s.id}/${r.localId}/low.webp` });
    stats.extensions++;
    stats.sansImage += s.cards.length - withImg.length;
  }
  stats.cartes = cards.length;
  console.log('Correspondance :', JSON.stringify(stats));
  const todo = cards.slice(0, LIMIT);

  const cacheFile = path.join(DATA, `.cache-${OUT}.jsonl`);
  const cache = new Map();
  if (fs.existsSync(cacheFile)) {
    for (const line of fs.readFileSync(cacheFile, 'utf8').split('\n')) {
      if (!line) continue;
      const [img, h] = JSON.parse(line);
      cache.set(img, h);
    }
  }
  const out = fs.createWriteStream(cacheFile, { flags: 'a' });
  let next = 0, done = 0, failed = 0;
  const t0 = Date.now();
  async function worker() {
    while (next < todo.length) {
      const c = todo[next++];
      const hit = cache.get(c.img);
      if (hit) { c.hash = hit; done++; continue; }
      try {
        const buf = await get(c.img, 'buffer');
        if (buf) { c.hash = await hashImage(buf); out.write(JSON.stringify([c.img, c.hash]) + '\n'); }
      } catch (e) { failed++; console.warn(`  échec ${c.img}: ${e.message}`); }
      if (++done % 500 === 0) console.log(`  ${done}/${todo.length} (${(done / ((Date.now() - t0) / 1000)).toFixed(0)}/s, ${failed} échecs)`);
    }
  }
  await Promise.all(Array.from({ length: CONC }, worker));
  await new Promise((r) => out.end(r));

  const ok = todo.filter((c) => c.hash);
  const bin = new Uint32Array(ok.length * WORDS);
  ok.forEach((c, i) => bin.set(c.hash, i * WORDS));
  fs.writeFileSync(path.join(DATA, `${OUT}.bin`), Buffer.from(bin.buffer));
  const json = {
    built: new Date().toISOString().slice(0, 10), source: 'TCGdex (fr)', words: WORDS, count: ok.length, sets,
    cards: ok.map((c) => (c.derived ? [c.localId, c.name, c.set] : [c.localId, c.name, c.set, c.enId])),
  };
  fs.writeFileSync(path.join(DATA, `${OUT}.json`), JSON.stringify(json));
  console.log(`Terminé : ${ok.length} cartes françaises indexées, ${failed} échecs.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
