// Reconnaissance visuelle : charge la base d'empreintes d'un jeu et cherche la carte filmée.
import { cardHash, bestMatches, CARD_W, CARD_H, WORDS } from './hash.js';

const bases = {}; // jeu -> Promise<{ db, cards, built }>

async function fetchWithProgress(url, onProgress, label) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Base de cartes introuvable (${res.status}).`);
  const total = Number(res.headers.get('Content-Length')) || 0;
  if (!res.body || !onProgress) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks = []; let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); got += value.length;
    onProgress(`${label} ${(got / 1e6).toFixed(1)} Mo${total ? ` / ${(total / 1e6).toFixed(1)} Mo` : ''}`);
  }
  const out = new Uint8Array(got); let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

/** Ligne compacte de la base -> [id, nom, extension, numéro, image] (voir tools/build-index.mjs). */
function expandCard(game, sets, [id, name, set, number, img]) {
  let image;
  if (typeof img === 'string') image = img;
  else if (img === 1) image = `https://images.scrydex.com/pokemon/${id}/small`;
  else if (game === 'magic') image = `https://cards.scryfall.io/small/front/${id[0]}/${id[1]}/${id}.jpg`;
  else { const cut = id.lastIndexOf('-'); image = `https://images.pokemontcg.io/${id.slice(0, cut)}/${id.slice(cut + 1)}.png`; }
  return [id, name, sets[set], number, image];
}

/** Charge (une seule fois) la base d'un jeu. */
export function loadBase(game, onProgress) {
  if (!bases[game]) {
    bases[game] = (async () => {
      const [bin, json] = await Promise.all([
        fetchWithProgress(`data/${game}.bin`, onProgress, 'Téléchargement de la base de cartes…'),
        fetch(`data/${game}.json`).then((r) => { if (!r.ok) throw new Error('Base de cartes introuvable.'); return r.json(); }),
      ]);
      const db = new Uint32Array(bin.buffer, bin.byteOffset, bin.byteLength / 4);
      if (db.length !== json.cards.length * WORDS) throw new Error('Base de cartes incohérente.');
      return { db, cards: json.cards.map((row) => expandCard(game, json.sets, row)), built: json.built };
    })().catch((e) => { delete bases[game]; throw e; });
  }
  return bases[game];
}

const canvas = document.createElement('canvas');
canvas.width = CARD_W; canvas.height = CARD_H;
const ctx = canvas.getContext('2d', { willReadFrequently: true });

// Plusieurs cadrages autour de la zone visée, pour tolérer un cadrage approximatif
// [échelle, décalage x, décalage y, rotation en degrés]
const VARIANTS = [[1, 0, 0, 0], [0.95, 0, 0, 0], [1.05, 0, 0, 0], [1, 0.025, 0, 0], [1, -0.025, 0, 0],
  [1, 0, 0.025, 0], [1, 0, -0.025, 0], [1, 0, 0, -3], [1, 0, 0, 3]];

/** Empreintes d'une zone (sx, sy, sw, sh) d'une source dessinable (vidéo, image). */
export function hashesOf(source, sx, sy, sw, sh) {
  const out = [];
  for (const [s, dx, dy, rot] of VARIANTS) {
    const w = sw * s, h = sh * s;
    const x = sx + (sw - w) / 2 + dx * sw, y = sy + (sh - h) / 2 + dy * sh;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#3a3a3a';
    ctx.fillRect(0, 0, CARD_W, CARD_H);
    if (rot) { // tourne la photo autour du centre de la carte
      ctx.translate(CARD_W / 2, CARD_H / 2);
      ctx.rotate((rot * Math.PI) / 180);
      ctx.translate(-CARD_W / 2, -CARD_H / 2);
    }
    ctx.drawImage(source, x, y, w, h, 0, 0, CARD_W, CARD_H);
    out.push(cardHash(ctx.getImageData(0, 0, CARD_W, CARD_H).data));
  }
  return out;
}

// Seuils de score (distance de Hamming sur 512 bits ; ~256 = aucun rapport).
// Calibrés avec tools/ (photos simulées : bonne carte ~100-150, mauvaise ~200+).
export const SURE = 150;   // ouverture automatique
export const MAYBE = 190;  // proposé comme candidat

/** Renvoie les meilleures cartes candidates : [{ meta, score }]. */
export async function recognize(game, hashes, top = 6) {
  const { db, cards } = await loadBase(game);
  return bestMatches(db, hashes, top).map((m) => ({ meta: cards[m.index], score: m.score }));
}
