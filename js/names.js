// Correspondance « texte lu sur la carte » -> noms de cartes d'un jeu (lecture du nom, js/ocr.js).
// Module sans DOM, utilisable aussi dans Node pour les mesures.
//
// Tolère les erreurs de lecture : trigrammes pour trouver vite les noms proches, puis distance d'édition
// normalisée ; accents, casse et ponctuation ignorés.

/** Minuscules sans accents ni ponctuation, espaces simples (« Méga-Lucario-ex » -> « mega lucario ex »). */
export function norm(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[’'`´]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

// Suffixes Pokémon souvent illisibles (logos « ex », « V », « VMAX »…) : la carte reste trouvable par l'espèce seule
const PK_SUFFIX = /\s(ex|gx|v|vmax|vstar|v union|break|lv x|prime|legend|star|e4|gl|fb|c|g|4|delta|δ)$/;

/**
 * Clés de recherche d'un nom de carte, avec un poids (1 = nom complet, moins pour un nom partiel).
 * game : règles propres à chaque jeu (faces de Magic, version des personnages de Lorcana, suffixes Pokémon…).
 */
export function keysOf(name, game) {
  const out = [];
  const add = (s, w) => { const k = norm(s); if (k.length >= 3 && !out.some((o) => o[0] === k)) out.push([k, w]); };
  let n = String(name || '');
  if (game === 'onepiece') n = n.replace(/\s+-\s+[A-Z]{1,4}\d{0,3}-\d{2,3}.*$/, '').replace(/\s*\((parallel|alternate art|manga)\)\s*$/i, '');
  add(n, 1);
  if (game === 'magic' && n.includes(' // ')) for (const face of n.split(' // ')) add(face, 1);
  if (game === 'lorcana' && n.includes(' - ')) add(n.split(' - ')[0], 0.85); // le personnage seul : toutes ses versions
  if (game === 'riftbound' && n.includes(', ')) { // « Jinx, Loose Cannon » : champion et titre imprimés séparément
    const [who, title] = n.split(', ');
    add(`${who} ${title}`, 1); add(title, 0.9); add(who, 0.8);
  }
  if (game === 'pokemon') {
    let k = norm(n), prev;
    do { prev = k; k = k.replace(PK_SUFFIX, '').replace(/^(mega|m) (?=\S{3})/, ''); } while (k !== prev);
    if (k !== norm(n)) add(k, 0.9);
  }
  return out;
}

/** Index de noms : clés -> indices de cartes, et trigrammes -> clés. entries : [[nom, indice]]. */
export function buildIndex(entries, game) {
  const keys = [], cards = [], weight = [], byKey = new Map();
  for (const [name, idx] of entries) {
    for (const [k, w] of keysOf(name, game)) {
      let i = byKey.get(k);
      if (i === undefined) { i = keys.length; byKey.set(k, i); keys.push(k); cards.push([]); weight.push(w); }
      else weight[i] = Math.max(weight[i], w);
      cards[i].push(idx);
    }
  }
  const tri = new Map();
  keys.forEach((k, i) => { for (const t of trigrams(k)) { let l = tri.get(t); if (!l) tri.set(t, l = []); if (l[l.length - 1] !== i) l.push(i); } });
  return { keys, cards, weight, byKey, tri, game };
}

function trigrams(s) {
  const p = ` ${s} `, out = new Set();
  for (let i = 0; i + 3 <= p.length; i++) out.add(p.slice(i, i + 3));
  return out;
}

/** Distance d'édition (Levenshtein) bornée : renvoie max+1 dès qu'elle dépasse max. */
export function editDistance(a, b, max = 99) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = new Array(b.length + 1), cur = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i; let low = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < low) low = cur[j];
    }
    if (low > max) return max + 1;
    [prev, cur] = [cur, prev];
  }
  return prev[b.length];
}

/** Similarité 0..1 entre deux chaînes normalisées (1 = identiques). */
export const similarity = (a, b) => {
  const L = Math.max(a.length, b.length);
  return L ? 1 - editDistance(a, b, Math.ceil(L * 0.4)) / L : 0;
};

/** Seuil de similarité exigé selon la longueur : les noms courts doivent être lus sans faute. */
export function minSim(len) {
  if (len < 5) return 1;
  if (len < 16) return 0.8;
  return 0.74; // nom long : une lecture approximative reste très peu probable par hasard
}

/**
 * Meilleure clé de l'index pour une chaîne lue. Renvoie { key, i, sim } ou null.
 * Les candidats viennent des trigrammes partagés (coefficient de Dice), puis la distance d'édition tranche.
 */
export function lookup(index, s) {
  if (s.length < 3) return null;
  const exact = index.byKey.get(s);
  if (exact !== undefined) return { key: s, i: exact, sim: 1 };
  const ts = trigrams(s), count = new Map();
  for (const t of ts) { const l = index.tri.get(t); if (l && l.length < 6000) for (const i of l) count.set(i, (count.get(i) || 0) + 1); }
  let best = null;
  const cands = [...count].map(([i, c]) => [i, (2 * c) / (ts.size + index.keys[i].length + 2)]).filter(([, d]) => d >= 0.4)
    .sort((a, b) => b[1] - a[1]).slice(0, 25);
  for (const [i] of cands) {
    const sim = similarity(s, index.keys[i]);
    if (!best || sim > best.sim) best = { key: index.keys[i], i, sim };
  }
  return best;
}

/**
 * Cherche un nom de carte dans les lignes lues.
 * lines : [{ text, h, conf }] (h : hauteur des lettres en px, conf : confiance moyenne 0..100).
 * Le nom est en général le texte le plus grand de la zone : à similarité égale, la plus grande ligne l'emporte
 * (« Évolue de Salamèche », en petit sous le nom, ne doit pas gagner).
 * Renvoie { key, cards, sim, score, text, weight } ou null.
 */
export function findName(index, lines, { strict = false } = {}) {
  const hmax = Math.max(1, ...lines.map((l) => l.h || 0));
  let best = null, maxSim = 0;
  const consider = (text, h, conf) => {
    const words = norm(text).split(' ').filter(Boolean);
    if (!words.length) return;
    // lettres « utiles » de la ligne (sans les mentions qui entourent le nom : PV, BASE, niveau…)
    const useful = words.filter((x) => x.length > 1 && !STOP.has(x) && /[a-z]/.test(x)).join('').length || 1;
    // tous les groupes de mots consécutifs (le nom est souvent entouré de « PV 120 », « BASE »…)
    for (let a = 0; a < words.length; a++) for (let b = a + 1; b <= Math.min(words.length, a + 7); b++) {
      const s = words.slice(a, b).join(' ');
      if (s.replace(/[^a-z]/g, '').length < 3) continue;
      // « Evolves from Charmeleon » / « Évolue de Reptincel » : nom de l'évolution précédente, pas celui de la carte
      if (a > 0 && (/^(from|fron|frorn|frem|frcm)$/.test(words[a - 1]) || /^(evolv|evolu)/.test(words[a - 1]) || (words[a - 1] === 'de' && /^evolu/.test(words[a - 2] || '')))) continue;
      const m = lookup(index, s);
      if (!m || m.sim < minSim(m.key.length)) continue;
      // part de la ligne expliquée par ce nom : « Goblin » dans « Goblin Kaboomist » ne couvre que la moitié
      const cover = Math.min(1, words.slice(a, b).filter((x) => !STOP.has(x)).join('').length / useful);
      // nom court : lu sans faute, seul sur sa ligne et avec une bonne confiance (sinon trop de hasards)
      if (m.key.length < 6 && (cover < 0.5 || (conf >= 0 && conf < 60))) continue;
      // lecture approximative : confiance minimale, et le nom doit couvrir l'essentiel de la ligne
      if (m.sim < 1 && ((conf >= 0 && conf < 15) || cover < 0.4)) continue;
      // grandes bases (Magic : 34 000 noms, dont beaucoup de mots courants : « Forest », « Duress », « Rally »…) :
      // un nom court n'est retenu que lu sans faute et avec assurance, ou presque sans faute et avec une très bonne confiance
      if (index.keys.length > 12000 && m.key.length < 8 && (m.sim < 1 ? m.sim < 0.85 || conf < 85 : conf >= 0 && conf < 50)) continue;
      // nom noyé dans une phrase (texte de règles lu par erreur : « … Machina monster you control … »)
      if (cover < (m.key.length < 10 ? 0.35 : 0.25)) continue;
      // image entière (pas de contour de carte) : beaucoup de bruit lu, on n'accepte qu'un nom net et assez grand
      if (strict && (m.key.length < 8 ? conf < 85 || m.sim < 1 : conf < 70) ) continue;
      if (strict && h < hmax * 0.4) continue;
      const w = index.weight[m.i];
      if (m.sim > maxSim) maxSim = m.sim;
      // score : ressemblance, taille du texte, part de la ligne couverte, longueur du nom, confiance de lecture
      const score = m.sim * w - 0.35 * (1 - h / hmax) + 0.3 * cover + Math.min(0.08, m.key.length / 200) + (conf >= 0 ? (conf - 70) / 1000 : 0);
      if (!best || score > best.score) best = { key: m.key, cards: index.cards[m.i], sim: m.sim, score, text: s, weight: w, h, cover, conf };
    }
  };
  lines.forEach((l, i) => {
    consider(l.text, l.h, l.conf);
    // nom sur deux lignes (Lorcana : « MICKEY MOUSE » puis « Brave Little Tailor »)
    if ((index.game === 'lorcana' || index.game === 'riftbound') && lines[i + 1]) consider(`${l.text} ${lines[i + 1].text}`, Math.max(l.h, lines[i + 1].h), Math.min(l.conf, lines[i + 1].conf));
  });
  if (best) best.maxSim = maxSim; // meilleure ressemblance parmi tous les noms possibles (pas seulement le retenu)
  return best;
}

// Mentions imprimées autour du nom, sans valeur pour le reconnaître
const STOP = new Set(['hp', 'pv', 'basic', 'base', 'stage', 'niveau', 'trainer', 'dresseur', 'item', 'objet', 'supporter', 'stadium',
  'stade', 'tool', 'outil', 'evolves', 'from', 'evolue', 'de', 'du', 'des', 'la', 'le', 'put', 'on', 'the', 'lv', 'vmax', 'vstar', 'gx', 'ex', 'v']);
