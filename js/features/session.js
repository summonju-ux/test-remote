// Session de scan et récapitulatif de rachat.
// Une session commence à la première carte ajoutée depuis le Scanner (fiche courte « Ajouter », « Tout ajouter »
// de la rafale, ou « Ajouter » d'une fiche ouverte depuis le Scanner, recherche par nom comprise).
// Elle garde une photo de chaque ajout (carte, version, état, langue, cote au moment du scan, quantité).
// « Terminer » ouvre le récapitulatif : liste modifiable, totaux, offre de rachat (pourcentage de la cote,
// arrondi, minimum, prix forcé par ligne), client et note, export tableur (CSV), impression / PDF, partage, copie.
// Les cartes scannées restent ajoutées à la collection comme avant ; le récapitulatif propose de les en retirer
// (estimation pour un client, rachat refusé…). Les sessions closes vont dans un historique (100 au plus),
// compris dans la sauvegarde JSON (js/features/portfolio.js).
// Évènements écoutés (émis par js/app.js) : 'card:added' { card, extra, qty, source }, 'card:add-undone' { card }.
import { $, esc, eur, today, GAME_LABEL, isGame, keyOf, load, store, on, toast, hooks, unitValue, CONDITIONS, conditionOf, conditionOptions, CONDITION_HINT, LANGS } from '../core.js';
import { safeImage, safeUrl } from '../api.js';
import { copyText } from './cm-export.js';

const KEY = 'cardscan.session.v1';        // session en cours
const HIST_KEY = 'cardscan.sessions.v1';  // sessions closes
const OPTS_KEY = 'cardscan.session-opts.v1'; // réglages d'offre par défaut (%, arrondi, minimum)
export const MAX_SESSIONS = 100;
const MAX_LINES = 500;
const MAX_QTY = 9999;
const STALE_MS = 12 * 3600 * 1000;  // sans ajout depuis 12 h : la carte suivante ouvre une nouvelle session
const MAX_HIST_CHARS = 1_500_000;   // place prise au plus par l'historique dans le stockage du téléphone
const ROUNDS = [0, 0.1, 0.5, 1];
const ROUND_LABEL = { 0: 'Aucun', 0.1: '0,10 €', 0.5: '0,50 €', 1: '1 €' };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const ICO = {
  close: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  clock: '<svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
  dl: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/></svg>',
  print: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M7 9V4h10v5M7 17H5a1.5 1.5 0 0 1-1.5-1.5v-5A1.5 1.5 0 0 1 5 9h14a1.5 1.5 0 0 1 1.5 1.5v5A1.5 1.5 0 0 1 19 17h-2"/><path d="M7 14h10v6H7z"/></svg>',
  share: '<svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="18" cy="5.5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="18.5" r="2.5"/><path d="m8.2 10.8 7.6-4M8.2 13.2l7.6 4"/></svg>',
  copy: '<svg aria-hidden="true" viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>',
  trash: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4.5 7h15M10 7V4.5h4V7M6.5 7l1 13h9l1-13"/></svg>',
  back: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="m14.5 6-6 6 6 6"/></svg>',
  chev: '<svg class="ss-chev" aria-hidden="true" viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg>',
  check: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="m5 12 5 5 9-10"/></svg>',
};

let app = null;

/* ---------------- Petits outils ---------------- */

const fin = Number.isFinite;
const r2 = (v) => Math.round((v + Number.EPSILON * Math.abs(v)) * 100) / 100;
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const plural = (n, w) => `${n} ${w}${n > 1 ? 's' : ''}`;
const cardsWord = (n) => plural(n, 'carte');
const pad = (n) => String(n).padStart(2, '0');
const fmtDay = (t) => { const d = new Date(t); return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`; };
const fmtTime = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const fmtIso = (iso) => (DATE_RE.test(iso || '') ? iso.split('-').reverse().join('/') : '');
const mainName = (l) => l.nameFr || l.name;
const pctTxt = (v) => `${String(r2(v)).replace('.', ',')} %`;
/** Montant saisi (« 1,50 », « 2 € ») : nombre ≥ 0, null si vide, NaN si invalide. */
function parseMoney(s) {
  const raw = String(s ?? '').replace(/[\s\u00a0€]/g, '').replace(',', '.');
  if (!raw) return null;
  if (!/^\d+(\.\d{0,2})?$/.test(raw)) return NaN;
  return Number(raw);
}
const moneyInput = (v) => (fin(v) ? v.toFixed(2).replace('.', ',') : '');
const slug = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

/* ---------------- Calculs ---------------- */

/** Cote unitaire d'une ligne : version choisie, état puis décote de langue (même règle que la collection), arrondie au centime. */
function unitOf(l) {
  const u = unitValue({ card: { game: l.game, mainPrice: l.base, finishes: l.fins, kind: l.sealed ? 'sealed' : undefined }, finish: l.finish || undefined, condition: l.cond, lang: l.lang || undefined });
  return u === null ? null : r2(u);
}
/** Offre unitaire calculée (sans le prix forcé) : % de la cote, arrondi au pas choisi, minimum par carte. */
function autoOffer(l, s) {
  const u = unitOf(l);
  if (u === null) return null;
  let v = (u * s.pct) / 100;
  if (s.round > 0) v = Math.round((v + 1e-9) / s.round) * s.round;
  v = r2(v);
  if (s.min > 0 && v < s.min) v = s.min;
  return v;
}
const offerOf = (l, s) => (fin(l.override) ? l.override : autoOffer(l, s));
function totals(s) {
  let count = 0, value = 0, offer = 0, noPrice = 0;
  for (const l of s.lines) {
    count += l.qty;
    const u = unitOf(l);
    if (u === null) noPrice += l.qty; else value += r2(u * l.qty);
    const o = offerOf(l, s);
    if (o !== null) offer += r2(o * l.qty);
  }
  return { count, value: r2(value), offer: r2(offer), noPrice };
}
/** Date des cotes (« du 20/12/2026 », « du 18/12/2026 au 20/12/2026 »), d'après les lignes. */
function priceDates(s) {
  const ds = [...new Set(s.lines.map((l) => l.pdate).filter((d) => DATE_RE.test(d)))].sort();
  if (!ds.length) return `du ${fmtDay(s.startedAt)}`;
  return ds.length === 1 ? `du ${fmtIso(ds[0])}` : `du ${fmtIso(ds[0])} au ${fmtIso(ds[ds.length - 1])}`;
}
const versionOf = (l) => l.fins.find((f) => f.id === l.finish)?.label || (l.sealed ? 'Produit scellé' : '');
const langOf = (l) => LANGS.find(([k]) => k === l.lang)?.[1] || '';

/* ---------------- Validation (stockage et sauvegarde restaurée) ---------------- */

function cleanLine(l) {
  if (!l || typeof l !== 'object' || Array.isArray(l)) return null;
  if (!isGame(l.game) || typeof l.cid !== 'string' || !l.cid || l.cid.length > 200 || /^\.+$/.test(l.cid)) return null;
  if (!Number.isInteger(l.qty) || l.qty < 1 || l.qty > MAX_QTY) return null;
  const fins = Array.isArray(l.fins) ? l.fins.filter((f) => f && typeof f.id === 'string' && f.id && fin(f.price) && f.price >= 0).slice(0, 60)
    .map((f) => ({ id: f.id.slice(0, 40), label: str(f.label, 80), price: f.price })) : [];
  const out = {
    id: typeof l.id === 'string' && /^[a-z0-9]{1,24}$/i.test(l.id) ? l.id : uid(),
    game: l.game, cid: l.cid, key: `${l.game}:${l.cid}`,
    name: str(l.name, 200), nameFr: str(l.nameFr, 200), set: str(l.set, 200), number: str(l.number, 40), setCode: str(l.setCode, 40),
    img: safeImage(l.img) ? l.img.slice(0, 500) : '',
    url: typeof l.url === 'string' && l.url ? safeUrl(l.url, { game: l.game, name: str(l.name, 200) }).slice(0, 500) : '',
    fins, finish: typeof l.finish === 'string' && fins.some((f) => f.id === l.finish) ? l.finish : '',
    base: fin(l.base) && l.base >= 0 ? l.base : null,
    cond: CONDITIONS.some((c) => c.id === l.cond) ? l.cond : 'NM',
    lang: LANGS.some(([k]) => k === l.lang) ? l.lang : '',
    qty: l.qty,
    override: fin(l.override) && l.override >= 0 && l.override < 1e6 ? r2(l.override) : null,
    sealed: l.sealed === true,
    pdate: typeof l.pdate === 'string' && DATE_RE.test(l.pdate) ? l.pdate : '',
    at: fin(l.at) && l.at > 0 ? l.at : Date.now(),
  };
  return out;
}
function cleanSession(s) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return null;
  if (!Array.isArray(s.lines)) return null;
  const ids = new Set();
  const lines = s.lines.slice(0, MAX_LINES).map(cleanLine).filter((l) => l && !ids.has(l.id) && ids.add(l.id));
  const startedAt = fin(s.startedAt) && s.startedAt > 0 ? s.startedAt : Date.now();
  return {
    id: typeof s.id === 'string' && /^[a-z0-9]{1,24}$/i.test(s.id) ? s.id : uid(),
    startedAt,
    updatedAt: fin(s.updatedAt) && s.updatedAt >= startedAt ? s.updatedAt : startedAt,
    closedAt: fin(s.closedAt) && s.closedAt > 0 ? s.closedAt : null,
    client: str(s.client, 120), note: str(s.note, 1000),
    pct: fin(s.pct) && s.pct >= 0 && s.pct <= 100 ? Math.round(s.pct) : 60,
    round: ROUNDS.includes(s.round) ? s.round : 0,
    min: fin(s.min) && s.min >= 0 && s.min < 1e4 ? r2(s.min) : 0,
    // exemplaires retirés de la collection depuis le récapitulatif (pour « Remettre dans ma collection »)
    removed: Array.isArray(s.removed) ? s.removed.filter((r) => r && typeof r.key === 'string' && r.key.length <= 250 && Number.isInteger(r.qty) && r.qty > 0 && r.qty <= MAX_QTY)
      .slice(0, MAX_LINES).map((r) => ({ key: r.key, qty: r.qty })) : [],
    lines,
  };
}
/** Sessions closes valides d'une liste brute (stockage ou sauvegarde), sans doublon, MAX_SESSIONS au plus. */
export function cleanSessions(raw) {
  if (!Array.isArray(raw)) return [];
  const ids = new Set();
  return raw.slice(0, MAX_SESSIONS * 2).map(cleanSession)
    .filter((s) => s && s.closedAt && s.lines.length && !ids.has(s.id) && ids.add(s.id)).slice(0, MAX_SESSIONS);
}

/* ---------------- État ---------------- */

const opts = (() => {
  const v = load(OPTS_KEY, {}, (x) => x && typeof x === 'object' && !Array.isArray(x));
  return { pct: fin(v.pct) && v.pct >= 0 && v.pct <= 100 ? Math.round(v.pct) : 60, round: ROUNDS.includes(v.round) ? v.round : 0,
    min: fin(v.min) && v.min >= 0 && v.min < 1e4 ? v.min : 0 };
})();
const real = { current: null, history: [] };
let demo = null;  // mode démo : copie en mémoire, rien n'est écrit
let mode = false; // dernier état app.demo vu
const undoStack = []; // { key, lineId } des ajouts récents (toast « Annuler »)

const ctx = () => (app.demo ? demo : real);

function readReal() {
  const cur = load(KEY, null, (v) => v && typeof v === 'object');
  real.current = cur ? cleanSession(cur) : null;
  if (real.current && (real.current.closedAt || !real.current.lines.length)) real.current = null;
  real.history = cleanSessions(load(HIST_KEY, [], Array.isArray));
}
/** Démo lancée ou quittée : on bascule sur la copie en mémoire, ou on relit le stockage. */
function sync() {
  if (!!app.demo === mode) return;
  mode = !!app.demo;
  undoStack.length = 0;
  if (mode) demo = { current: null, history: real.history.map((s) => structuredClone(s)) };
  else { demo = null; readReal(); }
  renderBar();
}
function saveCurrent() {
  const c = ctx();
  if (app.demo) return true;
  if (!c.current || !c.current.lines.length) { try { localStorage.removeItem(KEY); } catch { /* refusé */ } return true; }
  const ok = store(KEY, c.current);
  if (!ok) toast('Stockage du téléphone plein : la session n\'a pas pu être enregistrée.', { tone: 'error' });
  return ok;
}
function saveHistory() {
  const c = ctx();
  c.history = c.history.slice(0, MAX_SESSIONS);
  if (app.demo) return true;
  while (c.history.length > 1 && JSON.stringify(c.history).length > MAX_HIST_CHARS) c.history.pop(); // les plus anciennes partent
  const ok = store(HIST_KEY, c.history);
  if (!ok) toast('Stockage du téléphone plein : l\'historique des sessions n\'a pas pu être enregistré.', { tone: 'error' });
  return ok;
}
function newSession() {
  return { id: uid(), startedAt: Date.now(), updatedAt: Date.now(), closedAt: null, client: '', note: '',
    pct: opts.pct, round: opts.round, min: opts.min, removed: [], lines: [] };
}
function archive(s) {
  const c = ctx();
  s.closedAt = Date.now();
  c.history = [s, ...c.history.filter((x) => x.id !== s.id)];
  saveHistory();
}

/* ---------------- Ajouts (depuis js/app.js) ---------------- */

function lineFrom(card, extra = {}, qty = 1) {
  const fins = Array.isArray(card.finishes) ? card.finishes.filter((f) => f && typeof f.id === 'string' && fin(f.price)).slice(0, 60)
    .map((f) => ({ id: f.id, label: String(f.label || ''), price: f.price })) : [];
  const finish = typeof extra.finish === 'string' && fins.some((f) => f.id === extra.finish) ? extra.finish
    : (fins.find((f) => f.price === card.mainPrice)?.id || '');
  return cleanLine({
    id: uid(), game: card.game, cid: String(card.id), name: card.name, nameFr: card.nameFr && card.nameFr !== card.name ? card.nameFr : '',
    set: card.setFr || card.set, number: card.numberFr || card.number, setCode: card.setCode,
    img: card.image, url: card.cardmarketUrl,
    fins, finish, base: card.light || card.priceFail ? null : card.mainPrice,
    cond: extra.condition || 'NM', lang: extra.lang || card.printLang || '', qty,
    sealed: card.kind === 'sealed',
    pdate: card.priceDate || card.updatedAt || (card.priceLive ? today() : ''), at: Date.now(),
  });
}

function onAdded({ card, extra = {}, qty = 1, source } = {}) {
  sync();
  if (!card || !isGame(card.game)) return;
  // une fiche ouverte depuis la Collection, Explorer ou un deck n'entre pas dans la session de scan
  if (source === 'detail' && !$('#view-scan')?.classList.contains('active')) return;
  const c = ctx();
  if (c.current && Date.now() - c.current.updatedAt > STALE_MS) { archive(c.current); c.current = null; } // oubliée hier : rangée
  if (!c.current) c.current = newSession();
  const s = c.current;
  const nl = lineFrom(card, extra, Math.max(1, Math.min(MAX_QTY, qty | 0)));
  if (!nl) return;
  // même carte, même état, même langue, même version (une ligne encore sans cote prend la version de l'autre)
  let l = s.lines.find((x) => x.key === nl.key && x.cond === nl.cond && x.lang === nl.lang
    && (x.finish === nl.finish || x.base === null || nl.base === null));
  if (l) {
    l.qty = Math.min(MAX_QTY, l.qty + nl.qty);
    if (l.base === null && nl.base !== null) { l.base = nl.base; l.fins = nl.fins; l.finish = nl.finish; l.pdate = nl.pdate; }
    s.lines = [l, ...s.lines.filter((x) => x !== l)];
  } else {
    if (s.lines.length >= MAX_LINES) { toast(`Session pleine (${MAX_LINES} cartes différentes) : terminez-la pour en commencer une autre.`, { tone: 'error' }); return; }
    l = nl; s.lines.unshift(l);
  }
  s.updatedAt = Date.now();
  if (source !== 'batch') { undoStack.push({ key: nl.key, lineId: l.id }); if (undoStack.length > 20) undoStack.shift(); }
  saveCurrent();
  renderBar(true);
}

function onUndone({ card } = {}) {
  sync();
  const s = ctx().current;
  if (!s || !card) return;
  const k = keyOf(card);
  const i = undoStack.map((u) => u.key).lastIndexOf(k);
  if (i < 0) return; // ajout qui n'était pas dans la session
  const { lineId } = undoStack.splice(i, 1)[0];
  const l = s.lines.find((x) => x.id === lineId);
  if (!l) return;
  l.qty -= 1;
  if (l.qty <= 0) s.lines = s.lines.filter((x) => x !== l);
  if (!s.lines.length) ctx().current = null;
  saveCurrent();
  renderBar();
}

/** Lignes sans cote : complétées dès que la collection connaît le prix de la carte (actualisation des cotes). */
function fillPrices() {
  const s = ctx()?.current;
  if (!s) return;
  let changed = false;
  for (const l of s.lines) {
    if (l.base !== null) continue;
    const it = app.state.collection.find((x) => x.key === l.key);
    const c = it?.card;
    if (!c || c.light || c.priceFail || !fin(c.mainPrice)) continue;
    const nl = lineFrom(c, { finish: l.finish });
    l.base = nl.base; l.fins = nl.fins; l.pdate = nl.pdate;
    if (!l.fins.some((f) => f.id === l.finish)) l.finish = nl.finish;
    changed = true;
  }
  if (changed) { saveCurrent(); renderBar(); }
}

/* ---------------- Bandeau du Scanner ---------------- */

let bar = null;
function mountBar() {
  const stage = $('#view-scan .scan-stage');
  if (!stage) return;
  bar = document.createElement('div');
  bar.className = 'ss-bar';
  bar.id = 'session-bar';
  bar.hidden = true;
  const anchor = $('.scan-mode', stage);
  stage.insertBefore(bar, anchor || null);
  bar.addEventListener('click', (e) => {
    const b = e.target.closest('[data-ss]');
    if (!b) return;
    if (b.dataset.ss === 'open') openRecap(null, b);
    else if (b.dataset.ss === 'history') openHistory(b);
  });
}
function renderBar(bump = false) {
  if (!bar) return;
  const c = ctx();
  const s = c?.current;
  if (s && s.lines.length) {
    const t = totals(s);
    bar.hidden = false;
    bar.classList.remove('ss-bar--idle');
    bar.innerHTML = `<button type="button" class="ss-bar__open" data-ss="open" aria-label="Session en cours : ${esc(cardsWord(t.count))}${t.noPrice === t.count ? '' : `, ${esc(eur(t.value))} à la cote`}. Ouvrir le récapitulatif">
        <span class="ss-bar__eyebrow">Session</span>
        <span class="ss-bar__sum"><span class="ss-bar__count">${esc(cardsWord(t.count))}</span><span class="ss-bar__dot" aria-hidden="true">·</span><span class="price ss-bar__total">${t.noPrice === t.count ? 'cote à venir' : esc(eur(t.value))}</span></span>
      </button>
      ${c.history.length ? `<button type="button" class="ss-bar__icon" data-ss="history" aria-label="Historique des sessions" title="Historique des sessions">${ICO.clock}</button>` : ''}
      <button type="button" class="ss-bar__end" data-ss="open">Terminer</button>`;
    if (bump) { bar.classList.remove('is-bumped'); void bar.offsetWidth; bar.classList.add('is-bumped'); }
  } else if (c?.history.length) {
    bar.hidden = false;
    bar.classList.add('ss-bar--idle');
    bar.innerHTML = `<button type="button" class="ss-bar__link" data-ss="history">${ICO.clock}<span>Récapitulatifs précédents (${c.history.length})</span></button>`;
  } else {
    bar.hidden = true;
    bar.innerHTML = '';
  }
}

/* ---------------- Feuille (récapitulatif, historique) ---------------- */

const ui = { dlg: null, view: 'recap', sid: null, offerOpen: false, done: null, returnFocus: null };

function sheet() {
  if (ui.dlg) return ui.dlg;
  const d = document.createElement('dialog');
  d.className = 'ss-sheet';
  d.setAttribute('aria-labelledby', 'ss-title');
  d.innerHTML = `<div class="ss-sheet__head">
      <button type="button" class="icon-btn ss-back" data-act="back" hidden>${ICO.back}<span class="visually-hidden">Retour</span></button>
      <h2 class="ss-sheet__title" id="ss-title" tabindex="-1"></h2>
      <button type="button" class="icon-btn icon-btn--round" data-act="close" aria-label="Fermer">${ICO.close}</button>
    </div>
    <div class="ss-sheet__body"></div>
    <p class="visually-hidden" role="status" aria-live="polite" data-ss-live></p>`;
  d.addEventListener('click', onSheetClick);
  d.addEventListener('change', onSheetChange);
  d.addEventListener('input', onSheetInput);
  d.addEventListener('toggle', (e) => { if (e.target.matches?.('.ss-offer')) ui.offerOpen = e.target.open; }, true);
  d.addEventListener('close', () => {
    ui.done = null;
    renderBar();
    const back = ui.returnFocus;
    ui.returnFocus = null;
    if (back?.isConnected) back.focus({ preventScroll: true });
    else $('#session-bar button')?.focus({ preventScroll: true });
  });
  document.body.appendChild(d);
  ui.dlg = d;
  return d;
}
const live = (msg) => { const el = ui.dlg && $('[data-ss-live]', ui.dlg); if (el) { el.textContent = ''; setTimeout(() => { el.textContent = msg; }, 30); } };

/** Session affichée : celle en cours, ou une session close rouverte depuis l'historique. */
function shown() {
  const c = ctx();
  if (!ui.sid) return c.current;
  return (c.current?.id === ui.sid ? c.current : c.history.find((s) => s.id === ui.sid)) || null;
}
const isCurrent = (s) => s && ctx().current === s;
function persist(s) { if (isCurrent(s)) saveCurrent(); else saveHistory(); }

function open(view, sid, opener) {
  sync();
  fillPrices();
  const d = sheet();
  if (!d.open) ui.returnFocus = opener || document.activeElement;
  ui.view = view; ui.sid = sid; ui.done = null;
  render({ top: true });
  if (!d.open) d.showModal();
  $('#ss-title', d).focus({ preventScroll: true });
}
export function openRecap(sid = null, opener) { open('recap', sid, opener); }
export function openHistory(opener) { open('history', null, opener); }

function render({ top = false, focus = null } = {}) {
  const d = ui.dlg;
  if (!d) return;
  const body = $('.ss-sheet__body', d);
  const act = !focus && d.contains(document.activeElement) ? document.activeElement : null;
  const fk = focus || act?.dataset.fk || null;
  const sc = body.scrollTop;
  let title = '', html = '';
  if (ui.view === 'history') { title = 'Historique des sessions'; html = historyHtml(); }
  else if (ui.done) { title = 'Session close'; html = doneHtml(); }
  else {
    const s = shown();
    if (!s) { ui.view = 'history'; return render({ top }); }
    title = isCurrent(s) ? 'Récapitulatif' : `Session du ${fmtDay(s.startedAt)}`;
    html = recapHtml(s);
    const games = s.lines.map((l) => l.game);
    const g = games.sort((a, b) => games.filter((x) => x === b).length - games.filter((x) => x === a).length)[0];
    if (g) d.dataset.game = g; else delete d.dataset.game;
  }
  $('#ss-title', d).textContent = title;
  $('.ss-back', d).hidden = !(ui.view === 'history' && ctx().current?.lines.length) && !(ui.view === 'recap' && ui.sid && !isCurrent(shown()));
  body.innerHTML = html;
  body.scrollTop = top ? 0 : sc;
  const target = fk && body.querySelector(`[data-fk="${CSS.escape(fk)}"]`);
  if (target && !target.disabled) target.focus({ preventScroll: true });
  else if (act && !act.isConnected) $('#ss-title', d).focus({ preventScroll: true });
}

/* ----- Récapitulatif ----- */

function lineHtml(l, s) {
  const n = esc(mainName(l));
  const u = unitOf(l);
  const auto = autoOffer(l, s);
  const o = offerOf(l, s);
  const img = safeImage(l.img);
  const fins = l.fins.length > 1;
  const id = esc(l.id);
  return `<li class="ss-line" data-id="${id}" data-game="${esc(l.game)}">
    <div class="ss-line__top">
      ${img ? `<img class="ss-line__img" src="${esc(img)}" alt="" loading="lazy">` : '<span class="ss-line__img ss-noimg" aria-hidden="true"></span>'}
      <div class="ss-line__meta">
        <p class="ss-line__name">${n}</p>
        ${l.nameFr && l.name ? `<p class="ss-line__orig" lang="en">${esc(l.name)}</p>` : ''}
        <p class="ss-line__set">${esc(l.set)}${l.number ? ` · n° ${esc(l.number)}` : ''}</p>
        <p class="ss-line__tags">${!fins && versionOf(l) ? `<span class="tag">${esc(versionOf(l))}</span>` : ''}${l.lang ? `<span class="tag">${esc(langOf(l))}</span>` : ''}${s.lines.some((x) => x.game !== l.game) ? `<span class="tag">${esc(GAME_LABEL[l.game])}</span>` : ''}</p>
      </div>
      <button type="button" class="icon-btn ss-line__rm" data-act="rm" data-fk="${id}:rm" aria-label="Retirer de la session : ${n}">${ICO.trash}</button>
    </div>
    <div class="ss-line__ctrl">
      ${fins ? `<label class="ss-mini"><span>Version</span><select data-f="finish" data-fk="${id}:finish">${l.finish ? '' : '<option value="" selected>Non précisée</option>'}${l.fins.map((f) => `<option value="${esc(f.id)}"${f.id === l.finish ? ' selected' : ''}>${esc(f.label)}</option>`).join('')}</select></label>` : ''}
      ${l.sealed ? '' : `<label class="ss-mini ss-mini--cond"><span>État</span><select data-f="cond" data-fk="${id}:cond" aria-describedby="ss-cond-hint">${conditionOptions(l.cond)}</select></label>`}
      <div class="ss-mini"><span id="ss-q-${id}">Quantité</span>
        <span class="stepper" role="group" aria-labelledby="ss-q-${id}">
          <button type="button" class="stepper__btn" data-act="qty" data-d="-1" data-fk="${id}:q-" aria-label="Un exemplaire de moins : ${n}"${l.qty <= 1 ? ' disabled' : ''}>−</button>
          <span class="stepper__val">${l.qty}</span>
          <button type="button" class="stepper__btn" data-act="qty" data-d="1" data-fk="${id}:q+" aria-label="Un exemplaire de plus : ${n}"${l.qty >= MAX_QTY ? ' disabled' : ''}>+</button>
        </span></div>
    </div>
    <dl class="ss-line__nums">
      <div><dt>Cote</dt><dd>${u === null ? '<span class="ss-nocote">Pas de cote</span>' : `${esc(eur(u))}${l.qty > 1 ? ` <small>× ${l.qty} = ${esc(eur(r2(u * l.qty)))}</small>` : ''}`}</dd></div>
      <div class="ss-line__offer"><dt><label for="ss-o-${id}">Offre unitaire${fin(l.override) ? ' <span class="tag tag--gold">forcée</span>' : ''}</label></dt>
        <dd><span class="ss-money"><input id="ss-o-${id}" type="text" inputmode="decimal" autocomplete="off" data-f="override" data-fk="${id}:o"
          value="${esc(moneyInput(l.override))}" placeholder="${esc(auto === null ? 'à fixer' : moneyInput(auto))}" aria-describedby="ss-o-hint"><span aria-hidden="true">€</span></span>
          <b class="ss-line__ototal" data-num="o:${id}">${o === null ? '—' : esc(eur(r2(o * l.qty)))}</b></dd></div>
    </dl>
  </li>`;
}

function recapHtml(s) {
  const t = totals(s);
  const cur = isCurrent(s);
  const removed = s.removed.reduce((n, r) => n + r.qty, 0);
  const inColl = s.lines.some((l) => app.state.collection.some((it) => it.key === l.key));
  return `
    <p class="ss-when">${cur ? 'Session commencée' : 'Session'} le ${esc(fmtDay(s.startedAt))} à ${esc(fmtTime(s.startedAt))}${s.closedAt ? ` · close le ${esc(fmtDay(s.closedAt))}` : ''}</p>
    <section class="ss-hero" aria-label="Totaux">
      <div class="ss-hero__cell"><span class="ss-hero__label">Cartes</span><b class="price" data-num="count">${t.count}</b></div>
      <div class="ss-hero__cell"><span class="ss-hero__label">Valeur à la cote</span><b class="price" data-num="value">${esc(eur(t.value))}</b></div>
      <div class="ss-hero__cell ss-hero__cell--offer"><span class="ss-hero__label">Offre de rachat</span><b class="price" data-num="offer">${esc(eur(t.offer))}</b></div>
      ${t.noPrice ? `<p class="ss-hero__note">${esc(cardsWord(t.noPrice))} sans cote : fixez leur offre à la main.</p>` : ''}
    </section>

    <details class="ss-offer"${ui.offerOpen ? ' open' : ''}>
      <summary><span class="ss-offer__title">Offre de rachat</span><span class="ss-offer__sum" data-num="offer-sum">${esc(offerSummary(s))}</span>${ICO.chev}</summary>
      <div class="ss-offer__body">
        <div class="ss-pct">
          <label class="ss-pct__label" for="ss-pct-range">Pourcentage de la cote</label>
          <div class="ss-pct__row">
            <input id="ss-pct-range" type="range" min="0" max="100" step="1" value="${s.pct}" data-f="pct" data-fk="pct-r" aria-valuetext="${s.pct} %">
            <span class="ss-money ss-money--pct"><input type="text" inputmode="numeric" maxlength="3" value="${s.pct}" data-f="pct" data-fk="pct-n" aria-label="Pourcentage de la cote (nombre)"><span aria-hidden="true">%</span></span>
          </div>
        </div>
        <div class="ss-offer__grid">
          <label class="field"><span class="field__label">Arrondi</span>
            <select data-f="round" data-fk="round">${ROUNDS.map((r) => `<option value="${r}"${r === s.round ? ' selected' : ''}>${esc(ROUND_LABEL[r])}</option>`).join('')}</select></label>
          <label class="field"><span class="field__label">Minimum par carte (€)</span>
            <input type="text" inputmode="decimal" autocomplete="off" placeholder="aucun" value="${esc(s.min > 0 ? moneyInput(s.min) : '')}" data-f="min" data-fk="min"></label>
        </div>
        <p class="ss-hint" id="ss-o-hint">L'offre de chaque carte = cote × pourcentage, arrondie au plus proche, puis relevée au minimum. Pour forcer le prix d'une carte, tapez-le dans sa ligne ; videz le champ pour revenir au calcul. Ces réglages sont repris pour les sessions suivantes.</p>
      </div>
    </details>

    <section class="ss-client" aria-labelledby="ss-client-h">
      <h3 class="ss-h" id="ss-client-h">Client <span>(facultatif)</span></h3>
      <label class="field"><span class="field__label">Nom ou référence du client</span>
        <input type="text" maxlength="120" autocomplete="off" value="${esc(s.client)}" data-f="client" data-fk="client" aria-describedby="ss-client-hint"></label>
      <label class="field"><span class="field__label">Note</span>
        <textarea maxlength="1000" rows="2" data-f="note" data-fk="note">${esc(s.note)}</textarea></label>
      <p class="ss-hint" id="ss-client-hint">Reste sur ce téléphone, comme toute la session.</p>
    </section>

    <section aria-labelledby="ss-list-h">
      <h3 class="ss-h" id="ss-list-h" tabindex="-1">${esc(cardsWord(t.count))}${s.lines.length !== t.count ? ` <span>(${s.lines.length} lignes)</span>` : ''}</h3>
      <p class="ss-hint" id="ss-cond-hint">${esc(CONDITION_HINT)}</p>
      ${s.lines.length ? `<ul class="ss-list">${s.lines.map((l) => lineHtml(l, s)).join('')}</ul>` : '<p class="ss-empty">Aucune carte dans cette session.</p>'}
    </section>

    <section class="ss-actions" aria-labelledby="ss-act-h">
      <h3 class="ss-h" id="ss-act-h">Exporter</h3>
      <div class="ss-actions__grid">
        <button type="button" class="btn" data-act="csv" data-fk="csv"${s.lines.length ? '' : ' disabled'}>${ICO.dl}Exporter (tableur)</button>
        <button type="button" class="btn" data-act="print" data-fk="print"${s.lines.length ? '' : ' disabled'}>${ICO.print}Imprimer / PDF</button>
        <button type="button" class="btn" data-act="share" data-fk="share"${s.lines.length ? '' : ' disabled'}>${ICO.share}Partager</button>
        <button type="button" class="btn" data-act="copy" data-fk="copy"${s.lines.length ? '' : ' disabled'}>${ICO.copy}Copier</button>
      </div>
    </section>

    <section class="ss-coll" aria-labelledby="ss-coll-h">
      <h3 class="ss-h" id="ss-coll-h">Ma collection</h3>
      <p class="ss-hint">Les cartes scannées sont déjà dans votre collection (votre stock, si vous les rachetez).${removed ? ` ${esc(cardsWord(removed))} en ${removed > 1 ? 'ont été retirées' : 'a été retirée'}.` : ''}</p>
      ${removed ? `<button type="button" class="btn" data-act="restore" data-fk="restore">Remettre dans ma collection</button>` : ''}
      ${inColl ? `<button type="button" class="btn danger" data-act="uncollect" data-fk="uncollect">Retirer ces cartes de ma collection</button>` : ''}
    </section>

    <div class="ss-foot">
      ${cur ? `<button type="button" class="btn primary btn--block" data-act="end" data-fk="end"${s.lines.length ? '' : ' disabled'}>${ICO.check}Clore la session</button>
        <p class="ss-hint">La session est rangée dans l'historique ; la prochaine carte scannée en commence une nouvelle.</p>`
    : `${ctx().current?.lines.length ? '' : '<button type="button" class="btn btn--block" data-act="resume" data-fk="resume">Reprendre les scans dans cette session</button>'}
        <button type="button" class="btn danger btn--block" data-act="delete" data-fk="delete">${ICO.trash}Supprimer cette session</button>`}
    </div>`;
}
const offerSummary = (s) => `${s.pct} %${s.round ? ` · arrondi ${ROUND_LABEL[s.round]}` : ''}${s.min > 0 ? ` · min. ${eur(s.min)}` : ''} · ${eur(totals(s).offer)}`;

/** Met à jour les montants sans redessiner (curseur en cours de glissement, saisie). */
function refreshNumbers(s) {
  const d = ui.dlg;
  const t = totals(s);
  const set = (k, v) => { const el = d.querySelector(`[data-num="${k}"]`); if (el) el.textContent = v; };
  set('count', String(t.count)); set('value', eur(t.value)); set('offer', eur(t.offer)); set('offer-sum', offerSummary(s));
  for (const l of s.lines) {
    const o = offerOf(l, s);
    set(`o:${l.id}`, o === null ? '—' : eur(r2(o * l.qty)));
    const inp = d.querySelector(`#ss-o-${CSS.escape(l.id)}`);
    const auto = autoOffer(l, s);
    if (inp) inp.placeholder = auto === null ? 'à fixer' : moneyInput(auto);
  }
}

function doneHtml() {
  const s = ui.done;
  const t = totals(s);
  return `<div class="ss-done">
      <p class="ss-done__lead">${ICO.check}<span>Session rangée dans l'historique : ${esc(cardsWord(t.count))}, ${esc(eur(t.value))} à la cote, offre ${esc(eur(t.offer))}${s.client ? `, client ${esc(s.client)}` : ''}.</span></p>
      <button type="button" class="btn primary btn--block" data-act="new" data-fk="new">Nouvelle session</button>
      <button type="button" class="btn btn--block" data-act="reopen" data-sid="${esc(s.id)}" data-fk="reopen">Revoir le récapitulatif</button>
      <button type="button" class="btn ghost btn--block" data-act="history" data-fk="history">Voir l'historique</button>
    </div>`;
}

/* ----- Historique ----- */

function historyHtml() {
  const c = ctx();
  const cur = c.current?.lines.length ? c.current : null;
  const head = cur ? `<button type="button" class="ss-hrow ss-hrow--current" data-act="reopen" data-sid="${esc(cur.id)}" data-fk="h:${esc(cur.id)}">
      <span class="ss-hrow__main"><span class="ss-hrow__date">Session en cours</span><span class="ss-hrow__sub">${esc(cardsWord(totals(cur).count))} · ${esc(eur(totals(cur).value))}</span></span>${ICO.chev}</button>` : '';
  if (!c.history.length) return `${head}<p class="ss-empty">Aucune session close pour l'instant. Une session commence à la première carte ajoutée depuis le Scanner ; « Terminer » puis « Clore la session » la range ici.</p>`;
  return `${head}<p class="ss-hint">Les ${MAX_SESSIONS} dernières sessions closes sont gardées sur ce téléphone et incluses dans la sauvegarde de la collection.</p>
    <ul class="ss-hist">${c.history.map((s) => {
    const t = totals(s);
    const label = `Session du ${fmtDay(s.startedAt)}${s.client ? `, ${s.client}` : ''}`;
    return `<li class="ss-hitem">
      <button type="button" class="ss-hrow" data-act="reopen" data-sid="${esc(s.id)}" data-fk="h:${esc(s.id)}" aria-label="Rouvrir : ${esc(label)}">
        <span class="ss-hrow__main">
          <span class="ss-hrow__date">${esc(fmtDay(s.startedAt))} <small>${esc(fmtTime(s.startedAt))}</small></span>
          ${s.client ? `<span class="ss-hrow__client">${esc(s.client)}</span>` : ''}
          <span class="ss-hrow__sub">${esc(cardsWord(t.count))} · cote ${esc(eur(t.value))}</span>
        </span>
        <span class="ss-hrow__offer"><small>Offre</small><b class="price">${esc(eur(t.offer))}</b></span>
      </button>
      <span class="ss-hitem__acts">
        <button type="button" class="icon-btn" data-act="hcsv" data-sid="${esc(s.id)}" data-fk="hc:${esc(s.id)}" aria-label="Exporter (tableur) : ${esc(label)}" title="Exporter (tableur)">${ICO.dl}</button>
        <button type="button" class="icon-btn" data-act="hdel" data-sid="${esc(s.id)}" data-fk="hd:${esc(s.id)}" aria-label="Supprimer : ${esc(label)}" title="Supprimer">${ICO.trash}</button>
      </span>
    </li>`;
  }).join('')}</ul>`;
}

/* ---------------- Interactions ---------------- */

function onSheetClick(e) {
  const d = ui.dlg;
  if (e.target === d) { d.close(); return; }
  const b = e.target.closest('[data-act]');
  if (!b || b.disabled) return;
  const act = b.dataset.act;
  if (act === 'close') { d.close(); return; }
  if (act === 'back') {
    if (ui.view === 'recap') { ui.view = 'history'; ui.sid = null; } else { ui.view = 'recap'; ui.sid = null; }
    render({ top: true }); $('#ss-title', d).focus({ preventScroll: true }); return;
  }
  if (act === 'history') { ui.view = 'history'; ui.sid = null; ui.done = null; render({ top: true }); $('#ss-title', d).focus({ preventScroll: true }); return; }
  if (act === 'reopen') {
    const c = ctx();
    ui.view = 'recap'; ui.done = null;
    ui.sid = c.current?.id === b.dataset.sid ? null : b.dataset.sid;
    render({ top: true }); $('#ss-title', d).focus({ preventScroll: true }); return;
  }
  if (act === 'new') { d.close(); app.showView?.('scan'); app.setStatus?.('Nouvelle session : la prochaine carte ajoutée la commence.'); return; }
  if (act === 'hcsv') { const s = ctx().history.find((x) => x.id === b.dataset.sid); if (s) exportCsv(s); return; }
  if (act === 'hdel') { deleteSession(b.dataset.sid); return; }

  const s = shown();
  if (!s) return;
  if (act === 'csv') { exportCsv(s); return; }
  if (act === 'print') { printSession(s); return; }
  if (act === 'share') { shareSession(s); return; }
  if (act === 'copy') { copyText(textOf(s)).then((ok) => { toast(ok ? 'Récapitulatif copié' : 'Copie impossible sur ce navigateur', { tone: ok ? 'success' : 'error' }); live(ok ? 'Récapitulatif copié.' : ''); }); return; }
  if (act === 'uncollect') { uncollect(s); return; }
  if (act === 'restore') { recollect(s); return; }
  if (act === 'end') { endSession(s); return; }
  if (act === 'delete') { deleteSession(s.id); return; }
  if (act === 'resume') { resumeSession(s); return; }

  const li = b.closest('.ss-line');
  const l = li && s.lines.find((x) => x.id === li.dataset.id);
  if (!l) return;
  if (act === 'qty') {
    l.qty = Math.max(1, Math.min(MAX_QTY, l.qty + Number(b.dataset.d)));
    touch(s); render();
    live(`${mainName(l)} : ${l.qty}`);
    return;
  }
  if (act === 'rm') {
    const i = s.lines.indexOf(l);
    s.lines = s.lines.filter((x) => x !== l);
    const ids = s.lines.map((x) => x.id);
    touch(s);
    const next = ids[Math.min(i, ids.length - 1)];
    render({ focus: next ? `${next}:rm` : 'csv' });
    if (!s.lines.length) $('#ss-list-h', d)?.focus({ preventScroll: true });
    toast(`Retirée de la session : ${mainName(l)}`, { action: 'Annuler', onAction: () => {
      if (s.lines.includes(l)) return;
      s.lines.splice(Math.min(i, s.lines.length), 0, l);
      touch(s); if (d.open) render({ focus: `${l.id}:rm` });
    } });
  }
}

function touch(s) {
  if (isCurrent(s)) s.updatedAt = Date.now();
  if (isCurrent(s) && !s.lines.length) {
    // session vidée : on garde l'objet (Annuler possible) mais rien n'est enregistré
    try { if (!app.demo) localStorage.removeItem(KEY); } catch { /* refusé */ }
  } else persist(s);
  renderBar();
}

function setOpt(s, k, v) {
  s[k] = v;
  opts[k] = v; // repris pour les sessions suivantes
  store(OPTS_KEY, opts);
}

function onSheetChange(e) {
  const t = e.target;
  const f = t.dataset?.f;
  if (!f) return;
  const s = shown();
  if (!s) return;
  if (f === 'round') { setOpt(s, 'round', ROUNDS.includes(Number(t.value)) ? Number(t.value) : 0); persist(s); refreshNumbers(s); return; }
  if (f === 'min') {
    const v = parseMoney(t.value);
    if (Number.isNaN(v) || v > 9999) { t.setAttribute('aria-invalid', 'true'); live('Montant minimum invalide'); return; }
    t.removeAttribute('aria-invalid');
    setOpt(s, 'min', v || 0); persist(s); refreshNumbers(s);
    return;
  }
  if (f === 'pct') { persist(s); return; }
  if (f === 'client' || f === 'note') { persist(s); return; }
  const li = t.closest('.ss-line');
  const l = li && s.lines.find((x) => x.id === li.dataset.id);
  if (!l) return;
  if (f === 'cond') { l.cond = conditionOf(t.value).id; touch(s); render(); live(`${mainName(l)} : ${conditionOf(l.cond).name}, cote ${eur(unitOf(l))}`); return; }
  if (f === 'finish') { if (l.fins.some((x) => x.id === t.value)) l.finish = t.value; touch(s); render(); return; }
  if (f === 'override') {
    const v = parseMoney(t.value);
    if (Number.isNaN(v) || v >= 1e6) { t.setAttribute('aria-invalid', 'true'); live('Prix invalide : tapez un montant, par exemple 2,50'); return; }
    l.override = v === null ? null : r2(v);
    touch(s); render({ focus: `${l.id}:o` });
  }
}

function onSheetInput(e) {
  const t = e.target;
  const f = t.dataset?.f;
  const s = shown();
  if (!s || !f) return;
  if (f === 'pct') {
    const n = Number(String(t.value).replace(/\D/g, ''));
    if (t.value !== '' && fin(n) && n >= 0 && n <= 100) {
      setOpt(s, 'pct', Math.round(n));
      const other = ui.dlg.querySelector(t.type === 'range' ? '[data-fk="pct-n"]' : '#ss-pct-range');
      if (other) other.value = String(s.pct);
      ui.dlg.querySelector('#ss-pct-range')?.setAttribute('aria-valuetext', `${s.pct} %`);
      t.removeAttribute('aria-invalid');
      refreshNumbers(s);
      clearTimeout(onSheetInput.tm); onSheetInput.tm = setTimeout(() => persist(s), 300);
    } else if (t.value !== '') t.setAttribute('aria-invalid', 'true');
    return;
  }
  if (f === 'client' || f === 'note') {
    s[f] = String(t.value).slice(0, f === 'client' ? 120 : 1000);
    clearTimeout(onSheetInput.tm); onSheetInput.tm = setTimeout(() => persist(s), 400);
  }
}

function endSession(s) {
  const c = ctx();
  if (!isCurrent(s) || !s.lines.length) return;
  c.current = null;
  undoStack.length = 0;
  saveCurrent();
  archive(s);
  ui.done = s; ui.sid = null;
  render({ top: true });
  $('#ss-title', ui.dlg).focus({ preventScroll: true });
  renderBar();
  toast('Session close', { tone: 'success', action: 'Annuler', onAction: () => {
    const cc = ctx();
    if (cc.current?.lines.length) { toast('Une autre session a commencé entre-temps : rouvrez celle-ci depuis l\'historique.'); return; }
    cc.history = cc.history.filter((x) => x !== s);
    s.closedAt = null; cc.current = s;
    saveHistory(); saveCurrent();
    if (ui.dlg.open) { ui.done = null; ui.view = 'recap'; ui.sid = null; render({ top: true }); }
    renderBar();
  } });
}

function resumeSession(s) {
  const c = ctx();
  if (c.current?.lines.length) return;
  c.history = c.history.filter((x) => x !== s);
  s.closedAt = null; s.updatedAt = Date.now();
  c.current = s; ui.sid = null;
  saveHistory(); saveCurrent();
  render({ top: true });
  renderBar();
  toast('Session reprise : les prochaines cartes ajoutées s\'y ajoutent.', { tone: 'success' });
}

function deleteSession(id) {
  const c = ctx();
  const i = c.history.findIndex((x) => x.id === id);
  if (i < 0) return;
  const s = c.history[i];
  c.history.splice(i, 1);
  saveHistory();
  if (ui.sid === id) { ui.view = 'history'; ui.sid = null; }
  const nextId = c.history[Math.min(i, c.history.length - 1)]?.id;
  render({ focus: nextId ? `hd:${nextId}` : null });
  if (!nextId) $('#ss-title', ui.dlg)?.focus({ preventScroll: true });
  renderBar();
  toast(`Session du ${fmtDay(s.startedAt)} supprimée`, { action: 'Annuler', onAction: () => {
    const cc = ctx();
    if (cc.history.some((x) => x.id === s.id)) return;
    cc.history.splice(Math.min(i, cc.history.length), 0, s);
    saveHistory();
    if (ui.dlg?.open) render();
    renderBar();
  } });
}

/* ----- Collection : retirer / remettre ----- */

function uncollect(s) {
  const coll = app.state.collection;
  const before = coll.map((it) => ({ it, qty: it.qty }));
  const taken = new Map();
  for (const l of s.lines) {
    const it = coll.find((x) => x.key === l.key);
    if (!it) continue;
    const n = Math.min(l.qty, it.qty);
    if (n <= 0) continue;
    it.qty -= n;
    taken.set(l.id, n);
    const r = s.removed.find((x) => x.key === l.key);
    if (r) r.qty += n; else s.removed.push({ key: l.key, qty: n });
  }
  const n = [...taken.values()].reduce((a, b) => a + b, 0);
  if (!n) { toast('Ces cartes ne sont plus dans votre collection.'); return; }
  app.state.collection = coll.filter((it) => it.qty > 0);
  app.saveCollection();
  persist(s);
  render({ focus: 'restore' });
  toast(`${cardsWord(n)} retirée${n > 1 ? 's' : ''} de votre collection`, { tone: 'success', action: 'Annuler', onAction: () => {
    // remet les exemplaires tels qu'ils étaient (notes, prix d'achat… compris)
    const keep = new Set(app.state.collection);
    for (const { it, qty } of before) { it.qty = qty; if (!keep.has(it)) app.state.collection.push(it); }
    const order = new Map(before.map(({ it }, i) => [it, i]));
    app.state.collection.sort((a, b) => (order.get(a) ?? -1) - (order.get(b) ?? -1));
    for (const [id, q] of taken) {
      const l = s.lines.find((x) => x.id === id);
      const r = l && s.removed.find((x) => x.key === l.key);
      if (r) r.qty -= q;
    }
    s.removed = s.removed.filter((r) => r.qty > 0);
    app.saveCollection(); persist(s);
    if (ui.dlg?.open) render();
  } });
}

function recollect(s) {
  const coll = app.state.collection;
  let n = 0;
  for (const r of s.removed) {
    const it = coll.find((x) => x.key === r.key);
    if (it) { it.qty += r.qty; n += r.qty; continue; }
    const l = s.lines.find((x) => x.key === r.key);
    if (!l) continue;
    const card = { id: l.cid, game: l.game, name: l.name, set: l.set, number: l.number, image: l.img, cardmarketUrl: l.url,
      mainPrice: l.base, finishes: l.fins, prices: [], trend: [], ...(l.nameFr ? { nameFr: l.nameFr } : {}), ...(l.setCode ? { setCode: l.setCode } : {}), ...(l.sealed ? { kind: 'sealed' } : {}) };
    const item = { key: l.key, card, qty: r.qty, addedAt: Date.now(), history: [],
      ...(l.cond && !l.sealed ? { condition: l.cond } : {}), ...(l.lang ? { lang: l.lang } : {}), ...(l.finish ? { finish: l.finish } : {}) };
    coll.unshift(item);
    n += r.qty;
  }
  s.removed = [];
  app.saveCollection();
  persist(s);
  render({ focus: 'uncollect' });
  toast(`${cardsWord(n)} remise${n > 1 ? 's' : ''} dans votre collection`, { tone: 'success' });
}

/* ---------------- Exports ---------------- */

const num2 = (v) => (fin(v) ? r2(v).toFixed(2).replace('.', ',') : '');
/** Cellule texte : neutralise les formules tableur puis échappe pour le CSV (même règle que l'export de la collection). */
function textCell(v) {
  let s = String(v ?? '').replace(/\r\n?|\n/g, ' ');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[;"]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}
const linkOf = (l) => safeUrl(l.url, { game: l.game, name: l.name });

export function csvOf(s) {
  const head = ['Jeu', 'Nom', 'Nom anglais', 'Extension', 'N°', 'Version', 'État', 'Langue', 'Quantité',
    'Cote unitaire (€)', 'Total cote (€)', '% rachat', 'Offre unitaire (€)', 'Total offre (€)', 'Lien Cardmarket'];
  const rows = s.lines.map((l) => {
    const u = unitOf(l);
    const o = offerOf(l, s);
    const p = fin(l.override) ? (u ? (l.override / u) * 100 : null) : s.pct;
    return [
      textCell(GAME_LABEL[l.game]), textCell(mainName(l)), textCell(l.name), textCell(l.set), textCell(l.number),
      textCell(versionOf(l)), textCell(l.sealed ? '' : conditionOf(l.cond).name), textCell(langOf(l) || 'Non précisée'),
      String(l.qty), num2(u), u === null ? '' : num2(u * l.qty),
      fin(p) ? String(Math.round(p * 10) / 10).replace('.', ',') : '', num2(o), o === null ? '' : num2(o * l.qty),
      textCell(linkOf(l)),
    ].join(';');
  });
  const t = totals(s);
  const blank = (n) => Array(n).fill('');
  const total = [textCell('Total'), ...blank(7), String(t.count), '', num2(t.value), '', '', num2(t.offer), ''].join(';');
  const info = [
    [textCell('Date'), textCell(`${fmtDay(s.startedAt)} ${fmtTime(s.startedAt)}`)],
    ...(s.client ? [[textCell('Client'), textCell(s.client)]] : []),
    ...(s.note ? [[textCell('Note'), textCell(s.note)]] : []),
    [textCell('Cotes'), textCell(`Cotes Cardmarket (relevé quotidien) ${priceDates(s)}`)],
  ].map((r) => r.join(';'));
  return '\uFEFF' + [head.map(textCell).join(';'), ...rows, total, '', ...info].join('\r\n') + '\r\n';
}
const fileBase = (s) => `rachat-${new Date(s.startedAt).toISOString().slice(0, 10)}${slug(s.client) ? `-${slug(s.client)}` : ''}`;

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.hidden = true;
  (ui.dlg?.open ? ui.dlg : document.body).appendChild(a); a.click(); a.remove(); // hors de la fenêtre modale, le lien serait inerte
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function exportCsv(s) {
  download(`${fileBase(s)}.csv`, csvOf(s), 'text/csv;charset=utf-8');
  toast('Fichier tableur créé (séparateur « ; », s\'ouvre dans Excel)', { tone: 'success' });
  live('Fichier tableur créé.');
}

/** Texte lisible (copie, partage sans fichier). */
export function textOf(s) {
  const t = totals(s);
  const lines = s.lines.map((l) => {
    const u = unitOf(l);
    const o = offerOf(l, s);
    const det = [versionOf(l), l.sealed ? '' : conditionOf(l.cond).short, langOf(l)].filter(Boolean).join(', ');
    return `${l.qty} × ${mainName(l)} (${[l.set, l.number && `n° ${l.number}`].filter(Boolean).join(' ')})${det ? ` · ${det}` : ''}`
      + ` · cote ${u === null ? 'inconnue' : `${eur(u)}${l.qty > 1 ? ` (${eur(r2(u * l.qty))})` : ''}`}`
      + ` · offre ${o === null ? 'à fixer' : `${eur(o)}${l.qty > 1 ? ` (${eur(r2(o * l.qty))})` : ''}`}`;
  });
  return [
    `Récapitulatif de rachat — ${fmtDay(s.startedAt)}${s.client ? ` — ${s.client}` : ''}`,
    `${cardsWord(t.count)} · valeur à la cote ${eur(t.value)} · offre (${s.pct} %) ${eur(t.offer)}`,
    '', ...lines, '',
    ...(s.note ? [`Note : ${s.note}`] : []),
    `Cotes Cardmarket (relevé quotidien) ${priceDates(s)}.`,
  ].join('\n');
}

async function shareSession(s) {
  const text = textOf(s);
  const title = `Récapitulatif de rachat — ${fmtDay(s.startedAt)}`;
  try {
    const file = typeof File === 'function' ? new File([csvOf(s)], `${fileBase(s)}.csv`, { type: 'text/csv' }) : null;
    if (file && navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title, text }); return; }
    if (navigator.share) { await navigator.share({ title, text }); return; }
  } catch (e) { if (e?.name === 'AbortError') return; }
  const ok = await copyText(text);
  toast(ok ? 'Partage indisponible ici : le récapitulatif est copié, collez-le où vous voulez.' : 'Partage indisponible sur ce navigateur : utilisez « Exporter ».', { tone: ok ? 'success' : 'error' });
}

/* ----- Impression ----- */

function printHtml(s) {
  const t = totals(s);
  const rows = s.lines.map((l) => {
    const u = unitOf(l);
    const o = offerOf(l, s);
    const det = [versionOf(l), l.sealed ? '' : conditionOf(l.cond).short, langOf(l)].filter(Boolean).join(' · ');
    return `<tr>
      <td class="ssp-card"><b>${esc(mainName(l))}</b>${l.nameFr && l.name ? `<br><span lang="en">${esc(l.name)}</span>` : ''}<br><small>${esc(GAME_LABEL[l.game])} · ${esc(l.set)}${l.number ? ` · n° ${esc(l.number)}` : ''}</small></td>
      <td>${esc(det)}</td>
      <td class="n">${l.qty}</td>
      <td class="n">${u === null ? '—' : esc(eur(u))}</td>
      <td class="n">${u === null ? '—' : esc(eur(r2(u * l.qty)))}</td>
      <td class="n">${o === null ? '—' : esc(eur(o))}${fin(l.override) ? '*' : ''}</td>
      <td class="n"><b>${o === null ? '—' : esc(eur(r2(o * l.qty)))}</b></td>
    </tr>`;
  }).join('');
  const forced = s.lines.some((l) => fin(l.override));
  return `<header class="ssp-head">
      <p class="ssp-brand">CardScan</p>
      <h1>Récapitulatif de rachat — ${esc(fmtDay(s.startedAt))}${s.client ? ` — ${esc(s.client)}` : ''}</h1>
      <p>${esc(cardsWord(t.count))} · offre à ${s.pct} % de la cote${s.round ? `, arrondie à ${esc(ROUND_LABEL[s.round])}` : ''}${s.min > 0 ? `, minimum ${esc(eur(s.min))} par carte` : ''}</p>
    </header>
    <table class="ssp-table">
      <thead><tr><th scope="col">Carte</th><th scope="col">Version · état · langue</th><th scope="col" class="n">Qté</th>
        <th scope="col" class="n">Cote unit.</th><th scope="col" class="n">Total cote</th><th scope="col" class="n">Offre unit.</th><th scope="col" class="n">Total offre</th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr><th scope="row" colspan="2">Total</th><td class="n">${t.count}</td><td></td><td class="n"><b>${esc(eur(t.value))}</b></td><td></td><td class="n"><b>${esc(eur(t.offer))}</b></td></tr></tfoot>
    </table>
    ${forced ? '<p class="ssp-small">* prix fixé à la main.</p>' : ''}
    ${s.note ? `<p class="ssp-note"><b>Note :</b> ${esc(s.note)}</p>` : ''}
    <p class="ssp-small">Cotes Cardmarket (relevé quotidien) ${esc(priceDates(s))}. Les cotes correspondent à une carte Near Mint ; les états inférieurs appliquent une décote indicative.</p>
    <div class="ssp-sign">
      <div><p>Client</p><span>Nom et signature</span></div>
      <div><p>Magasin</p><span>Nom et signature</span></div>
    </div>`;
}
function printSession(s) {
  let el = $('#ss-print');
  if (!el) {
    el = document.createElement('div');
    el.id = 'ss-print';
    el.className = 'ss-print';
    document.body.appendChild(el);
  }
  el.innerHTML = printHtml(s);
  document.body.classList.add('ss-printing');
  const done = () => document.body.classList.remove('ss-printing');
  window.addEventListener('afterprint', done, { once: true });
  try { window.print(); } catch { done(); }
}

/* ---------------- Collection : menu ⋯ ---------------- */

const panel = {
  id: 'sessions',
  order: 12,
  render() {
    const c = ctx();
    if (!c) return '';
    const cur = c.current?.lines.length ? totals(c.current) : null;
    return `<section class="ss-panel" aria-labelledby="ss-panel-h">
      <h3 class="pf-title" id="ss-panel-h">Sessions de scan</h3>
      <p class="pf-hint">Récapitulatif des cartes ajoutées depuis le Scanner, avec liste exportable et offre de rachat (pour un magasin qui rachète des cartes, ou pour estimer un lot).</p>
      <div class="pf-actions">
        ${cur ? `<button type="button" class="btn" data-ss-panel="recap">Session en cours · ${esc(cardsWord(cur.count))}</button>` : ''}
        <button type="button" class="btn" data-ss-panel="history">${ICO.clock}Historique des sessions${c.history.length ? ` (${c.history.length})` : ''}</button>
      </div>
    </section>`;
  },
  bind(root) {
    root.addEventListener('click', (e) => {
      const b = e.target.closest('[data-ss-panel]');
      if (!b) return;
      const opener = $('#btn-coll-menu');
      $('#coll-sheet')?.close();
      if (b.dataset.ssPanel === 'recap') openRecap(null, opener); else openHistory(opener);
    });
  },
};

/* ---------------- Initialisation ---------------- */

export function init(a) {
  app = a;
  mode = !!app.demo;
  if (mode) demo = { current: null, history: [] }; else readReal();
  mountBar();
  renderBar();
  hooks.collectionPanels.push(panel);
  on('card:added', onAdded);
  on('card:add-undone', onUndone);
  on('collection:change', () => { sync(); fillPrices(); });
  on('view:show', () => sync());
  // démo lancée par le bouton : la session réelle est mise de côté (rien n'est écrit pendant la démo)
  document.addEventListener('click', (e) => { if (e.target.closest?.('#btn-demo, #btn-demo-quit, #btn-start-cam')) setTimeout(sync, 0); }, true);
  // autre onglet : la session suit
  window.addEventListener('storage', (e) => { if (!app.demo && (e.key === KEY || e.key === HIST_KEY)) { readReal(); renderBar(); } });
}

// pour les tests : calculs sans effet de bord
export const _test = { unitOf, autoOffer, totals, cleanSession, cleanLine };
