// Module « market » : le marché vu par CardScan.
//  1. Tendances (volet Explorer > Tendances) : plus fortes hausses et baisses de cote sur 7 et 30 jours,
//     calculées chaque nuit par tools/build-movers.mjs (data/movers-<jeu>.json, format décrit dans ce fichier).
//  2. Prix TCGplayer (marché américain, en dollars), en option dans la fiche : réglage « Afficher aussi le prix
//     TCGplayer ($) » dans la section « Prix américain » de la fiche (désactivé par défaut, mémorisé).
//     Champs de carte : usd, usdFoil, usdDate (js/api.js). Conversion en euros seulement avec le taux de
//     référence de la BCE (data/fx.json, relevé chaque nuit par tools/build-movers.mjs) de moins de 10 jours.
//     La ligne s'affiche sous le prix vedette grâce au point d'accroche hooks.priceLines (lu par app.js).
import { $, $$, esc, eur, load, store, hooks, on, isGame, GAME_LABEL, CM_GAME, keyOf } from '../core.js';
import { safeImage, largeImage } from '../api.js';

let app = null;

/* ======================= Prix TCGplayer ($) ======================= */

const USD_KEY = 'cardscan.usd.v1';
let usdOn = load(USD_KEY, false, (v) => typeof v === 'boolean');
let fx = null;      // { date, usdPerEur } | null
let fxP = null;
const FX_MAX_AGE = 10 * 864e5;

function loadFx() {
  if (!fxP) {
    fxP = fetch('data/fx.json').then((r) => (r.ok ? r.json() : null)).catch(() => null).then((x) => {
      const ok = x && /^\d{4}-\d{2}-\d{2}$/.test(x.date) && x.usdPerEur > 0.5 && x.usdPerEur < 3
        && Date.now() - Date.parse(`${x.date}T12:00:00Z`) < FX_MAX_AGE;
      fx = ok ? { date: x.date, usdPerEur: x.usdPerEur } : null;
      return fx;
    });
  }
  return fxP;
}

const usdFmt = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dollars = (v) => `${usdFmt.format(v)}\u00a0$`;
const frDay = (d) => (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d.split('-').reverse().join('/') : '');
const ALT_FINISH = new Set(['foil', 'reverse', 'holo']);
const pos = (v) => (Number.isFinite(v) && v > 0 ? v : null);
const hasUsd = (card) => !!card && card.kind !== 'sealed' && (pos(card.usd) !== null || pos(card.usdFoil) !== null);

/** Prix TCGplayer pour la version affichée : { v, label } (label : version, si elle diffère de celle demandée). */
function usdFor(card, finish) {
  const base = pos(card.usd), alt = pos(card.usdFoil);
  const altName = card.game === 'pokemon' ? 'reverse holo' : 'foil';
  if (ALT_FINISH.has(finish)) return alt !== null ? { v: alt, label: altName } : null;
  if (base !== null) return { v: base, label: '' };
  return alt !== null ? { v: alt, label: altName } : null;
}
const isOld = (d) => !!d && Date.now() - Date.parse(`${d}T12:00:00Z`) > 7 * 864e5;

/** Ligne sous le prix vedette de la fiche (hooks.priceLines). */
function usdLine(card, finish) {
  if (!usdOn || card.light || !hasUsd(card)) return '';
  const u = usdFor(card, finish);
  if (!u) return '';
  const old = isOld(card.usdDate);
  const when = card.usdDate ? `${old ? 'ancienne cote du' : 'du'} ${frDay(card.usdDate)}` : '';
  const conv = fx && !old ? `≈ ${eur(u.v / fx.usdPerEur)}` : '';
  if (!fx) loadFx().then((f) => { // taux pas encore lu : complété dès qu'il arrive
    if (!f) return;
    $$('[data-usd-eur]').forEach((el) => { const v = Number(el.dataset.usdEur); if (v > 0 && !el.dataset.old) el.textContent = `≈ ${eur(v / f.usdPerEur)}`; });
  });
  return `<p class="dt-usd${old ? ' dt-usd--old' : ''}"><span class="dt-usd__src">TCGplayer (US)${u.label ? ` · ${esc(u.label)}` : ''}</span>
    <span class="dt-usd__val">${dollars(u.v)}</span><span class="dt-usd__eur" data-usd-eur="${u.v}"${old ? ' data-old="1"' : ''}>${conv}</span>
    <span class="dt-usd__note">${fx && !old ? '' : 'marché américain'}${when ? `${fx && !old ? '' : ', '}${esc(when)}` : ''}</span></p>`;
}

function usdSection() {
  return {
    id: 'usd', order: 60,
    title: 'Prix américain (TCGplayer)',
    summary: (card) => {
      if (!usdOn) return 'Masqué';
      const u = usdFor(card, null);
      return u ? dollars(u.v) : '';
    },
    render(card) {
      if (!hasUsd(card)) return '';
      const src = card.game === 'magic' ? 'Scryfall' : card.game === 'yugioh' ? 'YGOPRODeck' : card.game === 'onepiece' ? 'OPTCG API' : 'pokemontcg.io';
      const rate = fx ? `Conversion en euros au taux de référence de la BCE du ${esc(frDay(fx.date))} (1 € = ${String(fx.usdPerEur).replace('.', ',')} $), indicative.`
        : 'Sans taux de change récent, le prix reste en dollars.';
      return `<label class="mk-switch">
          <input type="checkbox" role="switch" data-usd-toggle${usdOn ? ' checked' : ''}>
          <span class="mk-switch__track" aria-hidden="true"></span>
          <span class="mk-switch__label">Afficher aussi le prix TCGplayer ($)</span>
        </label>
        <p class="note mk-usd-note">Prix du marché américain (TCGplayer, « market price »${card.game === 'yugioh' ? ', le moins cher toutes éditions' : ''}), relayé par ${esc(src)}${card.usdDate ? ` le ${esc(frDay(card.usdDate))}` : ''}.
          Il s'affiche sous le prix Cardmarket, qui reste la référence de l'appli (valeur de la collection, alertes). ${rate}
          Réglage valable pour toutes les fiches.</p>`;
    },
    bind(root, card, item, rerender) {
      const box = $('[data-usd-toggle]', root);
      box?.addEventListener('change', () => {
        usdOn = box.checked;
        store(USD_KEY, usdOn);
        if (usdOn) loadFx().then(() => rerender()); else rerender();
      });
    },
  };
}

/* ======================= Tendances (Explorer > Tendances) ======================= */

const UI_KEY = 'cardscan.market.v1';
const saved = load(UI_KEY, {}, (v) => v && typeof v === 'object' && !Array.isArray(v));
const S = {
  game: null, data: null, seq: 0, busy: false,
  dir: saved.dir === 'down' ? 'down' : 'up',
  period: saved.period === '30' ? '30' : '7',
  kind: saved.kind === 'sealed' ? 'sealed' : 'cards',
};
const cache = new Map(); // jeu -> Promise<données>
let root = null;

function loadMovers(game) {
  if (!cache.has(game)) {
    const p = fetch(`data/movers-${game}.json`).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then((x) => { if (x?.v !== 1 || !x.sealed) throw new Error('format'); return x; });
    p.catch(() => cache.delete(game));
    cache.set(game, p);
  }
  return cache.get(game);
}

const ARROW = {
  up: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5"/></svg>',
  down: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 5v14M5.5 12.5 12 19l6.5-6.5"/></svg>',
};
const SEALED_ICON = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 9.5h16V20H4z"/><path d="M2.5 5.5h19v4h-19zM10 13.5h4"/></svg>';
const pctTxt = (v) => `${v > 0 ? '+' : '−'}${Math.abs(v).toFixed(1).replace('.', ',')}\u00a0%`;
const FINISH_LABEL = { reverse: 'Reverse holo', foil: 'Foil' };

function imageOf(game, e) {
  // même liste d'hôtes que le reste de l'appli (api.js : Pokémon, Scryfall, TCGdex, Lorcast, OPTCG…)
  if (e.im) return safeImage(e.im) || '';
  if (game === 'onepiece' || game === 'lorcana' || game === 'riftbound') return safeImage(`data/${game}/${e.id}.webp`) || '';
  return '';
}

function entries() {
  const d = S.data;
  if (!d) return [];
  const block = S.kind === 'sealed' ? d.sealed : d.cards;
  const list = block?.[S.period]?.[S.dir];
  return Array.isArray(list) ? list.filter((e) => e && (typeof e.id === 'string' || Number.isInteger(e.id)) && Number.isFinite(e.p) && Number.isFinite(e.v)) : [];
}

function rowHtml(e, i) {
  const game = S.data.game;
  const sealed = S.kind === 'sealed';
  const img = sealed ? '' : imageOf(game, e);
  const thumb = sealed ? `<span class="mk-tile">${SEALED_ICON}</span>`
    : img ? `<img src="${esc(img)}" alt="" loading="lazy" decoding="async">` : '<span class="noimg"></span>';
  const up = e.v > 0;
  const sub = [e.s, e.no && !sealed ? `n° ${e.no}` : ''].filter(Boolean).map(esc).join(' · ');
  const since = e.from ? `depuis le ${esc(frDay(e.from).slice(0, 5))}` : `avant ${eur(e.r)}`;
  return `<li><button type="button" class="mk-row" data-i="${i}">
    <span class="mk-rank" aria-hidden="true">${i + 1}</span>
    <span class="mk-thumb">${thumb}</span>
    <span class="mk-meta">
      <span class="mk-name">${esc(e.n)}</span>
      <span class="mk-sub">${sub}</span>
      ${e.f && FINISH_LABEL[e.f] ? `<span class="tag mk-fin">${FINISH_LABEL[e.f]}</span>` : ''}
    </span>
    <span class="mk-price">
      <span class="price price--sm">${eur(e.p)}</span>
      <span class="mk-var mk-var--${up ? 'up' : 'down'}">${ARROW[up ? 'up' : 'down']}<span>${pctTxt(e.v)}</span></span>
      <small>${since}</small>
    </span>
    <span class="visually-hidden">, ${up ? 'hausse' : 'baisse'} de ${Math.abs(e.v).toFixed(1).replace('.', ',')} %</span>
  </button></li>`;
}

function noteHtml() {
  const d = S.data;
  if (!d) return '';
  const date = frDay(d.date);
  const since = frDay(d.since);
  if (S.kind === 'sealed') {
    return `Calculé à partir du relevé quotidien Cardmarket du ${esc(date)}. Cardmarket ne publie pas de moyennes de ventes pour les produits scellés :
      la variation compare la cote du jour à l'historique que CardScan relève chaque nuit${since ? `, commencé le ${esc(since)}` : ''}.
      Tant qu'il est plus court que la période choisie, la variation part du premier relevé (« depuis le … »). Produits à 2 € ou plus.`;
  }
  return `Calculé à partir du relevé quotidien Cardmarket du ${esc(date)} : la cote du jour comparée à la moyenne des ventes sur ${S.period} jours publiée par Cardmarket.
    L'historique CardScan est encore jeune${since ? ` (relevés depuis le ${esc(since)})` : ''} : il prendra le relais au fil des jours.
    Seules figurent les cartes à 2 € ou plus dont la variation se retrouve dans les ventes récentes. Les cotes peu échangées bougent vite : vérifiez sur Cardmarket avant d'acheter ou de vendre.`;
}

function render() {
  if (!root) return;
  const list = $('.mk-list', root);
  const status = $('.mk-status', root);
  const note = $('.mk-note', root);
  const d = S.data;
  const noCards = d && !d.cards;
  $('.mk-kind', root).hidden = !!noCards;
  $('.mk-ygo', root).hidden = !noCards;
  if (noCards) S.kind = 'sealed';
  for (const b of $$('[data-opt]', root)) {
    const on_ = S[b.dataset.opt] === b.dataset.val;
    b.setAttribute('aria-checked', String(on_));
    b.tabIndex = on_ ? 0 : -1;
  }
  if (!d) return;
  const items = entries();
  const what = S.kind === 'sealed' ? 'produits scellés' : 'cartes';
  status.textContent = `${S.dir === 'up' ? 'Plus fortes hausses' : 'Plus fortes baisses'} · ${what} ${GAME_LABEL[d.game] || ''} · ${S.period} jours`;
  list.innerHTML = items.length ? items.map(rowHtml).join('')
    : `<li class="empty"><p class="empty__title">Rien de marquant</p><p class="empty__text">Aucune ${S.dir === 'up' ? 'hausse' : 'baisse'} assez nette ni assez confirmée sur ${S.period} jours pour les ${what} de ce jeu.</p></li>`;
  note.innerHTML = noteHtml();
}

async function selectGame(game) {
  if (!isGame(game) || !root) return;
  S.game = game;
  S.data = null;
  const seq = ++S.seq;
  $('.mk-list', root).innerHTML = '<li class="mk-loading" role="status">Chargement des tendances…</li>';
  $('.mk-status', root).textContent = '';
  $('.mk-note', root).textContent = '';
  try {
    const data = await loadMovers(game);
    if (seq !== S.seq) return;
    S.data = data;
    render();
  } catch {
    if (seq !== S.seq) return;
    $('.mk-list', root).innerHTML = `<li class="empty"><p class="empty__title">Tendances indisponibles</p>
      <p class="empty__text">Impossible de charger les tendances ${esc(GAME_LABEL[game])} (hors ligne ?).</p><button type="button" class="btn" data-retry>Réessayer</button></li>`;
  }
}

function lightCard(e) {
  const game = S.data.game;
  if (S.kind === 'sealed') {
    return { kind: 'sealed', game, id: `sealed-${e.id}`, idProduct: e.id, name: e.n, set: e.s || '', number: '', rarity: '',
      image: null, imageLarge: null, editions: [], prices: [{ label: 'Prix tendance', value: e.p, main: true }], mainPrice: e.p, trend: [],
      cardmarketUrl: `https://www.cardmarket.com/fr/${CM_GAME[game]}/Products/Search?searchString=${encodeURIComponent(e.n)}`, light: true };
  }
  const img = imageOf(game, e) || null;
  const big = img && img.includes('images.pokemontcg.io') ? img.replace(/\.png$/, '_hires.png') : img && img.includes('cards.scryfall.io/small/') ? img.replace('/small/', '/normal/') : img;
  const large = img ? largeImage({ image: img, imageLarge: big }) || img : null; // One Piece / Lorcana : grande image distante
  const q = game === 'onepiece' ? String(e.no || '').split(' ')[0] || e.n : e.n;
  return { id: String(e.id), game, name: e.n, set: e.s || '', setCode: '', number: e.no || '', rarity: '', image: img, imageLarge: large,
    prices: [{ label: 'Prix tendance', value: e.p, main: true }], mainPrice: e.p, trend: [],
    cardmarketUrl: `https://www.cardmarket.com/fr/${CM_GAME[game]}/Products/Search?searchString=${encodeURIComponent(q)}`, light: true };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function openEntry(e, btn) {
  if (S.busy) return;
  const card = lightCard(e);
  const item = app.findItem(card);
  if (item && !item.card.light) { app.openDetail(item.card); return; }
  S.busy = true;
  btn.setAttribute('aria-busy', 'true'); btn.classList.add('is-busy');
  let full = null;
  try { full = await Promise.race([app.refreshCard(card), sleep(8000).then(() => null)]); } catch (err) { console.warn(err); }
  S.busy = false;
  btn.removeAttribute('aria-busy'); btn.classList.remove('is-busy');
  app.openDetail(full && keyOf(full) === keyOf(card) ? full : card);
}

function setOpt(opt, val, focus) {
  if (S[opt] === val) return;
  S[opt] = val;
  store(UI_KEY, { dir: S.dir, period: S.period, kind: S.kind });
  render();
  if (focus) $(`[data-opt="${opt}"][data-val="${val}"]`, root)?.focus();
}

const radios = (opt, label, opts, cls) => `<div class="seg ${cls}" role="radiogroup" aria-label="${label}">
  ${opts.map(([val, text]) => `<button type="button" role="radio" data-opt="${opt}" data-val="${val}" aria-checked="${S[opt] === val}" tabindex="${S[opt] === val ? 0 : -1}">${text}</button>`).join('')}</div>`;

function mount(el) {
  root = el;
  el.innerHTML = `<div class="mk">
    <p class="screen-sub mk-intro">Les cotes Cardmarket qui ont le plus bougé, du jeu choisi en haut.</p>
    ${radios('dir', 'Sens de la variation', [['up', `${ARROW.up}Hausses`], ['down', `${ARROW.down}Baisses`]], 'seg--block mk-dir')}
    <div class="mk-bar">
      ${radios('period', 'Période', [['7', '7 j'], ['30', '30 j']], 'mk-period')}
      ${radios('kind', 'Type de produit', [['cards', 'Cartes'], ['sealed', 'Scellés']], 'mk-kind')}
      <p class="mk-ygo" hidden>Yu-Gi-Oh! : produits scellés seulement</p>
    </div>
    <p class="mk-status" aria-live="polite"></p>
    <ol class="mk-list"></ol>
    <p class="note mk-note"></p>
  </div>`;
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-opt]');
    if (b) { setOpt(b.dataset.opt, b.dataset.val); return; }
    if (e.target.closest('[data-retry]')) { selectGame(S.game); return; }
    const row = e.target.closest('.mk-row');
    if (row) { const it = entries()[Number(row.dataset.i)]; if (it) openEntry(it, row); }
  });
  el.addEventListener('keydown', (e) => {
    const b = e.target.closest('[data-opt]');
    if (!b || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
    const group = $$(`[data-opt="${b.dataset.opt}"]`, root);
    const i = group.indexOf(b);
    const j = e.key === 'Home' ? 0 : e.key === 'End' ? group.length - 1
      : (i + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1) + group.length) % group.length;
    e.preventDefault();
    setOpt(b.dataset.opt, group[j].dataset.val, true);
  });
}

/** Volet affiché par l'onglet Explorer > Tendances (js/features/explore.js). */
export const pane = {
  mount,
  show() {
    const g = isGame(app?.state?.game) ? app.state.game : 'pokemon';
    if (S.game !== g || !S.data) selectGame(g);
  },
  isVisible: () => false,
};

export function init(a) {
  app = a;
  on('game:change', ({ game }) => {
    if (!root || game === S.game) return;
    if (pane.isVisible()) selectGame(game); else S.game = null;
  });
  // prix TCGplayer : ligne sous le prix vedette (lue par app.js) et réglage dans la fiche
  (hooks.priceLines ||= []).push(usdLine);
  hooks.detailSections.push(usdSection());
  if (usdOn) loadFx();
}
