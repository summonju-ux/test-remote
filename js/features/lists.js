// Module « lists » : liste de souhaits (« Je cherche ») et liste d'échange (« J'échange »),
// partage sans serveur (lien #liste=… compressé + QR code) et comparateur d'échange avec les listes reçues.
//  - Fiche d'une carte : section repliable « Listes d'échange » (hooks.detailSections).
//  - Collection, menu « ⋯ » : panneau « Mes listes » (hooks.collectionPanels) ; `pane` est aussi exporté
//    au format des volets d'Explorer ({ mount, show }) pour un éventuel segment « Listes ».
//  - Lien reçu : détecté au chargement et sur hashchange, affiché en lecture seule (validation stricte).
import { $, esc, eur, GAME_LABEL, isGame, keyOf, load, store, CONDITIONS, conditionOf, unitValue, hooks, on, toast } from '../core.js';
import { safeImage } from '../api.js';
import { qrEncode, qrSvg } from '../qr.js';

const KEY = 'cardscan.lists.v1';
const SHARE_BASE = 'https://summonju-ux.github.io/test-remote/';
const HASH = '#liste=';
const MAX_ENTRIES = 500;      // par liste (locale ou reçue)
const MAX_QTY = 99;
const MAX_FRIENDS = 20;
const MAX_LINK = 16000;       // caractères après #liste=
const MAX_JSON = 64 * 1024;   // octets une fois décompressé (protection contre les « bombes » de compression)
const QR_MAX_VERSION = 27;    // au-delà, le QR devient trop dense pour être lu sur un écran de téléphone
const NICK_MAX = 30;
const REFRESH_GAP = 250;
const RESOLVE_MAX = 200;      // fiches demandées aux services pour nommer les cartes d'une liste reçue
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._!?-]{0,63}$/; // pas de « . » en tête ni de « .. » (chemin d'API détourné)
const FINISH_RE = /^[A-Za-z0-9_-]{1,24}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const GCODE = { pokemon: 'p', magic: 'm', yugioh: 'y', onepiece: 'o', lorcana: 'l', riftbound: 'r' };
const GAME_OF = Object.fromEntries(Object.entries(GCODE).map(([g, c]) => [c, g]));
const COND_IDS = new Set(CONDITIONS.map((c) => c.id));

const ICO = {
  share: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="12" r="2.5"/><circle cx="17.5" cy="6" r="2.5"/><circle cx="17.5" cy="18" r="2.5"/><path d="m8.2 10.8 7.1-3.6M8.2 13.2l7.1 3.6"/></svg>',
  close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  minus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12h12"/></svg>',
  plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12h12M12 6v12"/></svg>',
  swap: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h14M14.5 4.5 18 8l-3.5 3.5M20 16H6M9.5 12.5 6 16l3.5 3.5"/></svg>',
};

let app;
let data = { want: [], trade: [], nick: '', friends: [] };
const ui = { tab: 'want', dialog: null, received: null, resolveSeq: 0, refreshing: false };
const resolved = new Map(); // clé -> { name, set, number, image, price, card } (cartes des listes reçues)

/* ---------- Outils ---------- */

const str = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, max) : '');
const num = (v) => (Number.isFinite(v) && v >= 0 && v <= 1e7 ? v : undefined);
const qtyOk = (q) => Number.isInteger(q) && q >= 1 && q <= MAX_QTY;
const validId = (game, id) => isGame(game) && typeof id === 'string' && ID_RE.test(id) && !id.includes('..');
const plural = (n, one, many = `${one}s`) => `${n} ${n > 1 ? many : one}`;
const cards = (n) => plural(n, 'carte');
const sumQty = (list) => list.reduce((s, e) => s + e.qty, 0);
const isSealedId = (id) => /^sealed-\d+$/.test(id);
const say = (el, text, bad = false) => { if (!el) return; el.textContent = text; el.classList.toggle('bad', bad); };
const savedMsg = (t) => (app.demo ? `${t} (mode démo : rien n'est enregistré).` : `${t}.`);

/** Fiche minimale gardée avec une entrée de liste (nom, image et dernier prix connus). */
function snapshot(card) {
  const s = { id: str(card.id, 64), game: card.game, name: str(card.name, 200), set: str(card.set, 200), number: str(card.number, 40),
    image: str(card.image, 500) };
  if (card.imageId) s.imageId = str(String(card.imageId), 40);
  if (card.kind === 'sealed') { s.kind = 'sealed'; if (Number.isInteger(card.idProduct)) s.idProduct = card.idProduct; }
  if (!card.light && num(card.mainPrice) !== undefined) s.mainPrice = card.mainPrice;
  if (!card.light && Array.isArray(card.finishes)) {
    const f = card.finishes.filter((x) => x && typeof x.id === 'string' && FINISH_RE.test(x.id) && num(x.price) !== undefined)
      .slice(0, 8).map((x) => ({ id: x.id, label: str(x.label, 40), price: x.price }));
    if (f.length) s.finishes = f;
  }
  if (typeof card.cardmarketUrl === 'string') s.cardmarketUrl = str(card.cardmarketUrl, 500);
  return s;
}
/** Carte « légère » ouvrable dans la fiche (les prix sont rechargés par l'appli). */
function cardOf(e) {
  const item = app.state.collection.find((it) => it.key === e.key);
  if (item) return item.card;
  const s = e.card || {};
  return { ...s, id: e.id, game: e.game, name: s.name || `Carte ${e.id}`, set: s.set || '', number: s.number || '',
    imageLarge: s.image, prices: [], trend: [], mainPrice: s.mainPrice ?? null, light: true,
    ...(isSealedId(e.id) ? { kind: 'sealed', idProduct: Number(e.id.slice(7)) } : {}) };
}

/* ---------- Stockage ---------- */

function cleanEntry(e) {
  if (!e || typeof e !== 'object' || !validId(e.game, e.id) || !qtyOk(e.qty)) return null;
  const out = { key: `${e.game}:${e.id}`, game: e.game, id: e.id, qty: e.qty, addedAt: Number.isFinite(e.addedAt) ? e.addedAt : Date.now() };
  if (typeof e.finish === 'string' && FINISH_RE.test(e.finish)) out.finish = e.finish;
  if (COND_IDS.has(e.cond)) out.cond = e.cond;
  if (e.card && typeof e.card === 'object') out.card = snapshot({ ...e.card, id: e.id, game: e.game });
  return out;
}
const cleanList = (list) => {
  const seen = new Set();
  return (Array.isArray(list) ? list : []).map(cleanEntry).filter((e) => e && !seen.has(e.key) && seen.add(e.key)).slice(0, MAX_ENTRIES);
};
function cleanFriend(f) {
  if (!f || typeof f !== 'object') return null;
  const name = str(f.name, NICK_MAX).trim();
  if (!name) return null;
  const list = (l) => cleanList(l).map((e) => {
    const s = (Array.isArray(l) ? l : []).find((x) => x && x.game === e.game && x.id === e.id) || {};
    return { ...e, name: str(s.name, 200), set: str(s.set, 200), number: str(s.number, 40), image: str(s.image, 500) };
  });
  return { name, savedAt: Number.isFinite(f.savedAt) ? f.savedAt : Date.now(), want: list(f.want), trade: list(f.trade) };
}
function loadData() {
  const raw = load(KEY, {}, (v) => v && typeof v === 'object' && !Array.isArray(v));
  const seen = new Set();
  return { want: cleanList(raw.want), trade: cleanList(raw.trade), nick: str(raw.nick, NICK_MAX).trim(),
    friends: (Array.isArray(raw.friends) ? raw.friends : []).map(cleanFriend)
      .filter((f) => f && !seen.has(f.name.toLowerCase()) && seen.add(f.name.toLowerCase())).slice(0, MAX_FRIENDS) };
}
const save = () => store(KEY, data);

const wantOf = (card) => data.want.find((e) => e.key === keyOf(card));
const tradeOf = (card) => data.trade.find((e) => e.key === keyOf(card));
const itemOf = (key) => app.state.collection.find((it) => it.key === key);

/** Prix unitaire d'une entrée « Je cherche » : version demandée si connue, sinon prix tendance. */
function wantUnit(e) {
  const item = itemOf(e.key);
  const c = item?.card && !item.card.light ? item.card : e.card;
  if (!c) return resolved.get(e.key)?.price ?? null;
  if (e.finish && Array.isArray(c.finishes)) {
    const f = c.finishes.find((x) => x.id === e.finish);
    if (f && Number.isFinite(f.price)) return f.price;
  }
  return Number.isFinite(c.mainPrice) ? c.mainPrice : (resolved.get(e.key)?.price ?? null);
}
/** Prix unitaire d'une entrée « J'échange » : celui de mon exemplaire (version et état compris). */
function tradeUnit(e) {
  const item = itemOf(e.key);
  return item ? unitValue(item) : null;
}
const listValue = (list, unit) => list.reduce((s, e) => s + (unit(e) ?? 0) * e.qty, 0);
const unknownCount = (list, unit) => list.filter((e) => unit(e) === null).length;

/** La liste d'échange suit la collection : quantité jamais supérieure à celle possédée. */
function syncTrade() {
  let changed = false;
  data.trade = data.trade.filter((e) => {
    const item = itemOf(e.key);
    if (!item) { changed = true; return false; }
    if (e.qty > item.qty) { e.qty = item.qty; changed = true; }
    const finish = typeof item.finish === 'string' && FINISH_RE.test(item.finish) ? item.finish : undefined;
    const cond = COND_IDS.has(item.condition) && item.card.kind !== 'sealed' ? item.condition : undefined;
    if (e.finish !== finish || e.cond !== cond) {
      changed = true;
      if (finish) e.finish = finish; else delete e.finish;
      if (cond) e.cond = cond; else delete e.cond;
    }
    return true;
  });
  if (changed) save();
  return changed;
}

/* ---------- Encodage du lien ---------- */

const b64url = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
function unb64url(s) {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
async function pipe(bytes, stream, cap = Infinity) {
  const w = stream.writable.getWriter();
  w.write(bytes).catch(() => {});
  w.close().catch(() => {});
  const r = stream.readable.getReader();
  const chunks = [];
  let n = 0;
  for (;;) {
    const { done, value } = await r.read();
    if (done) break;
    n += value.length;
    if (n > cap) { r.cancel().catch(() => {}); throw new LinkError('too-big'); }
    chunks.push(value);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}
class LinkError extends Error { constructor(code) { super(code); this.code = code; } }

function packList(list, withExtra) {
  const groups = {};
  for (const e of [...list].sort((a, b) => (a.key < b.key ? -1 : 1))) {
    const id = e.game === 'magic' && UUID_RE.test(e.id) ? e.id.replace(/-/g, '') : e.id;
    const x = [id, e.qty, (withExtra && e.finish) || 0, (withExtra && e.cond) || 0];
    while (x.length > 1 && (x[x.length - 1] === 0 || (x.length === 2 && x[1] === 1))) x.pop();
    (groups[GCODE[e.game]] ||= []).push(x.length === 1 ? x[0] : x);
  }
  return groups;
}
function payloadOf() {
  const p = { v: 1 };
  if (data.nick) p.n = data.nick;
  p.w = packList(data.want, true);
  p.t = packList(data.trade, true);
  return p;
}
async function encode(payload) {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  if (typeof CompressionStream === 'function') {
    try { return `z${b64url(await pipe(bytes, new CompressionStream('deflate-raw')))}`; } catch { /* repli sans compression */ }
  }
  return `j${b64url(bytes)}`;
}
function shareBase() {
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  return local ? `${location.origin}${location.pathname}` : SHARE_BASE;
}

function unpackList(groups) {
  if (groups === undefined) return [];
  if (!groups || typeof groups !== 'object' || Array.isArray(groups)) throw new LinkError('format');
  const out = [];
  const seen = new Set();
  for (const [code, list] of Object.entries(groups)) {
    const game = Object.hasOwn(GAME_OF, code) ? GAME_OF[code] : null;
    if (!game || !Array.isArray(list)) throw new LinkError('format');
    for (const x of list) {
      const a = typeof x === 'string' ? [x] : x;
      if (!Array.isArray(a) || a.length < 1 || a.length > 4) throw new LinkError('format');
      let [id, qty = 1, finish = 0, cond = 0] = a;
      if (typeof id !== 'string') throw new LinkError('format');
      if (game === 'magic' && /^[0-9a-f]{32}$/.test(id)) id = id.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
      if (!validId(game, id) || !qtyOk(qty)) throw new LinkError('format');
      if (finish !== 0 && !(typeof finish === 'string' && FINISH_RE.test(finish))) throw new LinkError('format');
      if (cond !== 0 && !COND_IDS.has(cond)) throw new LinkError('format');
      const key = `${game}:${id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const e = { key, game, id, qty };
      if (finish) e.finish = finish;
      if (cond) e.cond = cond;
      out.push(e);
      if (out.length > MAX_ENTRIES) throw new LinkError('too-many');
    }
  }
  return out;
}
/** Lit le contenu d'un lien #liste=… ; lève LinkError (code : format, too-big, unsupported) sinon. */
async function decode(raw) {
  if (typeof raw !== 'string' || raw.length < 2) throw new LinkError('format');
  if (raw.length > MAX_LINK) throw new LinkError('too-big');
  if (!/^[zj][A-Za-z0-9_-]+$/.test(raw)) throw new LinkError('format');
  let bytes;
  try { bytes = unb64url(raw.slice(1)); } catch { throw new LinkError('format'); }
  if (raw[0] === 'z') {
    if (typeof DecompressionStream !== 'function') throw new LinkError('unsupported');
    try { bytes = await pipe(bytes, new DecompressionStream('deflate-raw'), MAX_JSON); } catch (e) { throw e instanceof LinkError ? e : new LinkError('format'); }
  }
  if (bytes.length > MAX_JSON) throw new LinkError('too-big');
  let p;
  try { p = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw new LinkError('format'); }
  if (!p || typeof p !== 'object' || Array.isArray(p) || p.v !== 1) throw new LinkError(p && Number.isInteger(p.v) && p.v > 1 ? 'newer' : 'format');
  if (p.n !== undefined && typeof p.n !== 'string') throw new LinkError('format');
  const nick = str(p.n || '', NICK_MAX).trim();
  const want = unpackList(p.w), trade = unpackList(p.t);
  if (!want.length && !trade.length) throw new LinkError('empty');
  return { nick, want, trade };
}
const LINK_ERR = {
  format: 'Ce lien de liste est incomplet ou abîmé. Demandez à la personne qui l\'a envoyé de le partager à nouveau.',
  'too-big': 'Ce lien de liste est abîmé ou trop volumineux pour être ouvert. Demandez à la personne qui l\'a envoyé de le partager à nouveau.',
  'too-many': `Cette liste partagée contient trop de cartes pour être ouverte (${MAX_ENTRIES} cartes au plus par liste).`,
  newer: 'Ce lien vient d\'une version plus récente de CardScan : rechargez l\'appli pour la mettre à jour, puis rouvrez le lien.',
  unsupported: 'Ce navigateur ne sait pas ouvrir ce lien de liste. Essayez avec une version récente de Chrome, Safari ou Firefox.',
  empty: 'Cette liste partagée est vide.',
};

/* ---------- Comparateur ---------- */

/** Quantité que je peux proposer : liste d'échange d'abord, sinon ma collection. */
function mine(key) {
  const t = data.trade.find((e) => e.key === key);
  if (t) return { qty: t.qty, where: 'trade', unit: tradeUnit(t) };
  const item = itemOf(key);
  if (item) return { qty: item.qty, where: 'collection', unit: unitValue(item) };
  return null;
}
function compare(friend) {
  let giveN = 0, giveV = 0, getN = 0, getV = 0, giveUnknown = 0, getUnknown = 0;
  for (const e of friend.want) {
    const m = mine(e.key);
    if (!m) continue;
    const n = Math.min(e.qty, m.qty);
    giveN += n;
    if (m.unit === null) giveUnknown++; else giveV += n * m.unit;
  }
  for (const e of friend.trade) {
    const w = data.want.find((x) => x.key === e.key);
    if (!w) continue;
    const n = Math.min(e.qty, w.qty);
    getN += n;
    const u = wantUnit(w);
    if (u === null) getUnknown++; else getV += n * u;
  }
  return { giveN, giveV, getN, getV, unknown: giveUnknown + getUnknown };
}
function compareHtml(friend) {
  const c = compare(friend);
  const who = friend.name || friend.nick || '';
  const giveLine = c.giveN
    ? `${who ? esc(who) : 'Cette liste'} cherche <b>${cards(c.giveN)}</b> que vous avez <span class="ls-num">(${eur(c.giveV)})</span>`
    : `${who ? esc(who) : 'Cette liste'} ne cherche aucune carte que vous avez`;
  const getLine = c.getN
    ? `Vous cherchez <b>${cards(c.getN)}</b> ${who ? `que ${esc(who)} échange` : 'proposées à l\'échange'} <span class="ls-num">(${eur(c.getV)})</span>`
    : `Aucune carte proposée ne figure dans votre liste « Je cherche »`;
  let balance = '';
  if (c.giveN && c.getN) {
    const d = c.getV - c.giveV;
    balance = Math.abs(d) < 0.5 ? '<p class="ls-balance">Échange équilibré.</p>'
      : d > 0 ? `<p class="ls-balance">Écart : <b>+${eur(d)}</b> en votre faveur.</p>`
        : `<p class="ls-balance">Écart : vous donneriez <b>${eur(-d)}</b> de plus.</p>`;
  } else if (c.giveN || c.getN) balance = '<p class="ls-balance">Échange à sens unique pour l\'instant.</p>';
  return `<div class="ls-compare"><p>${giveLine}</p><p>${getLine}</p>${balance}
    ${c.unknown ? `<p class="ls-hint">${plural(c.unknown, 'carte')} sans prix connu, hors du calcul.</p>` : ''}</div>`;
}

/* ---------- Lignes ---------- */

function thumb(src) {
  const s = safeImage(src);
  return s ? `<img src="${esc(s)}" alt="" loading="lazy">` : '<span class="ls-noimg"></span>';
}
function finishLabel(e, card) {
  const f = e.finish && (card?.finishes || []).find((x) => x.id === e.finish);
  return f ? f.label : e.finish || '';
}
function myRow(e, kind) {
  const card = cardOf(e);
  const unit = kind === 'want' ? wantUnit(e) : tradeUnit(e);
  const bits = [card.set, card.number, finishLabel(e, card), e.cond ? conditionOf(e.cond).short : ''].filter(Boolean);
  const label = kind === 'want' ? 'de ma liste « Je cherche »' : 'de ma liste « J\'échange »';
  return `<li class="ls-row" data-game="${esc(e.game)}">
      <button type="button" class="ls-open" data-ls-open="${esc(e.key)}">
        ${thumb(card.image)}
        <span class="ls-meta"><span class="ls-name">${esc(card.name)}</span><span class="ls-sub">${esc(GAME_LABEL[e.game])}${bits.length ? ` · ${esc(bits.join(' · '))}` : ''}</span></span>
        <span class="ls-price"><b>${eur(unit === null ? null : unit * e.qty)}</b>${e.qty > 1 ? `<small>${e.qty} × ${eur(unit)}</small>` : ''}</span>
      </button>
      <button type="button" class="icon-btn ls-rm" data-ls-rm="${esc(e.key)}" data-ls-kind="${kind}" aria-label="Retirer ${esc(card.name)} ${label}">${ICO.close}</button>
    </li>`;
}

/* ---------- Panneau « Mes listes » (collection, menu ⋯) ---------- */

function listBlock(kind) {
  const list = data[kind];
  const unit = kind === 'want' ? wantUnit : tradeUnit;
  if (!list.length) {
    return kind === 'want'
      ? '<p class="ls-empty">Aucune carte cherchée. Ouvrez la fiche d\'une carte, puis « Listes d\'échange » pour l\'ajouter.</p>'
      : '<p class="ls-empty">Aucune carte à l\'échange. Ouvrez une carte de votre collection, puis « Listes d\'échange » pour la proposer.</p>';
  }
  const unknown = unknownCount(list, unit);
  return `<p class="ls-total"><span>${cards(sumQty(list))}</span><b class="ls-num">${eur(listValue(list, unit))}</b></p>
    ${unknown ? `<p class="ls-hint">${plural(unknown, 'carte')} sans prix connu${kind === 'want' ? ' : « Actualiser les prix » les complète.' : '.'}</p>` : ''}
    <ul class="ls-list">${list.map((e) => myRow(e, kind)).join('')}</ul>
    ${kind === 'want' ? `<div class="ls-foot"><button type="button" class="btn btn--sm" data-ls-refresh${ui.refreshing ? ' disabled' : ''}>Actualiser les prix</button><span class="ls-hint" data-ls-refresh-msg role="status" aria-live="polite"></span></div>` : ''}`;
}
function friendsBlock() {
  if (!data.friends.length) return '<p class="ls-empty">Aucune liste enregistrée. Quand quelqu\'un vous envoie un lien de liste, ouvrez-le puis touchez « Enregistrer cette liste ».</p>';
  return `<ul class="ls-list">${data.friends.map((f, i) => {
    const c = compare(f);
    return `<li class="ls-row">
      <button type="button" class="ls-open ls-friend" data-ls-friend="${i}">
        <span class="ls-meta"><span class="ls-name">${esc(f.name)}</span>
          <span class="ls-sub">cherche ${sumQty(f.want)} · échange ${sumQty(f.trade)} · ${esc(new Date(f.savedAt).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }))}</span>
          <span class="ls-sub ls-match">${c.giveN || c.getN ? `vous avez ${c.giveN} de ses cartes cherchées · ${c.getN} pour vous` : 'aucune correspondance'}</span></span>
      </button>
      <button type="button" class="icon-btn ls-rm" data-ls-rmfriend="${i}" aria-label="Supprimer la liste de ${esc(f.name)}">${ICO.close}</button>
    </li>`;
  }).join('')}</ul>`;
}
function panelHtml() {
  const tabs = [['want', 'Je cherche', sumQty(data.want)], ['trade', 'J\'échange', sumQty(data.trade)], ['friends', 'Reçues', data.friends.length]];
  const body = ui.tab === 'friends' ? friendsBlock() : listBlock(ui.tab);
  const canShare = data.want.length || data.trade.length;
  return `<div class="ls-phead"><h3 class="ls-ptitle">${ICO.swap}Mes listes d'échange</h3></div>
    <div class="seg seg--block ls-seg" role="group" aria-label="Liste affichée">
      ${tabs.map(([id, label, n]) => `<button type="button" data-ls-tab="${id}" aria-pressed="${ui.tab === id}">${label} <span class="count">${n}</span></button>`).join('')}
    </div>
    <div class="ls-pbody">${body}</div>
    <div class="ls-share">
      <div class="ls-field"><label for="ls-nick">Votre pseudo (facultatif, visible dans le lien)</label>
        <input id="ls-nick" type="text" maxlength="${NICK_MAX}" autocomplete="nickname" placeholder="ex. Sacha" value="${esc(data.nick)}"></div>
      <button type="button" class="btn primary btn--block" data-ls-share${canShare ? '' : ' disabled'}>${ICO.share}Partager mes listes</button>
      ${canShare ? '' : '<p class="ls-hint">Ajoutez au moins une carte à une liste pour la partager.</p>'}
    </div>`;
}

const roots = new Set(); // panneaux affichés (collection et, si branché, Explorer)
function redrawPanels(focusSel) {
  for (const r of [...roots]) {
    if (!r.isConnected) { roots.delete(r); continue; }
    const had = r.contains(document.activeElement);
    r.innerHTML = panelHtml();
    if (focusSel && had) $(focusSel, r)?.focus();
  }
}
function bindPanel(root) {
  roots.add(root);
  if (root.dataset.lsBound) return;
  root.dataset.lsBound = '1';
  root.addEventListener('click', async (ev) => {
    const t = ev.target.closest('button');
    if (!t || !root.contains(t)) return;
    if (t.dataset.lsTab) { ui.tab = t.dataset.lsTab; redrawPanels(`[data-ls-tab="${ui.tab}"]`); return; }
    if (t.dataset.lsOpen) {
      const e = [...data.want, ...data.trade].find((x) => x.key === t.dataset.lsOpen);
      if (e) app.openDetail(cardOf(e));
      return;
    }
    if (t.dataset.lsRm) {
      const kind = t.dataset.lsKind === 'trade' ? 'trade' : 'want';
      const e = data[kind].find((x) => x.key === t.dataset.lsRm);
      if (!e) return;
      const name = cardOf(e).name;
      data[kind] = data[kind].filter((x) => x !== e);
      save();
      redrawPanels(`[data-ls-tab="${kind}"]`);
      toast(`${name} retirée de la liste.`, { action: 'Annuler', onAction: () => { data[kind].unshift(e); save(); redrawPanels(); } });
      return;
    }
    if (t.dataset.lsFriend) { const f = data.friends[+t.dataset.lsFriend]; if (f) openFriend(f, { saved: true }); return; }
    if (t.dataset.lsRmfriend) {
      const i = +t.dataset.lsRmfriend, f = data.friends[i];
      if (!f) return;
      data.friends.splice(i, 1);
      save();
      redrawPanels('[data-ls-tab="friends"]');
      toast(`Liste de ${f.name} supprimée.`, { action: 'Annuler', onAction: () => { data.friends.splice(i, 0, f); save(); redrawPanels(); } });
      return;
    }
    if (t.hasAttribute('data-ls-refresh')) { refreshWant(root); return; }
    if (t.hasAttribute('data-ls-share')) { saveNick(root); openShare(); }
  });
  root.addEventListener('change', (ev) => { if (ev.target.id === 'ls-nick') saveNick(root); });
}
function saveNick(root) {
  const input = $('#ls-nick', root);
  if (!input) return;
  const v = str(input.value, NICK_MAX).trim();
  input.value = v;
  if (v !== data.nick) { data.nick = v; save(); }
}

async function refreshWant(root) {
  if (ui.refreshing) return;
  ui.refreshing = true;
  const todo = data.want.filter((e) => !itemOf(e.key) || itemOf(e.key).card.light).slice(0, 100);
  const msg = () => [...roots].map((r) => $('[data-ls-refresh-msg]', r)).find(Boolean);
  $('[data-ls-refresh]', root)?.setAttribute('disabled', '');
  let ok = 0, i = 0;
  for (const e of todo) {
    say(msg(), `Prix ${++i}/${todo.length}…`);
    try {
      const full = await app.refreshCard(cardOf(e));
      if (full && data.want.includes(e)) { e.card = snapshot(full); ok++; }
    } catch { /* service indisponible : on garde l'ancien prix */ }
    await new Promise((r) => setTimeout(r, REFRESH_GAP));
  }
  ui.refreshing = false;
  save();
  redrawPanels();
  say(msg(), todo.length ? `${ok} prix sur ${todo.length} actualisé${ok > 1 ? 's' : ''}.` : 'Prix déjà à jour.', ok < todo.length);
}

const collectionPanel = {
  id: 'lists',
  order: 8,
  render() { return panelHtml(); },
  bind(root) { bindPanel(root); },
};

/** Volet au format d'Explorer (js/features/explore.js) : { mount(el), show() }. */
export const pane = {
  el: null,
  mount(el) { this.el = el; el.classList.add('ls-pane'); el.innerHTML = panelHtml(); bindPanel(el); },
  show() { if (this.el) { syncTrade(); this.el.innerHTML = panelHtml(); roots.add(this.el); } },
};

/* ---------- Boîte de dialogue (partage, liste reçue) ---------- */

function dialog() {
  if (ui.dialog) return ui.dialog;
  const d = document.createElement('dialog');
  d.className = 'ls-sheet';
  d.setAttribute('aria-labelledby', 'ls-dlg-title');
  d.innerHTML = `<div class="ls-sheet__head"><h2 class="ls-sheet__title" id="ls-dlg-title"></h2>
      <button type="button" class="icon-btn icon-btn--round" data-ls-close aria-label="Fermer">${ICO.close}</button></div>
    <div class="ls-sheet__body"></div>`;
  d.addEventListener('click', (e) => { if (e.target === d || e.target.closest('[data-ls-close]')) d.close(); });
  d.addEventListener('close', () => {
    if (d.open) return; // déjà rouverte (nouveau lien reçu entre-temps)
    ui.resolveSeq++; // arrête la recherche des noms en cours
    // l'adresse #liste=… est retirée à la fermeture (un rechargement ne rouvre pas la liste)
    if (ui.hash && location.hash === ui.hash) history.replaceState(null, '', location.pathname + location.search);
    ui.hash = null;
    ui.received = null;
    const back = ui.returnFocus;
    ui.returnFocus = null;
    if (back?.isConnected) back.focus({ preventScroll: true });
  });
  document.body.appendChild(d);
  ui.dialog = d;
  return d;
}
function showDialog(title, html, game) {
  const d = dialog();
  if (!d.open) ui.returnFocus = document.activeElement;
  $('#ls-dlg-title', d).textContent = title;
  $('.ls-sheet__body', d).innerHTML = html;
  if (game) d.dataset.game = game; else delete d.dataset.game;
  if (!d.open) d.showModal();
  $('.ls-sheet__body', d).scrollTop = 0;
  return d;
}

/* ----- Partager ----- */

async function openShare() {
  const nW = sumQty(data.want), nT = sumQty(data.trade);
  if (!data.want.length && !data.trade.length) return;
  const d = showDialog('Partager mes listes', '<p class="ls-hint" role="status">Préparation du lien…</p>');
  const body = $('.ls-sheet__body', d);
  let url;
  try { url = `${shareBase()}${HASH}${await encode(payloadOf())}`; } catch {
    body.innerHTML = '<p class="ls-error" role="alert">Le lien n\'a pas pu être préparé.</p>';
    return;
  }
  const qr = qrEncode(url, { maxVersion: QR_MAX_VERSION });
  const canShare = typeof navigator.share === 'function';
  body.innerHTML = `<p class="ls-lead">${nW ? `Je cherche : ${cards(nW)}` : 'Aucune carte cherchée'} · ${nT ? `J'échange : ${cards(nT)}` : 'aucune carte à l\'échange'}${data.nick ? ` · signé ${esc(data.nick)}` : ''}</p>
    ${qr ? `<figure class="ls-qr">${qrSvg(qr, { label: 'QR code du lien de mes listes' })}<figcaption class="ls-hint">À scanner avec l'appareil photo d'un autre téléphone.</figcaption></figure>`
      : `<p class="ls-note">Vos listes sont trop longues pour un QR code lisible : partagez plutôt le lien.</p>`}
    <div class="ls-field"><label for="ls-link">Lien de partage</label>
      <input id="ls-link" type="text" readonly value="${esc(url)}" spellcheck="false"></div>
    <div class="ls-actions">
      <button type="button" class="btn primary" data-ls-copy>Copier le lien</button>
      ${canShare ? `<button type="button" class="btn" data-ls-native>${ICO.share}Partager…</button>` : ''}
    </div>
    <p class="ls-msg" data-ls-share-msg role="status" aria-live="polite"></p>
    <p class="ls-hint">Le lien contient seulement les cartes (jeu, numéro, quantité, version, état)${data.nick ? ' et votre pseudo' : ''} : aucun prix ni aucune autre donnée. Rien ne passe par un serveur.</p>`;
  const msg = $('[data-ls-share-msg]', body);
  body.onclick = async (e) => {
    if (e.target.closest('[data-ls-copy]')) {
      const input = $('#ls-link', body);
      try { await navigator.clipboard.writeText(url); say(msg, 'Lien copié.'); } catch {
        input.focus(); input.select();
        say(msg, 'Copie automatique impossible : le lien est sélectionné, copiez-le.', true);
      }
    } else if (e.target.closest('[data-ls-native]')) {
      try { await navigator.share({ title: 'Mes listes d\'échange', text: data.nick ? `Listes d'échange de ${data.nick}` : 'Mes listes d\'échange', url }); }
      catch (err) { if (err?.name !== 'AbortError') say(msg, 'Le partage a échoué : copiez le lien.', true); }
    }
  };
  $('#ls-link', body).addEventListener('focus', (e) => e.target.select());
}

/* ----- Liste reçue ----- */

function nameInfo(e) {
  const r = resolved.get(e.key);
  if (r) return r;
  const item = itemOf(e.key);
  if (item) return { name: item.card.name, set: item.card.set, number: item.card.number, image: item.card.image };
  const mineE = data.want.find((x) => x.key === e.key) || data.trade.find((x) => x.key === e.key);
  if (mineE?.card?.name) return { name: mineE.card.name, set: mineE.card.set, number: mineE.card.number, image: mineE.card.image };
  if (e.name) return { name: e.name, set: e.set, number: e.number, image: e.image };
  return null;
}
function friendRow(e, side) {
  const info = nameInfo(e);
  let tag = '';
  if (side === 'want') {
    const m = mine(e.key);
    if (m) tag = `<span class="ls-tag on">Je l'ai${m.qty > 1 ? ` ×${m.qty}` : ''}${m.where === 'trade' ? ' · à l\'échange' : ''}</span>`;
  } else if (data.want.some((x) => x.key === e.key)) tag = '<span class="ls-tag on">Je la cherche</span>';
  const bits = [info?.set, info?.number, e.finish, e.cond ? conditionOf(e.cond).short : ''].filter(Boolean);
  const u = side === 'want' ? (mine(e.key)?.unit ?? info?.price ?? null) : (data.want.find((x) => x.key === e.key) ? wantUnit(data.want.find((x) => x.key === e.key)) : info?.price ?? null);
  return `<li class="ls-row${tag ? ' is-match' : ''}" data-ls-key="${esc(e.key)}" data-ls-side="${side}" data-game="${esc(e.game)}">
      <button type="button" class="ls-open" data-ls-card="${esc(e.key)}">
        ${thumb(info?.image)}
        <span class="ls-meta"><span class="ls-name">${info ? esc(info.name) : `<span class="ls-pending">Carte ${esc(e.id)}</span>`}${e.qty > 1 ? ` <small>×${e.qty}</small>` : ''}</span>
          <span class="ls-sub">${esc(GAME_LABEL[e.game])}${bits.length ? ` · ${esc(bits.join(' · '))}` : ''}</span>${tag}</span>
        <span class="ls-price"><b>${eur(u)}</b></span>
      </button>
    </li>`;
}
function friendHtml(f, { saved }) {
  const who = f.name || f.nick;
  const sortM = (list, side) => [...list].sort((a, b) => {
    const ma = side === 'want' ? !!mine(a.key) : data.want.some((x) => x.key === a.key);
    const mb = side === 'want' ? !!mine(b.key) : data.want.some((x) => x.key === b.key);
    return ma === mb ? 0 : ma ? -1 : 1;
  });
  const section = (list, side, title) => (list.length ? `<section class="ls-fsec"><h3 class="ls-h">${title} <span class="count">${sumQty(list)}</span></h3>
      <ul class="ls-list">${sortM(list, side).map((e) => friendRow(e, side)).join('')}</ul></section>` : '');
  const existing = data.friends.find((x) => x.name.toLowerCase() === (who || '').toLowerCase());
  const saveBox = saved ? `<div class="ls-actions"><button type="button" class="btn danger" data-ls-forget>Supprimer cette liste</button></div>`
    : `<form class="ls-savebox" data-ls-save novalidate>
        <div class="ls-field"><label for="ls-fname">Nom de ce contact</label>
          <input id="ls-fname" name="fname" type="text" maxlength="${NICK_MAX}" autocomplete="off" required value="${esc(who || '')}" placeholder="ex. Léo"></div>
        <button type="submit" class="btn primary">${existing ? 'Mettre à jour cette liste' : 'Enregistrer cette liste'}</button>
      </form>`;
  return `${compareHtml(f)}
    <p class="ls-hint">Lecture seule. Les prix sont ceux de vos cotes ; « Je l'ai » : la carte est dans votre collection ou votre liste « J'échange ».</p>
    ${section(f.want, 'want', who ? `${esc(who)} cherche` : 'Cartes cherchées')}
    ${section(f.trade, 'trade', who ? `${esc(who)} échange` : 'Cartes à l\'échange')}
    ${saveBox}
    <p class="ls-msg" data-ls-fmsg role="status" aria-live="polite"></p>`;
}
function openFriend(f, { saved = false } = {}) {
  ui.received = { f, saved };
  const who = f.name || f.nick;
  const d = showDialog(who ? `Listes de ${who}` : 'Liste reçue', friendHtml(f, { saved }));
  const body = $('.ls-sheet__body', d);
  body.onclick = (e) => {
    const c = e.target.closest('[data-ls-card]');
    if (c) {
      const entry = [...f.want, ...f.trade].find((x) => x.key === c.dataset.lsCard);
      if (!entry) return;
      const r = resolved.get(entry.key);
      app.openDetail(r?.card || cardOf({ ...entry, card: nameInfo(entry) ? { ...nameInfo(entry), id: entry.id, game: entry.game } : null }));
      return;
    }
    if (e.target.closest('[data-ls-forget]')) {
      data.friends = data.friends.filter((x) => x !== f);
      save(); redrawPanels(); d.close();
      toast(savedMsg(`Liste de ${f.name} supprimée`));
    }
  };
  body.onsubmit = (e) => {
    e.preventDefault();
    const input = $('#ls-fname', body);
    const name = str(input.value, NICK_MAX).trim();
    if (!name) { input.setAttribute('aria-invalid', 'true'); input.focus(); say($('[data-ls-fmsg]', body), 'Donnez un nom à cette liste.', true); return; }
    input.removeAttribute('aria-invalid');
    const withNames = (list) => list.map((x) => {
      const info = nameInfo(x) || {};
      return { ...x, name: str(info.name, 200), set: str(info.set, 200), number: str(info.number, 40), image: str(info.image, 500) };
    });
    const entry = { name, savedAt: Date.now(), want: withNames(f.want), trade: withNames(f.trade) };
    const i = data.friends.findIndex((x) => x.name.toLowerCase() === name.toLowerCase());
    if (i >= 0) data.friends.splice(i, 1);
    else if (data.friends.length >= MAX_FRIENDS) data.friends.pop();
    data.friends.unshift(entry);
    save();
    ui.tab = 'friends';
    redrawPanels();
    ui.received = { f: entry, saved: true };
    $('.ls-savebox', body)?.replaceWith(Object.assign(document.createElement('p'), { className: 'ls-done', textContent: app.demo ? 'Mode démo : la liste n\'est pas enregistrée.' : `Enregistrée : retrouvez-la dans Collection, menu « ⋯ », Mes listes d'échange, onglet Reçues.` }));
    say($('[data-ls-fmsg]', body), savedMsg(i >= 0 ? 'Liste mise à jour' : 'Liste enregistrée'));
  };
  resolveNames(f, body);
}

/** Complète au fil de l'eau les noms et images des cartes inconnues (3 requêtes à la fois). */
async function resolveNames(f, body) {
  const seq = ++ui.resolveSeq;
  const todo = [...f.want, ...f.trade].filter((e, i, all) => !nameInfo(e)?.image && all.findIndex((x) => x.key === e.key) === i).slice(0, RESOLVE_MAX);
  let next = 0;
  const worker = async () => {
    while (next < todo.length && seq === ui.resolveSeq) {
      const e = todo[next++];
      if (resolved.has(e.key)) continue;
      try {
        const full = await app.refreshCard(cardOf(e));
        if (!full) continue;
        resolved.set(e.key, { name: full.name, set: full.set, number: full.number, image: full.image,
          price: Number.isFinite(full.mainPrice) ? full.mainPrice : null, card: full });
      } catch { continue; }
      if (seq !== ui.resolveSeq) return;
      for (const li of body.querySelectorAll(`[data-ls-key="${CSS.escape(e.key)}"]`)) {
        const side = li.dataset.lsSide === 'trade' ? 'trade' : 'want';
        const entry = f[side].find((x) => x.key === e.key);
        if (entry) li.outerHTML = friendRow(entry, side);
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
}

/** Ouvre la liste contenue dans l'adresse (#liste=…), en attendant la fermeture d'une autre fenêtre modale. */
async function openFromHash() {
  if (!location.hash.startsWith(HASH)) return;
  ui.hash = location.hash;
  const raw = location.hash.slice(HASH.length);
  const other = [...document.querySelectorAll('dialog[open]')].find((x) => x !== ui.dialog);
  if (other) { other.addEventListener('close', () => setTimeout(openFromHash, 50), { once: true }); return; }
  try {
    const r = await decode(raw);
    openFriend({ nick: r.nick, name: '', want: r.want, trade: r.trade });
  } catch (e) {
    const msg = LINK_ERR[e?.code] || LINK_ERR.format;
    showDialog('Liste reçue', `<p class="ls-error" role="alert">${esc(msg)}</p>
      <div class="ls-actions"><button type="button" class="btn" data-ls-close>Fermer</button></div>`);
  }
}

/* ---------- Section de la fiche ---------- */

function stepper(kind, qty, max) {
  const lbl = kind === 'want' ? 'cherchés' : 'à l\'échange';
  return `<div class="ls-step" role="group" aria-label="Exemplaires ${lbl}">
      <button type="button" class="icon-btn" data-ls-qty="${kind}" data-d="-1" aria-label="Un exemplaire de moins"${qty <= 1 ? ' disabled' : ''}>${ICO.minus}</button>
      <output class="ls-qty" aria-live="polite">${qty}</output>
      <button type="button" class="icon-btn" data-ls-qty="${kind}" data-d="1" aria-label="Un exemplaire de plus"${qty >= max ? ' disabled' : ''}>${ICO.plus}</button>
    </div>`;
}
function friendsMention(card) {
  const k = keyOf(card);
  const out = [];
  for (const f of data.friends) {
    const w = f.want.find((e) => e.key === k), t = f.trade.find((e) => e.key === k);
    if (w) out.push(`${f.name} la cherche${w.qty > 1 ? ` (×${w.qty})` : ''}`);
    if (t) out.push(`${f.name} l'échange${t.qty > 1 ? ` (×${t.qty})` : ''}`);
  }
  return out;
}
const listsSection = {
  id: 'lists',
  order: 25,
  title: 'Listes d\'échange',
  summary(card) {
    const w = wantOf(card), t = tradeOf(card);
    if (w && t) return 'Je cherche · J\'échange';
    if (w) return 'Dans ma liste « Je cherche »';
    if (t) return `À l'échange${t.qty > 1 ? ` (×${t.qty})` : ''}`;
    const fr = friendsMention(card);
    return fr.length ? fr[0] : 'Dans aucune liste';
  },
  render(card, item) {
    if (!validId(card?.game, card?.id)) return '';
    const w = wantOf(card), t = tradeOf(card);
    const finishes = Array.isArray(card.finishes) ? card.finishes.filter((f) => f && typeof f.id === 'string' && FINISH_RE.test(f.id)) : [];
    const price = w ? wantUnit(w) : (card.light ? null : card.mainPrice);
    const wantBlock = w ? `<div class="ls-line">${stepper('want', w.qty, MAX_QTY)}
          ${finishes.length > 1 ? `<label class="visually-hidden" for="ls-finish">Version cherchée</label>
            <select id="ls-finish" class="ls-select" data-ls-finish><option value="">Toute version</option>${finishes.map((f) => `<option value="${esc(f.id)}"${f.id === w.finish ? ' selected' : ''}>${esc(f.label)}</option>`).join('')}</select>` : ''}
          <button type="button" class="btn btn--sm danger" data-ls-del="want">Retirer</button></div>`
      : '<button type="button" class="btn" data-ls-add="want">Ajouter à « Je cherche »</button>';
    const tradeBlock = !item ? '<p class="ls-hint">Ajoutez la carte à votre collection pour la proposer à l\'échange.</p>'
      : t ? `<div class="ls-line">${stepper('trade', t.qty, item.qty)}<span class="ls-hint">sur ${item.qty} possédé${item.qty > 1 ? 's' : ''}</span>
          <button type="button" class="btn btn--sm danger" data-ls-del="trade">Retirer</button></div>`
        : `<button type="button" class="btn" data-ls-add="trade">Proposer à l'échange</button>`;
    const fr = friendsMention(card);
    const hasAlert = hooks.detailSections.some((s) => s.id === 'my-copy-alert');
    return `<div class="ls-block"><h3 class="ls-h">Je cherche</h3>${wantBlock}
        <p class="ls-hint">${price === null ? 'Prix pas encore connu.' : `Prix actuel : ${eur(price)}${w && w.qty > 1 ? ` · ${eur(price * w.qty)} pour ${w.qty}` : ''}.`}
          Liste : ${cards(sumQty(data.want))}, ${eur(listValue(data.want, wantUnit))}.</p>
        ${w && hasAlert ? '<button type="button" class="ls-link" data-ls-alert>Être prévenu si le prix baisse</button>' : ''}</div>
      <div class="ls-block"><h3 class="ls-h">J'échange</h3>${tradeBlock}
        ${t ? `<p class="ls-hint">Valeur : ${eur((tradeUnit(t) ?? 0) * t.qty)} · liste : ${cards(sumQty(data.trade))}, ${eur(listValue(data.trade, tradeUnit))}.</p>` : ''}</div>
      ${fr.length ? `<p class="ls-friends">${esc(fr.join(' · '))}</p>` : ''}
      <div class="ls-line ls-more"><button type="button" class="ls-link" data-ls-panel>Voir et partager mes listes</button></div>
      <p class="ls-msg" id="ls-msg" role="status" aria-live="polite"></p>`;
  },
  bind(root, card, item, rerender) {
    // prix à jour gardé avec l'entrée « Je cherche »
    const w0 = wantOf(card);
    if (w0 && !card.light) {
      const s = snapshot(card);
      if (JSON.stringify(s) !== JSON.stringify(w0.card)) { w0.card = s; save(); }
    }
    const redo = (focusSel, text) => {
      const dlg = $('#detail');
      const top = dlg?.scrollTop ?? 0;
      rerender();
      if (dlg) dlg.scrollTop = top;
      const r = $('#detail-body [data-section="lists"]');
      if (r && focusSel) ($(focusSel, r) || $('button', r))?.focus({ preventScroll: true });
      if (text) say($('#ls-msg', r), text);
      redrawPanels();
    };
    root.addEventListener('click', (ev) => {
      const b = ev.target.closest('button');
      if (!b) return;
      if (b.dataset.lsAdd === 'want') {
        if (data.want.length >= MAX_ENTRIES) { say($('#ls-msg', root), `Liste pleine (${MAX_ENTRIES} cartes au plus).`, true); return; }
        data.want.unshift({ key: keyOf(card), game: card.game, id: card.id, qty: 1, addedAt: Date.now(), card: snapshot(card) });
        save(); redo('[data-ls-del="want"]', savedMsg('Ajoutée à votre liste « Je cherche »'));
      } else if (b.dataset.lsAdd === 'trade') {
        const it = app.findItem(card);
        if (!it) return;
        if (data.trade.length >= MAX_ENTRIES) { say($('#ls-msg', root), `Liste pleine (${MAX_ENTRIES} cartes au plus).`, true); return; }
        data.trade.unshift({ key: keyOf(card), game: card.game, id: card.id, qty: 1, addedAt: Date.now(), card: snapshot(card) });
        syncTrade(); save(); redo('[data-ls-del="trade"]', savedMsg('Proposée à l\'échange'));
      } else if (b.dataset.lsDel) {
        const kind = b.dataset.lsDel === 'trade' ? 'trade' : 'want';
        data[kind] = data[kind].filter((e) => e.key !== keyOf(card));
        save(); redo(`[data-ls-add="${kind}"]`, savedMsg(kind === 'want' ? 'Retirée de votre liste « Je cherche »' : 'Retirée de votre liste « J\'échange »'));
      } else if (b.dataset.lsQty) {
        const kind = b.dataset.lsQty === 'trade' ? 'trade' : 'want';
        const e = kind === 'want' ? wantOf(card) : tradeOf(card);
        if (!e) return;
        const max = kind === 'trade' ? (app.findItem(card)?.qty ?? 1) : MAX_QTY;
        const q = Math.min(max, Math.max(1, e.qty + Number(b.dataset.d)));
        if (q === e.qty) return;
        e.qty = q; save();
        redo(`[data-ls-qty="${kind}"][data-d="${b.dataset.d}"]:not(:disabled)`, savedMsg(`${q} exemplaire${q > 1 ? 's' : ''}`));
      } else if (b.hasAttribute('data-ls-alert')) {
        const d = $('#detail details[data-dsec="my-copy-alert"]');
        if (d) { d.open = true; d.scrollIntoView({ block: 'start' }); $('#mc-below', d)?.focus({ preventScroll: true }); }
      } else if (b.hasAttribute('data-ls-panel')) {
        $('#detail')?.close();
        ui.tab = tradeOf(card) && !wantOf(card) ? 'trade' : 'want';
        app.showView('collection');
        app.openCollectionSheet?.('lists');
      }
    });
    root.addEventListener('change', (ev) => {
      if (!ev.target.matches('[data-ls-finish]')) return;
      const e = wantOf(card);
      if (!e) return;
      const v = ev.target.value;
      if (v && !FINISH_RE.test(v)) return;
      if (v) e.finish = v; else delete e.finish;
      save(); redo('[data-ls-finish]', savedMsg('Version enregistrée'));
    });
  },
};

/* ---------- Initialisation ---------- */

export function init(a) {
  app = a;
  data = loadData();
  hooks.detailSections.push(listsSection);
  hooks.collectionPanels.push(collectionPanel);
  on('collection:change', () => { if (syncTrade()) redrawPanels(); });
  window.addEventListener('hashchange', () => { openFromHash(); });
  // après le démarrage de l'appli (collection chargée, accueil éventuel affiché)
  setTimeout(() => { syncTrade(); openFromHash(); }, 0);
}

// pour les tests : encodage et décodage du lien, sans effet de bord
export const _test = { encode, decode, payloadOf };
