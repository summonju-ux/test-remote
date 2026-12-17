import { searchCards, fetchCard } from './api.js';
import { cropForOcr, readName, getWorker } from './ocr.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = (v) => (v === null || v === undefined ? '—' : new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' }).format(v));
const GAME_LABEL = { pokemon: 'Pokémon', magic: 'Magic' };
const STORE_KEY = 'cardscan.collection.v1';

const state = {
  game: localStorage.getItem('cardscan.game') || 'pokemon',
  results: [],
  collection: JSON.parse(localStorage.getItem(STORE_KEY) || '[]'),
  stream: null,
  searchSeq: 0, // seule la dernière recherche lancée a le droit d'afficher ses résultats
};

/* ---------------- Collection (stockée sur le téléphone) ---------------- */

const keyOf = (card) => `${card.game}:${card.id}`;
const today = () => new Date().toISOString().slice(0, 10);
function saveCollection() {
  localStorage.setItem(STORE_KEY, JSON.stringify(state.collection));
  renderCollection();
}
function findItem(card) { return state.collection.find((it) => it.key === keyOf(card)); }
function pushHistory(item, value) {
  if (value === null || value === undefined) return;
  const d = today();
  const last = item.history[item.history.length - 1];
  if (last && last.d === d) last.v = value; else item.history.push({ d, v: value });
  if (item.history.length > 365) item.history.shift();
}
function addToCollection(card) {
  let item = findItem(card);
  if (item) item.qty += 1;
  else {
    item = { key: keyOf(card), card, qty: 1, addedAt: Date.now(), history: [] };
    state.collection.unshift(item);
  }
  item.card = card;
  pushHistory(item, card.mainPrice);
  saveCollection();
  return item;
}

/* ---------------- Rendu ---------------- */

function cardRow(card, { qty, delta } = {}) {
  const img = card.image ? `<img src="${esc(card.image)}" alt="" loading="lazy">` : '<div class="noimg"></div>';
  const deltaHtml = delta ? `<small class="${delta > 0 ? 'up' : 'down'}">${delta > 0 ? '▲' : '▼'} ${Math.abs(delta).toFixed(1)} %</small>`
    : `<small>${esc(GAME_LABEL[card.game])}</small>`;
  return `<button type="button" class="card-row" data-key="${esc(keyOf(card))}">
    ${img}
    <span class="meta">
      <span class="name">${esc(card.name)}${qty > 1 ? `<span class="qty">×${qty}</span>` : ''}</span>
      <span class="set">${esc(card.set || '')}${card.number ? ' · ' + esc(card.number) : ''}${card.rarity ? ' · ' + esc(card.rarity) : ''}</span>
    </span>
    <span class="price">${eur(card.mainPrice)}${deltaHtml}</span>
  </button>`;
}

function renderResults(query) {
  const box = $('#results');
  if (!state.results.length) {
    box.innerHTML = query ? `<p class="empty">Aucune carte trouvée pour « ${esc(query)} ».<br>Corrigez le nom ci-dessus ou changez de jeu.</p>` : '';
    return;
  }
  box.innerHTML = `<h2>${state.results.length} version${state.results.length > 1 ? 's' : ''} de « ${esc(query)} »</h2>`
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
  const total = items.reduce((s, it) => s + (it.card.mainPrice || 0) * it.qty, 0);
  const count = items.reduce((s, it) => s + it.qty, 0);
  $('#collection-total').textContent = eur(total);
  $('#collection-count').textContent = `${count} carte${count > 1 ? 's' : ''}`;
  $('#badge').textContent = count ? String(count) : '';
  list.innerHTML = items.length
    ? items.map((it) => cardRow(it.card, { qty: it.qty, delta: itemDelta(it) })).join('')
    : '<p class="empty">Votre collection est vide.<br>Scannez une carte puis touchez « Ajouter à ma collection ».</p>';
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
  const priceRows = card.prices.length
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
        <p>${esc(card.set || '')}${card.setCode ? ` (${esc(card.setCode)})` : ''}${card.number ? ' · n° ' + esc(card.number) : ''}${card.rarity ? ' · ' + esc(card.rarity) : ''}</p>
      </div>
      <button type="button" class="close" data-close aria-label="Fermer">✕</button>
    </div>
    <div class="detail-grid">
      ${card.imageLarge ? `<img src="${esc(card.imageLarge)}" alt="${esc(card.name)}">` : '<div></div>'}
      <div>
        <table class="prices"><tbody>${priceRows}</tbody></table>
        ${item ? `<p class="note">Dans votre collection : <span class="qty-ctrl"><button type="button" data-qty="-1" aria-label="Retirer un exemplaire">−</button><strong>${item.qty}</strong><button type="button" data-qty="1" aria-label="Ajouter un exemplaire">+</button></span></p>` : ''}
      </div>
    </div>
    ${charts}
    <div class="sheet-actions">
      <a class="btn" href="${esc(card.cardmarketUrl)}" target="_blank" rel="noopener">Voir sur Cardmarket ↗</a>
      ${item ? '' : '<button type="button" class="btn primary" data-add>Ajouter à ma collection</button>'}
    </div>
    <p class="note">Prix Cardmarket en euros${card.updatedAt ? `, mis à jour le ${esc(card.updatedAt)}` : ''}, via ${card.game === 'magic' ? 'Scryfall' : 'pokemontcg.io'}. Vérifiez l'édition, la langue et l'état sur Cardmarket avant d'acheter ou de vendre.</p>
  </div>`;

  const dlg = $('#detail');
  dlg.onclick = (e) => {
    if (e.target === dlg || e.target.closest('[data-close]')) return dlg.close();
    if (e.target.closest('[data-add]')) { addToCollection(card); openDetail(card); return; }
    const q = e.target.closest('[data-qty]');
    if (q) {
      const it = findItem(card);
      it.qty += Number(q.dataset.qty);
      if (it.qty <= 0) state.collection = state.collection.filter((x) => x !== it);
      saveCollection();
      openDetail(card);
    }
  };
  if (!dlg.open) dlg.showModal();
}

/* ---------------- Recherche ---------------- */

const setStatus = (msg) => { $('#scan-status').textContent = msg; };

async function runSearch(text) {
  text = text.trim();
  if (!text) return;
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

async function startCamera() {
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
    await video.play();
    $('.camera').classList.add('live');
    $('#btn-scan').disabled = false;
    setStatus('Cadrez la carte puis appuyez sur le bouton.');
    getWorker().catch(() => {}); // préchargement du moteur OCR
  } catch (e) {
    console.error(e);
    setStatus("Accès à la caméra refusé. Autorisez-le dans le navigateur, ou importez une photo.");
  }
}

/** Zone de la bande « nom » en coordonnées de la vidéo (gestion de object-fit: cover). */
function nameBandInVideo(video) {
  const vr = video.getBoundingClientRect();
  const fr = $('#frame').getBoundingClientRect();
  const vw = video.videoWidth, vh = video.videoHeight;
  const scale = Math.max(vr.width / vw, vr.height / vh);
  const ox = (vr.width - vw * scale) / 2, oy = (vr.height - vh * scale) / 2;
  const toV = (px, py) => [(px - vr.left - ox) / scale, (py - vr.top - oy) / scale];
  const [x0, y0] = toV(fr.left + fr.width * 0.03, fr.top + fr.height * 0.015);
  const [x1, y1] = toV(fr.left + fr.width * 0.82, fr.top + fr.height * 0.125);
  const sx = Math.max(0, x0), sy = Math.max(0, y0);
  return [sx, sy, Math.min(vw, x1) - sx, Math.min(vh, y1) - sy];
}

function ocrProgress(m) {
  if (m.status === 'recognizing text') setStatus(`Lecture du nom… ${Math.round(m.progress * 100)} %`);
  else if (/load|initializ/.test(m.status)) setStatus('Chargement du moteur de lecture (première fois seulement)…');
}

async function scanFrom(source, region, singleLine) {
  const btn = $('#btn-scan');
  btn.classList.add('busy');
  try {
    setStatus('Lecture du nom…');
    const canvas = cropForOcr(source, ...region, $('#canvas'));
    const { name, raw } = await readName(canvas, { singleLine, onProgress: ocrProgress });
    if (!name) {
      setStatus("Nom illisible. Rapprochez la carte, évitez les reflets, ou tapez le nom.");
      console.info('OCR brut :', raw);
      return;
    }
    await runSearch(name);
  } catch (e) {
    console.error(e);
    setStatus(`Erreur : ${e.message}`);
  } finally {
    btn.classList.remove('busy');
  }
}

function scanVideo() {
  const video = $('#video');
  if (!video.videoWidth) return;
  scanFrom(video, nameBandInVideo(video), true);
}

function scanFile(file) {
  if (!file) return;
  const img = new Image();
  img.onload = () => {
    // Photo importée : on suppose la carte à peu près plein cadre ; on lit le haut de l'image.
    const w = img.naturalWidth, h = img.naturalHeight;
    scanFrom(img, [0, 0, w, Math.round(h * 0.18)], false).finally(() => URL.revokeObjectURL(img.src));
  };
  img.src = URL.createObjectURL(file);
}

/* ---------------- Actualisation des cotes ---------------- */

async function refreshPrices() {
  const btn = $('#btn-refresh');
  if (!state.collection.length) return;
  btn.disabled = true;
  let done = 0, failed = 0;
  for (const item of state.collection) {
    btn.textContent = `Actualisation ${++done}/${state.collection.length}…`;
    try {
      const fresh = await fetchCard(item.card.game, item.card.id);
      if (fresh) { item.card = fresh; pushHistory(item, fresh.mainPrice); }
    } catch { failed++; }
    await new Promise((r) => setTimeout(r, 120)); // politesse envers les API
  }
  saveCollection();
  btn.disabled = false;
  btn.textContent = failed ? `Actualisé (${failed} échec${failed > 1 ? 's' : ''})` : 'Cotes à jour ✓';
  setTimeout(() => { btn.textContent = 'Actualiser les cotes'; }, 2500);
}

/* ---------------- Navigation & évènements ---------------- */

function setGame(game) {
  if (game === state.game && state.results.length) return;
  state.game = game;
  localStorage.setItem('cardscan.game', game);
  document.querySelectorAll('[data-game]').forEach((b) => {
    const on = b.dataset.game === game;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', String(on));
  });
  const q = $('#search-input').value.trim();
  state.results = [];
  renderResults('');
  if (q) runSearch(q);
}

function showView(name) {
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${name}`));
  document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
}

document.querySelectorAll('[data-game]').forEach((b) => b.addEventListener('click', () => setGame(b.dataset.game)));
document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));
$('#btn-start-cam').addEventListener('click', startCamera);
$('#btn-scan').addEventListener('click', scanVideo);
$('#file-input').addEventListener('change', (e) => scanFile(e.target.files[0]));
$('#search-form').addEventListener('submit', (e) => { e.preventDefault(); runSearch($('#search-input').value); });
$('#btn-refresh').addEventListener('click', refreshPrices);
$('#results').addEventListener('click', (e) => {
  const row = e.target.closest('.card-row');
  const card = row && state.results.find((c) => keyOf(c) === row.dataset.key);
  if (card) openDetail(card);
});
$('#collection-list').addEventListener('click', (e) => {
  const row = e.target.closest('.card-row');
  const item = row && state.collection.find((it) => it.key === row.dataset.key);
  if (item) openDetail(item.card);
});

setGame(state.game);
renderCollection();

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
