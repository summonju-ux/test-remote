// Empreinte visuelle d'une carte (hash perceptuel DCT), identique dans le navigateur
// et dans l'outil Node qui construit la base (tools/build-index.mjs).
//
// Entrée : une image RGBA de la carte redressée et normalisée à CARD_W × CARD_H.
// Sortie : 16 entiers 32 bits = 256 bits pour l'illustration + 256 bits pour la carte entière.

export const CARD_W = 252;
export const CARD_H = 352;
export const WORDS = 16; // 8 mots pour l'illustration, 8 pour la carte entière

// Zone de l'illustration (en fraction de la carte) — proche pour Pokémon et Magic
export const ART = { x0: 0.08, y0: 0.11, x1: 0.92, y1: 0.54 };
export const FULL = { x0: 0.03, y0: 0.02, x1: 0.97, y1: 0.98 };

const N = 32; // taille de l'image réduite
const K = 16; // coefficients DCT gardés par axe -> 16×16 = 256 bits

const COS = (() => {
  const t = new Float64Array(K * N);
  for (let u = 0; u < K; u++) for (let x = 0; x < N; x++) t[u * N + x] = Math.cos(((2 * x + 1) * u * Math.PI) / (2 * N));
  return t;
})();

/** Moyenne par blocs d'une zone en niveaux de gris N×N. */
function grayBlock(rgba, w, h, r) {
  const out = new Float64Array(N * N);
  const X0 = r.x0 * w, Y0 = r.y0 * h, bw = ((r.x1 - r.x0) * w) / N, bh = ((r.y1 - r.y0) * h) / N;
  for (let j = 0; j < N; j++) {
    const ya = Math.floor(Y0 + j * bh), yb = Math.max(ya + 1, Math.floor(Y0 + (j + 1) * bh));
    for (let i = 0; i < N; i++) {
      const xa = Math.floor(X0 + i * bw), xb = Math.max(xa + 1, Math.floor(X0 + (i + 1) * bw));
      let s = 0, c = 0;
      for (let y = ya; y < yb && y < h; y++) {
        let p = (y * w + xa) * 4;
        for (let x = xa; x < xb && x < w; x++, p += 4) { s += 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]; c++; }
      }
      out[j * N + i] = c ? s / c : 0;
    }
  }
  return out;
}

/** Comme grayBlock, sur une image déjà en niveaux de gris (un canal, Float32Array). */
function grayBlock1(gray, w, h, r) {
  const out = new Float64Array(N * N);
  const X0 = r.x0 * w, Y0 = r.y0 * h, bw = ((r.x1 - r.x0) * w) / N, bh = ((r.y1 - r.y0) * h) / N;
  for (let j = 0; j < N; j++) {
    const ya = Math.floor(Y0 + j * bh), yb = Math.max(ya + 1, Math.floor(Y0 + (j + 1) * bh));
    for (let i = 0; i < N; i++) {
      const xa = Math.floor(X0 + i * bw), xb = Math.max(xa + 1, Math.floor(X0 + (i + 1) * bw));
      let s = 0, c = 0;
      for (let y = ya; y < yb && y < h; y++) {
        let p = y * w + xa;
        for (let x = xa; x < xb && x < w; x++, p++) { s += gray[p]; c++; }
      }
      out[j * N + i] = c ? s / c : 0;
    }
  }
  return out;
}

/** Niveaux de gris d'une image RGBA (même formule que l'empreinte). */
export function toGray(rgba, w, h) {
  const g = new Float32Array(w * h);
  for (let i = 0, p = 0; i < g.length; i++, p += 4) g[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
  return g;
}

/** pHash 256 bits d'une zone -> écrit 8 mots dans out à partir de offset (gray1 : image déjà en gris). */
function phash(rgba, w, h, r, out, offset, gray1 = false) {
  const g = gray1 ? grayBlock1(rgba, w, h, r) : grayBlock(rgba, w, h, r);
  const tmp = new Float64Array(N * K); // DCT sur les lignes
  for (let y = 0; y < N; y++) for (let u = 0; u < K; u++) {
    let s = 0; for (let x = 0; x < N; x++) s += g[y * N + x] * COS[u * N + x];
    tmp[y * K + u] = s;
  }
  const c = new Float64Array(K * K); // puis sur les colonnes
  for (let v = 0; v < K; v++) for (let u = 0; u < K; u++) {
    let s = 0; for (let y = 0; y < N; y++) s += tmp[y * K + u] * COS[v * N + y];
    c[v * K + u] = s;
  }
  const ac = Array.from(c.subarray(1)).sort((a, b) => a - b);
  const med = ac[ac.length >> 1];
  for (let k = 0; k < 8; k++) out[offset + k] = 0;
  for (let i = 1; i < K * K; i++) if (c[i] > med) out[offset + (i >> 5)] |= 1 << (i & 31);
}

/** Empreinte complète (Uint32Array de WORDS mots) d'une carte normalisée CARD_W×CARD_H. */
export function cardHash(rgba, w = CARD_W, h = CARD_H) {
  const out = new Uint32Array(WORDS);
  phash(rgba, w, h, ART, out, 0);
  phash(rgba, w, h, FULL, out, 8);
  return out;
}

/** Même empreinte, depuis la carte redressée en niveaux de gris (detect.js warpGray) : 3 fois moins de calcul. */
export function cardHashGray(gray, w = CARD_W, h = CARD_H) {
  const out = new Uint32Array(WORDS);
  phash(gray, w, h, ART, out, 0, true);
  phash(gray, w, h, FULL, out, 8, true);
  return out;
}

export function popcount(x) {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/**
 * Cherche les meilleures correspondances dans une base (Uint32Array, WORDS mots par carte).
 * queries : liste d'empreintes (plusieurs cadrages de la même photo). Score = distance de Hamming
 * illustration + carte entière (0 = identique, ~256 = sans rapport). Renvoie [{index, score}] triés.
 */
export function bestMatches(db, queries, top = 8) {
  const n = db.length / WORDS;
  const best = new Uint16Array(n).fill(65535);
  for (const q of queries) {
    for (let i = 0, o = 0; i < n; i++, o += WORDS) {
      let d = 0;
      for (let k = 0; k < WORDS; k++) d += popcount(db[o + k] ^ q[k]);
      if (d < best[i]) best[i] = d;
    }
  }
  const res = [];
  for (let i = 0; i < n; i++) {
    const s = best[i];
    if (res.length < top || s < res[res.length - 1].score) {
      res.push({ index: i, score: s });
      res.sort((a, b) => a.score - b.score);
      if (res.length > top) res.pop();
    }
  }
  return res;
}

/**
 * Comme bestMatches, mais seulement pour les cartes d'indices donnés (éditions d'un nom lu sur la carte).
 * Renvoie [{index, score}] triés, au plus `top`.
 */
export function scoreIndices(db, queries, indices, top = 12) {
  const res = [];
  for (const i of new Set(indices)) {
    const o = i * WORDS;
    if (o + WORDS > db.length) continue;
    let best = 65535;
    for (const q of queries) {
      let d = 0;
      for (let k = 0; k < WORDS; k++) d += popcount(db[o + k] ^ q[k]);
      if (d < best) best = d;
    }
    res.push({ index: i, score: best });
  }
  res.sort((a, b) => a.score - b.score);
  return res.slice(0, top);
}
