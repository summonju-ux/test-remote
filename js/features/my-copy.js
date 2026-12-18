// Module « my-copy » : mon exemplaire (version, état, langue, prix d'achat, notes), prix par version et alertes de prix.
import { $, esc, eur, pct, isGame, keyOf, load, store, CONDITIONS, conditionOf, LANGS, unitValue, hooks, on } from '../core.js';
import { safeImage } from '../api.js';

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
const pendingFinish = new Map(); // version choisie avant l'ajout à la collection (par carte)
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
const hasFinishes = (card) => Array.isArray(card?.finishes) && card.finishes.filter((f) => f && Number.isFinite(f.price)).length >= 2;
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
  if (!a || typeof a !== 'object' || !a.card || !isGame(a.card.game) || typeof a.card.id !== 'string' || !a.card.id) return null;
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

function loadAlerts() {
  const raw = load(ALERTS_KEY, [], Array.isArray);
  const seen = new Set();
  return raw.map(cleanAlert).filter((a) => a && !seen.has(a.key) && seen.add(a.key)).slice(0, MAX_ALERTS);
}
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
  return f ? `version ${f.label}` : 'prix tendance';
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

/* ---------- Section « Versions » ---------- */

const versionsSection = {
  id: 'my-copy-versions',
  order: 5,
  render(card, item) {
    if (!hasFinishes(card)) return '';
    const list = finishesOf(card);
    const key = keyOf(card);
    const chosen = item ? item.finish : pendingFinish.get(key);
    const rows = list.map((f) => `<button type="button" class="mc-version" data-finish="${esc(f.id)}" aria-pressed="${chosen === f.id}">
        <span class="mc-version-name">${esc(f.label)}${item && chosen === f.id ? '<span class="mc-tag">Mon exemplaire</span>' : ''}</span>
        <span class="mc-version-price">${eur(f.price)}</span>
      </button>`).join('');
    const hint = item
      ? (chosen ? 'Touchez une autre version pour changer celle de votre exemplaire.' : 'Version de votre exemplaire non précisée : la valeur est calculée sur le prix tendance. Touchez votre version.')
      : 'Chaque version a son prix. Choisissez la vôtre avant de l\'ajouter.';
    const pending = !item && chosen && list.find((f) => f.id === chosen);
    return `<h3 class="mc-h">Versions</h3>
      <div class="mc-versions" role="group" aria-label="Versions et prix">${rows}</div>
      <p class="mc-hint">${hint}</p>
      ${pending ? `<button type="button" class="btn primary mc-add" data-mc-add>Ajouter en version ${esc(pending.label)}</button>` : ''}`;
  },
  bind(root, card, item, rerender) {
    root.addEventListener('click', (e) => {
      const b = e.target.closest('[data-finish]');
      if (b) {
        const id = b.dataset.finish;
        if (!finishesOf(card).some((f) => f.id === id)) return;
        const it = app.findItem(card);
        if (it) {
          if (it.finish === id) return;
          it.finish = id;
          app.saveCollection();
        } else pendingFinish.set(keyOf(card), pendingFinish.get(keyOf(card)) === id ? undefined : id);
        rerenderKeep(rerender, `.mc-version[data-finish="${CSS.escape(id)}"]`);
        return;
      }
      if (e.target.closest('[data-mc-add]')) {
        const finish = pendingFinish.get(keyOf(card));
        if (!finish || app.findItem(card)) return;
        app.addToCollection(card, { finish });
        pendingFinish.delete(keyOf(card));
        rerenderKeep(rerender, '#mc-condition');
      }
    });
  },
};

/* ---------- Section « Mon exemplaire » ---------- */

function summaryHtml(item) {
  const unit = unitValue(item);
  const value = unit === null ? null : unit * item.qty;
  const rows = [`<div><dt>Valeur estimée${item.qty > 1 ? ` (×${item.qty})` : ''}</dt><dd>${eur(value)}</dd></div>`];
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
  return `<dl class="mc-summary">${rows.join('')}</dl>${unit === null ? '<p class="mc-hint">Prix pas encore connu : la valeur s\'affichera après actualisation des cotes.</p>' : ''}`;
}

const coefHint = (c) => `Estimation : prix tendance × coefficient selon l'état (${c.short} : ×${String(c.factor).replace('.', ',')}), barème indicatif.`;

const copySection = {
  id: 'my-copy',
  order: 10,
  render(card, item) {
    if (!item) return '';
    const sealed = isSealed(item.card);
    const cond = conditionOf(item.condition);
    const fins = finishesOf(card);
    const lang = item.lang || 'fr';
    const condSel = sealed ? '' : `<div class="mc-field">
        <label for="mc-condition">État</label>
        <select id="mc-condition" data-field="condition">${CONDITIONS.map((c) => `<option value="${c.id}"${c.id === cond.id ? ' selected' : ''}>${c.short} · ${esc(c.label)}</option>`).join('')}</select>
      </div>`;
    const finSel = sealed || fins.length < 2 ? '' : `<div class="mc-field">
        <label for="mc-finish">Version</label>
        <select id="mc-finish" data-field="finish"><option value=""${item.finish ? '' : ' selected'}>Non précisée</option>${fins.map((f) => `<option value="${esc(f.id)}"${f.id === item.finish ? ' selected' : ''}>${esc(f.label)} · ${eur(f.price)}</option>`).join('')}</select>
      </div>`;
    return `<h3 class="mc-h">Mon exemplaire</h3>
      <div class="mc-form">
        ${condSel}
        <div class="mc-field">
          <label for="mc-lang">Langue</label>
          <select id="mc-lang" data-field="lang">${LANGS.map(([id, label]) => `<option value="${id}"${id === lang ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select>
        </div>
        ${finSel}
        <div class="mc-field">
          <label for="mc-buy">Prix d'achat unitaire (€)</label>
          <input id="mc-buy" data-field="buyPrice" type="text" inputmode="decimal" autocomplete="off" placeholder="ex. 12,50" value="${esc(fmtInput(item.buyPrice))}" aria-describedby="mc-msg">
        </div>
        <div class="mc-field mc-wide">
          <label for="mc-notes">Notes <span class="mc-count" id="mc-count">${(item.notes || '').length}/${NOTES_MAX}</span></label>
          <textarea id="mc-notes" data-field="notes" rows="2" maxlength="${NOTES_MAX}" placeholder="Achat, provenance, défaut…">${esc(item.notes || '')}</textarea>
        </div>
      </div>
      ${sealed ? '' : `<p class="mc-hint" data-mc-coef>${coefHint(cond)}</p>`}
      <div class="mc-result" data-mc-summary>${summaryHtml(item)}</div>
      <p class="mc-msg" id="mc-msg" role="status" aria-live="polite"></p>`;
  },
  bind(root, card, item, rerender) {
    if (!item) return;
    const msg = $('#mc-msg', root);
    const say = (t, bad = false) => { msg.textContent = t; msg.classList.toggle('bad', bad); };
    const refresh = () => { const it = app.findItem(card); if (it) $('[data-mc-summary]', root).innerHTML = summaryHtml(it); };
    const save = (el) => {
      const it = app.findItem(card);
      if (!it) return;
      const f = el.dataset.field;
      let changed = false;
      if (f === 'condition') {
        if (!CONDITIONS.some((c) => c.id === el.value)) return;
        changed = it.condition !== el.value; it.condition = el.value;
      } else if (f === 'lang') {
        if (!LANGS.some(([k]) => k === el.value)) return;
        changed = it.lang !== el.value; it.lang = el.value;
      } else if (f === 'finish') {
        const v = el.value || undefined;
        if (v && !finishesOf(it.card).some((x) => x.id === v) && !finishesOf(card).some((x) => x.id === v)) return;
        if (it.finish === v) return;
        it.finish = v;
        app.saveCollection();
        rerenderKeep(rerender, '#mc-finish');
        return;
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
  },
};

/* ---------- Section « Alerte de prix » ---------- */

const alertSection = {
  id: 'my-copy-alert',
  order: 20,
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
          <input id="mc-above" name="above" type="text" inputmode="decimal" autocomplete="off" placeholder="ex. ${price !== null ? esc(fmtInput(Math.ceil(price * 1.2 * 100) / 100)) : '20'}" value="${esc(fmtInput(a?.above))}">
        </div>
        <div class="mc-field">
          <label for="mc-below">En dessous de (€)</label>
          <input id="mc-below" name="below" type="text" inputmode="decimal" autocomplete="off" placeholder="ex. ${price !== null ? esc(fmtInput(Math.floor(price * 0.8 * 100) / 100)) : '5'}" value="${esc(fmtInput(a?.below))}">
        </div>
        <div class="mc-actions">
          <button type="submit" class="btn primary">${a ? 'Mettre à jour' : 'Créer l\'alerte'}</button>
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
  if (!isSealed(item.card) && item.condition && item.condition !== 'NM' && CONDITIONS.some((c) => c.id === item.condition)) {
    const c = conditionOf(item.condition);
    out.push(`<span class="mc-b"><span aria-hidden="true">${c.short}</span><span class="visually-hidden">état ${esc(c.label)}</span></span>`);
  }
  if (item.lang && item.lang !== 'fr' && LANGS.some(([k]) => k === item.lang)) {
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
  hooks.detailSections.push(versionsSection, copySection, alertSection);
  hooks.collectionPanels.push(alertsPanel);
  hooks.rowBadges.push(rowBadge);

  on('prices:refreshed', () => { if (alerts.length) afterCheck(checkCollection()); });
  // au démarrage : vérification complète si la dernière date de plus de 12 h (jamais en mode démo)
  setTimeout(() => {
    if (app.demo || !alerts.length || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    checkAll().then(afterCheck).catch(() => {});
  }, 4000);
}
