// « Price guide » quotidien de Cardmarket (fichier public, un par jeu), téléchargé une seule fois par jour
// pour toute la chaîne `npm run prices` (build-prices, build-sealed, build-history tournent dans des
// processus séparés) : copie locale data/.cache-guide-<n>.json (ignorée par git) revalidée par ETag.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(here, '..', 'data');
export const CM = 'https://downloads.s3.cardmarket.com/productCatalog';
/** Numéros de jeu Cardmarket. */
export const CM_GAME = { magic: 1, yugioh: 3, pokemon: 6, onepiece: 18, lorcana: 19, riftbound: 22 };
const UA = { 'User-Agent': 'CardScanIndexer/1.0', Accept: 'application/json' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** { createdAt, priceGuides: [...] } du jeu n (1 Magic, 3 Yu-Gi-Oh!, 6 Pokémon, 18 One Piece, 19 Lorcana, 22 Riftbound). */
export async function getGuide(n, tries = 4) {
  const file = path.join(DATA, `.cache-guide-${n}.json`);
  const meta = `${file}.etag`;
  let etag = '';
  try { if (fs.existsSync(file)) etag = fs.readFileSync(meta, 'utf8').trim(); } catch { /* sans cache */ }
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(`${CM}/priceGuide/price_guide_${n}.json`, { headers: etag ? { ...UA, 'If-None-Match': etag } : UA });
      if (res.status === 304) return JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const json = JSON.parse(text);
      if (!json?.createdAt || !Array.isArray(json.priceGuides)) throw new Error('price guide illisible');
      try {
        fs.writeFileSync(file, text);
        const tag = res.headers.get('etag');
        if (tag) fs.writeFileSync(meta, tag); else fs.rmSync(meta, { force: true });
      } catch { /* cache facultatif */ }
      return json;
    } catch (e) {
      if (i >= tries) throw new Error(`price_guide_${n} : ${e.message}`);
      await sleep(800 * 2 ** i);
    }
  }
}

/** Date du price guide (« 2026-12-20 » : jour de Cardmarket, heure de Paris). */
export const guideDate = (g) => String(g?.createdAt || '').slice(0, 10);
