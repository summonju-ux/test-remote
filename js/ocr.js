// Lecture du nom de la carte par OCR (Tesseract.js, chargé à la demande).
const TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';

let workerPromise = null;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (window.Tesseract) return resolve();
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error("Impossible de charger le moteur de lecture (connexion ?)."));
    document.head.appendChild(s);
  });
}

export function getWorker(onProgress) {
  if (!workerPromise) {
    workerPromise = (async () => {
      await loadScript(TESSERACT_URL);
      const worker = await window.Tesseract.createWorker('eng+fra', 1, {
        logger: (m) => onProgress?.(m),
      });
      return worker;
    })().catch((e) => { workerPromise = null; throw e; });
  }
  return workerPromise;
}

/** Copie une zone d'une source (vidéo ou image) dans un canvas prétraité pour l'OCR. */
export function cropForOcr(source, sx, sy, sw, sh, canvas) {
  const targetH = 140; // hauteur cible pour une ligne de texte
  const scale = Math.max(1, Math.min(4, targetH / sh));
  canvas.width = Math.round(sw * scale);
  canvas.height = Math.round(sh * scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);

  // Niveaux de gris + étirement du contraste, inversion si texte clair sur fond sombre
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  let min = 255, max = 0, sum = 0;
  const n = d.length / 4;
  const gray = new Uint8ClampedArray(n);
  for (let i = 0; i < n; i++) {
    const g = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
    gray[i] = g; sum += g;
    if (g < min) min = g; if (g > max) max = g;
  }
  const invert = sum / n < 110;
  const range = Math.max(1, max - min);
  for (let i = 0; i < n; i++) {
    let v = ((gray[i] - min) / range) * 255;
    if (invert) v = 255 - v;
    d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

const NOISE = new Set(['HP', 'PV', 'BASIC', 'BASE', 'STAGE', 'NIVEAU', 'LV', 'EVOLVES', 'FROM', 'EVOLUE', 'DE', 'TRAINER', 'DRESSEUR', 'POKEMON', 'POKÉMON']);
const KEEP_SHORT = new Set(['V', 'EX', 'GX']);

/** Extrait le meilleur nom candidat du texte OCR. */
export function bestName(text) {
  const candidates = text.split(/\n+/).map((line) => line
    .replace(/[^A-Za-zÀ-ÖØ-öø-ÿ'’\-, ]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !NOISE.has(w.toUpperCase()) && (w.length > 1 || KEEP_SHORT.has(w.toUpperCase())))
    .join(' ')
    .replace(/^[-,' ]+|[-,' ]+$/g, '')
    .trim())
    .filter((l) => l.replace(/[^A-Za-zÀ-ÿ]/g, '').length >= 3);
  if (!candidates.length) return '';
  // Le nom est la ligne la plus « lisible » : on prend la plus longue parmi les premières lignes
  return candidates.slice(0, 3).sort((a, b) => b.length - a.length)[0];
}

export async function readName(canvas, { singleLine = true, onProgress } = {}) {
  const worker = await getWorker(onProgress);
  await worker.setParameters({ tessedit_pageseg_mode: singleLine ? '7' : '3' });
  const { data } = await worker.recognize(canvas);
  return { raw: data.text, name: bestName(data.text), confidence: data.confidence };
}
