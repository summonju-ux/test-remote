// Module « my-copy » : mon exemplaire (version, état, langue, prix d'achat, notes, carte gradée), prix par version et alertes de prix.
import { $, esc, eur, pct, isGame, keyOf, load, store, CONDITIONS, conditionOf, conditionOptions, LANGS, unitValue, langAdjOf, hooks, on } from '../core.js';
import { safeImage } from '../api.js';
import { GRADERS, graderOf, gradeSteps, cleanGraded, gradeLabel, fmtGrade, certUrl } from './grading.js';

const ALERTS_KEY = 'cardscan.alerts.v1';
const CHECK_KEY = 'cardscan.alerts-check.v1';
const CHECK_EVERY = 12 * 3600 * 1000; // vérification des cartes hors collection : au plus toutes les 12 h
const CHECK_GAP = 300;                // ms entre deux appels aux API
const CHECK_MAX = 30;                 // cartes hors collection vérifiées par passage
const NOTES_MAX = 500;
const PRICE_MAX = 1e7;
const MAX_ALERTS = 200;

const BELL = '<svg class="mc-bell" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/></svg>';

let app;
let alerts = [];
const freshCards = new Map();    // cartes complètes obtenues pendant une vérification (pour rouvrir la fiche)
let manageOpen = false;
let checking = false;

/* ---------- Outils ---------- */

/** Lit un montant saisi (« 12,50 », « 12.5 €ʼ »). undefined si vide, NaN si invalide. */
function parseAmount(raw) {
  const s = String(raw ?? '').replace(/[\s\u00a0€]/g, '').replace(',', '.');
  if (!s) return undefined;
  if (!/^\d+(\.\d{0,2})?$|^\.\d{1,2}$/.test(s)) return NaN;
  const v = Number(s);
  return Number.isFinite(v) && v >= 0 && v <= PRICE_MAX ? v : NaN;
}
const fmtInput = (v) => (Number.isFinite(v) ? String(v).replace('.', ',') : '');
const finishesOf = (card) => (Array.isArray(card?.finishes) ? card.finishes.filter((f) => f && typeof f.id === 'string' && Number.isFinite(f.price)) : []);
const isSealed = (card) => card?.kind === 'sealed';
const langLabel = (id) => (LANGS.find(([k]) => k === id) || [id, id])[1];
const dateFr = (t) => new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });

/** Conserve la position de défilement de la fiche et redonne le focus après un nouvel affichage. */
function rerenderKeep(rerender, focusSel) {
  const dlg = $('#detail');
  const top = dlg?.scrollTop ?? 0;
  rerender();
  if (dlg) dlg.scrollTop = top;
  if (focusSel) $(`#detail-body ${focusSel}`)?.focus({ preventScroll: true });
}

/* ---------- Alertes : stockage ---------- */

const str = (v, max = 300) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v) => (Number.isFinite(v) && v >= 0 && v <= PRICE_MAX ? v : undefined);

function snapshot(card) {
  const s = { id: str(card.id, 120), game: card.game, name: str(card.name), set: str(card.set), number: str(card.number, 40),
    image: str(card.image, 500), cardmarketUrl: str(card.cardmarketUrl, 500) };
  if (card.imageId) s.imageId = str(String(card.imageId), 40);
  if (card.kind === 'sealed') s.kind = 'sealed';
  return s;
}

function cleanAlert(a) {
  if (!a || typeof a !== 'object' || !a.card || !isGame(a.card.game) || typeof a.card.id !== 'string' || !a.card.id || /^\.+$/.test(a.card.id)) return null;
  const card = snapshot(a.card);
  const out = { key: keyOf(card), card, above: num(a.above), below: num(a.below), lastPrice: num(a.lastPrice),
    createdAt: Number.isFinite(a.createdAt) ? a.createdAt : Date.now() };
  if (out.above === undefined && out.below === undefined) return null;
  if (typeof a.finish === 'string') out.finish = a.finish.slice(0, 40);
  if (Number.isFinite(a.checkedAt)) out.checkedAt = a.checkedAt;
  out.firedAbove = a.firedAbove === true;
  out.firedBelow = a.firedBelow === true;
  if (Number.isFinite(a.triggeredAt)) {
    out.triggeredAt = a.triggeredAt;
    out.triggeredPrice = num(a.triggeredPrice);
    out.triggeredDir = a.triggeredDir === 'below' ? 'below' : 'above';
    out.seen = a.seen === true;
  }
  return out;
}

/** Alertes valides d'une liste brute (stockage ou sauvegarde restaurée), sans doublon, MAX_ALERTS au plus. */
export function cleanAlerts(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  return raw.slice(0, MAX_ALERTS * 4).map(cleanAlert).filter((a) => a && !seen.has(a.key) && seen.add(a.key)).slice(0, MAX_ALERTS);
}

function loadAlerts() { return cleanAlerts(load(ALERTS_KEY, [], Array.isArray)); }
const saveAlerts = () => store(ALERTS_KEY, alerts);
const alertOf = (card) => alerts.find((a) => a.key === keyOf(card));
const unread = () => alerts.filter((a) => a.triggeredAt && !a.seen);

/** Cote suivie par une alerte : la version choisie si elle a un prix, sinon le prix tendance. */
function trackedPrice(card, finish) {
  if (finish) {
    const f = finishesOf(card).find((x) => x.id === finish);
    if (f) return f.price;
  }
  return Number.isFinite(card?.mainPrice) ? card.mainPrice : null;
}
function trackedLabel(card, finish) {
  const f = finish && finishesOf(card).find((x) => x.id === finish);
  return f ? `version ${f.label}` : 'cote';
}

/* ---------- Alertes : vérification ---------- */

/** Compare une alerte au prix du jour ; renvoie true si elle vient de se déclencher. */
function evaluate(a, price) {
  if (!Number.isFinite(price)) return false;
  a.lastPrice = price;
  a.checkedAt = Date.now();
  let fired = null;
  if (a.above !== undefined) {
    if (price >= a.above) { if (!a.firedAbove) { a.firedAbove = true; fired = 'above'; } }
    else a.firedAbove = false; // repassé sous le seuil : l'alerte se réarme
  }
  if (a.below !== undefined) {
    if (price <= a.below) { if (!a.firedBelow) { a.firedBelow = true; fired = 'below'; } }
    else a.firedBelow = false;
  }
  if (!fired) return false;
  Object.assign(a, { triggeredAt: Date.now(), triggeredPrice: price, triggeredDir: fired, seen: false });
  return true;
}

function alertText(a) {
  const dir = a.triggeredDir === 'below' ? `est passé sous ${eur(a.below)}` : `a dépassé ${eur(a.above)}`;
  return `${a.card.name} : le prix ${dir} (${eur(a.triggeredPrice)}).`;
}

async function notify(list) {
  if (!list.length || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  const title = list.length > 1 ? `${list.length} alertes de prix` : 'Alerte de prix';
  const body = list.slice(0, 3).map(alertText).join('\n');
  const opts = { body, icon: 'icons/icon.svg', tag: 'cardscan-price-alert' };
  try {
    const reg = await navigator.serviceWorker?.getRegistration?.();
    if (reg?.showNotification) { await reg.showNotification(title, opts); return; }
  } catch { /* on essaie l'API directe */ }
  try { new Notification(title, opts); } catch { /* Android sans service worker : pas de notification */ }
}

/** Vérifie les alertes des cartes de la collection avec les prix déjà en mémoire. */
function checkCollection() {
  const fired = [];
  for (const a of alerts) {
    const item = app.state.collection.find((it) => it.key === a.key);
    if (item && evaluate(a, trackedPrice(item.card, a.finish))) fired.push(a);
  }
  return fired;
}

/** Vérifie aussi les cartes surveillées hors collection (prix demandés aux API, avec politesse). */
async function checkAll({ force = false, onProgress } = {}) {
  if (checking || app.demo) return null;
  const last = load(CHECK_KEY, 0, Number.isFinite);
  if (!force && Date.now() - last < CHECK_EVERY) return null;
  checking = true;
  const fired = checkCollection();
  try {
    const inCol = new Set(app.state.collection.map((it) => it.key));
    const todo = alerts.filter((a) => !inCol.has(a.key)).sort((x, y) => (x.checkedAt || 0) - (y.checkedAt || 0)).slice(0, CHECK_MAX);
    let i = 0;
    for (const a of todo) {
      onProgress?.(++i, todo.length);
      try {
        const full = await app.refreshCard({ ...a.card, prices: [], trend: [], mainPrice: null, light: true });
        if (full && alerts.includes(a)) {
          freshCards.set(a.key, full);
          if (evaluate(a, trackedPrice(full, a.finish))) fired.push(a);
        }
      } catch { /* service indisponible : on réessaiera au prochain passage */ }
      await new Promise((r) => setTimeout(r, CHECK_GAP));
    }
    store(CHECK_KEY, Date.now());
  } finally { checking = false; }
  saveAlerts();
  return fired;
}

function afterCheck(fired) {
  if (!fired) return;
  saveAlerts();
  if (fired.length) notify(fired);
  app.saveCollection(); // re-dessine le panneau d'alertes (prix actuels) et les cloches de la collection
}

/* ---------- Section « Mon exemplaire » ---------- */

function summaryHtml(item) {
  const unit = unitValue(item);
  const value = unit === null ? null : unit * item.qty;
  const g = cleanGraded(item.graded);
  const manual = g && Number.isFinite(g.value);
  const rows = [`<div><dt>Valeur estimée${manual ? ` <small>(${esc(gradeLabel(g))}, saisie)</small>` : ''}${item.qty > 1 ? ` (×${item.qty})` : ''}</dt><dd>${eur(value)}</dd></div>`];
  if (Number.isFinite(item.buyPrice)) {
    const paid = item.buyPrice * item.qty;
    rows.push(`<div><dt>Prix d'achat${item.qty > 1 ? ` (×${item.qty})` : ''}</dt><dd>${eur(paid)}</dd></div>`);
    if (value !== null) {
      const diff = value - paid;
      const cls = diff > 0.004 ? 'up' : diff < -0.004 ? 'down' : '';
      const sign = diff > 0.004 ? '+' : '';
      rows.push(`<div class="mc-pl ${cls}"><dt>${diff < -0.004 ? 'Moins-value' : 'Plus-value'}</dt><dd>${sign}${eur(diff)}${paid > 0 ? ` <small>(${pct((diff / paid) * 100)})</small>` : ''}</dd></div>`);
    }
  }
  const adj = !manual && !isSealed(item.card) ? langAdjOf(item.card.game, item.lang) : 0;
  const adjHint = adj ? `<p class="mc-hint">Décote ${esc(langLabel(item.lang).toLowerCase())} appliquée : ${adj > 0 ? '+' : '−'}${Math.abs(adj)} % (réglable dans Collection › ⋯ › Décote par langue).</p>` : '';
  const gradeHint = g && !manual ? '<p class="mc-hint">Carte gradée sans valeur saisie : la cote de la carte non gradée est utilisée.</p>' : '';
  return `<dl class="mc-summary">${rows.join('')}</dl>${unit === null ? '<p class="mc-hint">Prix pas encore connu : la valeur s\'affichera après actualisation des cotes.</p>' : ''}${gradeHint}${adjHint}`;
}

const coefHint = (c) => `${c.name} : ${c.desc}. Les cotes Cardmarket correspondent à du Near Mint ; estimation pour cet état : cote × ${String(c.factor).replace('.', ',')} (barème indicatif).`;

const copySection = {
  id: 'my-copy',
  order: 10,
  title: 'Mon exemplaire',
  /** Ligne résumée de la fiche : « NM · Français · acheté 12,00 € · +9 % ». */
  summary(card, item) {
    if (!item) return '';
    const parts = [];
    const g = cleanGraded(item.graded);
    if (g && !isSealed(item.card)) parts.push(gradeLabel(g));
    else if (!isSealed(item.card)) parts.push(conditionOf(item.condition).short);
    parts.push(item.lang ? langLabel(item.lang) : 'langue non précisée');
    if (Number.isFinite(item.buyPrice)) {
      parts.push(`acheté ${eur(item.buyPrice)}`);
      const unit = unitValue(item);
      if (unit !== null && item.buyPrice > 0) parts.push(pct(((unit - item.buyPrice) / item.buyPrice) * 100));
    }
    return parts.join(' · ');
  },
  render(card, item) {
    if (!item) return '';
    const sealed = isSealed(item.card);
    const cond = conditionOf(item.condition);
    const lang = item.lang || '';
    const condSel = sealed ? '' : `<div class="mc-field">
        <label for="mc-condition">État</label>
        <select id="mc-condition" data-field="condition" aria-describedby="mc-coef">${conditionOptions(cond.id)}</select>
      </div>`;
    return `<h3 class="mc-h">Mon exemplaire</h3>
      <div class="mc-form">
        ${condSel}
        <div class="mc-field">
          <label for="mc-lang">Langue</label>
          <select id="mc-lang" data-field="lang"><option value=""${lang ? '' : ' selected'}>Non précisée</option>${LANGS.map(([id, label]) => `<option value="${id}"${id === lang ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select>
        </div>
        <div class="mc-field">
          <label for="mc-buy">Prix d'achat unitaire (€)</label>
          <input id="mc-buy" data-field="buyPrice" type="text" inputmode="decimal" autocomplete="off" placeholder="ex. 12,50" value="${esc(fmtInput(item.buyPrice))}" aria-describedby="mc-msg">
        </div>
        <div class="mc-field mc-wide">
          <label for="mc-notes">Notes <span class="mc-count" id="mc-count">${(item.notes || '').length}/${NOTES_MAX}</span></label>
          <textarea id="mc-notes" data-field="notes" rows="2" maxlength="${NOTES_MAX}" placeholder="Achat, provenance, défaut…">${esc(item.notes || '')}</textarea>
        </div>
      </div>
      ${sealed ? '' : `<p class="mc-hint" id="mc-coef" data-mc-coef>${coefHint(cond)}</p>`}
      ${sealed ? '' : gradeHtml(item)}
      <div class="mc-result" data-mc-summary>${summaryHtml(item)}</div>
      <p class="mc-msg" id="mc-msg" role="status" aria-live="polite"></p>`;
  },
  bind(root, card, item, rerender) {
    if (!item) return;
    const msg = $('#mc-msg', root);
    const say = (t, bad = false) => { msg.textContent = t; msg.classList.toggle('bad', bad); };
    const refresh = () => {
      const it = app.findItem(card);
      if (!it) return;
      $('[data-mc-summary]', root).innerHTML = summaryHtml(it);
      const sum = root.closest('details')?.querySelector('.dsec__val'); // résumé de la ligne repliée
      if (sum) sum.textContent = copySection.summary(card, it);
    };
    const save = (el) => {
      const it = app.findItem(card);
      if (!it) return;
      const f = el.dataset.field;
      let changed = false;
      if (f === 'condition') {
        if (!CONDITIONS.some((c) => c.id === el.value)) return;
        changed = it.condition !== el.value; it.condition = el.value;
      } else if (f === 'lang') {
        if (el.value && !LANGS.some(([k]) => k === el.value)) return;
        changed = (it.lang || '') !== el.value;
        if (el.value) it.lang = el.value; else delete it.lang; // « Non précisée » : rien d'enregistré (export : vide)
      } else if (f === 'buyPrice') {
        const v = parseAmount(el.value);
        if (Number.isNaN(v)) { el.setAttribute('aria-invalid', 'true'); say('Prix d\'achat invalide : un montant en euros, par ex. 12,50.', true); return; }
        el.removeAttribute('aria-invalid');
        changed = it.buyPrice !== v; it.buyPrice = v;
        if (v === undefined) delete it.buyPrice;
        el.value = fmtInput(v);
      } else if (f === 'notes') {
        const v = el.value.slice(0, NOTES_MAX).trim();
        changed = (it.notes || '') !== v;
        if (v) it.notes = v; else delete it.notes;
      }
      if (!changed) return;
      app.saveCollection();
      refresh();
      const coef = $('[data-mc-coef]', root);
      if (coef) coef.textContent = coefHint(conditionOf(it.condition));
      say(app.demo ? 'Modifié (mode démo : rien n\'est enregistré).' : 'Enregistré.');
    };
    root.addEventListener('change', (e) => { if (e.target.dataset.field) save(e.target); });
    root.addEventListener('focusout', (e) => { if (e.target.matches('input[data-field], textarea[data-field]')) save(e.target); });
    root.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input[data-field]')) { e.preventDefault(); save(e.target); } });
    const notes = $('#mc-notes', root), count = $('#mc-count', root);
    notes.addEventListener('input', () => { count.textContent = `${notes.value.length}/${NOTES_MAX}`; });
    bindGrade(root, card, { say, refresh });
  },
};

/* ---------- Carte gradée (dans « Mon exemplaire ») ---------- */

const CERT_MAX = 30;
const gradeOptions = (co, selected) => `<option value=""${Number.isFinite(selected) ? '' : ' selected'}>Choisir</option>`
  + gradeSteps(co).map((v) => `<option value="${v}"${v === selected ? ' selected' : ''}>${fmtGrade(v)}</option>`).join('');

function certLinkHtml(g) {
  const url = g && certUrl(g);
  return url ? `<a class="mc-cert" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Vérifier le certificat ${esc(g.co)} n° ${esc(g.cert)}<span class="visually-hidden"> (nouvel onglet)</span></a>` : '';
}

function gradeHtml(item) {
  const g = cleanGraded(item.graded);
  const co = g?.co || 'PSA';
  return `<div class="mc-grade">
      <label class="mc-check"><input type="checkbox" id="mc-graded" data-grade="on"${g ? ' checked' : ''} aria-controls="mc-grade-form"> Carte gradée</label>
      <div class="mc-form mc-grade-form" id="mc-grade-form"${g ? '' : ' hidden'}>
        <div class="mc-field">
          <label for="mc-gco">Société</label>
          <select id="mc-gco" data-grade="co">${GRADERS.map((x) => `<option value="${x.id}"${x.id === co ? ' selected' : ''}>${esc(x.label)}</option>`).join('')}</select>
        </div>
        <div class="mc-field">
          <label for="mc-gnote">Note</label>
          <select id="mc-gnote" data-grade="grade">${gradeOptions(co, g?.grade)}</select>
        </div>
        <div class="mc-field">
          <label for="mc-gcert">N° de certificat <small>(facultatif)</small></label>
          <input id="mc-gcert" data-grade="cert" type="text" inputmode="text" autocomplete="off" spellcheck="false" maxlength="${CERT_MAX}" placeholder="ex. 12345678" value="${esc(g?.cert || '')}" aria-describedby="mc-msg">
        </div>
        <div class="mc-field">
          <label for="mc-gval">Valeur estimée (€)</label>
          <input id="mc-gval" data-grade="value" type="text" inputmode="decimal" autocomplete="off" placeholder="ex. 350" value="${esc(fmtInput(g?.value))}" aria-describedby="mc-gnocote mc-msg">
        </div>
        <p class="mc-hint mc-wide" id="mc-gnocote">Pas de cote automatique pour les cartes gradées (aucune source gratuite) : la valeur saisie remplace la cote de cet exemplaire.</p>
        <p class="mc-wide mc-cert-line" data-mc-cert>${certLinkHtml(g)}</p>
      </div>
    </div>`;
}

function bindGrade(root, card, { say, refresh }) {
  const box = $('.mc-grade', root);
  if (!box) return;
  const on = $('#mc-graded', box), form = $('#mc-grade-form', box);
  const co = $('#mc-gco', box), note = $('#mc-gnote', box), cert = $('#mc-gcert', box), val = $('#mc-gval', box);
  const commit = (src) => {
    const it = app.findItem(card);
    if (!it) return;
    const before = JSON.stringify(it.graded ?? null);
    if (!on.checked) {
      delete it.graded;
    } else {
      for (const el of [cert, val]) el.removeAttribute('aria-invalid');
      const v = parseAmount(val.value);
      if (Number.isNaN(v)) { val.setAttribute('aria-invalid', 'true'); say('Valeur invalide : un montant en euros, par ex. 350.', true); return; }
      const c = cert.value.trim();
      if (c && !/^[A-Za-z0-9-]{1,30}$/.test(c)) { cert.setAttribute('aria-invalid', 'true'); say('N° de certificat invalide : lettres, chiffres et tirets seulement.', true); return; }
      const grade = Number(note.value);
      if (!note.value) { if (src !== on) say('Choisissez la note pour enregistrer la carte gradée.', true); else say(''); return; }
      const g = cleanGraded({ co: co.value, grade, cert: c || undefined, value: v });
      if (!g) { say('Note impossible pour cette société.', true); return; }
      it.graded = g;
      val.value = fmtInput(g.value);
    }
    if (JSON.stringify(it.graded ?? null) === before) return;
    app.saveCollection();
    refresh();
    $('[data-mc-cert]', box).innerHTML = certLinkHtml(it.graded);
    say(app.demo ? 'Modifié (mode démo : rien n\'est enregistré).' : (it.graded ? `Enregistré : ${gradeLabel(it.graded)}.` : 'Carte gradée retirée.'));
  };
  on.addEventListener('change', () => { form.hidden = !on.checked; commit(on); if (on.checked) co.focus(); });
  co.addEventListener('change', () => {
    // une société sans demi-points : la note est ramenée à l'entier inférieur
    const cur = Number(note.value);
    const keep = note.value && gradeSteps(co.value).includes(cur) ? cur : note.value ? Math.floor(cur) : NaN;
    note.innerHTML = gradeOptions(co.value, keep);
    commit(co);
  });
  note.addEventListener('change', () => commit(note));
  for (const el of [cert, val]) {
    el.addEventListener('change', () => commit(el));
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); commit(el); } });
  }
}

/* ---------- Section « Alerte de prix » ---------- */

const alertSection = {
  id: 'my-copy-alert',
  order: 20,
  title: 'Alerte de prix',
  summary(card) {
    const a = alertOf(card);
    if (!a) return 'Aucune';
    if (a.triggeredAt && !a.seen) return `Seuil franchi : ${eur(a.triggeredPrice)}`;
    return [a.above !== undefined ? `▲ ${eur(a.above)}` : '', a.below !== undefined ? `▼ ${eur(a.below)}` : ''].filter(Boolean).join(' · ');
  },
  render(card, item) {
    const a = alertOf(card);
    const finish = a?.finish ?? item?.finish;
    const price = card.light ? null : trackedPrice(card, finish);
    const fired = a?.triggeredAt && !a.seen
      ? `<div class="mc-fired"><p>${a.triggeredDir === 'below' ? 'Seuil bas' : 'Seuil haut'} franchi le ${esc(dateFr(a.triggeredAt))} : ${eur(a.triggeredPrice)}.</p><button type="button" class="btn ghost" data-mc-seen>Vu</button></div>` : '';
    return `<h3 class="mc-h">Alerte de prix ${a ? '<span class="mc-tag on">active</span>' : ''}</h3>
      <p class="mc-hint">${price === null ? 'Prix du jour pas encore chargé.' : `Prix suivi : ${esc(trackedLabel(card, finish))}, ${eur(price)} aujourd'hui.`} Me prévenir si le prix passe :</p>
      ${fired}
      <form class="mc-alert-form" novalidate>
        <div class="mc-field">
          <label for="mc-above">Au-dessus de (€)</label>
          <input id="mc-above" name="above" type="text" inputmode="decimal" autocomplete="off" placeholder="ex. ${price !== null ? esc(fmtInput(Math.ceil(price * 1.2 * 100) / 100)) : '20'}" value="${esc(fmtInput(a?.above))}" aria-describedby="mc-alert-msg">
        </div>
        <div class="mc-field">
          <label for="mc-below">En dessous de (€)</label>
          <input id="mc-below" name="below" type="text" inputmode="decimal" autocomplete="off" placeholder="ex. ${price !== null ? esc(fmtInput(Math.floor(price * 0.8 * 100) / 100)) : '5'}" value="${esc(fmtInput(a?.below))}" aria-describedby="mc-alert-msg">
        </div>
        <div class="mc-actions">
          <button type="submit" class="btn">${a ? 'Mettre à jour' : 'Créer l\'alerte'}</button>
          ${a ? '<button type="button" class="btn danger" data-mc-del>Supprimer</button>' : ''}
        </div>
      </form>
      <p class="mc-msg" id="mc-alert-msg" role="status" aria-live="polite"></p>
      <p class="mc-hint">Vérifiée à chaque actualisation des cotes, et toutes les 12 h au plus à l'ouverture de l'appli.</p>`;
  },
  bind(root, card, item, rerender) {
    const form = $('form', root);
    const msg = $('#mc-alert-msg', root);
    const say = (t, bad = false) => { msg.textContent = t; msg.classList.toggle('bad', bad); };
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const above = parseAmount(form.above.value), below = parseAmount(form.below.value);
      form.above.removeAttribute('aria-invalid'); form.below.removeAttribute('aria-invalid');
      const bad = (el, t) => { el.setAttribute('aria-invalid', 'true'); el.focus(); say(t, true); };
      if (Number.isNaN(above) || above === 0) return bad(form.above, 'Seuil haut invalide : un montant en euros supérieur à 0.');
      if (Number.isNaN(below) || below === 0) return bad(form.below, 'Seuil bas invalide : un montant en euros supérieur à 0.');
      if (above === undefined && below === undefined) return bad(form.above, 'Indiquez au moins un seuil.');
      if (above !== undefined && below !== undefined && below >= above) return bad(form.below, 'Le seuil bas doit être inférieur au seuil haut.');
      const existing = alertOf(card);
      const finish = existing?.finish ?? app.findItem(card)?.finish;
      const price = card.light ? null : trackedPrice(card, finish);
      if (price !== null && above !== undefined && above <= price) return bad(form.above, `Le prix est déjà de ${eur(price)} : choisissez un seuil haut supérieur.`);
      if (price !== null && below !== undefined && below >= price) return bad(form.below, `Le prix est déjà de ${eur(price)} : choisissez un seuil bas inférieur.`);
      const first = alerts.length === 0;
      const a = existing || { key: keyOf(card), card: snapshot(card), createdAt: Date.now() };
      Object.assign(a, { card: snapshot(card), above, below, firedAbove: false, firedBelow: false });
      if (finish) a.finish = finish;
      if (price !== null) { a.lastPrice = price; a.checkedAt = Date.now(); }
      delete a.triggeredAt; delete a.triggeredPrice; delete a.triggeredDir; delete a.seen;
      if (!existing) { alerts.unshift(a); if (alerts.length > MAX_ALERTS) alerts.length = MAX_ALERTS; }
      saveAlerts();
      // permission de notifier : demandée uniquement à la création de la toute première alerte
      if (first && typeof Notification !== 'undefined' && Notification.permission === 'default') {
        try { const p = Notification.requestPermission(); p?.catch?.(() => {}); } catch { /* API absente ou refusée */ }
      }
      app.saveCollection();
      rerenderKeep(rerender, '#mc-above');
      const m = $('#detail-body #mc-alert-msg');
      if (m) m.textContent = existing ? 'Alerte mise à jour.' : (typeof Notification === 'undefined'
        ? 'Alerte créée. Ce navigateur ne gère pas les notifications : l\'alerte s\'affichera dans votre collection.'
        : 'Alerte créée. Elle s\'affichera aussi dans votre collection.');
    });
    root.addEventListener('click', (e) => {
      if (e.target.closest('[data-mc-del]')) {
        alerts = alerts.filter((x) => x.key !== keyOf(card));
        saveAlerts(); app.saveCollection();
        rerenderKeep(rerender, '#mc-above');
        const m = $('#detail-body #mc-alert-msg'); if (m) m.textContent = 'Alerte supprimée.';
      } else if (e.target.closest('[data-mc-seen]')) {
        const a = alertOf(card); if (a) a.seen = true;
        saveAlerts(); app.saveCollection();
        rerenderKeep(rerender, '#mc-above');
      }
    });
  },
};

/* ---------- Panneau « Alertes » de la collection ---------- */

function openAlertCard(a) {
  const item = app.state.collection.find((it) => it.key === a.key);
  const card = item?.card || freshCards.get(a.key) || { ...a.card, imageLarge: a.card.image, prices: [], trend: [], mainPrice: null, light: true };
  app.openDetail(card);
}

function alertRow(a, { fired }) {
  const img = safeImage(a.card.image);
  const what = fired
    ? `<span class="${a.triggeredDir === 'below' ? 'down' : 'up'}">${a.triggeredDir === 'below' ? '▼ sous' : '▲ au-dessus de'} ${eur(a.triggeredDir === 'below' ? a.below : a.above)}</span> · ${eur(a.triggeredPrice)} le ${esc(dateFr(a.triggeredAt))}`
    : [a.above !== undefined ? `▲ ${eur(a.above)}` : '', a.below !== undefined ? `▼ ${eur(a.below)}` : ''].filter(Boolean).join(' · ')
      + (a.lastPrice !== undefined ? ` · actuel ${eur(a.lastPrice)}` : '');
  return `<li class="mc-arow">
      <button type="button" class="mc-aopen" data-mc-open="${esc(a.key)}">
        ${img ? `<img src="${esc(img)}" alt="" loading="lazy">` : '<span class="mc-noimg"></span>'}
        <span class="mc-ameta"><span class="mc-aname">${esc(a.card.name)}</span><span class="mc-awhat">${what}</span></span>
      </button>
      ${fired ? `<button type="button" class="btn ghost mc-abtn" data-mc-ack="${esc(a.key)}" aria-label="Marquer comme vue : ${esc(a.card.name)}">Vu</button>`
        : `<button type="button" class="btn ghost mc-abtn" data-mc-rm="${esc(a.key)}" aria-label="Supprimer l'alerte : ${esc(a.card.name)}">Suppr.</button>`}
    </li>`;
}

function panelHtml() {
  if (!alerts.length) return '';
  const news = unread();
  const head = `<div class="mc-phead"><h2 class="mc-ptitle">${BELL}Alertes de prix</h2>
    <button type="button" class="mc-link" data-mc-manage aria-expanded="${manageOpen}">${alerts.length} active${alerts.length > 1 ? 's' : ''} · ${manageOpen ? 'masquer' : 'voir'}</button></div>`;
  const firedList = news.length ? `<ul class="mc-alist">${news.map((a) => alertRow(a, { fired: true })).join('')}</ul>` : '<p class="mc-hint">Aucune alerte déclenchée.</p>';
  const manage = manageOpen ? `<ul class="mc-alist mc-all">${alerts.map((a) => alertRow(a, { fired: false })).join('')}</ul>
      <div class="mc-pfoot"><button type="button" class="btn" data-mc-check${checking || app.demo ? ' disabled' : ''}>Vérifier maintenant</button>
      <span class="mc-hint" id="mc-check-msg" role="status" aria-live="polite">${app.demo ? 'Indisponible en mode démo.' : ''}</span></div>` : '';
  return head + firedList + manage;
}

const alertsPanel = {
  id: 'my-copy-alerts',
  order: 5,
  render() { return panelHtml(); },
  bind(root) {
    const redraw = (focusSel) => { root.innerHTML = panelHtml(); if (focusSel) $(focusSel, root)?.focus(); };
    root.addEventListener('click', async (e) => {
      const t = e.target.closest('button');
      if (!t) return;
      if (t.dataset.mcOpen) { const a = alerts.find((x) => x.key === t.dataset.mcOpen); if (a) openAlertCard(a); return; }
      if (t.dataset.mcAck) {
        const a = alerts.find((x) => x.key === t.dataset.mcAck);
        if (a) { a.seen = true; saveAlerts(); }
        app.renderCollectionList(); // la cloche de la ligne n'est plus « déclenchée »
        redraw('[data-mc-manage]');
        return;
      }
      if (t.dataset.mcRm) {
        alerts = alerts.filter((x) => x.key !== t.dataset.mcRm);
        saveAlerts();
        app.saveCollection(); // retire la cloche de la ligne ; le panneau est re-dessiné
        ($('#collection-panels [data-mc-rm], #collection-panels [data-mc-manage]') || $('#btn-refresh')).focus();
        return;
      }
      if (t.hasAttribute('data-mc-manage')) { manageOpen = !manageOpen; redraw('[data-mc-manage]'); return; }
      if (t.hasAttribute('data-mc-check')) {
        t.disabled = true;
        const m = $('#mc-check-msg', root);
        const fired = await checkAll({ force: true, onProgress: (i, n) => { if (m) m.textContent = `Vérification ${i}/${n}…`; } }) || [];
        afterCheck(fired);
        const m2 = $('#collection-panels #mc-check-msg');
        if (m2) m2.textContent = fired.length ? `${fired.length} alerte${fired.length > 1 ? 's' : ''} déclenchée${fired.length > 1 ? 's' : ''}.` : 'Vérifié : aucun seuil franchi.';
      }
    });
  },
};

/* ---------- Badges des lignes de collection ---------- */

function rowBadge(item) {
  const out = [];
  const g = !isSealed(item.card) && cleanGraded(item.graded);
  if (g) {
    out.push(`<span class="mc-b mc-bg"><span class="visually-hidden">Carte gradée </span>${esc(gradeLabel(g))}</span>`);
  } else if (!isSealed(item.card) && item.condition && item.condition !== 'NM' && CONDITIONS.some((c) => c.id === item.condition)) {
    const c = conditionOf(item.condition);
    out.push(`<span class="mc-b"><span aria-hidden="true">${c.short}</span><span class="visually-hidden">état ${esc(c.name)}</span></span>`);
  }
  if (item.lang && LANGS.some(([k]) => k === item.lang)) {
    out.push(`<span class="mc-b"><span aria-hidden="true">${esc(item.lang.toUpperCase())}</span><span class="visually-hidden">${esc(langLabel(item.lang))}</span></span>`);
  }
  if (alerts.some((a) => a.key === item.key)) {
    const a = alerts.find((x) => x.key === item.key);
    out.push(`<span class="mc-b mc-bb${a.triggeredAt && !a.seen ? ' hot' : ''}">${BELL}<span class="visually-hidden">alerte de prix${a.triggeredAt && !a.seen ? ' déclenchée' : ' active'}</span></span>`);
  }
  return out.length ? `<small class="mc-badges">${out.join('')}</small>` : '';
}

/* ---------- Initialisation ---------- */

export function init(a) {
  app = a;
  alerts = loadAlerts();
  hooks.detailSections.push(copySection, alertSection);
  hooks.collectionPanels.push(alertsPanel);
  hooks.rowBadges.push(rowBadge);

  on('prices:refreshed', () => { if (alerts.length) afterCheck(checkCollection()); });
  // au démarrage : vérification complète si la dernière date de plus de 12 h (jamais en mode démo)
  setTimeout(() => {
    if (app.demo || !alerts.length || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    checkAll().then(afterCheck).catch(() => {});
  }, 4000);
}
