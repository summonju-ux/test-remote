// Module « explore » : onglet Explorer = catalogues du jeu choisi dans la barre du haut,
// en quatre segments : Séries (js/features/sets.js) | Scellés (js/features/sealed.js) | Sorties (js/features/releases.js)
// | Tendances (js/features/market.js).
// Chaque segment exporte un « volet » { mount(el), show(), isActive?() } ; le dernier segment ouvert est mémorisé.
import { $, $$, load, store, hooks } from '../core.js';
import { pane as setsPane } from './sets.js';
import { pane as sealedPane } from './sealed.js';
import { pane as releasesPane } from './releases.js';
import { pane as marketPane, init as initMarket } from './market.js';

const SEG_KEY = 'cardscan.explore.v1';
const SEGMENTS = [
  { id: 'sets', label: 'Séries', pane: setsPane },
  { id: 'sealed', label: 'Scellés', pane: sealedPane },
  { id: 'news', label: 'Sorties', pane: releasesPane },
  { id: 'market', label: 'Tendances', pane: marketPane },
];
// boussole (et non une loupe : on ne confond pas Explorer avec « Chercher » du scanner)
const ICON = '<svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/></svg>';

let root = null;
const saved = load(SEG_KEY, {}, (v) => v && typeof v === 'object' && !Array.isArray(v)).seg;
let current = SEGMENTS.some((s) => s.id === saved) ? saved : 'sets';
const mounted = new Set();
const viewActive = () => !!root?.classList.contains('active');

function select(id, { focus = false } = {}) {
  if (!SEGMENTS.some((s) => s.id === id)) return;
  const changed = id !== current;
  current = id;
  store(SEG_KEY, { seg: id });
  for (const s of SEGMENTS) {
    const tab = $(`#xp-tab-${s.id}`, root);
    const panel = $(`#xp-${s.id}`, root);
    const on_ = s.id === id;
    tab.setAttribute('aria-selected', String(on_));
    tab.tabIndex = on_ ? 0 : -1;
    panel.hidden = !on_;
  }
  if (focus) $(`#xp-tab-${id}`, root)?.focus();
  showPane();
  if (changed) window.scrollTo(0, 0);
}

function showPane() {
  const seg = SEGMENTS.find((s) => s.id === current);
  const el = $(`#xp-${seg.id}`, root);
  if (!mounted.has(seg.id)) { mounted.add(seg.id); seg.pane.mount(el); }
  try { seg.pane.show(); } catch (e) { console.error(e); }
}

function mount(el) {
  root = el;
  el.classList.add('xp');
  el.innerHTML = `<header class="xp-head">
      <h2 class="visually-hidden">Explorer</h2>
      <div class="seg seg--block xp-seg" role="tablist" aria-label="Catalogue">
        ${SEGMENTS.map((s) => `<button type="button" role="tab" id="xp-tab-${s.id}" aria-controls="xp-${s.id}" aria-selected="${s.id === current}" tabindex="${s.id === current ? 0 : -1}">${s.label}</button>`).join('')}
      </div>
    </header>
    ${SEGMENTS.map((s) => `<div class="xp-pane" role="tabpanel" id="xp-${s.id}" aria-labelledby="xp-tab-${s.id}"${s.id === current ? '' : ' hidden'}></div>`).join('')}`;
  const list = $('.xp-seg', el);
  list.addEventListener('click', (e) => {
    const t = e.target.closest('[role="tab"]');
    if (t) select(t.id.replace('xp-tab-', ''));
  });
  list.addEventListener('keydown', (e) => {
    const tabs = $$('[role="tab"]', list);
    const i = tabs.findIndex((t) => t.getAttribute('aria-selected') === 'true');
    let j = null;
    if (e.key === 'ArrowRight') j = (i + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') j = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = tabs.length - 1;
    if (j === null) return;
    e.preventDefault();
    select(tabs[j].id.replace('xp-tab-', ''), { focus: true });
  });
}

export function init(app) {
  // module « market » (tendances + prix TCGplayer de la fiche) : initialisé ici, avec son volet
  try { initMarket(app); } catch (e) { console.error('Module market :', e); }
  hooks.views.push({
    id: 'explore',
    label: 'Explorer',
    icon: ICON,
    mount,
    show() { showPane(); },
  });
  // les volets savent s'ils sont visibles (rendu différé sinon)
  for (const s of SEGMENTS) s.pane.isVisible = () => viewActive() && current === s.id;
}
