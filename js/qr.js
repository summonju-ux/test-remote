// Encodeur QR code autonome (aucune dépendance) : mode octet (UTF-8), correction d'erreurs M,
// versions 1 à 40, masque choisi par le calcul de pénalité de la norme ISO/IEC 18004.
// qrEncode(texte, { maxVersion }) -> { version, size, modules: Uint8Array (1 = sombre, ligne par ligne) } | null
// qrSvg(qr, { label }) -> SVG en texte (un seul tracé, sans attribut style : compatible avec la CSP).

// Correction M : octets de correction par bloc, et nombre de blocs (index = version).
const ECC_PER_BLOCK = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26,
  26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28];
const BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16,
  17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49];
const FORMAT_M = 0; // bits de niveau de correction : L=1, M=0, Q=3, H=2

/* ---------- Reed-Solomon sur GF(256), polynôme 0x11D ---------- */
const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

const divisors = new Map();
function divisor(deg) {
  if (divisors.has(deg)) return divisors.get(deg);
  const r = new Uint8Array(deg); r[deg - 1] = 1; // coefficients du plus haut degré au plus bas (monôme implicite)
  let root = 1;
  for (let i = 0; i < deg; i++) {
    for (let j = 0; j < deg; j++) { r[j] = mul(r[j], root); if (j + 1 < deg) r[j] ^= r[j + 1]; }
    root = mul(root, 2);
  }
  divisors.set(deg, r);
  return r;
}
function remainder(data, div) {
  const out = new Uint8Array(div.length);
  for (const b of data) {
    const f = b ^ out[0];
    out.copyWithin(0, 1); out[out.length - 1] = 0;
    for (let i = 0; i < out.length; i++) out[i] ^= mul(div[i], f);
  }
  return out;
}

/* ---------- Capacités ---------- */
function rawModules(v) {
  let r = (16 * v + 128) * v + 64;
  if (v >= 2) { const n = Math.floor(v / 7) + 2; r -= (25 * n - 10) * n - 55; if (v >= 7) r -= 36; }
  return r;
}
const dataCodewords = (v) => Math.floor(rawModules(v) / 8) - ECC_PER_BLOCK[v] * BLOCKS[v];
/** Nombre d'octets maximal d'un message en mode octet pour une version (correction M). */
export const qrCapacity = (v) => Math.floor((dataCodewords(v) * 8 - 4 - (v <= 9 ? 8 : 16)) / 8);

function alignPositions(v) {
  if (v === 1) return [];
  const n = Math.floor(v / 7) + 2, size = v * 4 + 17;
  const step = v === 32 ? 26 : Math.ceil((v * 4 + 4) / (n * 2 - 2)) * 2;
  const out = [6];
  for (let p = size - 7; out.length < n; p -= step) out.splice(1, 0, p);
  return out;
}

/* ---------- Construction ---------- */
function codewords(bytes, v) {
  const bits = [];
  const put = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  put(4, 4); put(bytes.length, v <= 9 ? 8 : 16);
  for (const b of bytes) put(b, 8);
  const cap = dataCodewords(v) * 8;
  put(0, Math.min(4, cap - bits.length));
  put(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < cap; pad ^= 0xec ^ 0x11) put(pad, 8);
  const data = new Uint8Array(bits.length / 8);
  for (let i = 0; i < bits.length; i++) data[i >> 3] |= bits[i] << (7 - (i & 7));

  // découpe en blocs, correction de chaque bloc, entrelacement
  const nb = BLOCKS[v], ecc = ECC_PER_BLOCK[v], raw = Math.floor(rawModules(v) / 8);
  const nShort = nb - (raw % nb), shortLen = Math.floor(raw / nb);
  const div = divisor(ecc);
  const blocks = [];
  for (let i = 0, k = 0; i < nb; i++) {
    const len = shortLen - ecc + (i < nShort ? 0 : 1);
    const d = data.slice(k, k + len); k += len;
    blocks.push({ d, e: remainder(d, div) });
  }
  const out = [];
  for (let i = 0; i <= shortLen - ecc; i++) for (const b of blocks) if (i < b.d.length) out.push(b.d[i]);
  for (let i = 0; i < ecc; i++) for (const b of blocks) out.push(b.e[i]);
  return out;
}

function makeGrid(v) {
  const size = v * 4 + 17;
  const m = new Uint8Array(size * size), fn = new Uint8Array(size * size);
  const set = (x, y, dark) => { m[y * size + x] = dark ? 1 : 0; fn[y * size + x] = 1; };
  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  const finder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const x = cx + dx, y = cy + dy;
      if (x < 0 || y < 0 || x >= size || y >= size) continue;
      const d = Math.max(Math.abs(dx), Math.abs(dy));
      set(x, y, d !== 2 && d !== 4);
    }
  };
  finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
  const al = alignPositions(v), n = al.length;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    if ((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0)) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(al[i] + dx, al[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }
  // zones réservées : format (remplies plus tard), module sombre, version
  for (let i = 0; i < 9; i++) { fn[8 * size + i] = 1; fn[i * size + 8] = 1; }
  for (let i = 0; i < 8; i++) { fn[8 * size + size - 1 - i] = 1; fn[(size - 1 - i) * size + 8] = 1; }
  if (v >= 7) {
    let r = v;
    for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1f25);
    const bits = (v << 12) | r;
    for (let i = 0; i < 18; i++) {
      const bit = (bits >>> i) & 1, a = size - 11 + (i % 3), b = Math.floor(i / 3);
      set(a, b, bit); set(b, a, bit);
    }
  }
  return { size, m, fn };
}

function placeData(g, cw) {
  const { size, m, fn } = g;
  let i = 0;
  const total = cw.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j, up = ((right + 1) & 2) === 0;
        const y = up ? size - 1 - vert : vert;
        if (fn[y * size + x]) continue;
        if (i < total) m[y * size + x] = (cw[i >> 3] >>> (7 - (i & 7))) & 1;
        i++;
      }
    }
  }
}

const MASKS = [
  (x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];
function applyMask(g, k) {
  const { size, m, fn } = g, f = MASKS[k];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fn[y * size + x] && f(x, y)) m[y * size + x] ^= 1;
}
function drawFormat(g, k) {
  const { size, m } = g;
  const data = (FORMAT_M << 3) | k;
  let r = data;
  for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537);
  const bits = ((data << 10) | r) ^ 0x5412;
  const bit = (i) => (bits >>> i) & 1;
  const set = (x, y, b) => { m[y * size + x] = b; };
  for (let i = 0; i <= 5; i++) set(8, i, bit(i));
  set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
  for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
  set(8, size - 8, 1); // module toujours sombre
}

function penalty({ size, m }) {
  let p = 0, dark = 0;
  const at = (x, y) => m[y * size + x];
  const FINDER = [1, 0, 1, 1, 1, 0, 1];
  for (let pass = 0; pass < 2; pass++) {
    for (let a = 0; a < size; a++) {
      const line = new Uint8Array(size + 8); // 4 modules clairs de chaque côté (zone de silence)
      for (let b = 0; b < size; b++) line[b + 4] = pass ? at(a, b) : at(b, a);
      let run = 0, prev = -1;
      for (let b = 0; b < size; b++) {
        const c = line[b + 4];
        if (c === prev) run++; else { if (run >= 5) p += run - 2; run = 1; prev = c; }
      }
      if (run >= 5) p += run - 2;
      for (let b = 0; b + 7 <= size + 8; b++) {
        let ok = true;
        for (let k = 0; k < 7 && ok; k++) ok = line[b + k] === FINDER[k];
        if (!ok) continue;
        const before = b >= 4 && !line[b - 1] && !line[b - 2] && !line[b - 3] && !line[b - 4];
        const after = b + 11 <= size + 8 && !line[b + 7] && !line[b + 8] && !line[b + 9] && !line[b + 10];
        if (before || after) p += 40;
      }
    }
  }
  for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++) {
    const c = at(x, y);
    if (c === at(x + 1, y) && c === at(x, y + 1) && c === at(x + 1, y + 1)) p += 3;
  }
  for (let i = 0; i < m.length; i++) dark += m[i];
  const total = size * size;
  p += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
  return p;
}

/** Encode un texte ; null s'il dépasse la capacité de `maxVersion` (25 par défaut : encore lisible sur un écran). */
export function qrEncode(text, { minVersion = 1, maxVersion = 25 } = {}) {
  const bytes = new TextEncoder().encode(String(text));
  let v = Math.max(1, minVersion);
  while (v <= Math.min(40, maxVersion) && qrCapacity(v) < bytes.length) v++;
  if (v > Math.min(40, maxVersion)) return null;
  const cw = codewords(bytes, v);
  let best = null, bestP = Infinity;
  for (let k = 0; k < 8; k++) {
    const g = makeGrid(v);
    placeData(g, cw);
    applyMask(g, k);
    drawFormat(g, k);
    const p = penalty(g);
    if (p < bestP) { bestP = p; best = { version: v, size: g.size, modules: g.m, mask: k }; }
  }
  return best;
}

/** Rendu SVG (modules sombres en un seul tracé, zone de silence de 4 modules). */
export function qrSvg(qr, { label = 'QR code', border = 4 } = {}) {
  const { size, modules } = qr;
  const n = size + border * 2;
  let d = '';
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!modules[y * size + x]) continue;
      let w = 1; // modules sombres contigus d'une même ligne : un seul rectangle
      while (x + w < size && modules[y * size + x + w]) w++;
      d += `M${x + border} ${y + border}h${w}v1h-${w}z`;
      x += w - 1;
    }
  }
  const t = String(label).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  return `<svg class="qr" viewBox="0 0 ${n} ${n}" role="img" aria-label="${t}" shape-rendering="crispEdges" xmlns="http://www.w3.org/2000/svg">`
    + `<rect class="qr__bg" width="${n}" height="${n}"/><path class="qr__fg" d="${d}"/></svg>`;
}
