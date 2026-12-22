// Historique des cotes Cardmarket d'une carte ou d'un produit scellé, tiré de l'archive quotidienne
// data/history/ (format : tools/build-history.mjs). Une fiche ne télécharge que la « tranche » de son produit
// (un petit fichier par année), mise en cache par le service worker (réseau d'abord).
//   cardHistory(card, finish) -> Promise<{ pts: [{ d: 'AAAA-MM-JJ', v, est? }], since, first } | null>
//   peekHistory(card, finish) -> même résultat s'il est déjà chargé, sinon undefined
import { loadPokemonGuide } from './api.js';

const BASE = 'data/history/';
const SCRYFALL = 'https://api.scryfall.com/cards/';
const ALT = new Set(['reverse', 'foil', 'holo']); // versions archivées sous −idProduct

let indexP = null;
const files = new Map();    // url -> Promise<json | null>
const products = new Map(); // clé de carte -> Promise<idProduct | null>
const results = new Map();  // clé de carte + version -> résultat (ou null)
const localBases = {};      // jeu -> Promise<Map(id -> idProduct)>

const json = (url) => fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null);

function loadIndex() {
  if (!indexP) indexP = json(`${BASE}index.json`).then((x) => (x?.v === 1 && x.games ? x : null)).then((x) => { if (!x) indexP = null; return x; });
  return indexP;
}

const cardKey = (card) => `${card.kind === 'sealed' ? 'sealed' : card.game}:${card.id}`;

/** idProduct Cardmarket de la carte (champ idProduct s'il existe, sinon retrouvé dans les données de l'appli). */
function productOf(card) {
  const n = Number(card.idProduct ?? card.cardmarketId);
  if (Number.isInteger(n) && n > 0) return Promise.resolve(n);
  const k = cardKey(card);
  if (!products.has(k)) {
    products.set(k, resolveProduct(card).then((id) => (Number.isInteger(id) && id > 0 ? id : null)).catch(() => null)
      .then((id) => { if (id === null) products.delete(k); return id; }));
  }
  return products.get(k);
}

async function resolveProduct(card) {
  const id = String(card.id || '');
  if (card.kind === 'sealed') return Number(id.replace(/^sealed-/, ''));
  if (card.game === 'pokemon') {
    const guide = await loadPokemonGuide();
    const cut = id.lastIndexOf('-');
    return guide?.sets?.[id.slice(0, cut)]?.[id.slice(cut + 1)] ?? null;
  }
  if (card.game === 'onepiece' || card.game === 'lorcana' || card.game === 'riftbound') {
    localBases[card.game] ||= json(`data/${card.game}.json`).then((b) => new Map((b?.cards || []).filter((c) => c[4]).map((c) => [c[0], c[4]])));
    return (await localBases[card.game]).get(id) ?? null;
  }
  if (card.game === 'magic' && /^[0-9a-f-]{36}$/i.test(id)) {
    // la fiche Magic normalisée n'a pas (encore) le cardmarket_id de Scryfall : une requête de plus
    const c = await json(`${SCRYFALL}${id}`);
    return c?.cardmarket_id ?? null;
  }
  return null; // Yu-Gi-Oh! : cartes non reliées aux produits Cardmarket
}

/** Points d'une série dans un fichier annuel (voir le format dans tools/build-history.mjs). */
function seriesIn(file, sid) {
  const col = Array.isArray(file?.ids) ? file.ids.indexOf(sid) : -1;
  if (col < 0 || !Array.isArray(file.days)) return [];
  const out = [];
  let state = 0;
  for (const day of file.days) {
    const [d, payload, flag] = day;
    let est = 0, i = -1;
    if (payload) {
      for (const tok of payload.split(',')) {
        const k = tok.indexOf(':');
        i += k >= 0 ? parseInt(tok.slice(0, k), 36) : 1;
        if (i < col) continue;
        if (i > col) break;
        const v = k >= 0 ? tok.slice(k + 1) : tok;
        if (v === '-') state = 0;
        else if (v[0] === '~') est = parseInt(v.slice(1), 36);
        else state = parseInt(v, 36);
      }
    }
    if (flag !== 1 && state > 0) out.push({ d, v: state / 100 });
    else if (est > 0) out.push({ d, v: est / 100, est: true });
  }
  return out;
}

const resKey = (card, finish) => `${cardKey(card)}|${ALT.has(finish) ? 'alt' : 'n'}`;
export const peekHistory = (card, finish) => results.get(resKey(card, finish));

/** Historique d'une carte (version normale ou reverse/foil). null : pas d'archive pour elle. */
export async function cardHistory(card, finish) {
  const rk = resKey(card, finish);
  if (results.has(rk)) return results.get(rk);
  const game = card?.game;
  const [index, id] = await Promise.all([loadIndex(), productOf(card)]);
  const conf = index?.games?.[game];
  if (!conf || !id || !(conf.shards > 0)) return null; // réessayé à la prochaine ouverture
  const sid = ALT.has(finish) && card.kind !== 'sealed' ? -id : id;
  const urls = (conf.years || []).map((y) => `${BASE}${game}/${y}/${id % conf.shards}.json`);
  const parts = await Promise.all(urls.map((u) => {
    if (!files.has(u)) files.set(u, json(u).then((x) => { if (!x) files.delete(u); return x; }));
    return files.get(u);
  }));
  if (parts.some((p) => p === null)) return null;
  const byDay = new Map();
  for (const p of parts) for (const pt of seriesIn(p, sid)) byDay.set(pt.d, pt);
  const pts = [...byDay.values()].sort((a, b) => (a.d < b.d ? -1 : 1));
  const real = pts.find((p) => !p.est);
  const res = pts.length >= 2 && real ? { pts, since: real.d, first: pts[0].d } : null;
  results.set(rk, res);
  return res;
}
