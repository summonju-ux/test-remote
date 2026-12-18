import { searchCards, fetchCard, safeUrl, safeImage } from './api.js';
import { loadBase, analyze, hashesOf, recognize, SURE, MAYBE } from './recognizer.js';
import { startDemo } from './demo.js';
import { $, esc, eur, today, GAME_LABEL, CM_GAME, isGame, keyOf, unitValue, itemValue, hooks, emit, app } from './core.js';
import { initFeatures } from './features/index.js';
const PRICE_SOURCE = { pokemon: 'pokemontcg.io', magic: 'Scryfall', yugioh: 'YGOPRODeck', onepiece: 'le price guide Cardmarket', lorcana: 'le price guide Cardmarket' };
const STORE_KEY = 'cardscan.collection.v1';
const BATCH_KEY = 'cardscan.batch.v1';
const params = new URLSearchParams(location.search);
const DEMO_URL = location.hash === '#demo' || params.has('demo');
app.demo = DEMO_URL; // la démo n'écrit rien dans le stockage (voir core.store)

/* Stockage local : une valeur abîmée ou un stockage plein ne doit jamais empêcher l'appli de démarrer. */
function readList(key) {
  try {
    const v = JSON.parse(localStorage.getItem(key) || '[]');
    if (!Array.isArray(v)) return [];
    return v.filter((it) => it && typeof it.key === 'string' && it.card && isGame(it.card.game) && typeof it.card.id === 'string'
      && Number.isInteger(it.qty) && it.qty > 0)
      .map((it) => ({ ...it,
        buyPrice: Number.isFinite(it.buyPrice) ? it.buyPrice : undefined,
        notes: typeof it.notes === 'string' ? it.notes.slice(0, 500) : undefined,
        history: Array.isArray(it.history) ? it.history.filter((h) => h && Number.isFinite(h.v)) : [],
        card: { ...it.card,
          name: String(it.card.name ?? ''), set: String(it.card.set ?? ''), number: String(it.card.number ?? ''),
          mainPrice: Number.isFinite(it.card.mainPrice) ? it.card.mainPrice : null,
          prices: Array.isArray(it.card.prices) ? it.card.prices.filter((p) => p && Number.isFinite(p.value)) : [],
          trend: Array.isArray(it.card.trend) ? it.card.trend.filter((p) => p && Number.isFinite(p.v)) : [] } }));
  } catch { return []; }
}
function store(key, value) {
  if (DEMO_URL) return true;
  try { localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value)); return true; } catch { return false; }
}

const state = {
  game: isGame(localStorage.getItem('cardscan.game')) ? localStorage.getItem('cardscan.game') : 'pokemon',
  results: [],
  collection: readList(STORE_KEY),
  batch: DEMO_URL ? [] : readList(BATCH_KEY), // pile du mode support (« rafale ») ; la démo garde la sienne en mémoire
  support: params.has('support') || (!DEMO_URL && localStorage.getItem('cardscan.support') === '1'),
  zone: null,                       // coins mémorisés de la carte en mode support
  stream: null,
  searchSeq: 0, // seule la dernière recherche lancée a le droit d'afficher ses résultats
};

/* ---------------- Collection (stockée sur le téléphone) ---------------- */

function saveCollection() {
  if (!store(STORE_KEY, state.collection)) setStatus('Stockage du téléphone plein : la collection n\'a pas pu être enregistrée.');
  renderCollection();
  emit('collection:change', { items: state.collection });
}
function removeItem(item) {
  state.collection = state.collection.filter((x) => x !== item);
  saveCollection();
}
function findItem(card) { return state.collection.find((it) => it.key === keyOf(card)); }
function pushHistory(item, value) {
  if (value === null || value === undefined) return;
  const d = today();
  const last = item.history[item.history.length - 1];
  if (last && last.d === d) last.v = value; else item.history.push({ d, v: value });
  if (item.history.length > 365) item.history.shift();
}
function addToCollection(card, extra = {}) {
  let item = findItem(card);
  if (item) item.qty += 1;
  else {
    item = { key: keyOf(card), card, qty: 1, addedAt: Date.now(), history: [], ...extra };
    state.collection.unshift(item);
  }
  item.card = card;
  pushHistory(item, card.mainPrice);
  saveCollection();
  return item;
}

/* ---------------- Rendu ---------------- */

function cardRow(card, { qty, delta, item } = {}) {
  const src = safeImage(card.image);
  const img = src ? `<img src="${esc(src)}" alt="" loading="lazy">`
    : `<div class="noimg">${card.kind === 'sealed' ? '<span aria-hidden="true">▣</span>' : ''}</div>`;
  const price = item ? unitValue(item) : card.mainPrice;
  const badges = item ? hooks.rowBadges.map((f) => { try { return f(item) || ''; } catch { return ''; } }).join('') : '';
  const deltaHtml = delta ? `<small class="${delta > 0 ? 'up' : 'down'}">${delta > 0 ? '▲' : '▼'} ${Math.abs(delta).toFixed(1)} %</small>`
    : `<small>${esc(GAME_LABEL[card.game])}</small>`;
  return `<button type="button" class="card-row" data-key="${esc(keyOf(card))}">
    ${img}
    <span class="meta">
      <span class="name">${esc(card.name)}${qty > 1 ? `<span class="qty">×${qty}</span>` : ''}</span>
      <span class="set">${esc(card.set || '')}${card.number ? ' · ' + esc(card.number) : ''}${card.rarity ? ' · ' + esc(card.rarity) : ''}</span>
    </span>
    <span class="price">${card.priceFrom && price !== null ? '<small class="from">dès</small>' : ''}${eur(price)}${deltaHtml}${badges}</span>
  </button>`;
}

function renderResults(query, heading) {
  const box = $('#results');
  if (!state.results.length) {
    box.innerHTML = query ? `<p class="empty">Aucune carte trouvée pour « ${esc(query)} ».<br>Corrigez le nom ci-dessus ou changez de jeu.</p>` : '';
    return;
  }
  box.innerHTML = `<h2>${heading ? esc(heading) : `${state.results.length} version${state.results.length > 1 ? 's' : ''} de « ${esc(query)} »`}</h2>`
    + state.results.map((c) => cardRow(c)).join('');
}

function itemDelta(item) {
  const h = item.history;
  if (h.length < 2 || !h[0].v) return null;
  return ((h[h.length - 1].v - h[0].v) / h[0].v) * 100;
}

function renderCollection() {
  const list = $('#collection-list');
  const items = state.collection;
  const total = items.reduce((s, it) => s + itemValue(it), 0);
  const count = items.reduce((s, it) => s + it.qty, 0);
  $('#collection-total').textContent = eur(total);
  $('#collection-count').textContent = `${count} élément${count > 1 ? 's' : ''}`;
  $('#badge').textContent = count ? String(count) : '';
  // panneaux des modules (statistiques, alertes…) au-dessus de la liste
  const panels = $('#collection-panels');
  panels.innerHTML = [...hooks.collectionPanels].sort((a, b) => (a.order ?? 50) - (b.order ?? 50))
    .map((p) => { try { const h = p.render(items); return h ? `<div class="panel" data-panel="${esc(p.id)}">${h}</div>` : ''; } catch (e) { console.error(e); return ''; } }).join('');
  for (const p of hooks.collectionPanels) { const el = panels.querySelector(`[data-panel="${CSS.escape(p.id)}"]`); if (el) try { p.bind?.(el); } catch (e) { console.error(e); } }
  renderCollectionList();
}

/** Ré-affiche seulement la liste (après un changement de tri/filtre), sans toucher aux panneaux. */
function renderCollectionList() {
  const list = $('#collection-list');
  const items = state.collection;
  let shown = items;
  if (hooks.collectionTransform) try { shown = hooks.collectionTransform(items); } catch (e) { console.error(e); }
  list.innerHTML = !items.length
    ? '<p class="empty">Votre collection est vide.<br>Scannez une carte puis touchez « Ajouter à ma collection ».</p>'
    : shown.length ? shown.map((it) => cardRow(it.card, { qty: it.qty, delta: itemDelta(it), item: it })).join('')
    : '<p class="empty">Aucun élément ne correspond à ces filtres.</p>';
}

/** Petit graphique en ligne (SVG) pour le cours d'une carte. */
function lineChart(points) {
  if (points.length < 2) return '';
  const W = 320, H = 120, P = { l: 8, r: 8, t: 16, b: 22 };
  const vs = points.map((p) => p.v);
  let min = Math.min(...vs), max = Math.max(...vs);
  if (min === max) { min *= 0.9; max *= 1.1 || 1; }
  const x = (i) => P.l + (i * (W - P.l - P.r)) / (points.length - 1);
  const y = (v) => P.t + (1 - (v - min) / (max - min)) * (H - P.t - P.b);
  const up = vs[vs.length - 1] >= vs[0];
  const color = up ? 'var(--up)' : 'var(--down)';
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
  const every = Math.ceil(points.length / 6);
  const labels = points.map((p, i) => (i % every === 0 || i === points.length - 1)
    ? `<text x="${x(i)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle'}">${esc(p.label)}</text>` : '').join('');
  const dots = points.map((p, i) => `<circle cx="${x(i)}" cy="${y(p.v)}" r="3" fill="${color}"><title>${esc(p.label)} : ${eur(p.v)}</title></circle>`).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Évolution du prix">
    <path d="${d}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
    ${dots}${labels}
    <text x="${W - P.r}" y="11" text-anchor="end">${eur(max)}</text>
  </svg>`;
}

function openDetail(card) {
  const item = findItem(card);
  const priceRows = card.light
    ? '<tr><td class="none" colspan="2">Prix pas encore chargés (service de prix lent ou indisponible). <button type="button" class="btn" data-retry>Réessayer</button></td></tr>'
    : card.prices.length
    ? card.prices.map((p) => `<tr class="${p.main ? 'main' : ''}"><td>${esc(p.label)}</td><td>${eur(p.value)}</td></tr>`).join('')
    : '<tr><td class="none" colspan="2">Pas encore de prix Cardmarket pour cette version (souvent le cas des sorties très récentes). Ouvrez la fiche Cardmarket pour voir les offres.</td></tr>';

  const histPts = (item?.history || []).map((h) => ({ label: new Date(h.d).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' }), v: h.v }));
  const charts = [
    card.trend.length >= 2 ? `<div class="chart-wrap"><h3>Cours Cardmarket (moyennes de vente)</h3>${lineChart(card.trend)}</div>` : '',
    histPts.length >= 2 ? `<div class="chart-wrap"><h3>Votre suivi (à chaque actualisation)</h3>${lineChart(histPts)}</div>` : '',
  ].join('');

  $('#detail-body').innerHTML = `<div class="sheet-inner">
    <div class="sheet-top">
      <div>
        <h2>${esc(card.name)}</h2>
        <p>${esc(card.set || '')}${card.setCode ? ` (${esc(card.setCode)})` : ''}${card.number ? (card.priceFrom ? ' · ' : ' · n° ') + esc(card.number) : ''}${card.rarity ? ' · ' + esc(card.rarity) : ''}</p>
      </div>
      <button type="button" class="close" data-close aria-label="Fermer">✕</button>
    </div>
    <div class="detail-grid">
      ${safeImage(card.imageLarge) ? `<img src="${esc(safeImage(card.imageLarge))}" alt="${esc(card.name)}">` : `<div class="noimg big">${card.kind === 'sealed' ? '<span aria-hidden="true">▣</span>' : ''}</div>`}
      <div>
        <table class="prices"><tbody>${priceRows}</tbody></table>
        ${item ? `<p class="note">Dans votre collection : <span class="qty-ctrl"><button type="button" data-qty="-1" aria-label="Retirer un exemplaire">−</button><strong>${item.qty}</strong><button type="button" data-qty="1" aria-label="Ajouter un exemplaire">+</button></span></p>` : ''}
      </div>
    </div>
    ${detailSectionsHtml(card, item)}
    ${card.editions?.length ? `<details class="editions"><summary>${card.editions.length} édition${card.editions.length > 1 ? 's' : ''}</summary><ul>${card.editions.slice(0, 40).map((e) => `<li><span>${esc(e.name)}</span><span>${esc(e.code)} · ${esc(e.rarity)}</span></li>`).join('')}</ul></details>` : ''}
    ${charts}
    <div class="sheet-actions">
      <a class="btn" href="${esc(safeUrl(card.cardmarketUrl, card))}" target="_blank" rel="noopener noreferrer">Voir sur Cardmarket ↗</a>
      ${item ? '' : '<button type="button" class="btn primary" data-add>Ajouter à ma collection</button>'}
      ${card.editions ? '' : '<button type="button" class="btn ghost" data-editions>Toutes les éditions</button>'}
    </div>
    ${card.priceFrom ? '<p class="note">Yu-Gi-Oh! : prix de la réédition la moins chère sur Cardmarket. Une édition rare peut valoir bien plus : vérifiez le code d\'édition imprimé sur votre carte.</p>' : ''}
    <p class="note">Prix Cardmarket en euros${card.updatedAt ? `, mis à jour le ${esc(card.updatedAt)}` : ''}, via ${card.kind === 'sealed' ? 'le price guide Cardmarket' : PRICE_SOURCE[card.game]}. Vérifiez l'édition, la langue et l'état sur Cardmarket avant d'acheter ou de vendre.</p>
  </div>`;

  const dlg = $('#detail');
  dlg.setAttribute('aria-label', `Fiche : ${card.name}`);
  for (const sec of hooks.detailSections) {
    const el = $(`#detail-body [data-section="${CSS.escape(sec.id)}"]`);
    if (el) try { sec.bind?.(el, card, item, () => openDetail(card)); } catch (e) { console.error(e); }
  }
  // prix pas chargés (service lent) : on relance tout seul une fois
  if (card.light && !card.retried) {
    card.retried = true;
    setTimeout(() => { if (dlg.open) dlg.querySelector('[data-retry]')?.click(); }, 1200);
  }
  dlg.onclick = (e) => {
    if (e.target === dlg || e.target.closest('[data-close]')) return dlg.close();
    // la fiche est redessinée : le focus revient sur la commande équivalente (clavier, lecteur d'écran)
    if (e.target.closest('[data-add]')) { addToCollection(card); openDetail(card); $('#detail-body [data-qty="1"]')?.focus(); return; }
    const retry = e.target.closest('[data-retry]');
    if (retry) {
      retry.disabled = true; retry.textContent = 'Chargement…';
      refreshCard(card).then((full) => {
        if (!full) throw new Error('introuvable');
        const i = state.results.indexOf(card);
        if (i >= 0) { state.results[i] = full; renderResults($('#search-input').value, 'Carte reconnue'); }
        const item = findItem(full);
        if (item) { item.card = full; pushHistory(item, full.mainPrice); saveCollection(); }
        const b = state.batch.find((x) => x.key === keyOf(full));
        if (b) { b.card = full; saveBatch(); }
        openDetail(full);
      }).catch(() => { retry.disabled = false; retry.textContent = 'Réessayer'; });
      return;
    }
    if (e.target.closest('[data-editions]')) { dlg.close(); showView('scan'); if (card.game !== state.game) setGame(card.game); runSearch(card.name.replace(/ \(.*\)$/, '')); return; }
    const q = e.target.closest('[data-qty]');
    if (q) {
      const it = findItem(card);
      if (!it) return;
      it.qty += Number(q.dataset.qty);
      if (it.qty <= 0) state.collection = state.collection.filter((x) => x !== it);
      saveCollection();
      openDetail(card);
      ($(`#detail-body [data-qty="${q.dataset.qty}"]`) || $('#detail-body [data-add]'))?.focus();
    }
  };
  if (!dlg.open) dlg.showModal();
}

function detailSectionsHtml(card, item) {
  return [...hooks.detailSections].sort((a, b) => (a.order ?? 50) - (b.order ?? 50)).map((sec) => {
    try { const h = sec.render(card, item); return h ? `<section class="detail-section" data-section="${esc(sec.id)}">${h}</section>` : ''; }
    catch (e) { console.error(e); return ''; }
  }).join('');
}

/** Cote à jour d'une carte ou d'un produit : modules spécialisés d'abord (produits scellés…), puis les API. */
async function refreshCard(card) {
  const prov = hooks.priceProviders.find((p) => { try { return p.test(card); } catch { return false; } });
  if (prov) return prov.fetch(card);
  return fetchCard(card.game, card.id, card.imageId);
}

/* ---------------- Recherche ---------------- */

const setStatus = (msg) => { $('#scan-status').textContent = msg; };

async function runSearch(text) {
  text = text.trim();
  if (!text) return;
  if (text.length < 2) { setStatus('Tapez au moins 2 caractères.'); return; }
  $('#search-input').value = text;
  const seq = ++state.searchSeq;
  setStatus(`Recherche des prix pour « ${text} »…`);
  try {
    const results = await searchCards(state.game, text);
    if (seq !== state.searchSeq) return; // une recherche plus récente a été lancée
    state.results = results;
    setStatus(state.results.length ? 'Touchez la bonne version pour voir son cours.' : '');
    renderResults(text);
    if (state.results.length === 1) openDetail(state.results[0]);
  } catch (e) {
    if (seq !== state.searchSeq) return;
    console.error(e);
    state.results = [];
    renderResults('');
    setStatus(`Erreur : ${e.message}`);
  }
}

/* ---------------- Caméra & scan ---------------- */

/** Coupe la caméra (mode démo, appli en arrière-plan, nouvelle demande). */
function stopCamera() {
  state.stream?.getTracks().forEach((t) => t.stop());
  state.stream = null;
  state.track = null;
  $('#video').srcObject = null;
  $('#btn-torch').hidden = true;
}

function startDemoMode() {
  stopCamera();
  state.demoCtl?.stop();
  state.demo = true;
  state.demoCtl = startDemo($('#demo-canvas'), state.game);
  $('.camera').classList.add('live', 'demo');
  $('#btn-scan').disabled = false;
  scan.shownId = null;
  prepareBase().then(startAutoScan);
}

async function startCamera() {
  state.demoCtl?.stop(); state.demo = false; $('.camera').classList.remove('demo');
  stopCamera();
  if (!navigator.mediaDevices?.getUserMedia) {
    setStatus("La caméra n'est pas disponible ici (il faut une page en HTTPS). Importez une photo à la place.");
    return;
  }
  try {
    state.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false,
    });
    const video = $('#video');
    video.srcObject = state.stream;
    state.track = state.stream.getVideoTracks()[0];
    // mise au point continue (utile de près, dans le support) et lampe si le téléphone les propose
    const caps = state.track?.getCapabilities?.() || {};
    if (caps.focusMode?.includes('continuous')) state.track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
    $('#btn-torch').hidden = !caps.torch;
    $('#btn-torch').setAttribute('aria-pressed', 'false');
    await video.play();
    $('.camera').classList.add('live');
    $('#btn-scan').disabled = false;
    await prepareBase();
    startAutoScan();
  } catch (e) {
    console.error(e);
    setStatus("Accès à la caméra refusé. Autorisez-le dans le navigateur, ou importez une photo.");
  }
}

/** Source d'image active : la caméra, ou la table virtuelle du mode démo. */
function source() {
  if (state.demo) { const c = $('#demo-canvas'); return { el: c, w: c.width, h: c.height }; }
  const v = $('#video'); return { el: v, w: v.videoWidth, h: v.videoHeight };
}

/** Zone du cadre de visée en coordonnées de la source (gestion de object-fit: cover). */
function frameInVideo({ el, w: vw, h: vh }) {
  const vr = el.getBoundingClientRect();
  const fr = $('#frame').getBoundingClientRect();
  const scale = Math.max(vr.width / vw, vr.height / vh);
  const ox = (vr.width - vw * scale) / 2, oy = (vr.height - vh * scale) / 2;
  return [(fr.left - vr.left - ox) / scale, (fr.top - vr.top - oy) / scale, fr.width / scale, fr.height / scale];
}

/** Dessine le contour de la carte détectée par-dessus la vidéo. */
function drawQuad(quad, { zone = false } = {}) {
  const src = source(), cv = $('#overlay');
  const r = src.el.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(r.width * dpr)) { cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr); }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, r.width, r.height);
  $('.camera').classList.toggle('found', !!quad && !zone);
  if (!quad) return;
  const scale = Math.max(r.width / src.w, r.height / src.h);
  const ox = (r.width - src.w * scale) / 2, oy = (r.height - src.h * scale) / 2;
  ctx.beginPath();
  quad.forEach(([x, y], i) => ctx[i ? 'lineTo' : 'moveTo'](ox + x * scale, oy + y * scale));
  ctx.closePath();
  ctx.lineJoin = 'round';
  if (zone) { // zone mémorisée du mode support : contour discret en pointillés
    ctx.setLineDash([8, 6]); ctx.strokeStyle = 'rgba(242, 181, 68, 0.8)'; ctx.lineWidth = 2; ctx.stroke(); ctx.setLineDash([]);
    return;
  }
  ctx.fillStyle = 'rgba(92, 200, 160, 0.18)';
  ctx.strokeStyle = '#5cc8a0';
  ctx.lineWidth = 3;
  ctx.fill(); ctx.stroke();
}

/** Carte « légère » issue de la base, complétée ensuite par les prix. */
function cardFromMeta(game, [id, name, set, number, image]) {
  const imageId = game === 'yugioh' ? image.match(/(\d+)\.webp$/)?.[1] : undefined;
  if (game === 'yugioh') number = ''; // l'édition exacte n'est pas identifiable (même illustration)
  return { id, game, name, set, number, image, imageLarge: image, imageId, prices: [], mainPrice: null, trend: [], light: true,
    cardmarketUrl: `https://www.cardmarket.com/fr/${CM_GAME[game]}/Products/Search?searchString=${encodeURIComponent(name)}` };
}

const DEBUG = new URLSearchParams(location.search).has('debug');
const scan = { timer: null, busy: false, lastId: null, paused: false, shownId: null, misses: 0 };

/** Affiche les candidats et va chercher leurs prix. */
async function showMatches(matches, { auto } = {}) {
  const game = state.game;
  if (!matches.length) return;
  // on ne garde que les candidats crédibles et proches du meilleur
  const good = matches.filter((m) => m.score <= MAYBE && m.score <= matches[0].score + 35);
  if (!good.length) {
    setStatus("Carte non reconnue. Cadrez toute la carte, à plat, sans reflet — ou tapez son nom.");
    return;
  }
  // une même illustration peut exister dans plusieurs extensions : on garde l'ordre des scores
  const seq = ++state.searchSeq;
  state.results = good.map((m) => cardFromMeta(game, m.meta));
  const sure = good[0].score <= SURE;
  setStatus(sure ? `Reconnu : ${good[0].meta[1]}` : 'Plusieurs cartes possibles : touchez la bonne.');
  $('#search-input').value = good[0].meta[1];
  renderResults(good[0].meta[1], sure ? 'Carte reconnue' : 'Cartes possibles');
  // prix (en parallèle, pour les premières)
  const top = state.results.slice(0, 4);
  await Promise.all(top.map(async (c, i) => {
    try {
      const full = await fetchCard(game, c.id, c.imageId);
      if (full && seq === state.searchSeq) { state.results[i] = full; renderResults(good[0].meta[1], sure ? 'Carte reconnue' : 'Cartes possibles'); }
    } catch (e) { console.warn(e); }
  }));
  if (sure && auto && seq === state.searchSeq && !$('#detail').open) {
    if (!state.demo) navigator.vibrate?.(60);
    openDetail(state.results[0]);
    if (state.demo) setTimeout(() => $('#detail').open && $('#detail').close(), 2600); // la démo enchaîne seule
  }
}

async function scanOnce({ auto = false } = {}) {
  const src = source();
  if (scan.busy || !src.w) return;
  scan.busy = true;
  try {
    await loadBase(state.game);
    const zone = auto && state.support ? state.zone : null;
    const { hashes, quad } = analyze(src.el, src.w, src.h, frameInVideo(src), zone);
    drawQuad(quad || zone, { zone: !quad });
    const game = state.game;
    const matches = await recognize(game, hashes);
    if (game !== state.game) return; // jeu changé pendant l'analyse
    const best = matches[0];
    if (DEBUG) console.log('[scan]', quad ? 'bords' : 'cadre', best?.meta[1], best?.score, 'affichée:', scan.shownId, 'ratés:', scan.misses);
    if (auto) {
      // la carte déjà affichée est encore devant la caméra : on attend qu'elle sorte du cadre
      if (!best || best.score > SURE) { if (++scan.misses >= 3) scan.shownId = null; }
      else scan.misses = 0;
      if (best && best.meta[0] === scan.shownId) return;
      // en continu : on n'ouvre que si la même carte est vue deux fois de suite (ou très sûre)
      const stable = best && best.score <= SURE && (best.meta[0] === scan.lastId || best.score <= SURE - 30);
      scan.lastId = best && best.score <= SURE ? best.meta[0] : null;
      if (!stable) return;
      scan.lastId = null;
      scan.shownId = best.meta[0];
      if (state.support) { // rafale : pas de fiche, la carte rejoint la pile et le scan continue
        if (quad) state.zone = quad;
        addToBatch(best.meta);
        return;
      }
      pauseAutoScan();
    }
    await showMatches(matches, { auto });
  } catch (e) {
    console.error(e);
    setStatus(`Erreur : ${e.message}`);
  } finally {
    scan.busy = false;
  }
}

/* ---------------- Mode support : pile « rafale » ---------------- */

function saveBatch() { if (!state.demo && !DEMO_URL) store(BATCH_KEY, state.batch); renderBatch(); }

function renderBatch() {
  const total = state.batch.reduce((s, it) => s + (it.card.mainPrice || 0) * it.qty, 0);
  const count = state.batch.reduce((s, it) => s + it.qty, 0);
  $('#batch-total').textContent = eur(total);
  $('#batch-count').textContent = `${count} carte${count > 1 ? 's' : ''}`;
  $('#btn-batch-add').disabled = !count;
  $('#btn-batch-clear').disabled = !count;
  $('#batch-list').innerHTML = count
    ? state.batch.map((it) => cardRow(it.card, { qty: it.qty })).join('')
    : '<p class="empty">Glissez les cartes une à une sous le téléphone : chacune est reconnue et s\'ajoute ici avec son prix.</p>';
}

async function addToBatch(meta) {
  const game = state.game;
  const card = cardFromMeta(game, meta);
  let it = state.batch.find((x) => x.key === keyOf(card));
  if (it) it.qty += 1;
  else { it = { key: keyOf(card), card, qty: 1 }; state.batch.unshift(it); }
  saveBatch();
  if (!state.demo) navigator.vibrate?.(40);
  $('.camera').classList.remove('added'); void $('.camera').offsetWidth; $('.camera').classList.add('added');
  setStatus(`Ajoutée à la rafale : ${card.name}`);
  if (!it.card.light) return;
  try {
    const full = await fetchCard(game, card.id, card.imageId);
    if (full) { it.card = full; saveBatch(); setStatus(`Ajoutée : ${full.name} · ${eur(full.mainPrice)}`); }
  } catch (e) { console.warn(e); }
}

function setSupport(on) {
  state.support = on;
  if (!state.demo && !DEMO_URL) store('cardscan.support', on ? '1' : '0');
  state.zone = null;
  scan.shownId = null;
  $('#btn-support').setAttribute('aria-pressed', String(on));
  document.body.classList.toggle('support', on);
  $('#batch').hidden = !on;
  $('.hint').textContent = on ? 'Mode support : glissez les cartes une à une' : 'Montrez la carte, même de travers : ses bords sont détectés';
  if (on) renderBatch();
  if (state.stream || state.demo) setStatus(on ? 'Mode support : chaque carte reconnue rejoint la rafale, sans ouvrir de fiche.' : '');
}

function startAutoScan() {
  clearInterval(scan.timer);
  scan.paused = false;
  drawQuad(null);
  scan.timer = setInterval(() => { if (!$('#detail').open && document.visibilityState === 'visible' && $('#view-scan').classList.contains('active')) scanOnce({ auto: true }); }, 700);
}
function pauseAutoScan() { clearInterval(scan.timer); scan.paused = true; }

function scanVideo() {
  $('#btn-scan').classList.add('busy');
  scanOnce().finally(() => $('#btn-scan').classList.remove('busy'));
}

function scanFile(file) {
  if (!file) return;
  if (file.type && !file.type.startsWith('image/')) { setStatus("Ce fichier n'est pas une image."); return; }
  const img = new Image();
  img.onload = async () => {
    // Photo importée : on suppose la carte à peu près plein cadre
    try {
      setStatus('Analyse de la photo…');
      await loadBase(state.game, setStatus);
      const w = img.naturalWidth, h = img.naturalHeight;
      // bords détectés automatiquement ; sinon on suppose la carte plein cadre
      const { hashes, quad } = analyze(img, w, h, [0, 0, w, h]);
      // la carte peut remplir toute la photo (scan, image du web) : un faux contour ne doit pas l'emporter
      if (quad) hashes.push(...hashesOf(img, 0, 0, w, h));
      await showMatches(await recognize(state.game, hashes));
    } catch (e) { setStatus(`Erreur : ${e.message}`); }
    URL.revokeObjectURL(img.src);
  };
  img.onerror = () => { setStatus("Ce fichier n'est pas une image lisible."); URL.revokeObjectURL(img.src); };
  img.src = URL.createObjectURL(file);
}

async function prepareBase() {
  try {
    await loadBase(state.game, setStatus);
    if (state.stream || state.demo) setStatus(state.demo ? 'Démo : les cartes sont détectées et reconnues en direct.' : 'Montrez une carte : ses bords sont détectés et elle est reconnue automatiquement.');
    else setStatus('');
  } catch (e) { setStatus(`Erreur : ${e.message}`); }
}

/* ---------------- Actualisation des cotes ---------------- */

async function refreshPrices() {
  const btn = $('#btn-refresh');
  if (!state.collection.length) return;
  btn.disabled = true;
  let done = 0, failed = 0, updated = 0;
  for (const item of state.collection) {
    btn.textContent = `Actualisation ${++done}/${state.collection.length}…`;
    try {
      const fresh = await refreshCard(item.card);
      if (fresh) { item.card = fresh; pushHistory(item, fresh.mainPrice); updated++; } else failed++; // introuvable (produit retiré…)
    } catch { failed++; }
    await new Promise((r) => setTimeout(r, 120)); // politesse envers les API
  }
  saveCollection();
  emit('prices:refreshed', { updated, failed });
  btn.disabled = false;
  btn.textContent = failed ? `Actualisé (${failed} échec${failed > 1 ? 's' : ''})` : 'Cotes à jour ✓';
  setTimeout(() => { btn.textContent = 'Actualiser les cotes'; }, 2500);
}

/* ---------------- Navigation & évènements ---------------- */

function setGame(game) {
  if (!isGame(game) || (game === state.game && state.results.length)) return;
  state.game = game;
  if (!state.demo && !DEMO_URL) store('cardscan.game', game); // la démo ne touche pas au choix de l'utilisateur
  state.zone = null;
  state.searchSeq++; // les réponses en cours pour l'ancien jeu seront ignorées
  emit('game:change', { game });
  document.querySelectorAll('.game-switch [data-game]').forEach((b) => {
    const on = b.dataset.game === game;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', String(on));
  });
  state.results = [];
  renderResults('');
  $('#search-input').value = '';
  if (state.stream || state.demo) prepareBase();
  if (state.demo) startDemoMode(); // relance la table virtuelle avec les cartes du jeu choisi
}

function showView(name) {
  document.querySelectorAll('main > .view').forEach((v) => v.classList.toggle('active', v.id === `view-${name}`));
  document.querySelectorAll('.tabbar [data-view]').forEach((b) => {
    b.classList.toggle('active', b.dataset.view === name);
    b.setAttribute('aria-current', b.dataset.view === name ? 'page' : 'false');
  });
  // le sélecteur de jeu et la caméra ne servent qu'au scanner
  document.body.dataset.view = name;
  const v = hooks.views.find((x) => x.id === name);
  if (v) try { v.show?.($(`#view-${name}`)); } catch (e) { console.error(e); }
  emit('view:show', { id: name });
  window.scrollTo(0, 0);
}

/** Onglets ajoutés par les modules : une section dans <main> et un bouton dans la barre du bas. */
function mountViews() {
  for (const v of hooks.views) {
    const sec = document.createElement('section');
    sec.id = `view-${v.id}`; sec.className = 'view'; sec.setAttribute('aria-label', v.label);
    $('main').appendChild(sec);
    const b = document.createElement('button');
    b.type = 'button'; b.dataset.view = v.id;
    b.innerHTML = `${v.icon || ''}<span>${esc(v.label)}</span>`;
    $('.tabbar').appendChild(b);
    try { v.mount(sec); } catch (e) { console.error(e); }
  }
}

document.querySelectorAll('.game-switch [data-game]').forEach((b) => b.addEventListener('click', () => setGame(b.dataset.game)));
$('.tabbar').addEventListener('click', (e) => { const b = e.target.closest('[data-view]'); if (b) showView(b.dataset.view); });
$('#btn-start-cam').addEventListener('click', startCamera);
$('#btn-demo').addEventListener('click', startDemoMode);
$('#btn-scan').addEventListener('click', scanVideo);
$('#file-input').addEventListener('change', (e) => { scanFile(e.target.files[0]); e.target.value = ''; }); // même fichier réimportable
$('#search-form').addEventListener('submit', (e) => { e.preventDefault(); runSearch($('#search-input').value); });
$('#btn-refresh').addEventListener('click', refreshPrices);
$('#detail').addEventListener('close', () => { if ((state.stream || state.demo) && scan.paused) setTimeout(startAutoScan, state.demo ? 400 : 1200); });
$('#results').addEventListener('click', (e) => {
  const row = e.target.closest('.card-row');
  const card = row && state.results.find((c) => keyOf(c) === row.dataset.key);
  if (card) openDetail(card);
});
$('#btn-support').addEventListener('click', () => setSupport(!state.support));
$('#btn-torch').addEventListener('click', () => {
  const on = $('#btn-torch').getAttribute('aria-pressed') !== 'true';
  state.track?.applyConstraints({ advanced: [{ torch: on }] })
    .then(() => $('#btn-torch').setAttribute('aria-pressed', String(on))).catch(() => {});
});
$('#btn-batch-add').addEventListener('click', () => {
  let n = 0;
  for (const it of state.batch) for (let i = 0; i < it.qty; i++, n++) addToCollection(it.card);
  state.batch = []; saveBatch();
  setStatus(`${n} carte${n > 1 ? 's' : ''} ajoutée${n > 1 ? 's' : ''} à la collection.`);
});
$('#btn-batch-clear').addEventListener('click', () => {
  if (state.batch.length && !confirm('Vider la rafale ?')) return;
  state.batch = []; saveBatch();
});
$('#batch-list').addEventListener('click', (e) => {
  const row = e.target.closest('.card-row');
  const it = row && state.batch.find((x) => x.key === row.dataset.key);
  if (it) openDetail(it.card);
});
// caméra coupée quand l'appli passe en arrière-plan, relancée au retour
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && state.stream) { stopCamera(); state.resumeCamera = true; }
  else if (document.visibilityState === 'visible' && state.resumeCamera) { state.resumeCamera = false; startCamera(); }
});
$('#collection-list').addEventListener('click', (e) => {
  const row = e.target.closest('.card-row');
  const item = row && state.collection.find((it) => it.key === row.dataset.key);
  if (item) openDetail(item.card);
});

Object.assign(app, {
  state, openDetail, addToCollection, findItem, saveCollection, removeItem, refreshCard, searchCards,
  showView, setStatus: (m) => setStatus(m), setGame, cardRow, lineChart, loadBase, pushHistory, renderCollection, renderCollectionList,
});
initFeatures(app);
mountViews();

if (isGame(params.get('game'))) state.game = params.get('game');
setGame(state.game);
renderCollection();
setSupport(state.support);
if (DEMO_URL) startDemoMode();

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
