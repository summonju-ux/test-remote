// Module « lang-adj » : décote par langue, réglée par l'utilisateur (menu « ⋯ » de la collection).
// Cardmarket ne publie qu'une cote, toutes langues confondues. L'écart constaté (ex. Pokémon VF −20 %)
// s'applique à la valeur des exemplaires de cette langue (unitValue, js/core.js) : collection, totaux,
// exports, récapitulatif et offres de rachat de la session de scan.
import { $, esc, GAME_LABEL, GAMES, isGame, LANGS, langAdjOf, setLangAdj, langAdjAll, LANG_ADJ_MIN, LANG_ADJ_MAX, hooks } from '../core.js';

const STEP = 5;
const MAIN = ['fr', 'en', 'ja'];
let app = null;
let game = null; // jeu affiché dans le panneau

const fmt = (v) => (v > 0 ? `+${v} %` : v < 0 ? `−${-v} %` : '0 %');
const langName = (id) => LANGS.find(([k]) => k === id)?.[1] || id;

function row(g, id) {
  const v = langAdjOf(g, id);
  return `<li class="la-row">
    <span class="la-lang" id="la-l-${id}">${esc(langName(id))}</span>
    <span class="stepper la-step" role="group" aria-labelledby="la-l-${id}">
      <button type="button" class="stepper__btn" data-la="${id}" data-d="-${STEP}" aria-label="${esc(langName(id))} : baisser de ${STEP} %"${v <= LANG_ADJ_MIN ? ' disabled' : ''}>−</button>
      <output class="stepper__val la-val${v < 0 ? ' down' : v > 0 ? ' up' : ''}" id="la-v-${id}" aria-live="polite">${fmt(v)}</output>
      <button type="button" class="stepper__btn" data-la="${id}" data-d="${STEP}" aria-label="${esc(langName(id))} : monter de ${STEP} %"${v >= LANG_ADJ_MAX ? ' disabled' : ''}>+</button>
    </span>
  </li>`;
}

function others(g) {
  const out = [];
  for (const [k, langs] of Object.entries(langAdjAll())) {
    if (k === g || !isGame(k)) continue;
    const set = Object.entries(langs || {}).filter(([, v]) => Number.isFinite(v) && v).map(([l, v]) => `${l.toUpperCase()} ${fmt(v)}`);
    if (set.length) out.push(`${GAME_LABEL[k]} (${set.join(', ')})`);
  }
  return out.length ? `<p class="pf-hint">Réglé aussi : ${esc(out.join(' · '))}.</p>` : '';
}

function render() {
  const g = isGame(game) ? game : app.state.game;
  const rest = LANGS.map(([k]) => k).filter((k) => !MAIN.includes(k));
  const restSet = rest.some((k) => langAdjOf(g, k));
  return `<section class="la" aria-labelledby="la-h">
    <h3 class="pf-title" id="la-h">Décote par langue</h3>
    <p class="pf-hint">Cardmarket ne publie qu'une cote, toutes langues confondues. Indiquez l'écart que vous constatez pour chaque langue :
      il s'applique à la valeur de vos exemplaires et aux offres de rachat. Exemple : −20 % = une carte de cette langue vaut 20 % de moins que la cote.</p>
    <div class="field la-game"><label class="field__label" for="la-game">Jeu</label>
      <select id="la-game" class="select">${GAMES.map((k) => `<option value="${k}"${k === g ? ' selected' : ''}>${esc(GAME_LABEL[k])}</option>`).join('')}</select></div>
    <ul class="la-list">${MAIN.map((k) => row(g, k)).join('')}</ul>
    <details class="la-more"${restSet ? ' open' : ''}><summary>Autres langues</summary><ul class="la-list">${rest.map((k) => row(g, k)).join('')}</ul></details>
    ${others(g)}
    <p class="pf-hint">La langue de chaque exemplaire se règle dans sa fiche (Mon exemplaire) ou avec le bouton VF / VO. Sans langue précisée, la cote reste telle quelle. Les cartes des extensions japonaises (Séries, langue « Japonais ») ont leur propre cote : pas de décote.</p>
  </section>`;
}

function bind(root) {
  $('#la-game', root)?.addEventListener('change', (e) => { game = e.target.value; app.renderCollection(); $('#la-game')?.focus(); });
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-la]');
    if (!b) return;
    const g = isGame(game) ? game : app.state.game;
    const lang = b.dataset.la, d = Number(b.dataset.d);
    setLangAdj(g, lang, langAdjOf(g, lang) + d);
    app.renderCollection(); // totaux, lignes et ce panneau
    const again = document.querySelector(`#collection-panels [data-la="${CSS.escape(lang)}"][data-d="${d}"]`);
    (again && !again.disabled ? again : document.querySelector(`#collection-panels #la-v-${CSS.escape(lang)}`))?.focus?.();
  });
}

export function init(a) {
  app = a;
  hooks.collectionPanels.push({ id: 'lang-adj', order: 25, render, bind });
}
