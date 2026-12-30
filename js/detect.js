// Détection automatique des bords d'une carte dans une image, et redressement (perspective).
// Pur JavaScript (pas d'OpenCV) : fonctionne dans le navigateur et dans Node (tests).
//
//   detectCard(rgba, w, h)            -> { corners: [[x,y]×4], score } | null
//       coins dans l'ordre haut-gauche, haut-droite, bas-droite, bas-gauche (carte en portrait)
//   warpCard(rgba, w, h, corners, W, H) -> RGBA W×H de la carte redressée

const CARD_RATIO = 88 / 63; // ≈ 1,397

/* ---------- Pré-traitement : niveaux de gris, flou, gradients ---------- */

export function grayBlur(rgba, w, h, passes = 2) {
  const g = new Float32Array(w * h);
  for (let i = 0, p = 0; i < w * h; i++, p += 4) g[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
  // flou gaussien 5 points [1 4 6 4 1]/16, séparable
  const k = [1, 4, 6, 4, 1];
  let out = g;
  for (let pass = 0; pass < passes; pass++) out = blur5(out, w, h, k);
  return out;
}

function blur5(g, w, h, k) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  const [k0, k1, k2, k3, k4] = k;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const r = y * w;
    if (x >= 2 && x < w - 2) { const i = r + x; tmp[i] = (k0 * g[i - 2] + k1 * g[i - 1] + k2 * g[i] + k3 * g[i + 1] + k4 * g[i + 2]) / 16; continue; }
    let s = 0;
    for (let i = -2; i <= 2; i++) s += k[i + 2] * g[r + Math.min(w - 1, Math.max(0, x + i))];
    tmp[r + x] = s / 16;
  }
  const w2 = 2 * w;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (y >= 2 && y < h - 2) { const i = y * w + x; out[i] = (k0 * tmp[i - w2] + k1 * tmp[i - w] + k2 * tmp[i] + k3 * tmp[i + w] + k4 * tmp[i + w2]) / 16; continue; }
    let s = 0;
    for (let i = -2; i <= 2; i++) s += k[i + 2] * tmp[Math.min(h - 1, Math.max(0, y + i)) * w + x];
    out[y * w + x] = s / 16;
  }
  return out;
}

/** Contours fins (Sobel + suppression des non-maxima). Renvoie la carte des contours et les gradients. */
export function edges(g, w, h) {
  const gx = new Float32Array(w * h), gy = new Float32Array(w * h), mag = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const a = g[i - w - 1], b = g[i - w], c = g[i - w + 1], d = g[i - 1], f = g[i + 1], p = g[i + w - 1], q = g[i + w], r = g[i + w + 1];
    const sx = c + 2 * f + r - a - 2 * d - p, sy = p + 2 * q + r - a - 2 * b - c;
    gx[i] = sx; gy[i] = sy; mag[i] = Math.hypot(sx, sy);
  }
  const thin = new Float32Array(w * h);
  const kept = [];
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, m = mag[i];
    if (m < 8) continue;
    const ang = (Math.atan2(gy[i], gx[i]) * 180) / Math.PI;
    const a = ((ang % 180) + 180) % 180;
    let n1, n2;
    if (a < 22.5 || a >= 157.5) { n1 = i - 1; n2 = i + 1; }
    else if (a < 67.5) { n1 = i - w - 1; n2 = i + w + 1; }
    else if (a < 112.5) { n1 = i - w; n2 = i + w; }
    else { n1 = i - w + 1; n2 = i + w - 1; }
    if (m >= mag[n1] && m >= mag[n2]) { thin[i] = m; kept.push(m); }
  }
  // seuil adaptatif bas : on garde beaucoup de contours, le vote de Hough fera le tri
  kept.sort((a, b) => a - b);
  const thr = Math.max(12, kept.length ? kept[Math.floor(kept.length * 0.5)] : 12);
  const edge = new Uint8Array(w * h);
  const ang = new Uint8Array(w * h); // direction de la normale, 0..179°
  const weight = new Float32Array(w * h);
  const weak = new Uint8Array(w * h); // contours plus faibles, pour vérifier les côtés (reflets, faible contraste)
  for (let i = 0; i < w * h; i++) {
    if (thin[i] >= 0.4 * thr) {
      weak[i] = 1;
      ang[i] = ((Math.round((Math.atan2(gy[i], gx[i]) * 180) / Math.PI) % 180) + 180) % 180;
    }
    if (thin[i] >= thr) { edge[i] = 1; weight[i] = Math.min(thin[i] / thr, 4); }
  }
  const near = { edge: weak, ang, mag: thin };
  return { edge, near, gx, gy, weight };
}

/* ---------- Transformée de Hough : droites dominantes ---------- */

const COS = new Float32Array(180), SIN = new Float32Array(180);
for (let t = 0; t < 180; t++) { COS[t] = Math.cos((t * Math.PI) / 180); SIN[t] = Math.sin((t * Math.PI) / 180); }

export function houghLines(edge, gx, gy, weight, w, h, maxLines = 60) {
  const diag = Math.ceil(Math.hypot(w, h));
  const R = 2 * diag + 1;
  const acc = new Float32Array(180 * R);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    if (!edge[i]) continue;
    // la normale de la droite suit le gradient : on ne vote qu'autour de cette direction
    const t0 = Math.round((Math.atan2(gy[i], gx[i]) * 180) / Math.PI);
    for (let dt = -6; dt <= 6; dt++) {
      const t = (((t0 + dt) % 180) + 180) % 180;
      const rho = Math.round(x * COS[t] + y * SIN[t]);
      acc[t * R + rho + diag] += weight[i];
    }
  }
  const minVotes = Math.max(15, 0.1 * Math.min(w, h));
  const peaks = [];
  for (let t = 0; t < 180; t++) for (let r = 0; r < R; r++) {
    const v = acc[t * R + r];
    if (v >= minVotes) peaks.push([v, t, r - diag]);
  }
  peaks.sort((a, b) => b[0] - a[0]);
  const lines = [];
  for (const [v, t, rho] of peaks) {
    // suppression des quasi-doublons (y compris à travers 0°/180°, où rho change de signe)
    const dup = lines.some((l) => {
      const dt = Math.abs(l.t - t);
      if (dt <= 3) return Math.abs(l.rho - rho) <= 5;
      if (dt >= 177) return Math.abs(l.rho + rho) <= 5;
      return false;
    });
    if (!dup) lines.push({ t, rho, v });
    if (lines.length >= maxLines) break;
  }
  return lines;
}

/* ---------- Recherche du quadrilatère ---------- */

function intersect(a, b) {
  const det = COS[a.t] * SIN[b.t] - SIN[a.t] * COS[b.t];
  if (Math.abs(det) < 1e-6) return null;
  return [(a.rho * SIN[b.t] - b.rho * SIN[a.t]) / det, (COS[a.t] * b.rho - COS[b.t] * a.rho) / det];
}
const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
const angDiff = (a, b) => { const d = Math.abs(a - b) % 180; return Math.min(d, 180 - d); };

/**
 * Part d'un segment qui longe un contour orienté comme lui (0..1).
 * min > 0 : arrêt dès que la part ne peut plus atteindre min (le résultat renvoyé est alors < min) ; c'est le
 * calcul le plus répété de la détection (des centaines de rectangles candidats sur un fond texturé).
 */
function support(near, w, h, p, q, withMag = false, min = 0) {
  const { edge, ang, mag } = near;
  const p0 = p[0], p1 = p[1], dx = q[0] - p0, dy = q[1] - p1;
  const L = Math.hypot(dx, dy);
  const n = Math.max(8, Math.round(L / 2));
  // direction de la normale du segment
  const normal = ((Math.round((Math.atan2(dx, -dy) * 180) / Math.PI) % 180) + 180) % 180;
  // tolérance de ±2 px perpendiculairement au côté (l'angle des droites n'est connu qu'au degré près)
  const Ld = L || 1, ux = -dy / Ld, uy = dx / Ld;
  const xmax = w - 2, ymax = h - 2;
  let hit = 0, tot = 0, sum = 0;
  for (let k = 1; k < n; k++) {
    const fx = p0 + (dx * k) / n, fy = p1 + (dy * k) / n;
    if (fx < 2 || fy < 2 || fx >= xmax || fy >= ymax) continue;
    tot++;
    // décalages 0, −1, +1, −2, +2 (coordonnées positives : arrondi = (v + 0,5) | 0)
    for (let t = 0; t < 5; t++) {
      const o = t === 0 ? 0 : t === 1 ? -1 : t === 2 ? 1 : t === 3 ? -2 : 2;
      const i = ((fy + uy * o + 0.5) | 0) * w + ((fx + ux * o + 0.5) | 0);
      if (!edge[i]) continue;
      let d = ang[i] - normal; if (d < 0) d = -d; if (d > 90) d = 180 - d;
      if (d <= 20) { hit++; sum += mag[i]; break; }
    }
    if (min > 0) { const r = n - 1 - k; if ((hit + r) / (tot + r) < min) return withMag ? [(hit + r) / (tot + r), 0] : (hit + r) / (tot + r); }
  }
  const frac = tot ? hit / tot : 0;
  return withMag ? [frac, hit ? sum / hit : 0] : frac;
}

const ALTS = 3; // quadrilatères candidats conservés
const MAX_ALTS = 6; // contours de rechange envoyés à la reconnaissance (2 empreintes chacun)
export function detectCard(rgba, w, h) {
  const g = grayBlur(rgba, w, h);
  const { edge, near, gx, gy, weight } = edges(g, w, h);
  const lines = houghLines(edge, gx, gy, weight, w, h);
  const minDim = Math.min(w, h);

  // paires de droites quasi parallèles et suffisamment écartées
  const pairs = [];
  for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) {
    const a = lines[i], b = lines[j];
    if (angDiff(a.t, b.t) > 12) continue;
    const gap = Math.abs(a.t - b.t) > 90 ? Math.abs(a.rho + b.rho) : Math.abs(a.rho - b.rho);
    if (gap < 0.15 * minDim) continue;
    pairs.push([a, b, (a.t + (Math.abs(a.t - b.t) > 90 ? b.t + 180 : b.t)) / 2 % 180]);
  }

  let best = null;
  // meilleurs quadrilatères distincts : la reconnaissance choisit celui qui ressemble à une carte connue.
  // Deux classements : « proportions de carte » (top) et l'ancien, plus permissif (loose), dont les premiers
  // sont gardés en rechange : aucun cas reconnu avant ne doit être perdu.
  const top = [], loose = [];
  const same = (a, b) => a.corners.every((p) => b.corners.some((q) => dist(p, q) < 0.04 * minDim));
  const keep = (list, n, cand) => {
    const i = list.findIndex((t) => same(t, cand));
    if (i >= 0) { if (cand.score > list[i].score) list[i] = cand; } else list.push(cand);
    list.sort((a, b) => b.score - a.score);
    if (list.length > n) list.length = n;
  };
  const margin = 0.06 * minDim; // une carte peut dépasser un peu du bord de l'image
  lines.forEach((l, i) => { l.i = i; });
  const side = { memo: new Map(), id: (l, e1, e2) => (l.i * 64 + Math.min(e1.i, e2.i)) * 64 + Math.max(e1.i, e2.i) };
  const X = new Map(); // croisements des droites, calculés une fois
  const cross = (a, b) => { const id = a.i < b.i ? a.i * 64 + b.i : b.i * 64 + a.i; let p = X.get(id); if (p === undefined) X.set(id, (p = intersect(a, b))); return p; };
  for (let i = 0; i < pairs.length; i++) for (let j = i + 1; j < pairs.length; j++) {
    const [a1, a2, ta] = pairs[i], [b1, b2, tb] = pairs[j];
    if (angDiff(ta, tb) < 65) continue; // les deux familles doivent être ~perpendiculaires
    const c = [cross(a1, b1), cross(a1, b2), cross(a2, b2), cross(a2, b1)];
    if (c.some((p) => !p || p[0] < -margin || p[1] < -margin || p[0] > w + margin || p[1] > h + margin)) continue;
    const s = [dist(c[0], c[1]), dist(c[1], c[2]), dist(c[2], c[3]), dist(c[3], c[0])];
    // côtés opposés de longueurs proches (perspective modérée)
    if (Math.min(s[0], s[2]) / Math.max(s[0], s[2]) < 0.7 || Math.min(s[1], s[3]) / Math.max(s[1], s[3]) < 0.7) continue;
    const A = (s[0] + s[2]) / 2, B = (s[1] + s[3]) / 2;
    const ratio = Math.max(A, B) / Math.min(A, B);
    if (ratio < 1.2 || ratio > 1.65) continue; // proportions d'une carte
    let area = 0;
    for (let k = 0; k < 4; k++) { const p = c[k], q = c[(k + 1) % 4]; area += p[0] * q[1] - q[0] * p[1]; }
    area = Math.abs(area) / 2;
    if (area < 0.06 * w * h) continue;
    // on préfère le plus grand rectangle bien soutenu (le bord de la carte, pas le cadre de l'illustration)
    // … et le plus proche du centre de l'image (c'est la carte que l'on vise)
    const mx = (c[0][0] + c[1][0] + c[2][0] + c[3][0]) / 4, my = (c[0][1] + c[1][1] + c[2][1] + c[3][1]) / 4;
    const off = Math.hypot(mx - w / 2, my - h / 2) / Math.hypot(w / 2, h / 2);
    // proportions : nettement favorisées près de 88/63 (un trait intérieur donne un rectangle trop court ou trop large)
    const rf = Math.max(0.05, 1 - ((ratio - CARD_RATIO) / 0.3) ** 2);
    const bound = area * rf * (1 - 0.7 * off);
    const boundLoose = area * (1 - Math.abs(ratio - CARD_RATIO)) * (1 - 0.7 * off);
    // ne peut entrer dans aucun des deux classements, même avec des bords parfaits
    if (top.length >= ALTS && bound <= top[top.length - 1].score && loose.length >= ALTS && boundLoose <= loose[loose.length - 1].score) continue;
    const sup = [];
    for (let k = 0; k < 4; k++) {
      // un même côté (une droite, entre ses croisements avec deux autres) revient dans beaucoup de candidats : mesuré une fois
      const id = k === 0 ? side.id(a1, b1, b2) : k === 1 ? side.id(b2, a1, a2) : k === 2 ? side.id(a2, b2, b1) : side.id(b1, a2, a1);
      let v = side.memo.get(id);
      if (v === undefined) side.memo.set(id, (v = support(near, w, h, c[k], c[(k + 1) % 4], false, 0.4)));
      sup.push(v);
      if (sup[k] < 0.4) break;
    }
    if (sup.length < 4 || sup[3] < 0.4) continue;
    const mean = (sup[0] + sup[1] + sup[2] + sup[3]) / 4;
    if (mean < 0.55) continue;
    // le côté le moins soutenu compte aussi : un côté qui déborde sur le fond ne doit pas l'emporter
    const score = bound * mean * mean * Math.min(sup[0], sup[1], sup[2], sup[3]);
    keep(top, ALTS, { corners: c, score, support: mean, sides: s });
    keep(loose, ALTS, { corners: c, score: boundLoose * mean * mean, support: mean, sides: s });
  }
  best = top[0];
  if (!best) return null;
  // carte dans un top loader (ou une sleeve épaisse) : le plastique dessine un rectangle plus grand,
  // souvent mieux contrasté que la carte elle-même. On cherche aussi la carte à l'intérieur.
  const inner = nested(pairs, top.slice(0, 2), near, w, h, minDim);
  const pool = top.slice(1).filter((t) => t.score >= 0.25 * best.score);
  for (const l of loose.filter((t) => t.score >= 0.25 * loose[0].score).reverse()) if (!top.some((t) => same(t, l))) pool.unshift(l);
  const alts = pool.map((t) => orient(refine(near, w, h, t.corners)));
  alts.unshift(...inner.map((c) => orient(c)));
  const corners = orient(refine(near, w, h, best.corners));
  // contours prolongés jusqu'au bon rapport : proposés à la reconnaissance, qui garde le plus ressemblant
  const ext = [corners, ...alts].flatMap((q) => extendToRatio(near, w, h, q));
  ext.sort((a, b) => b.sup - a.sup);
  for (const e of ext) if (alts.length < MAX_ALTS) alts.push(e.c);
  return { corners, score: best.score, support: best.support, alts };
}

/**
 * Silhouette de la carte sur le fond, sans chercher de droites : les couleurs du pourtour de l'image sont celles du
 * fond ; la plus grande tache d'autres couleurs, si elle a la forme d'une carte, donne ses quatre coins. Complète
 * detectCard quand les traits intérieurs de la carte sont plus nets que ses bords (cartes sans bordure).
 * Renvoie quatre coins orientés, ou null.
 */
export function silhouette(rgba, w, h) {
  const N = w * h, bin = new Uint16Array(N);
  // moyenne 3×3 (bruit de l'appareil photo) puis couleur sur 12 niveaux par canal
  // photo sombre : éclaircie d'abord (le point le plus clair ramené vers 230), sinon fond et carte se confondent
  const hist = new Uint32Array(256);
  for (let i = 0; i < N; i++) hist[Math.max(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2])]++;
  let top = 255; for (let seen = 0; top > 0 && (seen += hist[top]) < 0.01 * N;) top--;
  const gain = Math.min(5, Math.max(1, 230 / (top || 1)));
  const q = (v) => Math.min(11, (v * gain * 12 / 256) | 0);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let r = 0, g = 0, b = 0, n = 0;
    for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) {
      const i = (yy * w + xx) * 4; r += rgba[i]; g += rgba[i + 1]; b += rgba[i + 2]; n++;
    }
    bin[y * w + x] = q(r / n) * 144 + q(g / n) * 12 + q(b / n);
  }
  const band = Math.max(4, Math.round(0.05 * Math.min(w, h))), count = new Uint32Array(1728);
  let tot = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x < band || y < band || x >= w - band || y >= h - band) { count[bin[y * w + x]]++; tot++; }
  const back = new Uint8Array(1728); // couleurs du fond, élargies aux nuances voisines
  for (let c = 0; c < 1728; c++) if (count[c] > 0.004 * tot) {
    const r = (c / 144) | 0, g = ((c / 12) | 0) % 12, b = c % 12;
    for (const [dr, dg, db] of [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1], [1, 1, 1], [-1, -1, -1]]) {
      const R = r + dr, G = g + dg, B = b + db;
      if (R >= 0 && G >= 0 && B >= 0 && R < 12 && G < 12 && B < 12) back[R * 144 + G * 12 + B] = 1;
    }
  }
  // fond = ces couleurs, reliées au bord de l'image ; le reste est de la carte (ses zones de même couleur comprises)
  const lab = new Uint8Array(N), st = new Int32Array(N);
  let n = 0;
  const push = (i) => { if (!lab[i] && back[bin[i]]) { lab[i] = 1; st[n++] = i; } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (n) { const i = st[--n], x = i % w; if (x) push(i - 1); if (x < w - 1) push(i + 1); if (i >= w) push(i - w); if (i < N - w) push(i + w); }
  // retire les filets (2 px) puis garde la plus grande tache
  const solid = new Uint8Array(N);
  for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
    const i = y * w + x;
    if (!lab[i] && !lab[i - 2] && !lab[i + 2] && !lab[i - 2 * w] && !lab[i + 2 * w]) solid[i] = 1;
  }
  let big = null, bigN = 0;
  for (let s = 0; s < N; s++) if (solid[s] === 1) {
    n = 0; st[n++] = s; solid[s] = 2; let size = 0; const lo = new Int32Array(h).fill(w), hi = new Int32Array(h).fill(-1);
    while (n) {
      const i = st[--n], x = i % w, y = (i - x) / w; size++;
      if (x < lo[y]) lo[y] = x; if (x > hi[y]) hi[y] = x;
      for (const j of [i - 1, i + 1, i - w, i + w]) if (solid[j] === 1) { solid[j] = 2; st[n++] = j; }
    }
    if (size > bigN) { bigN = size; big = { lo, hi }; }
  }
  if (bigN < 0.03 * N || bigN > 0.85 * N) return null;
  const pts = [];
  for (let y = 0; y < h; y++) if (big.hi[y] >= 0) pts.push([big.lo[y] - 2, y], [big.hi[y] + 2, y]);
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]); // enveloppe convexe
  const turn = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list) => { const o = []; for (const p of list) { while (o.length > 1 && turn(o[o.length - 2], o[o.length - 1], p) <= 0) o.pop(); o.push(p); } o.pop(); return o; };
  const hull = [...half(pts), ...half(pts.slice().reverse())];
  if (hull.length < 4) return null;
  // côtés de la carte : les quatre droites les plus longues de l'enveloppe (les coins arrondis sont ignorés)
  const area2 = (c) => Math.abs(c.reduce((s, p, i) => { const r = c[(i + 1) % c.length]; return s + p[0] * r[1] - r[0] * p[1]; }, 0)) / 2;
  const segs = hull.map((p, i) => { const r = hull[(i + 1) % hull.length]; return { a: Math.atan2(r[1] - p[1], r[0] - p[0]), L: dist(p, r), p, r }; });
  const groups = []; // segments voisins presque alignés
  for (const s of segs.slice().sort((x, y) => y.L - x.L)) {
    const g = groups.find((t) => Math.abs(Math.atan2(Math.sin(t.a - s.a), Math.cos(t.a - s.a))) < 0.14);
    if (g) { g.L += s.L; g.pts.push(s.p, s.r); } else groups.push({ a: s.a, L: s.L, pts: [s.p, s.r] });
  }
  const four = groups.sort((x, y) => y.L - x.L).slice(0, 4).sort((x, y) => x.a - y.a);
  if (four.length < 4) return null;
  const line = (g) => { // droite extérieure du côté : passe par ses deux points les plus éloignés
    let u = g.pts[0], v = g.pts[1];
    for (const s of g.pts) for (const t of g.pts) if (dist(s, t) > dist(u, v)) { u = s; v = t; }
    return [u, v];
  };
  const L = four.map(line);
  const meet = ([a, b], [c, d]) => {
    const x1 = b[0] - a[0], y1 = b[1] - a[1], x2 = d[0] - c[0], y2 = d[1] - c[1], det = x1 * y2 - y1 * x2;
    if (Math.abs(det) < 1e-6) return null;
    const t = ((c[0] - a[0]) * y2 - (c[1] - a[1]) * x2) / det;
    return [a[0] + t * x1, a[1] + t * y1];
  };
  const c = L.map((s, i) => meet(s, L[(i + 1) % 4]));
  if (c.some((p) => !p || p[0] < -0.05 * w || p[1] < -0.05 * h || p[0] > 1.05 * w || p[1] > 1.05 * h)) return null;
  const s = c.map((p, i) => dist(p, c[(i + 1) % 4]));
  if (Math.min(s[0], s[2]) / Math.max(s[0], s[2]) < 0.55 || Math.min(s[1], s[3]) / Math.max(s[1], s[3]) < 0.55) return null; // forte perspective admise
  const ratio = Math.max(s[0] + s[2], s[1] + s[3]) / Math.min(s[0] + s[2], s[1] + s[3]);
  if (ratio < 1.12 || ratio > 1.75 || area2(hull) / area2(c) < 0.9) return null;
  return orient(c);
}

/** Point à l'intérieur d'un quadrilatère convexe (marge m en pixels vers l'intérieur). */
function insideQuad(q, p, m) {
  let sign = 0;
  for (let k = 0; k < 4; k++) {
    const a = q[k], b = q[(k + 1) % 4];
    const L = dist(a, b) || 1;
    const cr = ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / L; // distance signée au côté
    if (!sign) sign = Math.sign(cr) || 1;
    if (cr * sign < m) return false;
  }
  return true;
}

/**
 * Rectangles aux proportions d'une carte contenus dans un rectangle détecté (gaine, top loader) :
 * 50 à 86 % de sa surface, côtés bien soutenus. Renvoie au plus 2 quadrilatères par rectangle englobant.
 */
function nested(pairs, containers, near, w, h, minDim) {
  const out = [];
  for (const cont of containers) {
    const q = cont.corners;
    let areaC = 0;
    for (let k = 0; k < 4; k++) { const p = q[k], r = q[(k + 1) % 4]; areaC += p[0] * r[1] - r[0] * p[1]; }
    areaC = Math.abs(areaC) / 2;
    const found = [];
    // tri préalable : paires orientées comme un côté du rectangle englobant, écartées de 65 à 97 % de sa largeur
    const fam = [0, 1].map((k) => {
      const p = q[k], r = q[k + 1], o = q[(k + 2) % 4], o2 = q[(k + 3) % 4];
      const nrm = ((Math.round((Math.atan2(r[0] - p[0], -(r[1] - p[1])) * 180) / Math.PI) % 180) + 180) % 180;
      return { nrm, d: (dist(p, o2) + dist(r, o)) / 2 };
    });
    const P = [[], []];
    for (const pr of pairs) {
      const [a, b, t] = pr;
      const gap = Math.abs(a.t - b.t) > 90 ? Math.abs(a.rho + b.rho) : Math.abs(a.rho - b.rho);
      for (let k = 0; k < 2; k++) if (angDiff(t, fam[k].nrm) <= 15 && gap >= 0.65 * fam[k].d && gap <= 0.97 * fam[k].d) P[k].push(pr);
    }
    for (const pi of P[0]) for (const pj of P[1]) {
      const [a1, a2] = pi, [b1, b2] = pj;
      const c = [intersect(a1, b1), intersect(a1, b2), intersect(a2, b2), intersect(a2, b1)];
      if (c.some((p) => !p || !insideQuad(q, p, -0.01 * minDim))) continue;
      const s = [dist(c[0], c[1]), dist(c[1], c[2]), dist(c[2], c[3]), dist(c[3], c[0])];
      if (Math.min(s[0], s[2]) / Math.max(s[0], s[2]) < 0.8 || Math.min(s[1], s[3]) / Math.max(s[1], s[3]) < 0.8) continue;
      const A = (s[0] + s[2]) / 2, B = (s[1] + s[3]) / 2;
      const ratio = Math.max(A, B) / Math.min(A, B);
      if (Math.abs(ratio - CARD_RATIO) > 0.12) continue;
      let area = 0;
      for (let k = 0; k < 4; k++) { const p = c[k], r = c[(k + 1) % 4]; area += p[0] * r[1] - r[0] * p[1]; }
      area = Math.abs(area) / 2;
      if (area < 0.5 * areaC || area > 0.86 * areaC) continue;
      const sup = [];
      for (let k = 0; k < 4; k++) {
        sup.push(support(near, w, h, c[k], c[(k + 1) % 4], false, 0.45));
        if (sup[k] < 0.45) break;
      }
      if (sup.length < 4 || sup[3] < 0.45) continue;
      const mean = (sup[0] + sup[1] + sup[2] + sup[3]) / 4;
      if (mean < 0.6) continue;
      const rf = 1 - ((ratio - CARD_RATIO) / 0.15) ** 2;
      const score = area * rf * mean * mean * Math.min(...sup);
      const cand = { corners: c, score };
      const k = found.findIndex((t) => t.corners.every((p) => cand.corners.some((r) => dist(p, r) < 0.04 * minDim)));
      if (k >= 0) { if (score > found[k].score) found[k] = cand; } else found.push(cand);
    }
    found.sort((a, b) => b.score - a.score);
    for (const f of found.slice(0, 2)) out.push(f.corners);
  }
  return out;
}

/**
 * Rapport hauteur/largeur trop loin de 88/63 : un côté s'est sans doute arrêté sur un trait intérieur
 * (bandeau du nom, cadre de l'illustration). On propose les quadrilatères obtenus en repoussant ce côté
 * vers l'extérieur jusqu'au bon rapport, calés sur le contour net le plus proche.
 */
function extendToRatio(near, w, h, c) {
  const [tl, tr, br, bl] = c;
  const W0 = (dist(tl, tr) + dist(bl, br)) / 2, H0 = (dist(tl, bl) + dist(tr, br)) / 2;
  const r = H0 / W0, out = [];
  const tol = 0.06;
  const mv = (p, q, d) => { const L = dist(p, q); return [p[0] + ((p[0] - q[0]) / L) * d, p[1] + ((p[1] - q[1]) / L) * d]; }; // p s'éloigne de q de d
  const tryQuad = (mk, need) => {
    // le côté déplacé est cherché autour de la position attendue (±25 % du déplacement), contour le plus net
    let best = null;
    for (const k of [1, 0.9, 1.1, 0.8, 1.2, 0.75, 1.25]) {
      const q = mk(need * k);
      if (q.some((p) => p[0] < -0.04 * w || p[1] < -0.04 * h || p[0] > 1.04 * w || p[1] > 1.04 * h)) continue;
      const s = q.side;
      const sup = support(near, w, h, s[0], s[1]);
      if (!best || sup > best.sup) best = { c: q.slice(0, 4), sup };
    }
    if (best && best.sup >= 0.3) out.push(best);
  };
  const quad = (a, b, cc, d, side) => { const q = [a, b, cc, d]; q.side = side; return q; };
  if (r < CARD_RATIO * (1 - tol)) { // trop court : haut ou bas à repousser
    const need = CARD_RATIO * W0 - H0;
    tryQuad((d) => { const a = mv(tl, bl, d), b = mv(tr, br, d); return quad(a, b, br, bl, [a, b]); }, need);
    tryQuad((d) => { const a = mv(bl, tl, d), b = mv(br, tr, d); return quad(tl, tr, b, a, [b, a]); }, need);
  } else if (r > CARD_RATIO * (1 + tol)) { // trop étroit : gauche ou droite
    const need = H0 / CARD_RATIO - W0;
    tryQuad((d) => { const a = mv(tl, tr, d), b = mv(bl, br, d); return quad(a, tr, br, b, [b, a]); }, need);
    tryQuad((d) => { const a = mv(tr, tl, d), b = mv(br, bl, d); return quad(tl, a, b, bl, [a, b]); }, need);
  }
  return out;
}

/**
 * Affinage : un côté s'arrête souvent sur le bord intérieur de la bordure (plus contrasté).
 * Pour chaque côté, on cherche un contour parallèle un peu plus à l'extérieur et on le prend s'il est net.
 */
function refine(near, w, h, c) {
  const cx = (c[0][0] + c[1][0] + c[2][0] + c[3][0]) / 4, cy = (c[0][1] + c[1][1] + c[2][1] + c[3][1]) / 4;
  const short = Math.min(dist(c[0], c[1]), dist(c[1], c[2]));
  const maxD = Math.max(3, Math.round(0.1 * short));
  const sides = [0, 1, 2, 3].map((k) => {
    const p = c[k], q = c[(k + 1) % 4];
    const L = dist(p, q), dx = (q[0] - p[0]) / L, dy = (q[1] - p[1]) / L;
    let nx = -dy, ny = dx; // normale, orientée vers l'extérieur
    const mx = (p[0] + q[0]) / 2 - cx, my = (p[1] + q[1]) / 2 - cy;
    if (nx * mx + ny * my < 0) { nx = -nx; ny = -ny; }
    // on raccourcit un peu le segment pour ne pas mesurer les coins arrondis
    const a = [p[0] + dx * 0.1 * L, p[1] + dy * 0.1 * L], b = [q[0] - dx * 0.1 * L, q[1] - dy * 0.1 * L];
    const [, baseMag] = support(near, w, h, a, b, true);
    let bestD = 0;
    for (let d = 2; d <= maxD; d++) {
      const [sup, m] = support(near, w, h, [a[0] + nx * d, a[1] + ny * d], [b[0] + nx * d, b[1] + ny * d], true);
      // le plus extérieur des contours nets (une ombre portée, floue, est ignorée)
      if (sup >= 0.55 && m >= 0.5 * baseMag) bestD = d;
    }
    return { p: [p[0] + nx * bestD, p[1] + ny * bestD], d: [dx, dy] };
  });
  // nouveaux coins = intersections des côtés voisins
  const cross = (s1, s2) => {
    const det = s1.d[0] * s2.d[1] - s1.d[1] * s2.d[0];
    if (Math.abs(det) < 1e-9) return null;
    const t = ((s2.p[0] - s1.p[0]) * s2.d[1] - (s2.p[1] - s1.p[1]) * s2.d[0]) / det;
    return [s1.p[0] + s1.d[0] * t, s1.p[1] + s1.d[1] * t];
  };
  const out = [0, 1, 2, 3].map((k) => cross(sides[(k + 3) % 4], sides[k]));
  return out.some((p) => !p) ? c : out;
}

/** Ordonne les coins : haut-gauche, haut-droite, bas-droite, bas-gauche (le petit côté en haut). */
function orient(c) {
  // sens horaire à l'écran (y vers le bas)
  let s = 0;
  for (let k = 0; k < 4; k++) { const p = c[k], q = c[(k + 1) % 4]; s += p[0] * q[1] - q[0] * p[1]; }
  if (s < 0) c = [c[0], c[3], c[2], c[1]];
  const len = (k) => dist(c[k], c[(k + 1) % 4]);
  // les deux petits côtés : k=0 (0→1, 2→3) ou k=1 (1→2, 3→0)
  const shortStart = len(0) + len(2) < len(1) + len(3) ? 0 : 1;
  // le petit côté du haut est celui dont le milieu est le plus haut
  const midY = (k) => (c[k][1] + c[(k + 1) % 4][1]) / 2;
  const top = midY(shortStart) <= midY(shortStart + 2) ? shortStart : shortStart + 2;
  return [0, 1, 2, 3].map((k) => c[(top + k) % 4]);
}

/* ---------- Redressement par homographie ---------- */

/** Homographie qui envoie (0,0),(W,0),(W,H),(0,H) sur les 4 coins donnés. */
export function homography(corners, W, H) {
  const src = [[0, 0], [W, 0], [W, H], [0, H]];
  const M = [], v = [];
  for (let k = 0; k < 4; k++) {
    const [u, vv] = src[k], [x, y] = corners[k];
    M.push([u, vv, 1, 0, 0, 0, -u * x, -vv * x]); v.push(x);
    M.push([0, 0, 0, u, vv, 1, -u * y, -vv * y]); v.push(y);
  }
  // élimination de Gauss avec pivot partiel
  for (let i = 0; i < 8; i++) {
    let p = i;
    for (let r = i + 1; r < 8; r++) if (Math.abs(M[r][i]) > Math.abs(M[p][i])) p = r;
    [M[i], M[p]] = [M[p], M[i]]; [v[i], v[p]] = [v[p], v[i]];
    for (let r = 0; r < 8; r++) {
      if (r === i) continue;
      const f = M[r][i] / M[i][i];
      for (let c = i; c < 8; c++) M[r][c] -= f * M[i][c];
      v[r] -= f * v[i];
    }
  }
  return v.map((x, i) => x / M[i][i]); // h0..h7 (h8 = 1)
}

export function warpCard(rgba, w, h, corners, W, H) {
  const m = homography(corners, W, H);
  const out = new Uint8ClampedArray(W * H * 4);
  for (let v = 0; v < H; v++) for (let u = 0; u < W; u++) {
    const uu = u + 0.5, vv = v + 0.5;
    const z = m[6] * uu + m[7] * vv + 1;
    const x = (m[0] * uu + m[1] * vv + m[2]) / z - 0.5, y = (m[3] * uu + m[4] * vv + m[5]) / z - 0.5;
    const x0 = Math.max(0, Math.min(w - 2, Math.floor(x))), y0 = Math.max(0, Math.min(h - 2, Math.floor(y)));
    const fx = Math.max(0, Math.min(1, x - x0)), fy = Math.max(0, Math.min(1, y - y0));
    const o = (v * W + u) * 4, p = (y0 * w + x0) * 4, q = p + w * 4;
    for (let ch = 0; ch < 3; ch++) {
      const top = rgba[p + ch] * (1 - fx) + rgba[p + 4 + ch] * fx;
      const bot = rgba[q + ch] * (1 - fx) + rgba[q + 4 + ch] * fx;
      out[o + ch] = top * (1 - fy) + bot * fy;
    }
    out[o + 3] = 255;
  }
  return out;
}

/**
 * Comme warpCard, sur une image en niveaux de gris (un canal) : renvoie la carte redressée W×H en gris.
 * fill : valeur des pixels hors de l'image (sinon le bord le plus proche est répété, comme warpCard).
 * Les numérateurs et le dénominateur de l'homographie avancent par pas constants le long d'une ligne.
 */
export function warpGray(gray, w, h, corners, W, H, fill) {
  const m = homography(corners, W, H);
  const out = new Float32Array(W * H);
  const pad = fill !== undefined;
  for (let v = 0, o = 0; v < H; v++) {
    const vv = v + 0.5;
    let nx = m[0] * 0.5 + m[1] * vv + m[2], ny = m[3] * 0.5 + m[4] * vv + m[5], z = m[6] * 0.5 + m[7] * vv + 1;
    for (let u = 0; u < W; u++, o++, nx += m[0], ny += m[3], z += m[6]) {
      const x = nx / z - 0.5, y = ny / z - 0.5;
      if (pad && (x < -0.5 || y < -0.5 || x > w - 0.5 || y > h - 0.5)) { out[o] = fill; continue; }
      const x0 = x < 0 ? 0 : x >= w - 2 ? w - 2 : x | 0, y0 = y < 0 ? 0 : y >= h - 2 ? h - 2 : y | 0;
      let fx = x - x0, fy = y - y0;
      fx = fx < 0 ? 0 : fx > 1 ? 1 : fx; fy = fy < 0 ? 0 : fy > 1 ? 1 : fy;
      const p = y0 * w + x0, q = p + w;
      const top = gray[p] + (gray[p + 1] - gray[p]) * fx, bot = gray[q] + (gray[q + 1] - gray[q]) * fx;
      out[o] = top + (bot - top) * fy;
    }
  }
  return out;
}

/** Fait tourner la liste des coins de 180° (carte tenue à l'envers). */
export const flip180 = (c) => [c[2], c[3], c[0], c[1]];
