// Cœur de l'analyse d'une image, sans DOM : utilisé dans le fil principal (js/recognizer.js) et dans
// le fil de calcul du scanner (js/scan-worker.js), pour que la caméra reste fluide pendant l'analyse.
import { cardHashGray, toGray, CARD_W, CARD_H } from './hash.js';
import { detectCard, warpGray, flip180 } from './detect.js';

// Plusieurs cadrages autour de la zone visée, pour tolérer un cadrage approximatif
// [échelle, décalage x, décalage y, rotation en degrés]
const VARIANTS = [[1, 0, 0, 0], [0.95, 0, 0, 0], [1.05, 0, 0, 0], [1, 0.025, 0, 0], [1, -0.025, 0, 0],
  [1, 0, 0.025, 0], [1, 0, -0.025, 0], [1, 0, 0, -3], [1, 0, 0, 3]];
const HW = CARD_W / 2, HH = CARD_H / 2; // taille de la carte redressée pour l'empreinte
const FILL = 0x3a; // gris des bords hors de l'image (cadrage plus grand que la photo)

/** Agrandit un quadrilatère autour de son centre. */
export const grow = (c, f) => {
  const mx = (c[0][0] + c[1][0] + c[2][0] + c[3][0]) / 4, my = (c[0][1] + c[1][1] + c[2][1] + c[3][1]) / 4;
  return c.map(([x, y]) => [mx + (x - mx) * f, my + (y - my) * f]);
};

/** Coins (image de travail) de la zone x, y, w, h vue selon une variante de cadrage. */
function variantQuad([s, dx, dy, rot], x0, y0, sw, sh) {
  const w = sw * s, h = sh * s;
  const x = x0 + (sw - w) / 2 + dx * sw, y = y0 + (sh - h) / 2 + dy * sh;
  const a = (-rot * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
  const cx = CARD_W / 2, cy = CARD_H / 2;
  // coin de la carte normalisée -> point de l'image avant rotation -> zone source (comme drawImage tourné)
  return [[0, 0], [CARD_W, 0], [CARD_W, CARD_H], [0, CARD_H]].map(([u, v]) => {
    const pu = cx + (u - cx) * cos - (v - cy) * sin, pv = cy + (u - cx) * sin + (v - cy) * cos;
    return [x + (pu * w) / CARD_W, y + (pv * h) / CARD_H];
  });
}

/**
 * Analyse une image : full = RGBA de l'image de travail W×H, px = RGBA réduite w×h (détection des bords),
 * k = échelle source -> travail. fallback [x, y, w, h] (cadre de visée) et zone (4 coins) en coordonnées source.
 * Renvoie { hashes, quad (source), zone?, black?, luma }.
 */
export function analyzeFrame({ full, W, H, px, w, h, k, fallback, zone }) {
  // image noire : vidéo pas encore prête, ou photo trop grande que le navigateur n'a pas su dessiner
  let luma = 0, peak = 0;
  for (let i = 0; i < px.length; i += 16) { const v = px[i] + px[i + 1] + px[i + 2]; luma += v; if (v > peak) peak = v; }
  luma /= (px.length / 16) * 3; // 0..255
  if (peak < 30) return { hashes: [], quad: null, black: true, luma };
  const det = detectCard(px, w, h);
  const f = w / W;
  const gray = toGray(full, W, H);
  // carte redressée à demi-résolution : l'empreinte ne garde que des moyennes par blocs (32×32), le résultat
  // est quasi identique pour 4 fois moins de pixels (mesuré sur 150 photos simulées, 6 jeux)
  const hashOf = (q, fill) => cardHashGray(warpGray(gray, W, H, q, HW, HH, fill), HW, HH);
  // Zone mémorisée (mode support) : la carte est toujours au même endroit, ses empreintes sont
  // ajoutées à celles des bords détectés (le meilleur score l'emporte).
  const zoneHashes = zone ? [1, 1.03, 0.97].map((g) => hashOf(grow(zone.map(([x, y]) => [x * k, y * k]), g))) : [];
  const frameHashes = () => (fallback ? VARIANTS.map((v) => hashOf(variantQuad(v, ...fallback.map((n) => n * k)), FILL)) : []);
  if (det) {
    const c = det.corners.map(([x, y]) => [x / f, y / f]);
    const hashes = [];
    for (const q of [c, grow(c, 1.03), grow(c, 0.97)]) hashes.push(hashOf(q), hashOf(flip180(q))); // et carte à l'envers
    // autres contours plausibles (un trait intérieur de la carte, le bandeau du nom, peut l'emporter sur le vrai bord)
    for (const alt of det.alts || []) {
      const q = alt.map(([x, y]) => [x / f, y / f]);
      hashes.push(hashOf(q), hashOf(flip180(q)));
    }
    // et le cadre de visée, comme sans bords détectés
    return { hashes: hashes.concat(zoneHashes, zone ? [] : frameHashes()), quad: c.map(([x, y]) => [x / k, y / k]), luma };
  }
  if (zone) return { hashes: zoneHashes, quad: null, zone: true, luma };
  return { hashes: frameHashes(), quad: null, luma };
}
