// Module « print-lang » : illustration française (VF) ou anglaise (VO) de la carte, sur la fiche.
// Pokémon : visuels français de TCGdex (data/pokemon-fr-cards.json relie chaque carte française à la carte
// anglaise de même extension et numéro). Magic : impression française de Scryfall (/cards/<extension>/<numéro>/fr).
// Yu-Gi-Oh!, One Piece, Lorcana : aucune source publique de visuels français, le sélecteur n'apparaît pas.
// Le choix est retenu par jeu (cardscan.printlang.v1) et, pour une carte de la collection, devient la langue
// de l'exemplaire (item.lang) : la collection, le récapitulatif et les exports font la différence VF / VO.
// Les cotes ne changent pas : le price guide Cardmarket ne publie pas de prix par langue.
import { hooks, load, store } from '../core.js';
import { applyFr, expandFr, frPrint } from '../fr-cards.js';

const PREF_KEY = 'cardscan.printlang.v1';  // { pokemon: 'fr'|'en', magic: 'fr'|'en' }
const CACHE_KEY = 'cardscan.frart.v2';     // Magic : { idScryfall: [petite, grande, nom] | 0 } (300 au plus)
const GAMES = new Set(['pokemon', 'magic']);
const SCRY_IMG = /^https:\/\/cards\.scryfall\.io\/[\w/.-]+\.(?:jpg|png)(?:\?\d+)?$/;
const SET_RE = /^[a-z0-9]{2,6}$/, NUM_RE = /^[\w★†-]{1,10}$/u;

let app = null;
let pokeMap = null;   // Promise<Map idEN -> impression FR>
const found = new Map(); // 'jeu:id' -> impression FR | null (cherchée)
const pending = new Map();

const pref = (game) => load(PREF_KEY, {}, (v) => v && typeof v === 'object')[game] === 'en' ? 'en' : 'fr';
function setPref(game, lang) { const p = load(PREF_KEY, {}, (v) => v && typeof v === 'object'); p[game] = lang; store(PREF_KEY, p); }

function loadPoke() {
  pokeMap ||= fetch('data/pokemon-fr-cards.json').then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then((j) => new Map(expandFr(j).filter((x) => x.imageLarge).map((x) => [x.enId, frPrint(x)])))
    .catch((e) => { pokeMap = null; throw e; });
  return pokeMap;
}

async function lookMagic(card) {
  const cache = load(CACHE_KEY, {}, (v) => v && typeof v === 'object' && !Array.isArray(v));
  if (Object.hasOwn(cache, card.id)) {
    const c = cache[card.id];
    return c ? { id: card.id, name: c[2] || '', set: card.set, number: card.number, image: c[0], imageLarge: c[1] } : null;
  }
  const set = String(card.setCode || '').toLowerCase(), num = String(card.number || '');
  if (!SET_RE.test(set) || !NUM_RE.test(num)) return null;
  const r = await fetch(`https://api.scryfall.com/cards/${set}/${encodeURIComponent(num)}/fr`, { headers: { Accept: 'application/json' } });
  let out = null;
  if (r.ok) {
    const c = await r.json();
    const face = c.image_uris ? c : c.card_faces?.[0] || {};
    const small = face.image_uris?.small, large = face.image_uris?.large || face.image_uris?.normal;
    // « placeholder » : Scryfall connaît la carte mais n'a qu'une image d'attente
    if (c.lang === 'fr' && !['placeholder', 'missing'].includes(c.image_status) && SCRY_IMG.test(small || '') && SCRY_IMG.test(large || '')) {
      out = { id: c.id, name: face.printed_name || c.printed_name || '', set: card.set, number: card.number, image: small, imageLarge: large };
    }
  } else if (r.status !== 404) throw new Error(r.status); // panne : on réessaiera plus tard
  const keys = Object.keys(cache);
  if (keys.length >= 300) delete cache[keys[0]];
  cache[card.id] = out ? [out.image, out.imageLarge, out.name] : 0;
  store(CACHE_KEY, cache);
  return out;
}

/** Impression française de la carte (Promise<objet|null>), mémorisée. */
function lookup(card) {
  const k = `${card.game}:${card.id}`;
  if (found.has(k)) return Promise.resolve(found.get(k));
  if (!pending.has(k)) {
    const p = (card.game === 'pokemon' ? loadPoke().then((m) => m.get(card.id) || null) : lookMagic(card))
      .then((fr) => { found.set(k, fr); return fr; })
      .catch(() => null)
      .finally(() => pending.delete(k));
    pending.set(k, p);
  }
  return pending.get(k);
}

const eligible = (card) => card && GAMES.has(card.game) && card.kind !== 'sealed' && card.id;

/** Passe la carte en VF ou en VO (images, noms) ; ne touche pas aux prix. */
function setLang(card, lang, fr) {
  if (lang === 'fr') {
    if (card.printLang === 'fr' && card.imageFrLarge) return;
    const nameFr = card.nameFr;
    applyFr(card, fr);
    if (card.game === 'magic') { card.nameFr = fr.name || nameFr; card.setFr = ''; card.numberFr = ''; }
    card.printPick = true;
  } else {
    card.printPick = true;
    if (card.printLang !== 'fr') { card.printLang = 'en'; return; }
    if (card.imageEn || card.imageEnLarge) { card.image = card.imageEn || card.image; card.imageLarge = card.imageEnLarge || card.imageLarge; }
    card.printLang = 'en';
  }
}

/** Langue à montrer : celle de l'exemplaire, sinon celle reconnue au scan, sinon la préférence du jeu. */
const wanted = (card, item) => (item?.lang === 'fr' || item?.lang === 'en' ? item.lang : card.printLang || pref(card.game));

function render(card) {
  if (!eligible(card)) return '';
  const fr = found.get(`${card.game}:${card.id}`);
  if (!fr) return '';
  const cur = card.printLang === 'fr' ? 'fr' : 'en';
  const btn = (id, short, long) => `<button type="button" data-print-lang="${id}" aria-pressed="${cur === id}"><span aria-hidden="true">${short}</span><span class="visually-hidden">${long}</span></button>`;
  return `<div class="dt-lang" role="group" aria-label="Illustration">${btn('fr', 'VF', 'Version française')}${btn('en', 'VO', 'Version anglaise')}</div>`;
}

function bind(root, card, item, rerender) {
  if (!eligible(card)) return;
  const k = `${card.game}:${card.id}`;
  const apply = (lang, fr, user) => {
    const it = item || app.findItem(card);
    for (const c of new Set([card, it?.card].filter(Boolean))) setLang(c, lang, fr);
    if (user) {
      setPref(card.game, lang);
      if (it) { it.lang = lang; app.saveCollection(); app.renderCollection?.(); }
    }
    rerender();
  };
  if (!found.has(k)) {
    // première ouverture : on cherche le visuel français, puis on redessine si besoin
    lookup(card).then((fr) => {
      if (!fr) return;
      const w = wanted(card, item);
      if (w !== (card.printLang === 'fr' ? 'fr' : 'en')) apply(w, fr, false);
      else if (root.isConnected) rerender();
    });
    return;
  }
  const fr = found.get(k);
  if (!fr) return;
  const w = wanted(card, item);
  if (w !== (card.printLang === 'fr' ? 'fr' : 'en')) { apply(w, fr, false); return; }
  root.querySelector('.dt-lang')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-print-lang]');
    if (!b || b.getAttribute('aria-pressed') === 'true') return;
    apply(b.dataset.printLang, fr, true);
  });
}

export function init(a) {
  app = a;
  (hooks.detailMedia ||= []).push({ render, bind });
}
