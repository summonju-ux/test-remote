// Cœur de l'analyse d'une image, sans DOM : utilisé dans le fil principal (js/recognizer.js) et dans
// le fil de calcul du scanner (js/scan-worker.js), pour que la caméra reste fluide pendant l'analyse.
import { cardHashGray, toGray, CARD_W, CARD_H } from './hash.js';
import { detectCard, silhouette, warpGray, flip180 } from './detect.js';

// Plusieurs cadrages autour de la zone visée, pour tolérer un cadrage approximatif
// [échelle, décalage x, décalage y, rotation en degrés]
const VARIANTS = [[1, 0, 0, 0], [0.95, 0, 0, 0], [1.05, 0, 0, 0], [1, 0.025, 0, 0], [1, -0.025, 0, 0],
  [1, 0, 0.025, 0], [1, 0, -0.025, 0], [1, 0, 0, -3], [1, 0, 0, 3]];
const HW = CARD_W / 2, HH = CARD_H / 2; // taille de la carte redressée pour l'empreinte
const FILL = 0x3a; // gris des bords hors de l'image (cadrage plus grand que la photo)

/* ---------- Reflets (sleeve, top loader, carte brillante) : fusion de plusieurs images ---------- */
// Sous un reflet, l'image de la carte est perdue. Mais quand la carte bouge un peu, le reflet se déplace :
// les cartes redressées des dernières images (même carte, moins de FUSE_MS) sont superposées et, point par
// point, on garde la valeur la plus sombre (un reflet ne fait qu'éclaircir). L'empreinte de cette carte
// « sans reflet » s'ajoute aux autres : rien n'est perdu quand il n'y a pas de reflet.
const FUSE_MS = 1600, FUSE_N = 4;
const HOT = 232;           // pixel brûlé par un reflet (0..255)
const SAME_CARD = 0.1;     // corrélation minimale (hors reflets) entre deux vues : le voile d'un reflet la fait chuter
const fuse = { cards: [] };   // { t, g } : cartes redressées récentes (gris HW×HH)
/** Oublie les images précédentes (changement de jeu, tests). */
export function resetFusion() { fuse.cards.length = 0; }

/** Moyennes par blocs 8×8 hors pixels brûlés (pour comparer deux vues). */
function blocks(g, w, h) {
  const bw = Math.ceil(w / 8), bh = Math.ceil(h / 8), s = new Float32Array(bw * bh), c = new Float32Array(bw * bh);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = g[y * w + x]; if (v >= HOT) continue; const b = ((y >> 3) * bw) + (x >> 3); s[b] += v; c[b]++; }
  for (let b = 0; b < s.length; b++) s[b] = c[b] >= 16 ? s[b] / c[b] : NaN;
  return s;
}
/** Corrélation de deux vues sur les blocs non brûlés des deux. */
function similar(a, b) {
  let n = 0, sa = 0, sb = 0;
  for (let i = 0; i < a.length; i++) if (a[i] === a[i] && b[i] === b[i]) { n++; sa += a[i]; sb += b[i]; }
  if (n < a.length * 0.4) return 0;
  const ma = sa / n, mb = sb / n; let num = 0, da = 0, db = 0;
  for (let i = 0; i < a.length; i++) if (a[i] === a[i] && b[i] === b[i]) { const x = a[i] - ma, y = b[i] - mb; num += x * y; da += x * x; db += y * y; }
  return da && db ? num / Math.sqrt(da * db) : 0;
}
const hotShare = (g) => { let n = 0; for (let i = 0; i < g.length; i++) if (g[i] >= HOT) n++; return n / g.length; };

const center = (q) => [(q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4];
const diag = (q) => Math.hypot(q[0][0] - q[2][0], q[0][1] - q[2][1]);
/** Même carte au même endroit : centre proche, taille proche, et vues qui se ressemblent un peu (hors reflets). */
function sameCard(a, b) {
  const [ax, ay] = center(a.q), [bx, by] = center(b.q), d = diag(b.q);
  return Math.hypot(ax - bx, ay - by) <= 0.15 * d && Math.abs(diag(a.q) / d - 1) <= 0.15 && similar(a.b, b.b) >= SAME_CARD;
}
/** Ajoute la carte redressée de cette image (contour q) ; renvoie la carte fusionnée si elle retire des reflets, sinon null. */
function fused(g, q, now) {
  const cur = { t: now, g, q, b: blocks(g, HW, HH) };
  fuse.cards = fuse.cards.filter((c) => now - c.t <= FUSE_MS && sameCard(c, cur)).slice(-(FUSE_N - 1));
  const prev = fuse.cards;
  fuse.cards = [...prev, cur];
  if (!prev.length) return null;
  const hot = hotShare(g);
  if (hot < 0.003 && prev.every((c) => hotShare(c.g) < 0.003)) return null; // aucun reflet : rien à gagner
  const out = g.slice();
  for (const c of prev) { const p = c.g; for (let i = 0; i < out.length; i++) if (p[i] < out[i]) out[i] = p[i]; }
  return out;
}
/** Carte tournée de 180° (raster inversé). */
const flipped = (g) => g.slice().reverse();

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
 * now : instant de l'image (ms) en scan continu, pour superposer les dernières vues de la carte (reflets).
 * Renvoie { hashes, quads, quad (source), zone?, black?, luma } ; quads : contour (source) de chaque empreinte, ou null.
 */
export function analyzeFrame({ full, W, H, px, w, h, k, fallback, zone, now }) {
  // image noire : vidéo pas encore prête, ou photo trop grande que le navigateur n'a pas su dessiner
  let luma = 0, peak = 0;
  for (let i = 0; i < px.length; i += 16) { const v = px[i] + px[i + 1] + px[i + 2]; luma += v; if (v > peak) peak = v; }
  luma /= (px.length / 16) * 3; // 0..255
  if (peak < 30) return { hashes: [], quad: null, black: true, luma };
  const sil = silhouette(px, w, h);
  let det = detectCard(px, w, h);
  const cuts = sil.corners ? [sil.corners] : sil.guesses;
  if (det) det.alts = [...cuts, ...(det.alts || [])];
  else if (sil.corners) det = { corners: sil.corners, alts: [] };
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
    const hashes = [], quads = [];
    const src = (q) => q.map(([x, y]) => [x / k, y / k]);
    const both = (q) => { hashes.push(hashOf(q), hashOf(flip180(q))); quads.push(src(q), src(flip180(q))); };
    const card = warpGray(gray, W, H, c, HW, HH);
    hashes.push(cardHashGray(card, HW, HH), hashOf(flip180(c))); // et carte à l'envers
    quads.push(src(c), src(flip180(c)));
    // reflets : la même carte vue sur les images précédentes, superposée (voir fused)
    const clean = now === undefined ? null : fused(card, c, now);
    if (clean) { hashes.push(cardHashGray(clean, HW, HH), cardHashGray(flipped(clean), HW, HH)); quads.push(src(c), src(flip180(c))); }
    for (const q of [grow(c, 1.03), grow(c, 0.97)]) both(q);
    // autres contours plausibles (un trait intérieur de la carte, le bandeau du nom, peut l'emporter sur le vrai bord)
    for (const alt of det.alts || []) {
      both(alt.map(([x, y]) => [x / f, y / f]));
    }
    // et le cadre de visée, comme sans bords détectés
    // glare : part de la carte brûlée par un reflet (conseil « inclinez la carte » dans l'appli)
    return { hashes: hashes.concat(zoneHashes, zone ? [] : frameHashes()), quads, quad: src(c), luma, glare: hotShare(card) };
  }
  resetFusion(); // plus de carte en vue : la suivante repart de zéro
  // hypothèses de contour (un côté confondu avec le fond) : essayées aussi, sans annoncer de carte à l'écran
  const extra = [], quads = [];
  for (const q of cuts) {
    const c = q.map(([x, y]) => [x / f, y / f]);
    for (const s of [c, flip180(c)]) { extra.push(hashOf(s)); quads.push(s.map(([x, y]) => [x / k, y / k])); }
  }
  if (zone) return { hashes: extra.concat(zoneHashes), quads, quad: null, zone: true, luma };
  return { hashes: extra.concat(frameHashes()), quads, quad: null, luma };
}
