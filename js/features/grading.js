// Cartes gradées : sociétés, notes, validation stricte et liens de vérification.
// Champ d'un élément de collection : item.graded = { co, grade, cert?, value? }
//   co : id d'une société (GRADERS) · grade : note de 1 à 10 (demi-points pour BGS, CGC et « Autre »)
//   cert : n° de certificat (lettres, chiffres, tirets) · value : valeur estimée saisie à la main (€, par exemplaire)
// La valeur saisie remplace la cote calculée de l'exemplaire (unitValue, js/core.js).

export const GRADERS = [
  { id: 'PSA', label: 'PSA', half: false },
  { id: 'CGC', label: 'CGC', half: true },
  { id: 'BGS', label: 'BGS (Beckett)', short: 'BGS', half: true },
  { id: 'SGC', label: 'SGC', half: false },
  { id: 'CA', label: 'Collect Aura', short: 'CA', half: true },
  { id: 'OTHER', label: 'Autre', short: 'Gradée', half: true },
];
const PRICE_MAX = 1e7;
const CERT_RE = /^[A-Za-z0-9-]{1,30}$/;

export const graderOf = (id) => GRADERS.find((g) => g.id === id) || null;

/** Note valide pour cette société : entier de 1 à 10, ou demi-point si la société en donne. */
export function validGrade(co, grade) {
  const g = graderOf(co);
  if (!g || !Number.isFinite(grade) || grade < 1 || grade > 10) return false;
  return Number.isInteger(grade) || (g.half && Number.isInteger(grade * 2));
}

/** Notes proposées dans le sélecteur (10 en premier). */
export const gradeSteps = (co) => {
  const half = graderOf(co)?.half;
  const out = [];
  for (let v = 10; v >= 1; v -= half ? 0.5 : 1) out.push(v);
  return out;
};

/** Valide un objet « graded » venu du stockage, d'une sauvegarde ou d'un import ; null s'il est refusé. */
export function cleanGraded(g) {
  if (!g || typeof g !== 'object' || Array.isArray(g)) return null;
  if (!graderOf(g.co) || !validGrade(g.co, g.grade)) return null;
  const out = { co: g.co, grade: g.grade };
  if (typeof g.cert === 'string' && CERT_RE.test(g.cert.trim())) out.cert = g.cert.trim();
  if (Number.isFinite(g.value) && g.value >= 0 && g.value <= PRICE_MAX) out.value = Math.round(g.value * 100) / 100;
  return out;
}

export const fmtGrade = (v) => String(v).replace('.', ',');
/** « PSA 10 », « BGS 9,5 », « Gradée 8 ». */
export function gradeLabel(g) {
  const x = graderOf(g?.co);
  return x ? `${x.short || x.id} ${fmtGrade(g.grade)}` : '';
}

/** Lien de vérification officiel : seulement PSA et CGC (n° de certificat numérique). */
export function certUrl(g) {
  if (!g?.cert || !/^\d{5,12}$/.test(g.cert)) return null;
  if (g.co === 'PSA') return `https://www.psacard.com/cert/${g.cert}`;
  if (g.co === 'CGC') return `https://www.cgccards.com/certlookup/${g.cert}/`;
  return null;
}

/** Lit « PSA 10 », « BGS 9.5 », « CGC Pristine 10 », « Collect Aura 9 » (import d'autres applis). null sinon. */
export function parseGradeText(text) {
  const s = String(text ?? '').trim();
  if (!s || /^(ungraded|raw|non grad|none|aucun|-)/i.test(s)) return null;
  const m = s.match(/^(psa|cgc|bgs|beckett|sgc|collect\s*aura|ca|ace|tag|ags|pca)\b[^\d]*(\d{1,2}(?:[.,]5)?)\s*$/i);
  if (!m) return null;
  const key = m[1].toLowerCase().replace(/\s+/g, ' ');
  const co = { psa: 'PSA', cgc: 'CGC', bgs: 'BGS', beckett: 'BGS', sgc: 'SGC', 'collect aura': 'CA', collectaura: 'CA', ca: 'CA' }[key] || 'OTHER';
  const grade = Number(m[2].replace(',', '.'));
  return validGrade(co, grade) ? { co, grade } : null;
}
