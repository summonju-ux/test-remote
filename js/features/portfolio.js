// Module « portfolio » : valeur de la collection jour après jour, plus-values, statistiques,
// recherche / filtres / tri de la liste, export CSV et sauvegarde / restauration JSON.
import {
  $, $$, esc, eur, pct, today, GAME_LABEL, GAMES, isGame, keyOf, load, store,
  CONDITIONS, conditionOf, LANGS, unitValue, itemValue, hooks, on,
} from '../core.js';
import { safeUrl, safeImage, fold, pokemonFrNamer } from '../api.js';
import { cleanGraded, graderOf, fmtGrade } from './grading.js';
import { importPanel, initImport } from './import-ui.js';
import { cleanDecks } from './decks.js';
import { cleanSessions } from './session.js';
import { cleanAlerts } from './my-copy.js';

const SNAP_KEY = 'cardscan.portfolio.v1';
const VIEW_KEY = 'cardscan.portfolio.view.v1';
const ALERTS_KEY = 'cardscan.alerts.v1';
const DECKS_KEY = 'cardscan.decks.v1';
const SESSIONS_KEY = 'cardscan.sessions.v1'; // sessions de scan closes (js/features/session.js)
const MAX_SNAPS = 730;
const MAX_FILE = 5 * 1024 * 1024;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const RANGES = [['7', '7 j', 7], ['30', '30 j', 30], ['365', '1 an', 365], ['all', 'Tout', Infinity]];
const SORTS = [
  ['value-desc', 'Valeur décroissante'], ['value-asc', 'Valeur croissante'], ['name', 'Nom (A → Z)'],
  ['recent', 'Ajout récent'], ['gain', 'Plus-value (%)'], ['change', 'Variation de cote (%)'],
];
const KINDS = [['all', 'Tout'], ['cards', 'Cartes'], ['sealed', 'Scellés']];
const LAYOUTS = ['list', 'grid'];
const BACKUP_KEY = 'cardscan.backup.v1';   // { at: dernière sauvegarde JSON, snooze: rappel masqué jusqu'à }
const REMIND_MIN = 20;                      // rappel de sauvegarde : à partir de 20 éléments…
const REMIND_DAYS = 30;                     // …sans sauvegarde depuis 30 jours (et « Plus tard » = 30 jours de calme)
const DAY = 86400000;
const ICO = {
  search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>',
  sort: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4v16M3.5 16.5 7 20l3.5-3.5M17 20V4M13.5 7.5 17 4l3.5 3.5"/></svg>',
  list: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11M4 6h1M4 12h1M4 18h1"/></svg>',
  grid: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="6.5" height="6.5" rx="1"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1"/></svg>',
  save: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14"/></svg>',
};

let app;
const isSealed = (it) => it.card?.kind === 'sealed';
/** « 3 cartes », ou « 3 cartes et produits » si la liste compte des produits scellés (lexique de l'appli). */
const nWord = (n, list = app?.state?.collection || []) => `${n} ${list.some(isSealed) ? (n > 1 ? 'cartes et produits' : 'carte ou produit') : (n > 1 ? 'cartes' : 'carte')}`;
const fin = Number.isFinite;

/* ---------------- Instantanés quotidiens ---------------- */

const validSnap = (s) => s && typeof s.d === 'string' && DATE_RE.test(s.d) && fin(s.value) && s.value >= 0
  && Number.isInteger(s.count) && s.count >= 0 && fin(s.cost) && s.cost >= 0;
function cleanSnaps(list) {
  if (!Array.isArray(list)) return [];
  const byDay = new Map();
  for (const s of list) if (validSnap(s)) byDay.set(s.d, { d: s.d, value: s.value, count: s.count, cost: s.cost });
  return [...byDay.values()].sort((a, b) => (a.d < b.d ? -1 : 1)).slice(-MAX_SNAPS);
}
let snaps = cleanSnaps(load(SNAP_KEY, { snapshots: [] }, (v) => v && typeof v === 'object')?.snapshots);

const round2 = (v) => Math.round(v * 100) / 100;
function totals(items) {
  let value = 0, count = 0, cost = 0;
  for (const it of items) {
    value += itemValue(it); count += it.qty;
    if (fin(it.buyPrice)) cost += it.buyPrice * it.qty;
  }
  return { value: round2(value), count, cost: round2(cost) };
}
/** Un seul point par jour : celui du jour est mis à jour avec l'état courant de la collection. */
function recordSnapshot(items) {
  if (!items.length && !snaps.length) return; // rien à suivre pour l'instant
  const t = totals(items);
  const d = today();
  const last = snaps[snaps.length - 1];
  if (last && last.d === d) {
    if (last.value === t.value && last.count === t.count && last.cost === t.cost) return;
    Object.assign(last, t);
  } else {
    snaps.push({ d, ...t });
    if (snaps.length > MAX_SNAPS) snaps = snaps.slice(-MAX_SNAPS);
  }
  store(SNAP_KEY, { snapshots: snaps });
}

/* ---------------- État de l'affichage (filtres, tri…) ---------------- */

const defaultView = () => ({ q: '', game: 'all', kind: 'all', sort: 'value-desc', range: '30', layout: 'list', statsOpen: false, backupOpen: false, dashOpen: true });
function readView() {
  const v = load(VIEW_KEY, {}, (x) => x && typeof x === 'object' && !Array.isArray(x));
  const d = defaultView();
  return {
    q: typeof v.q === 'string' ? v.q.slice(0, 100) : d.q,
    game: v.game === 'all' || isGame(v.game) ? v.game : d.game,
    kind: KINDS.some(([k]) => k === v.kind) ? v.kind : d.kind,
    sort: SORTS.some(([k]) => k === v.sort) ? v.sort : d.sort,
    range: RANGES.some(([k]) => k === v.range) ? v.range : d.range,
    layout: LAYOUTS.includes(v.layout) ? v.layout : d.layout,
    statsOpen: v.statsOpen === true, backupOpen: v.backupOpen === true, dashOpen: v.dashOpen !== false,
  };
}
const view = readView();
const saveView = () => store(VIEW_KEY, view);

/* ---------------- Calculs ---------------- */

/** Plus-value d'un élément : { cost, value, diff, pct } ou null (pas de prix d'achat ou cote inconnue). */
function gainOf(it) {
  if (!fin(it.buyPrice) || it.buyPrice < 0) return null;
  const u = unitValue(it);
  if (u === null) return null;
  const cost = it.buyPrice * it.qty, value = u * it.qty;
  return { cost, value, diff: value - cost, pct: cost > 0 ? ((value - cost) / cost) * 100 : null };
}
/** Variation de cote d'après l'historique (premier vs dernier point). */
function changeOf(it) {
  const h = Array.isArray(it.history) ? it.history.filter((p) => p && fin(p.v)) : [];
  if (h.length < 2 || !(h[0].v > 0)) return null;
  const a = h[0].v, b = h[h.length - 1].v;
  return { from: a, to: b, pct: ((b - a) / a) * 100, since: h[0].d };
}
const signed = (v) => (fin(v) ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${eur(Math.abs(v))}` : '—');
const tone = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : '');

const fmtDay = (d, opts = { day: 'numeric', month: 'short' }) => {
  const [y, m, dd] = d.split('-').map(Number);
  return new Intl.DateTimeFormat('fr-FR', { ...opts, timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, dd)));
};
const dayMinus = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
const compactEur = (v) => (Math.abs(v) >= 1000
  ? new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', notation: 'compact', maximumFractionDigits: 1 }).format(v)
  : new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: Math.abs(v) >= 100 ? 0 : 2 }).format(v));

/* ---------------- Panneau « Valeur de la collection » ---------------- */

const CHART_W = 340, CHART_H = 168, PAD = { l: 46, r: 12, t: 14, b: 26 };

function chartSvg(points, CW = CHART_W, CH = CHART_H) {
  const vs = points.map((p) => p.value);
  let lo = Math.min(...vs), hi = Math.max(...vs);
  if (hi - lo < 0.01) { const m = Math.max(hi * 0.05, 1); lo -= m; hi += m; }
  else { const m = (hi - lo) * 0.12; lo -= m; hi += m; }
  if (lo < 0 && Math.min(...vs) >= 0) lo = 0;
  const iw = CW - PAD.l - PAD.r, ih = CH - PAD.t - PAD.b;
  const x = (i) => PAD.l + (points.length === 1 ? iw / 2 : (i / (points.length - 1)) * iw);
  const y = (v) => PAD.t + (1 - (v - lo) / (hi - lo)) * ih;
  const xy = points.map((p, i) => [x(i), y(p.value)]);
  const line = xy.map(([a, b], i) => `${i ? 'L' : 'M'}${a.toFixed(1)},${b.toFixed(1)}`).join('');
  const area = `${line}L${xy[xy.length - 1][0].toFixed(1)},${PAD.t + ih}L${xy[0][0].toFixed(1)},${PAD.t + ih}Z`;
  const ticks = [0, 0.5, 1].map((f) => lo + (hi - lo) * f);
  const grid = ticks.map((v) => `<line class="pf-grid" x1="${PAD.l}" x2="${CW - PAD.r}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}"/>
    <text class="pf-axis" x="${PAD.l - 6}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end">${esc(compactEur(v))}</text>`).join('');
  const first = points[0], last = points[points.length - 1];
  const trendCls = last.value > first.value ? 'up' : last.value < first.value ? 'down' : 'flat';
  const [lx, ly] = xy[xy.length - 1];
  return `<svg class="pf-chart ${trendCls}" viewBox="0 0 ${CW} ${CH}" role="img"
      aria-label="Valeur de la collection du ${esc(fmtDay(first.d, { day: 'numeric', month: 'long', year: 'numeric' }))} (${esc(eur(first.value))}) au ${esc(fmtDay(last.d, { day: 'numeric', month: 'long', year: 'numeric' }))} (${esc(eur(last.value))})">
    ${grid}
    <path class="pf-area" d="${area}"/>
    <path class="pf-line" d="${line}"/>
    <text class="pf-axis" x="${PAD.l}" y="${CH - 6}">${esc(fmtDay(first.d))}</text>
    <text class="pf-axis" x="${CW - PAD.r}" y="${CH - 6}" text-anchor="end">${esc(fmtDay(last.d))}</text>
    <line class="pf-cursor" x1="${lx.toFixed(1)}" x2="${lx.toFixed(1)}" y1="${PAD.t}" y2="${PAD.t + ih}"/>
    <circle class="pf-dot" cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" r="4"/>
  </svg>`;
}

function inRange(range) {
  const r = RANGES.find(([k]) => k === range) || RANGES[1];
  if (r[2] === Infinity) return snaps;
  const from = dayMinus(r[2] - 1);
  return snaps.filter((s) => s.d >= from);
}

/** Variation de la valeur sur la période choisie : { diff, pct, pts } ou null (moins de 2 relevés). */
function periodChange() {
  const pts = inRange(view.range);
  if (pts.length < 2) return null;
  const a = pts[0], b = pts[pts.length - 1];
  const diff = b.value - a.value;
  return { diff, pct: a.value > 0 ? (diff / a.value) * 100 : null, pts };
}
const RANGE_LABEL = { 7: 'sur 7 jours', 30: 'sur 30 jours', 365: 'sur 1 an', all: 'depuis le début du suivi' };

/** Mini courbe (sparkline) pour l'en-tête. */
function sparkline(points) {
  const W = 96, H = 32, P = 3;
  const vs = points.map((p) => p.value);
  let lo = Math.min(...vs), hi = Math.max(...vs);
  if (hi - lo < 0.01) { lo -= 1; hi += 1; }
  const x = (i) => P + (i / (points.length - 1)) * (W - 2 * P);
  const y = (v) => P + (1 - (v - lo) / (hi - lo)) * (H - 2 * P);
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join('');
  const last = points[points.length - 1];
  const cls = last.value > points[0].value ? 'up' : last.value < points[0].value ? 'down' : 'flat';
  return `<svg class="pf-spark ${cls}" viewBox="0 0 ${W} ${H}" aria-hidden="true"><path d="${d}"/>
    <circle cx="${x(points.length - 1).toFixed(1)}" cy="${y(last.value).toFixed(1)}" r="2.5"/></svg>`;
}

/* ---------------- En-tête : variation + mini courbe + période (slot « head ») ---------------- */

function renderTrend(items) {
  recordSnapshot(items);
  if (!items.length) return '';
  if (snaps.length < 2) {
    return '<p class="pf-trend__hint">Évolution visible dès demain : la valeur est relevée chaque jour.</p>';
  }
  const ch = periodChange();
  const range = `<div class="seg pf-range" role="radiogroup" aria-label="Période de la variation">${RANGES.map(([k, l]) =>
    `<button type="button" role="radio" data-range="${k}" aria-checked="${view.range === k}">${l}</button>`).join('')}</div>`;
  const delta = ch
    ? `<p class="pf-trend__delta ${tone(ch.diff)}"><span class="tag tag--${ch.diff > 0 ? 'up' : ch.diff < 0 ? 'down' : ''}"><span aria-hidden="true">${ch.diff > 0 ? '▲' : ch.diff < 0 ? '▼' : '='}</span> ${esc(signed(ch.diff))}${ch.pct !== null ? `<span class="pf-trend__pct"> · ${esc(pct(ch.pct))}</span>` : ''}</span>
      <span class="visually-hidden">${esc(RANGE_LABEL[view.range])}</span></p>`
    : '<p class="pf-trend__delta"><span class="pf-trend__hint">Un seul relevé sur cette période</span></p>';
  return `${ch ? `<button type="button" class="pf-spark-btn" data-open-value aria-label="Voir l'évolution détaillée">${sparkline(ch.pts)}</button>` : ''}
    <div class="pf-trend__row">${delta}${range}</div>`;
}
function bindTrend(root) {
  root.addEventListener('click', (e) => {
    if (e.target.closest('[data-open-value]')) { app.openCollectionSheet?.('pf-value'); return; }
    const b = e.target.closest('[data-range]');
    if (!b) return;
    view.range = b.dataset.range; saveView();
    app.renderCollection();
    $(`#collection-trend [data-range="${CSS.escape(view.range)}"]`)?.focus();
  });
  // flèches dans le groupe de périodes (radiogroup)
  root.addEventListener('keydown', (e) => {
    const b = e.target.closest('[data-range]');
    if (!b || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    const i = RANGES.findIndex(([k]) => k === view.range) + (e.key === 'ArrowRight' ? 1 : -1);
    view.range = RANGES[(i + RANGES.length) % RANGES.length][0]; saveView();
    app.renderCollection();
    $(`#collection-trend [data-range="${CSS.escape(view.range)}"]`)?.focus();
  });
}

/* ---------------- Menu : « Évolution et plus-value » ---------------- */

function renderValue(items) {
  if (!items.length && !snaps.length) return '';
  const pts = inRange(view.range);
  const rangeLabel = RANGE_LABEL[view.range];
  let chart;
  if (snaps.length < 2) {
    chart = `<p class="pf-hint">La courbe se construit jour après jour (un relevé par jour). Premier relevé : ${esc(eur(snaps[0]?.value))} le ${esc(fmtDay(snaps[0]?.d || today(), { day: 'numeric', month: 'long' }))}.</p>`;
  } else if (pts.length < 2) {
    chart = '<p class="pf-hint">Un seul relevé sur cette période. Choisissez une période plus longue ou revenez dans quelques jours.</p>';
  } else {
    const a = pts[0], b = pts[pts.length - 1];
    const diff = b.value - a.value;
    const p = a.value > 0 ? (diff / a.value) * 100 : null;
    chart = `<p class="pf-change ${tone(diff)}"><strong class="price price--md">${esc(signed(diff))}</strong> <span>${esc(pct(p))}</span>
        <small>${esc(rangeLabel)} · ${pts.length} relevés</small></p>
      <div class="pf-chart-box" tabindex="0" aria-describedby="pf-readout"
        aria-label="Graphique de la valeur ; flèches gauche et droite pour parcourir les relevés">
        ${chartSvg(pts)}
      </div>
      <p class="pf-readout" id="pf-readout" aria-live="polite">${esc(fmtDay(b.d, { weekday: 'short', day: 'numeric', month: 'long' }))} : <strong>${esc(eur(b.value))}</strong> · ${nWord(b.count)}</p>`;
  }
  const range = `<div class="seg pf-range" role="radiogroup" aria-label="Période du graphique">${RANGES.map(([k, l]) =>
    `<button type="button" role="radio" data-range="${k}" aria-checked="${view.range === k}">${l}</button>`).join('')}</div>`;

  // plus-value globale sur les éléments qui ont un prix d'achat
  let cost = 0, value = 0, n = 0, unknown = 0;
  for (const it of items) {
    if (!fin(it.buyPrice)) continue;
    const g = gainOf(it);
    if (!g) { unknown++; continue; }
    cost += g.cost; value += g.value; n++;
  }
  const gain = n ? `<div class="pf-gain">
      <div><span class="pf-k">Plus-value latente</span>
        <strong class="price price--md ${tone(value - cost)}">${esc(signed(value - cost))}</strong>
        <span class="${tone(value - cost)}">${cost > 0 ? esc(pct(((value - cost) / cost) * 100)) : ''}</span></div>
      <p>Sur ${nWord(n)} avec prix d'achat : payé ${esc(eur(cost))}, estimé ${esc(eur(value))}.${unknown ? ` ${unknown} autre${unknown > 1 ? 's' : ''} sans cote connue.` : ''}</p>
    </div>`
    : '<p class="pf-hint pf-gain-empty">Indiquez un prix d\'achat dans la fiche d\'une carte pour suivre vos plus-values.</p>';

  return `<div class="pf-head"><h3 class="pf-title">Évolution et plus-value</h3>${snaps.length > 1 ? range : ''}</div>${chart}${gain}`;
}

function bindValue(root) {
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-range]');
    if (!b) return;
    view.range = b.dataset.range; saveView();
    app.renderCollection();
    $('[data-panel="pf-value"] [data-range="' + CSS.escape(view.range) + '"]')?.focus();
  });
  bindChart(root);
}
/** Graphique interactif (survol, flèches) : la ligne de lecture suit le relevé pointé. */
function bindChart(root, CW = CHART_W) {
  const box = $('.pf-chart-box', root);
  if (!box) return;
  const pts = inRange(view.range);
  const svg = $('svg', box), cur = $('.pf-cursor', box), dot = $('.pf-dot', box), out = $('.pf-readout', root);
  const iw = CW - PAD.l - PAD.r;
  const vs = pts.map((p) => p.value);
  // mêmes bornes que chartSvg : on relit la position des points depuis le tracé
  const coords = $('.pf-line', box).getAttribute('d').slice(1).split('L').map((s) => s.split(',').map(Number));
  let idx = pts.length - 1;
  const show = (i) => {
    idx = Math.max(0, Math.min(pts.length - 1, i));
    const [cx, cy] = coords[idx];
    cur.setAttribute('x1', cx); cur.setAttribute('x2', cx); dot.setAttribute('cx', cx); dot.setAttribute('cy', cy);
    const p = pts[idx];
    out.innerHTML = `${esc(fmtDay(p.d, { weekday: 'short', day: 'numeric', month: 'long' }))} : <strong>${esc(eur(p.value))}</strong> · ${nWord(p.count)}`;
  };
  const fromPointer = (e) => {
    const r = svg.getBoundingClientRect();
    const xv = ((e.clientX - r.left) / r.width) * CW;
    show(Math.round(((xv - PAD.l) / iw) * (vs.length - 1)));
  };
  box.addEventListener('pointermove', fromPointer);
  box.addEventListener('pointerdown', fromPointer);
  box.addEventListener('pointerleave', () => show(pts.length - 1));
  box.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, Home: -Infinity, End: Infinity }[e.key];
    if (step === undefined) return;
    e.preventDefault();
    show(step === -Infinity ? 0 : step === Infinity ? pts.length - 1 : idx + step);
  });
}

/* ---------------- Panneau « Statistiques » ---------------- */

function bar(p) {
  const w = Math.max(0, Math.min(100, p)).toFixed(1);
  return `<svg class="pf-bar" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true">
    <rect class="pf-bar-bg" width="100" height="8" rx="2"/><rect class="pf-bar-fg" width="${w}" height="8" rx="2"/></svg>`;
}
function itemLine(it, right, cls = '') {
  return `<li><button type="button" class="pf-item" data-open="${esc(it.key)}">
    <span class="pf-item-name">${esc(it.card.name)}${it.qty > 1 ? ` <span class="pf-muted">×${it.qty}</span>` : ''}
      <small>${esc(GAME_LABEL[it.card.game])}${it.card.set ? ' · ' + esc(it.card.set) : ''}</small></span>
    <span class="pf-item-val ${cls}">${right}</span></button></li>`;
}

function byGameOf(items) {
  return GAMES.map((g) => {
    const list = items.filter((it) => it.card.game === g);
    return { g, n: list.reduce((s, it) => s + it.qty, 0), v: list.reduce((s, it) => s + itemValue(it), 0) };
  }).filter((x) => x.n).sort((a, b) => b.v - a.v);
}
function gamesBars(items) {
  const total = items.reduce((s, it) => s + itemValue(it), 0);
  return `<ul class="pf-bars">${byGameOf(items).map((x) => {
    const p = total > 0 ? (x.v / total) * 100 : 0;
    return `<li data-game="${esc(x.g)}"><div class="pf-bar-row"><span>${esc(GAME_LABEL[x.g])} <span class="pf-muted">· ${x.n}</span></span>
      <span><strong>${esc(eur(x.v))}</strong> <span class="pf-muted">${p.toFixed(0)} %</span></span></div>${bar(p)}</li>`;
  }).join('')}</ul>`;
}
const topOf = (items, n = 5) => items.filter((it) => unitValue(it) !== null).sort((a, b) => unitValue(b) - unitValue(a)).slice(0, n);
function moversOf(items, n = 3) {
  const moves = items.map((it) => ({ it, c: changeOf(it) })).filter((x) => x.c && x.c.pct !== 0);
  return { any: moves.length > 0,
    ups: moves.filter((x) => x.c.pct > 0).sort((a, b) => b.c.pct - a.c.pct).slice(0, n),
    downs: moves.filter((x) => x.c.pct < 0).sort((a, b) => a.c.pct - b.c.pct).slice(0, n) };
}
const moverLines = (l, cls) => l.map(({ it, c }) => itemLine(it, `${esc(pct(c.pct))}<small>${esc(eur(c.from))} → ${esc(eur(c.to))}</small>`, cls)).join('');

function renderStats(items) {
  if (!items.length) return '';
  const byGame = byGameOf(items);
  const games = `<h3>Répartition par jeu</h3>${gamesBars(items)}`;

  const sealed = items.filter(isSealed), cards = items.filter((it) => !isSealed(it));
  const sum = (l) => l.reduce((s, it) => s + itemValue(it), 0);
  const cnt = (l) => l.reduce((s, it) => s + it.qty, 0);
  const kinds = `<div class="pf-tiles">
    <div class="pf-tile"><span class="pf-k">Cartes</span><strong>${esc(eur(sum(cards)))}</strong><small>${cnt(cards)} exemplaire${cnt(cards) > 1 ? 's' : ''}</small></div>
    <div class="pf-tile"><span class="pf-k">Scellés</span><strong>${esc(eur(sum(sealed)))}</strong><small>${cnt(sealed)} produit${cnt(sealed) > 1 ? 's' : ''}</small></div>
    <div class="pf-tile"><span class="pf-k">Sans cote</span><strong>${items.filter((it) => unitValue(it) === null).length}</strong><small>sans prix connu</small></div>
  </div>`;

  const top = topOf(items);
  const topHtml = top.length ? `<h3>Les plus chers <span class="pf-muted">(prix unitaire)</span></h3><ol class="pf-list">${top.map((it) => itemLine(it, esc(eur(unitValue(it))))).join('')}</ol>` : '';

  const { any, ups, downs } = moversOf(items);
  const mv = moverLines;
  const movers = any
    ? `<h3>Plus fortes variations <span class="pf-muted">(depuis le 1er relevé de chaque carte)</span></h3>
      ${ups.length ? `<p class="pf-sub up">En hausse</p><ul class="pf-list">${mv(ups, 'up')}</ul>` : ''}
      ${downs.length ? `<p class="pf-sub down">En baisse</p><ul class="pf-list">${mv(downs, 'down')}</ul>` : ''}`
    : '<h3>Plus fortes variations</h3><p class="pf-hint">Pas encore assez d\'historique : actualisez les cotes au fil des jours pour voir les hausses et les baisses.</p>';

  return `<details class="pf-details" data-details="statsOpen"${view.statsOpen ? ' open' : ''}>
    <summary><span class="pf-details__title">Statistiques</span><span class="pf-muted">${byGame.length} jeu${byGame.length > 1 ? 'x' : ''} · ${nWord(cnt(items), items)}</span><svg class="dsec__chev" aria-hidden="true" viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg></summary>
    <div class="pf-body">${games}${kinds}${topHtml}${movers}</div></details>`;
}
function bindDetails(root) {
  for (const d of $$('details[data-details]', root)) {
    d.addEventListener('toggle', () => { view[d.dataset.details] = d.open; saveView(); });
  }
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-open]');
    const it = b && app.state.collection.find((x) => x.key === b.dataset.open);
    if (it) app.openDetail(it.card);
  });
}

/* ---------------- Tableau de bord (grand écran) : indicateurs, courbe, répartition, plus chères, variations ---------------- */

const WIDE = matchMedia('(min-width: 1100px)');
const DASH_W = 720, DASH_H = 230;
function gainSum(items) {
  let cost = 0, value = 0, n = 0;
  for (const it of items) { const g = fin(it.buyPrice) ? gainOf(it) : null; if (g) { cost += g.cost; value += g.value; n++; } }
  return n ? { diff: value - cost, pct: cost > 0 ? ((value - cost) / cost) * 100 : null, n } : null;
}
function kpi(label, value, sub = '', cls = '') {
  return `<div class="pf-kpi"><span class="pf-k">${label}</span><strong class="pf-kpi__v ${cls}">${value}</strong>${sub ? `<small>${sub}</small>` : ''}</div>`;
}
function kindsSplit(items) {
  const sealed = items.filter(isSealed), cards = items.filter((it) => !isSealed(it));
  const sum = (l) => l.reduce((t, it) => t + itemValue(it), 0), cnt = (l) => l.reduce((n, it) => n + it.qty, 0);
  return `<div class="pf-tiles pf-dash__kinds">
    <div class="pf-tile"><span class="pf-k">Cartes</span><strong>${esc(eur(sum(cards)))}</strong><small>${cnt(cards)} ex.</small></div>
    <div class="pf-tile"><span class="pf-k">Scellés</span><strong>${esc(eur(sum(sealed)))}</strong><small>${cnt(sealed)} produit${cnt(sealed) > 1 ? 's' : ''}</small></div>
  </div>`;
}
function renderDash(items) {
  if (!WIDE.matches || !items.length) return '';
  const count = items.reduce((n, it) => n + it.qty, 0);
  const ch = periodChange(), g = gainSum(items);
  const noPrice = items.filter((it) => unitValue(it) === null).length;
  const kpis = `<div class="pf-dash__kpis">
    ${kpi('Exemplaires', String(count), `${items.length} référence${items.length > 1 ? 's' : ''} · ${byGameOf(items).length} jeu${byGameOf(items).length > 1 ? 'x' : ''}`)}
    ${kpi(`Variation ${esc(RANGE_LABEL[view.range])}`, ch ? esc(signed(ch.diff)) : '—', ch ? (ch.pct !== null ? esc(pct(ch.pct)) : '') : 'pas encore assez de relevés', ch ? tone(ch.diff) : '')}
    ${kpi('Plus-value latente', g ? esc(signed(g.diff)) : '—', g ? `${g.pct !== null ? esc(pct(g.pct)) + ' · ' : ''}${g.n} avec prix d'achat` : 'indiquez vos prix d\'achat', g ? tone(g.diff) : '')}
    ${kpi('Sans cote', String(noPrice), noPrice ? 'à actualiser ou à vérifier' : 'tout est coté')}
  </div>`;

  const pts = inRange(view.range);
  const range = `<div class="seg pf-range" role="radiogroup" aria-label="Période">${RANGES.map(([k, l]) =>
    `<button type="button" role="radio" data-range="${k}" aria-checked="${view.range === k}">${l}</button>`).join('')}</div>`;
  const last = pts[pts.length - 1];
  const chart = pts.length >= 2
    ? `<div class="pf-chart-box" tabindex="0" aria-describedby="pf-dash-readout" aria-label="Graphique de la valeur ; flèches gauche et droite pour parcourir les relevés">${chartSvg(pts, DASH_W, DASH_H)}</div>
      <p class="pf-readout" id="pf-dash-readout" aria-live="polite">${esc(fmtDay(last.d, { weekday: 'short', day: 'numeric', month: 'long' }))} : <strong>${esc(eur(last.value))}</strong> · ${nWord(last.count)}</p>`
    : `<p class="pf-hint pf-dash__wait">La courbe se construit jour après jour : un relevé de la valeur est fait chaque jour où vous ouvrez l'appli.${snaps[0] ? ` Premier relevé : ${esc(eur(snaps[0].value))} le ${esc(fmtDay(snaps[0].d, { day: 'numeric', month: 'long' }))}.` : ''}</p>`;

  const top = topOf(items);
  const { any, ups, downs } = moversOf(items, 4);
  const card = (cls, title, body, extra = '') => `<section class="pf-card ${cls}"><div class="pf-card__head"><h3>${title}</h3>${extra}</div>${body}</section>`;
  return `<details class="pf-dash" data-details="dashOpen"${view.dashOpen ? ' open' : ''}>
    <summary><span class="pf-details__title">Tableau de bord</span><svg class="dsec__chev" aria-hidden="true" viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg></summary>
    ${kpis}
    <div class="pf-dash__grid">
      ${card('pf-card--chart', 'Valeur de la collection', chart, range)}
      ${card('pf-card--games', 'Répartition par jeu', gamesBars(items) + kindsSplit(items))}
      ${card('pf-card--top', 'Les plus chères', top.length ? `<ol class="pf-list">${top.map((it) => itemLine(it, esc(eur(unitValue(it))))).join('')}</ol>` : '<p class="pf-hint">Aucune cote pour l\'instant.</p>')}
      ${card('pf-card--up', 'En hausse', any && ups.length ? `<ul class="pf-list">${moverLines(ups, 'up')}</ul>` : '<p class="pf-hint">Aucune hausse relevée pour l\'instant : les variations apparaissent au fil des actualisations.</p>')}
      ${card('pf-card--down', 'En baisse', any && downs.length ? `<ul class="pf-list">${moverLines(downs, 'down')}</ul>` : '<p class="pf-hint">Aucune baisse relevée pour l\'instant.</p>')}
    </div>
  </details>`;
}
function bindDash(root) {
  bindDetails(root);
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-range]');
    if (!b) return;
    view.range = b.dataset.range; saveView();
    app.renderCollection();
    $(`[data-panel="pf-dash"] [data-range="${CSS.escape(view.range)}"]`)?.focus();
  });
  bindChart(root, DASH_W);
}

/* ---------------- Recherche, filtres, tri ---------------- */

// Noms français : `nameFr` enregistré avec la carte, sinon (Pokémon) traduction de l'espèce, chargée à la 1re recherche
let pkmFr = null;          // (nom anglais) => nom français ('' si inconnu)
let pkmFrLoading = false;
function frNameOf(card) {
  if (typeof card.nameFr === 'string' && card.nameFr) return card.nameFr;
  if (card.game !== 'pokemon') return '';
  if (pkmFr) return pkmFr(card.name);
  if (!pkmFrLoading) {
    pkmFrLoading = true;
    pokemonFrNamer().then((f) => {
      if (!f) { pkmFrLoading = false; return; } // liste indisponible : on retentera à la prochaine frappe
      pkmFr = f;
      if (!view.q.trim()) return;
      app.renderCollectionList(); // la liste filtrée tient maintenant compte des noms français
      const count = $('[data-count]');
      if (count) count.textContent = countText(app.state.collection.length);
    }).catch(() => { pkmFrLoading = false; });
  }
  return '';
}

function transform(items) {
  // accents, casse et ponctuation ignorés (« dracaufeu », « l'anneau » = « L'Anneau »)
  const q = fold(view.q);
  const words = q ? q.split(' ') : [];
  let list = items.filter((it) => {
    if (view.game !== 'all' && it.card.game !== view.game) return false;
    if (view.kind === 'sealed' && !isSealed(it)) return false;
    if (view.kind === 'cards' && isSealed(it)) return false;
    if (!words.length) return true;
    const c = it.card;
    const hay = fold(`${c.name} ${frNameOf(c)} ${c.set} ${c.setCode || ''} ${c.number} ${it.notes || ''}`);
    return words.every((w) => hay.includes(w));
  });
  const nullsLast = (f, dir) => (a, b) => {
    const x = f(a), y = f(b);
    if (x === null && y === null) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    return dir * (x - y);
  };
  const cmp = {
    'value-desc': (a, b) => itemValue(b) - itemValue(a),
    'value-asc': (a, b) => itemValue(a) - itemValue(b),
    name: (a, b) => a.card.name.localeCompare(b.card.name, 'fr', { sensitivity: 'base' }),
    recent: (a, b) => (b.addedAt || 0) - (a.addedAt || 0),
    gain: nullsLast((it) => gainOf(it)?.pct ?? null, -1),
    change: nullsLast((it) => changeOf(it)?.pct ?? null, -1),
  }[view.sort];
  list = [...list].sort(cmp);
  lastShown = list.length;
  return list;
}
let lastShown = 0;
let focusState = null; // champ de la barre d'outils qui avait le focus avant un nouveau rendu

const SORT_SHORT = { 'value-desc': 'valeur ↓', 'value-asc': 'valeur ↑', name: 'nom A → Z', recent: 'ajout récent', gain: 'plus-value', change: 'variation' };
const isFiltered = () => !!(view.q || view.game !== 'all' || view.kind !== 'all');

function chipsHtml(items) {
  const games = GAMES.filter((g) => items.some((it) => it.card.game === g));
  if (view.game !== 'all' && !games.includes(view.game)) view.game = 'all';
  const hasSealed = items.some(isSealed), hasCards = items.some((it) => !isSealed(it));
  if (!(hasSealed && hasCards)) view.kind = 'all';
  const n = (f) => items.filter(f).reduce((s, it) => s + it.qty, 0);
  const chip = (attr, val, cur, label, count, extra = '') =>
    `<button type="button" class="chip" ${attr}="${esc(val)}" aria-pressed="${cur === val}"${extra}>${label}${count !== null ? ` <span class="pf-chip-n">${count}</span>` : ''}</button>`;
  const out = [];
  if (games.length > 1) {
    out.push(chip('data-fgame', 'all', view.game, 'Tous', null));
    for (const g of games) out.push(chip('data-fgame', g, view.game, `<span class="game-dot" aria-hidden="true"></span>${esc(GAME_LABEL[g])}`, n((it) => it.card.game === g), ` data-game="${g}"`));
  }
  if (hasSealed && hasCards) {
    if (out.length) out.push('<span class="pf-chips-sep" aria-hidden="true"></span>');
    out.push(chip('data-fkind', 'cards', view.kind, 'Cartes', n((it) => !isSealed(it))), chip('data-fkind', 'sealed', view.kind, 'Scellés', n(isSealed)));
  }
  return out.join('');
}

function renderTools(items) {
  const active = document.activeElement;
  focusState = active && active.closest?.('[data-panel="pf-tools"]') && (active.name || active.dataset?.focusKey)
    ? { name: active.name, key: active.dataset?.focusKey, start: active.selectionStart, end: active.selectionEnd } : null;
  if (items.length < 2) return '';
  const opt = (v, l, cur) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(l)}</option>`;
  const chips = chipsHtml(items);
  return `<form class="pf-tools" role="search" aria-label="Filtrer la collection">
    <div class="pf-tools__row">
      <div class="pf-search">
        <label for="pf-q" class="visually-hidden">Rechercher dans la collection</label>
        ${ICO.search}
        <input id="pf-q" name="q" type="search" autocomplete="off" enterkeyhint="search" maxlength="100"
          placeholder="Chercher" value="${esc(view.q)}">
      </div>
      <label class="pf-sort" title="Trier"><span class="visually-hidden">Trier la collection</span>${ICO.sort}
        <select name="sort">${SORTS.map(([k, l]) => opt(k, l, view.sort)).join('')}</select></label>
      <div class="seg pf-layout" role="radiogroup" aria-label="Affichage">
        <button type="button" role="radio" data-layout="list" data-focus-key="layout-list" aria-checked="${view.layout === 'list'}" aria-label="Liste" title="Liste">${ICO.list}</button>
        <button type="button" role="radio" data-layout="grid" data-focus-key="layout-grid" aria-checked="${view.layout === 'grid'}" aria-label="Grille" title="Grille">${ICO.grid}</button>
      </div>
    </div>
    ${chips ? `<div class="pf-chips" role="group" aria-label="Filtrer par jeu ou par type">${chips}</div>` : ''}
    <p class="pf-count"><span data-count aria-live="polite"></span><button type="button" class="pf-reset" data-reset${isFiltered() ? '' : ' hidden'}>Effacer les filtres</button></p>
  </form>`;
}
function countText(total) {
  const base = lastShown === total ? nWord(total) : `${lastShown} sur ${nWord(total)}`;
  return `${base} · tri : ${SORT_SHORT[view.sort] || ''}`;
}
function resetFilters() {
  Object.assign(view, { q: '', game: 'all', kind: 'all' }); saveView();
  app.renderCollection();
  $('#pf-q')?.focus({ preventScroll: true });
}
function bindTools(root) {
  const form = $('form', root);
  if (!form) return;
  const total = () => app.state.collection.length;
  const count = $('[data-count]', root);
  // lastShown n'est connu qu'après la transformation : on remet le compteur à jour juste après
  queueMicrotask(() => { count.textContent = countText(total()); });
  const apply = () => {
    app.renderCollectionList();
    count.textContent = countText(total());
    $('[data-reset]', root).hidden = !isFiltered();
    for (const b of $$('[data-fgame]', root)) b.setAttribute('aria-pressed', String(b.dataset.fgame === view.game));
    for (const b of $$('[data-fkind]', root)) b.setAttribute('aria-pressed', String(b.dataset.fkind === view.kind));
    for (const b of $$('[data-layout]', root)) b.setAttribute('aria-checked', String(b.dataset.layout === view.layout));
  };
  let t;
  form.addEventListener('submit', (e) => { e.preventDefault(); $('#pf-q', root).blur(); });
  form.addEventListener('input', (e) => {
    const el = e.target;
    if (el.name === 'q') { view.q = el.value.slice(0, 100); clearTimeout(t); t = setTimeout(saveView, 400); apply(); }
  });
  form.addEventListener('change', (e) => {
    if (e.target.name === 'sort') { view.sort = e.target.value; saveView(); apply(); }
  });
  root.addEventListener('click', (e) => {
    if (e.target.closest('[data-reset]')) { resetFilters(); return; }
    const g = e.target.closest('[data-fgame]');
    if (g) { view.game = g.dataset.fgame === view.game && g.dataset.fgame !== 'all' ? 'all' : g.dataset.fgame; saveView(); apply(); return; }
    const k = e.target.closest('[data-fkind]');
    if (k) { view.kind = view.kind === k.dataset.fkind ? 'all' : k.dataset.fkind; saveView(); apply(); return; }
    const l = e.target.closest('[data-layout]');
    if (l) { view.layout = l.dataset.layout; saveView(); apply(); }
  });
  $('.pf-layout', root)?.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    view.layout = view.layout === 'list' ? 'grid' : 'list'; saveView(); apply();
    $(`[data-layout="${view.layout}"]`, root)?.focus();
  });
  if (focusState) {
    const el = focusState.name ? form.elements[focusState.name] : $(`[data-focus-key="${CSS.escape(focusState.key)}"]`, root);
    if (el) {
      el.focus({ preventScroll: true });
      if (el.setSelectionRange && fin(focusState.start)) try { el.setSelectionRange(focusState.start, focusState.end); } catch { /* select */ }
    }
    focusState = null;
  }
}

/* ---------------- Export CSV ---------------- */

const num2 = (v) => (fin(v) ? (Math.round((v + Number.EPSILON * Math.abs(v)) * 100) / 100).toFixed(2).replace('.', ',') : '');
/** Cellule texte : neutralise les formules tableur puis échappe pour le CSV. */
function textCell(v) {
  let s = String(v ?? '').replace(/\r\n?|\n/g, ' ');
  if (/^[=+\-@\t]/.test(s)) s = `'${s}`;
  return /[;"]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}
function toCsv(items) {
  const head = ['Jeu', 'Nom', 'Extension', 'Numéro', 'Version', 'État', 'Langue', 'Quantité',
    'Prix unitaire estimé (€)', 'Valeur (€)', "Prix d'achat unitaire (€)", 'Plus-value (€)', 'Lien Cardmarket',
    'Gradée (société)', 'Note', 'N° de certificat', 'Valeur gradée saisie (€)'];
  const rows = items.map((it) => {
    const c = it.card;
    const fin_ = it.finish && Array.isArray(c.finishes) ? c.finishes.find((f) => f.id === it.finish) : null;
    const u = unitValue(it);
    const g = gainOf(it);
    return [
      textCell(GAME_LABEL[c.game]), textCell(c.name), textCell(c.game === 'yugioh' && !isSealed(it) ? '' : c.set), // Yu-Gi-Oh! : ce champ porte le type de la carte, pas une extension
      textCell(c.number),
      textCell(fin_?.label || (isSealed(it) ? 'Produit scellé' : '')),
      textCell(isSealed(it) ? '' : conditionOf(it.condition).name),
      textCell(LANGS.find(([k]) => k && k === it.lang)?.[1] || 'Non précisée'),
      String(it.qty), num2(u), u === null ? '' : num2(itemValue(it)),
      num2(fin(it.buyPrice) ? it.buyPrice : null), g ? num2(g.diff) : '',
      textCell(safeUrl(c.cardmarketUrl, c)),
      ...gradeCells(it),
    ].join(';');
  });
  return '\uFEFF' + [head.map(textCell).join(';'), ...rows].join('\r\n') + '\r\n';
}
function gradeCells(it) {
  const g = cleanGraded(it.graded);
  if (!g) return ['', '', '', ''];
  return [textCell(graderOf(g.co).label), textCell(fmtGrade(g.grade)), textCell(g.cert || ''), num2(g.value ?? null)];
}
function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.hidden = true;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/* ---------------- Sauvegarde / restauration JSON ---------------- */

const str = (v, max = 300) => (typeof v === 'string' ? v.slice(0, max) : v === null || v === undefined ? '' : (typeof v === 'number' && fin(v) ? String(v) : ''));
const httpsOrLocal = (v) => (typeof v === 'string' && (safeImage(v) !== null) ? v.slice(0, 500) : '');
const SAFE_FIELD = /^[a-zA-Z][a-zA-Z0-9]{0,29}$/;
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
/** Recopie les champs simples inconnus (ajoutés par d'autres modules) : textes courts, nombres finis, booléens. */
function copyPrimitives(src, known) {
  const out = {};
  for (const [k, v] of Object.entries(src)) {
    if (known.has(k) || FORBIDDEN.has(k) || !SAFE_FIELD.test(k)) continue;
    if (typeof v === 'string') out[k] = v.slice(0, 500);
    else if ((typeof v === 'number' && fin(v)) || typeof v === 'boolean') out[k] = v;
  }
  return out;
}
const CARD_KEYS = new Set(['id', 'game', 'name', 'set', 'setCode', 'number', 'rarity', 'image', 'imageLarge', 'cardmarketUrl',
  'prices', 'mainPrice', 'finishes', 'editions', 'trend', 'kind']);
const ITEM_KEYS = new Set(['key', 'card', 'qty', 'addedAt', 'history', 'condition', 'lang', 'finish', 'buyPrice', 'notes', 'alert', 'graded']);

/** Même logique que readList (app.js), en plus strict : liste blanche des champs, types vérifiés. */
function cleanItem(it) {
  if (!it || typeof it !== 'object' || Array.isArray(it)) return null;
  const c = it.card;
  if (!c || typeof c !== 'object' || !isGame(c.game) || typeof c.id !== 'string' || !c.id || c.id.length > 200 || /^\.+$/.test(c.id)) return null;
  if (!Number.isInteger(it.qty) || it.qty <= 0 || it.qty > 9999) return null;
  const card = {
    ...copyPrimitives(c, CARD_KEYS),
    id: c.id, game: c.game, name: str(c.name), set: str(c.set), number: str(c.number, 40),
    image: httpsOrLocal(c.image), imageLarge: httpsOrLocal(c.imageLarge),
    cardmarketUrl: typeof c.cardmarketUrl === 'string' ? safeUrl(c.cardmarketUrl, c) : '',
    mainPrice: fin(c.mainPrice) && c.mainPrice >= 0 ? c.mainPrice : null,
    prices: Array.isArray(c.prices) ? c.prices.filter((p) => p && fin(p.value)).slice(0, 20)
      .map((p) => ({ label: str(p.label, 80), value: p.value, main: p.main === true })) : [],
    trend: Array.isArray(c.trend) ? c.trend.filter((p) => p && fin(p.v)).slice(0, 50).map((p) => ({ label: str(p.label, 80), v: p.v })) : [],
  };
  if (c.setCode !== undefined) card.setCode = str(c.setCode, 40);
  if (c.rarity !== undefined) card.rarity = str(c.rarity, 80);
  if (c.kind === 'sealed') card.kind = 'sealed';
  // éditions (Yu-Gi-Oh!) ; une liste vide masque « Toutes les éditions » (produits scellés)
  if (Array.isArray(c.editions)) {
    card.editions = c.editions.filter((e) => e && typeof e.name === 'string').slice(0, 200)
      .map((e) => ({ name: str(e.name, 120), code: str(e.code, 40), rarity: str(e.rarity, 80) }));
  }
  if (Array.isArray(c.finishes)) {
    card.finishes = c.finishes.filter((f) => f && typeof f.id === 'string' && fin(f.price)).slice(0, 60)
      .map((f) => ({ id: f.id.slice(0, 40), label: str(f.label, 80), price: f.price, ...(f.approx === true ? { approx: true } : {}) }));
  }
  const item = {
    ...copyPrimitives(it, ITEM_KEYS),
    key: keyOf(card), card, qty: it.qty,
    addedAt: fin(it.addedAt) && it.addedAt > 0 ? it.addedAt : Date.now(),
    history: Array.isArray(it.history) ? it.history.filter((h) => h && fin(h.v) && typeof h.d === 'string' && DATE_RE.test(h.d))
      .slice(-365).map((h) => ({ d: h.d, v: h.v })) : [],
  };
  if (CONDITIONS.some((x) => x.id === it.condition)) item.condition = it.condition;
  if (LANGS.some(([k]) => k === it.lang)) item.lang = it.lang;
  if (typeof it.finish === 'string' && card.finishes?.some((f) => f.id === it.finish)) item.finish = it.finish;
  if (fin(it.buyPrice) && it.buyPrice >= 0) item.buyPrice = it.buyPrice;
  if (typeof it.notes === 'string' && it.notes) item.notes = it.notes.slice(0, 500);
  const graded = card.kind === 'sealed' ? null : cleanGraded(it.graded); // carte gradée : société, note, certificat, valeur
  if (graded) item.graded = graded;
  if (it.alert && typeof it.alert === 'object') {
    const al = {};
    if (fin(it.alert.above) && it.alert.above > 0) al.above = it.alert.above;
    if (fin(it.alert.below) && it.alert.below > 0) al.below = it.alert.below;
    if (Object.keys(al).length) item.alert = al;
  }
  return item;
}

/** Analyse un fichier de sauvegarde ; lève une erreur lisible s'il est refusé. */
function parseBackup(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('Ce fichier n\'est pas un JSON valide.'); }
  const rawList = Array.isArray(data) ? data : data && typeof data === 'object' && Array.isArray(data.collection) ? data.collection : null;
  if (!rawList) throw new Error('Ce fichier ne contient pas de collection CardScan.');
  const seen = new Set();
  const items = [];
  let rejected = 0;
  for (const raw of rawList.slice(0, 20000)) {
    const it = cleanItem(raw);
    if (!it || seen.has(it.key)) { rejected++; continue; }
    seen.add(it.key); items.push(it);
  }
  rejected += Math.max(0, rawList.length - 20000);
  const extra = Array.isArray(data) ? {} : data;
  return {
    items, rejected,
    snapshots: cleanSnaps(extra.snapshots),
    // alertes et decks : revalidés par leurs modules, bornés en taille ; une liste sans entrée valide est ignorée
    // (elle ne doit ni écraser les données actuelles ni remplir le stockage du téléphone)
    alerts: Array.isArray(extra.alerts) ? capList(cleanAlerts(extra.alerts)) : undefined,
    decks: Array.isArray(extra.decks) ? capList(cleanDecks(extra.decks)) : undefined,
    sessions: Array.isArray(extra.sessions) ? capList(cleanSessions(extra.sessions)) : undefined,
  };
}

const MAX_EXTRA = 1_000_000; // caractères au plus pour les alertes, et autant pour les decks
/** Garde les premières entrées tant que la liste reste sous MAX_EXTRA ; undefined si rien ne reste. */
function capList(list) {
  let size = 2;
  const out = [];
  for (const v of list) {
    size += JSON.stringify(v).length + 1;
    if (size > MAX_EXTRA) break;
    out.push(v);
  }
  return out.length ? out : undefined;
}

let pending = null; // sauvegarde lue, en attente de confirmation

const backupInfo = () => load(BACKUP_KEY, {}, (v) => v && typeof v === 'object' && !Array.isArray(v));
function markBackup() { store(BACKUP_KEY, { ...backupInfo(), at: Date.now() }); }
function lastBackupText() {
  const at = backupInfo().at;
  if (!fin(at)) return 'Aucune sauvegarde faite depuis cet appareil.';
  const days = Math.floor((Date.now() - at) / DAY);
  return `Dernière sauvegarde : ${days < 1 ? "aujourd'hui" : days === 1 ? 'hier' : `il y a ${days} jours`}.`;
}

function renderBackup(items) {
  const has = items.length > 0;
  return `<section class="pf-backup" aria-labelledby="pf-backup-h">
    <h3 class="pf-title" id="pf-backup-h">Sauvegarde et transfert</h3>
    <p class="pf-hint" data-backup-when>Votre collection n'est enregistrée que sur cet appareil. ${esc(lastBackupText())}</p>
    <div class="pf-transfer">
      <p class="pf-transfer__title">Téléphone ⇄ ordinateur</p>
      <ol class="pf-transfer__steps">
        <li>Sur l'appareil qui a la collection : <strong>Envoyer vers un autre appareil</strong>, puis choisissez mail, AirDrop, WhatsApp, Drive…</li>
        <li>Sur l'autre appareil : ouvrez CardScan, <strong>Collection → ⋯ → Recevoir une collection</strong> et choisissez le fichier reçu${'ontouchstart' in window ? '' : ' (ou glissez-le sur la page)'}.</li>
      </ol>
      <div class="pf-actions">
        <button type="button" class="btn btn--primary" data-act="send"${has ? '' : ' disabled'}>${ICO.save}Envoyer vers un autre appareil</button>
        <label class="btn pf-file">Recevoir une collection…
          <input type="file" accept=".json,.txt,application/json,text/plain" data-act="file" class="visually-hidden"></label>
      </div>
      <p class="pf-hint">Les cartes reçues s'ajoutent à celles déjà présentes (aucune n'est effacée sans votre accord). Le fichier contient aussi vos decks, alertes et l'historique de valeur.</p>
    </div>
    <div class="pf-import" data-import aria-live="polite"></div>
    <div class="pf-actions">
      <button type="button" class="btn" data-act="json"${has ? '' : ' disabled'}>${ICO.save}Sauvegarder ma collection (fichier)</button>
      <button type="button" class="btn" data-act="csv"${has ? '' : ' disabled'}>Exporter en CSV (tableur)</button>
    </div>
  </section>`;
}

/* ---------------- Rappel de sauvegarde (slot « banner ») : discret, rare, masquable ---------------- */

function renderRemind(items) {
  if (app.demo || items.length < REMIND_MIN) return '';
  const info = backupInfo();
  const now = Date.now();
  if (fin(info.at) && now - info.at < REMIND_DAYS * DAY) return '';
  if (fin(info.snooze) && now < info.snooze) return '';
  return `<div class="coll-banner coll-banner--info" role="note">
    ${ICO.save}<p class="coll-banner__text"><strong>Sauvegardez vos ${nWord(items.length, items)}</strong>
      <span>Ils ne sont que sur ce téléphone.</span></p>
    <div class="coll-banner__actions">
      <button type="button" class="btn btn--sm" data-remind="save">Sauvegarder</button>
      <button type="button" class="btn btn--sm btn--ghost" data-remind="later">Plus tard</button>
    </div></div>`;
}
function bindRemind(root) {
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-remind]');
    if (!b) return;
    if (b.dataset.remind === 'save') {
      download(`cardscan-sauvegarde-${today()}.json`, JSON.stringify(backupPayload(), null, 1), 'application/json');
      markBackup();
      app.toast?.('Sauvegarde créée. Gardez ce fichier en lieu sûr (cloud, ordinateur…).', { tone: 'success' });
    } else {
      store(BACKUP_KEY, { ...backupInfo(), snooze: Date.now() + REMIND_DAYS * DAY });
      app.toast?.('D\'accord, rappel dans 30 jours. La sauvegarde reste dans le menu ⋯.');
    }
    root.remove();
  });
}

function backupPayload() {
  const alerts = load(ALERTS_KEY, undefined);
  const decks = load(DECKS_KEY, undefined);
  const sessions = load(SESSIONS_KEY, undefined);
  return {
    app: 'CardScan', format: 'cardscan-backup', version: 1, exportedAt: new Date().toISOString(),
    collection: app.state.collection, snapshots: snaps,
    ...(alerts !== undefined ? { alerts } : {}), ...(decks !== undefined ? { decks } : {}),
    ...(Array.isArray(sessions) && sessions.length ? { sessions } : {}),
  };
}

function showImport(box, html) { box.innerHTML = html; }
function previewHtml(p) {
  const cur = app.state.collection;
  const keys = new Set(cur.map((it) => it.key));
  const fresh = p.items.filter((it) => !keys.has(it.key)).length;
  const extras = [p.snapshots.length ? `${p.snapshots.length} relevé${p.snapshots.length > 1 ? 's' : ''} de valeur` : '',
    p.alerts !== undefined ? 'les alertes' : '', p.decks !== undefined ? 'les decks' : '',
    p.sessions !== undefined ? `${p.sessions.length} session${p.sessions.length > 1 ? 's' : ''} de scan` : ''].filter(Boolean);
  return `<div class="pf-preview">
    <p><strong>${p.items.length > 1 ? `${nWord(p.items.length, p.items)} seront importés` : `${nWord(1, p.items)} sera importé`}.</strong>
      ${p.rejected ? `<span class="down">${p.rejected} entrée${p.rejected > 1 ? 's' : ''} invalide${p.rejected > 1 ? 's' : ''} ignorée${p.rejected > 1 ? 's' : ''}.</span>` : ''}</p>
    ${extras.length ? `<p class="pf-hint">La sauvegarde contient aussi ${esc(extras.join(', '))}.</p>` : ''}
    <fieldset class="pf-mode"><legend>Que faire de votre collection actuelle (${nWord(cur.length)}) ?</legend>
      <label><input type="radio" name="pf-mode" value="merge" checked> Fusionner : ${fresh ? `ajouter ${fresh} ${fresh > 1 ? 'nouvelles fiches' : 'nouvelle fiche'}` : 'rien de nouveau à ajouter'}${p.items.length - fresh > 1 ? `, garder tels quels les ${p.items.length - fresh} déjà présents` : p.items.length - fresh ? ', garder tel quel celui déjà présent' : ''}</label>
      <label><input type="radio" name="pf-mode" value="replace"> Remplacer entièrement la collection actuelle</label>
    </fieldset>
    <div class="pf-actions">
      <button type="button" class="btn primary" data-act="confirm"${p.items.length ? '' : ' disabled'}>Importer</button>
      <button type="button" class="btn ghost" data-act="cancel">Annuler</button>
    </div></div>`;
}

function applyImport(box, mode) {
  const p = pending;
  if (!p) return;
  if (app.demo) { showImport(box, '<p class="pf-msg">Mode démo : rien n\'est enregistré. Ouvrez CardScan normalement pour restaurer une sauvegarde.</p>'); pending = null; return; }
  const cur = app.state.collection;
  if (mode === 'replace' && cur.length
    && !confirm(`Remplacer vos ${nWord(cur.length)} par les ${p.items.length} de la sauvegarde ? Cette action est définitive.`)) return;
  let added = p.items.length;
  if (mode === 'replace') app.state.collection = p.items;
  else {
    const keys = new Set(cur.map((it) => it.key));
    const fresh = p.items.filter((it) => !keys.has(it.key));
    added = fresh.length;
    app.state.collection = [...cur, ...fresh];
  }
  // relevés : on complète les jours manquants (ou on reprend ceux de la sauvegarde en mode « remplacer »)
  if (p.snapshots.length) {
    const map = new Map((mode === 'replace' ? [] : snaps).map((s) => [s.d, s]));
    for (const s of p.snapshots) if (!map.has(s.d)) map.set(s.d, s);
    snaps = cleanSnaps([...map.values()]);
    snaps = snaps.filter((s) => s.d !== today()); // le point du jour sera recalculé sur la collection importée
    store(SNAP_KEY, { snapshots: snaps });
  }
  // alertes / decks (déjà revalidés par parseBackup) : restaurés seulement s'ils n'existent pas ou en mode « remplacer »
  const restored = [];
  let full = false;
  for (const [key, v, label] of [[ALERTS_KEY, p.alerts, 'les alertes'], [DECKS_KEY, p.decks, 'les decks'], [SESSIONS_KEY, p.sessions, 'les sessions de scan']]) {
    if (v === undefined) continue;
    let val = v;
    // decks : en fusion, ceux reçus s'ajoutent aux decks déjà présents (même identifiant : on garde celui de l'appareil)
    if (key === DECKS_KEY && mode !== 'replace' && localStorage.getItem(key) !== null) {
      const local = cleanDecks(load(DECKS_KEY, [], Array.isArray));
      const ids = new Set(local.map((d) => d.id));
      const fresh = v.filter((d) => !ids.has(d.id));
      if (!fresh.length) continue;
      val = capList(cleanDecks([...local, ...fresh]));
    } else if (mode !== 'replace' && localStorage.getItem(key) !== null) continue;
    if (store(key, val)) restored.push(label); else full = true;
  }
  pending = null;
  view.backupOpen = true;
  app.saveCollection();
  if (!app.demo && !collectionSaved()) full = true;
  const b = $('[data-panel="pf-backup"] [data-import]');
  const verb = mode === 'replace' ? 'restaurée' : 'ajoutée';
  const restMsg = restored.length > 1 ? `${restored.join(', ').replace(/^l/, 'L').replace(/, ([^,]*)$/, ' et $1')} restaurés`
    : { 'les decks': 'Decks restaurés', 'les sessions de scan': 'Sessions de scan restaurées' }[restored[0]] || 'Alertes restaurées';
  if (b) showImport(b, `<p class="pf-msg up">Import terminé : ${added} carte${added > 1 ? 's' : ''} ${verb}${added > 1 ? 's' : ''}.</p>
    ${restored.length ? `<p class="pf-hint">${restMsg} : rechargez la page pour les voir. <button type="button" class="btn ghost" data-act="reload">Recharger</button></p>` : ''}`);
  if (full) app.toast?.('Stockage du téléphone plein : une partie de la sauvegarde n\'a pas pu être enregistrée. Supprimez des cartes ou des decks, puis réessayez.', { tone: 'error', timeout: 10000 });
}

/** Vrai si la collection en mémoire est bien celle du stockage (sinon l'écriture a échoué, stockage plein). */
function collectionSaved() {
  try { return localStorage.getItem('cardscan.collection.v1')?.length === JSON.stringify(app.state.collection).length; } catch { return false; }
}

function bindBackup(root) {
  const box = $('[data-import]', root);
  if (pending) showImport(box, previewHtml(pending));
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const d = today();
    if (b.dataset.act === 'csv') {
      download(`cardscan-collection-${d}.csv`, toCsv(app.state.collection), 'text/csv;charset=utf-8');
      showImport(box, `<p class="pf-msg">Fichier CSV créé (${app.state.collection.length} lignes, séparateur « ; »).</p>`);
    } else if (b.dataset.act === 'json') {
      download(`cardscan-sauvegarde-${d}.json`, JSON.stringify(backupPayload(), null, 1), 'application/json');
      markBackup();
      const when = $('[data-backup-when]', root);
      if (when) when.textContent = `Votre collection n'est enregistrée que sur cet appareil. ${lastBackupText()}`;
      showImport(box, '<p class="pf-msg">Sauvegarde créée. Gardez ce fichier en lieu sûr (cloud, ordinateur…).</p>');
    } else if (b.dataset.act === 'send') {
      sendTransfer(box, root);
    } else if (b.dataset.act === 'cancel') {
      pending = null; showImport(box, '<p class="pf-msg">Import annulé.</p>');
    } else if (b.dataset.act === 'confirm') {
      applyImport(box, $('input[name="pf-mode"]:checked', root)?.value === 'replace' ? 'replace' : 'merge');
    } else if (b.dataset.act === 'reload') location.reload();
  });
  $('input[type="file"]', root).addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) receiveFile(file, box);
  });
}

/** Lit un fichier de sauvegarde ou de transfert et affiche l'aperçu d'import. */
async function receiveFile(file, box) {
    pending = null;
    if (file.size > MAX_FILE) { showImport(box, '<p class="pf-msg down">Fichier refusé : il dépasse 5 Mo.</p>'); return; }
    try {
      pending = parseBackup(await file.text());
      if (!pending.items.length) {
        showImport(box, `<p class="pf-msg down">Aucune carte valide dans ce fichier${pending.rejected ? ` (${pending.rejected} entrée${pending.rejected > 1 ? 's' : ''} refusée${pending.rejected > 1 ? 's' : ''})` : ''}.</p>`);
        pending = null; return;
      }
      showImport(box, previewHtml(pending));
      if (app.demo) box.insertAdjacentHTML('beforeend', '<p class="pf-hint">Mode démo : l\'import ne sera pas enregistré.</p>');
    } catch (err) { showImport(box, `<p class="pf-msg down">${esc(err.message)}</p>`); }
}

/**
 * Transfert vers un autre appareil : menu de partage du système (mail, AirDrop, WhatsApp…) quand il accepte
 * un fichier, sinon téléchargement. Android refuse les .json au partage : le même contenu part alors en .txt.
 */
async function sendTransfer(box, root) {
  const text = JSON.stringify(backupPayload());
  const base = `cardscan-transfert-${today()}`;
  const done = (how) => {
    markBackup();
    const when = $('[data-backup-when]', root);
    if (when) when.textContent = `Votre collection n'est enregistrée que sur cet appareil. ${lastBackupText()}`;
    showImport(box, `<p class="pf-msg">${how} Sur l'autre appareil : Collection → ⋯ → <strong>Recevoir une collection</strong>, puis choisissez ce fichier.</p>`);
  };
  if (navigator.share && navigator.canShare) {
    const files = [new File([text], `${base}.json`, { type: 'application/json' }), new File([text], `${base}.txt`, { type: 'text/plain' })];
    const file = files.find((f) => { try { return navigator.canShare({ files: [f] }); } catch { return false; } });
    if (file) {
      try {
        await navigator.share({ files: [file], title: 'Ma collection CardScan' });
        done('Fichier envoyé.');
        return;
      } catch (e) {
        if (e?.name === 'AbortError') return; // partage annulé
      }
    }
  }
  download(`${base}.json`, text, 'application/json');
  done('Fichier de transfert téléchargé : envoyez-le-vous (mail, Drive, clé USB…).');
}

/** Glisser-déposer d'un fichier CardScan sur la page (ordinateur) : ouvre la réception. */
function bindDrop() {
  const isFile = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  document.addEventListener('dragover', (e) => { if (isFile(e)) e.preventDefault(); });
  document.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    if (!/\.(json|txt)$/i.test(file.name)) return;
    e.preventDefault();
    app.showView('collection');
    app.openCollectionSheet('pf-backup');
    const box = $('#collection-panels [data-panel="pf-backup"] [data-import]');
    if (box) receiveFile(file, box);
  });
}

/* ---------------- Badge de plus-value sur chaque ligne ---------------- */

function rowBadge(item) {
  const g = gainOf(item);
  if (!g || g.pct === null) return '';
  return `<small class="pf-row-gain ${tone(g.diff)}"><span class="visually-hidden">Plus-value : </span>${esc(pct(g.pct))}</small>`;
}

/* ---------------- Initialisation ---------------- */

export function init(a) {
  app = a;
  initImport(a);
  bindDrop();
  hooks.collectionPanels.push(
    importPanel, // « Importer depuis une autre appli », juste après Sauvegarde et export
    { id: 'pf-trend', slot: 'head', order: 0, render: renderTrend, bind: bindTrend },
    { id: 'pf-remind', slot: 'banner', order: 10, render: renderRemind, bind: bindRemind },
    { id: 'pf-dash', slot: 'banner', order: 20, render: renderDash, bind: bindDash },
    { id: 'pf-tools', slot: 'toolbar', order: 40, render: renderTools, bind: bindTools },
    { id: 'pf-backup', order: 10, render: renderBackup, bind: bindBackup },
    { id: 'pf-value', order: 20, render: renderValue, bind: bindValue },
    { id: 'pf-stats', order: 30, render: renderStats, bind: bindDetails },
  );
  hooks.collectionTransform = transform;
  hooks.collectionView = { display: () => ({ layout: view.layout, game: view.game, kind: view.kind }), resetFilters };
  hooks.rowBadges.push(rowBadge);
  WIDE.addEventListener?.('change', () => app.renderCollection());
  on('collection:change', ({ items } = {}) => recordSnapshot(items || app.state.collection));
  on('prices:refreshed', () => recordSnapshot(app.state.collection));
}
