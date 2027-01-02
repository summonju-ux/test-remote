// Explorer > Sorties : ce qui sort et ce qui vient de sortir pour le jeu choisi, mis à jour chaque jour.
//   - « À venir » et « Sorties récentes » : calendrier des extensions (data/releases.json, tools/build-releases.mjs) ;
//   - « Nouveautés Cardmarket » : produits scellés ajoutés au catalogue ces deux derniers mois (data/sealed-<jeu>.json),
//     précommandes et exclusifs compris (marqués « Exclusif » : promos, évènements, Pokémon Center, Secret Lair…).
// Un produit s'ouvre dans la fiche habituelle (cote, courbe, ajout à la collection).
import { $, esc, GAME_LABEL, isGame, on } from '../core.js';
import { loadSealed, sealedToCard, sealedRowHtml } from './sealed.js';

const NEW_MAX = 24;
const EXCLU_CAT = /Promo|Event/i;
const EXCLU_NAME = /Pok[eé]mon Center|Exclusive|Exclusif|Secret Lair|Prerelease|Limited|McDonald|Precious|\bCup\b|\bDay \d|YCSJ?\b|Championship|Anniversary/i;
const TYPE_FR = { expansion: 'Extension', core: 'Édition de base', masters: 'Masters', draft_innovation: 'Draft spécial', commander: 'Commander', funny: 'Édition humoristique', eternal: 'Eternal', set: 'Extension' };
const DAY = 864e5;
const fmtDay = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short' });
const fmtFull = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const asDate = (s) => new Date(`${s}T12:00:00`);
const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

let app = null, root = null, cal = null;
const S = { game: null, seq: 0, sealed: null };

function loadCalendar() {
  if (!cal) {
    cal = fetch('data/releases.json').then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); });
    cal.catch(() => { cal = null; });
  }
  return cal;
}

/** Lignes de calendrier valides d'un jeu : { name, code, date, type, cards }. */
function rows(raw, game) {
  const list = raw?.games?.[game];
  if (!Array.isArray(list)) return [];
  return list.filter((r) => Array.isArray(r) && typeof r[0] === 'string' && DATE_RE.test(r[2]))
    .map((r) => ({ name: r[0].slice(0, 90), code: String(r[1] || '').slice(0, 10), date: r[2], type: String(r[3] || ''), cards: Number.isFinite(r[4]) ? r[4] : null }));
}

function countdown(iso) {
  const n = Math.round((asDate(iso) - asDate(todayIso())) / DAY);
  if (n <= 0) return "aujourd'hui";
  if (n === 1) return 'demain';
  if (n < 60) return `dans ${n} jours`;
  return `dans ${Math.round(n / 30.4)} mois`;
}

function setRow(r, upcoming) {
  const d = asDate(r.date);
  const [day, mon] = fmtDay.format(d).replace('.', '').split(' ');
  const meta = [r.code, TYPE_FR[r.type] || r.type, r.cards ? `${r.cards} carte${r.cards > 1 ? 's' : ''}${upcoming ? (r.cards > 1 ? ' annoncées' : ' annoncée') : ''}` : ''].filter(Boolean).map(esc).join(' · ');
  return `<li class="rl-set${upcoming ? ' is-next' : ''}">
    <time class="rl-date" datetime="${esc(r.date)}"><b>${esc(day)}</b><span>${esc(mon || '')}</span></time>
    <span class="rl-set__meta"><span class="rl-set__name">${esc(r.name)}</span><span class="rl-set__sub">${meta}</span></span>
    <span class="rl-when">${upcoming ? esc(countdown(r.date)) : esc(fmtFull.format(d))}</span>
  </li>`;
}

const isExclu = (p) => EXCLU_CAT.test(p.cat?.name || '') || EXCLU_NAME.test(p.name);
function newProducts(data) {
  const now = new Date();
  const months = [0, 1].map((k) => { const d = new Date(now.getFullYear(), now.getMonth() - k, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; });
  return data.products.filter((p) => months.includes(p.added)).sort((a, b) => b.idProduct - a.idProduct).slice(0, NEW_MAX);
}
function productRow(p) {
  // ligne du catalogue scellé, avec un repère « Exclusif » et « Pas encore de cote » pour les précommandes sans prix
  let html = sealedRowHtml(p);
  if (isExclu(p)) html = html.replace('<span class="sealed-row__tags">', '<span class="sealed-row__tags"><span class="tag rl-exclu">Exclusif</span>');
  return html;
}

async function render(game) {
  const seq = ++S.seq;
  S.game = game; S.sealed = null;
  const label = GAME_LABEL[game] || '';
  root.innerHTML = `<div class="rl">
    <p class="screen-sub rl-intro">Les sorties ${esc(label)} : extensions annoncées, nouveautés et exclusifs arrivés sur Cardmarket. Mis à jour chaque jour.</p>
    <section class="rl-sec" aria-labelledby="rl-next-h"><h3 class="rl-h" id="rl-next-h">À venir</h3><div data-next><p class="rl-loading" role="status">Chargement…</p></div></section>
    <section class="rl-sec" aria-labelledby="rl-new-h"><h3 class="rl-h" id="rl-new-h">Nouveautés Cardmarket <span>précommandes et exclusifs compris</span></h3><div data-new class="sealed-list"><p class="rl-loading" role="status">Chargement…</p></div></section>
    <section class="rl-sec" aria-labelledby="rl-past-h"><h3 class="rl-h" id="rl-past-h">Sorties récentes</h3><div data-past></div></section>
    <p class="note rl-note" data-note></p>
  </div>`;
  const [calR, sealR] = await Promise.allSettled([loadCalendar(), loadSealed(game)]);
  if (seq !== S.seq) return;
  const today = todayIso();
  const sets = calR.status === 'fulfilled' ? rows(calR.value, game) : [];
  const next = sets.filter((r) => r.date > today);
  const past = sets.filter((r) => r.date <= today).reverse();
  const products = sealR.status === 'fulfilled' ? newProducts(sealR.value) : [];
  if (sealR.status === 'fulfilled') S.sealed = sealR.value;

  $('[data-next]', root).innerHTML = next.length ? `<ol class="rl-list">${next.map((r) => setRow(r, true)).join('')}</ol>`
    : `<p class="rl-empty">${calR.status === 'fulfilled' ? `Pas de date de sortie annoncée pour ${esc(label)} dans nos sources.` : 'Calendrier indisponible (hors ligne ?).'}${products.length ? ' Les nouveautés ci-dessous annoncent souvent la prochaine extension (précommandes).' : ''}</p>`;
  $('[data-new]', root).innerHTML = products.length ? products.map(productRow).join('')
    : `<p class="rl-empty">${sealR.status === 'fulfilled' ? 'Aucun nouveau produit ces deux derniers mois.' : 'Catalogue indisponible (hors ligne ?).'}</p>`;
  $('[data-past]', root).innerHTML = past.length ? `<ol class="rl-list">${past.map((r) => setRow(r, false)).join('')}</ol>`
    : '<p class="rl-empty">Aucune sortie ces quatre derniers mois dans nos sources.</p>';
  const calDate = calR.status === 'fulfilled' && DATE_RE.test(calR.value?.date) ? fmtFull.format(asDate(calR.value.date)) : '';
  $('[data-note]', root).textContent = `Calendrier${calDate ? ` relevé le ${calDate}` : ''} : Scryfall, YGOPRODeck, TCGdex et Lorcast. Nouveautés : catalogue public Cardmarket ; un produit sans cote est souvent en précommande. Les dates peuvent changer : vérifiez auprès de l'éditeur ou de votre boutique.`;
}

function mount(el) {
  root = el;
  el.addEventListener('click', (e) => {
    const row = e.target.closest('.sealed-row');
    if (row && S.sealed) {
      const p = S.sealed.byId.get(Number(row.dataset.id));
      if (p) app.openDetail(sealedToCard(p, S.sealed));
    }
  });
}

/** Volet affiché par l'onglet Explorer > Sorties (js/features/explore.js). */
export const pane = {
  mount,
  show() {
    const g = isGame(app?.state?.game) ? app.state.game : 'pokemon';
    if (S.game !== g) render(g);
  },
  isVisible: () => false,
};

export function init(a) {
  app = a;
  on('game:change', ({ game }) => {
    if (!root || !S.game || game === S.game) return;
    if (pane.isVisible()) render(game); else S.game = null;
  });
}
