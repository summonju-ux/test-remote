// Panneau « Importer depuis une autre appli » du menu ⋯ de la collection (enregistré par portfolio.js).
// Parcours : fichier CSV ou liste collée -> format détecté -> aperçu (lignes reconnues / à vérifier)
// -> recherche des cartes (progression, annulable) -> ajout en fusion (quantités cumulées) -> récapitulatif,
// lignes non trouvées téléchargeables, annulation possible.
import { $, esc, eur, keyOf, GAME_LABEL, GAMES, isGame, today, CONDITIONS } from '../core.js';
import { MAX_FILE, MAX_TEXT, MAX_ROWS, parseImport, guessGame } from './import-parse.js';
import { resolveRows, versionsFor } from './import-resolve.js';
import { cleanGraded } from './grading.js';

const LIST_MAX = 60;  // lignes détaillées à l'écran (le fichier téléchargeable contient tout)
let app;
let st = { stage: 'idle' }; // idle | parsed | resolving | resolved | done
let pasteOpen = false;
let ctl = null;

const CHEV = '<svg class="dsec__chev" aria-hidden="true" viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg>';
const plural = (n, one, many = `${one}s`) => `${n} ${n > 1 ? many : one}`;
const panel = () => $('#collection-panels [data-panel="pf-import"]');
const qtySum = (rows) => rows.reduce((s, r) => s + r.qty, 0);

/* ---------------- Rendu ---------------- */

function gameSelect(id, selected) {
  return `<select id="${id}" data-imp-game>${GAMES.map((g) => `<option value="${g}"${g === selected ? ' selected' : ''}>${esc(GAME_LABEL[g])}</option>`).join('')}</select>`;
}

function issueList(list, title) {
  if (!list.length) return '';
  const shown = list.slice(0, LIST_MAX).map((x) => `<li><span class="imp-line">l. ${x.line ?? x.row?.line}</span> ${esc(x.raw ?? x.row?.raw ?? '')}<small>${esc(x.reason)}</small></li>`).join('');
  return `<details class="imp-det"><summary><span>${esc(title)}</span>${CHEV}</summary><ul class="imp-list">${shown}</ul>
    ${list.length > LIST_MAX ? `<p class="pf-hint">… et ${list.length - LIST_MAX} autres (dans le fichier téléchargeable).</p>` : ''}</details>`;
}

function introHtml() {
  return `<h3 class="pf-title" id="imp-h">Importer depuis une autre appli</h3>
    <p class="pf-hint">Fichier CSV exporté de ManaBox, Dragon Shield, Delver Lens, Moxfield, Archidekt, Collectr ou TCG Collector, ou une liste de cartes. Les cartes s'ajoutent à votre collection (quantités cumulées).</p>`;
}

function idleHtml() {
  return `${introHtml()}
    <div class="pf-actions">
      <label class="btn pf-file">Choisir un fichier…
        <input type="file" accept=".csv,.txt,.tsv,text/csv,text/plain" data-imp-file class="visually-hidden"></label>
      <button type="button" class="btn btn--ghost" data-imp="paste" aria-expanded="${pasteOpen}" aria-controls="imp-paste">Coller une liste</button>
    </div>
    <div class="imp-paste" id="imp-paste"${pasteOpen ? '' : ' hidden'}>
      <label for="imp-text" class="imp-label">Une carte par ligne</label>
      <textarea id="imp-text" rows="5" maxlength="${MAX_TEXT}" spellcheck="false" autocomplete="off"
        placeholder="4 Lightning Bolt (M10) 146&#10;2x Charizard Base Set 4/102&#10;Dracaufeu"></textarea>
      <div class="imp-row">
        <label for="imp-text-game" class="imp-label">Jeu</label>
        ${gameSelect('imp-text-game', app.state.game)}
        <button type="button" class="btn" data-imp="read-text">Lire la liste</button>
      </div>
    </div>`;
}

function parsedHtml() {
  const p = st.parsed;
  const n = p.rows.length;
  const needGame = !p.game && !p.multiGame;
  const games = p.multiGame ? [...new Set(p.rows.map((r) => r.game))].map((g) => GAME_LABEL[g]).join(', ') : '';
  return `${introHtml()}
    <div class="pf-preview imp-box">
      <p class="imp-format"><span class="imp-k">Format détecté</span> <strong>${esc(p.label)}</strong>${p.game ? ` · ${esc(GAME_LABEL[p.game])}` : ''}${games ? ` · ${esc(games)}` : ''}</p>
      <p class="imp-counts"><strong>${plural(n, 'ligne reconnue', 'lignes reconnues')}</strong> (${plural(qtySum(p.rows), 'carte')})${p.issues.length ? ` · <span class="down">${plural(p.issues.length, 'ligne à vérifier', 'lignes à vérifier')}</span>, ignorée${p.issues.length > 1 ? 's' : ''}` : ''}</p>
      ${p.truncated ? `<p class="pf-hint">Fichier très long : seules les ${MAX_ROWS.toLocaleString('fr-FR')} premières lignes sont lues.</p>` : ''}
      ${p.rows.some((r) => r.priceOtherCurrency) ? '<p class="pf-hint">Prix d\'achat dans une autre devise que l\'euro : ils ne seront pas repris.</p>' : ''}
      ${issueList(p.issues, `Lignes à vérifier (${p.issues.length})`)}
      ${needGame ? `<div class="imp-row"><label for="imp-game" class="imp-label">Jeu de ces cartes</label>${gameSelect('imp-game', st.game)}</div>` : ''}
      <p class="pf-hint">La recherche interroge les services de prix carte par carte${p.game === 'magic' || p.rows.some((r) => r.game === 'magic') ? ' (Magic : par lots de 75)' : ''} : comptez quelques minutes pour une grande collection.</p>
      <div class="pf-actions">
        <button type="button" class="btn primary" data-imp="resolve"${n ? '' : ' disabled'}>Rechercher les cartes</button>
        <button type="button" class="btn ghost" data-imp="reset">Annuler</button>
      </div>
    </div>`;
}

function resolvingHtml() {
  const { done = 0, total = 1, label = '' } = st.progress || {};
  return `${introHtml()}
    <div class="pf-preview imp-box" aria-busy="true">
      <p class="imp-counts"><strong>Recherche des cartes…</strong></p>
      <progress class="imp-progress" max="${total}" value="${done}" data-imp-bar aria-labelledby="imp-prog-text"></progress>
      <p class="imp-prog" id="imp-prog-text" data-imp-prog>${progressText(done, total, label)}</p>
      <div class="pf-actions"><button type="button" class="btn" data-imp="cancel">Arrêter</button></div>
    </div>`;
}
const progressText = (done, total, label) => `${done} sur ${total}${label ? ` · ${esc(label)}` : ''}`;

/** Ligne « à vérifier » : version retenue, bouton « Choisir la version » et, s'il est ouvert, les versions possibles. */
function approxLine(x) {
  const i = st.res.results.indexOf(x);
  const c = x.card;
  const v = st.versions?.[i];
  const open = st.picking === i;
  let pick = '';
  if (open) {
    if (!v || v.loading) pick = '<p class="pf-hint imp-pick__msg">Recherche des versions…</p>';
    else if (v.error) pick = `<p class="pf-msg down imp-pick__msg">${esc(v.error)}</p>`;
    else if (!v.list.length) pick = '<p class="pf-hint imp-pick__msg">Aucune autre version trouvée.</p>';
    else {
      pick = `<ul class="imp-pick" aria-label="Versions de ${esc(x.row.name)}">${v.list.map((o, j) => `<li><button type="button" class="imp-pick__btn" data-imp-choose="${i}:${j}"${o.id === c.id ? ' aria-current="true"' : ''}>
          <span>${esc(o.set || '')}${o.number ? ` · ${esc(o.number)}` : ''}</span>
          <small>${esc(o.nameFr || o.name)}${Number.isFinite(o.mainPrice) ? ` · ${esc(eur(o.mainPrice))}` : ''}</small></button></li>`).join('')}</ul>`;
    }
  }
  return `<li><span class="imp-line">l. ${x.row.line}</span> ${esc(x.row.raw)}<small>retenue : ${esc(c.name)}${c.set ? ` · ${esc(c.set)}` : ''}${c.number ? ` · ${esc(c.number)}` : ''}</small>
    <button type="button" class="btn btn--sm imp-pick__open" data-imp-pick="${i}" aria-expanded="${open}">Choisir la version</button>${pick}</li>`;
}

function resolvedHtml() {
  const r = st.res;
  const exact = r.results.filter((x) => !x.approx), approx = r.results.filter((x) => x.approx);
  const notFound = [...r.missing, ...st.parsed.issues.map((x) => ({ row: { line: x.line, raw: x.raw }, reason: x.reason }))];
  const prices = r.results.some((x) => Number.isFinite(x.row.buyPrice));
  const n = st.withApprox ? r.results.length : exact.length;
  const cards = qtySum((st.withApprox ? r.results : exact).map((x) => x.row));
  return `${introHtml()}
    <div class="pf-preview imp-box">
      ${r.stopped ? `<p class="imp-stop">${esc(r.stopped)}</p>` : ''}
      <ul class="imp-sum">
        <li><strong>${exact.length}</strong> sûre${exact.length > 1 ? 's' : ''}</li>
        <li><strong>${approx.length}</strong> à vérifier <small>(version à choisir)</small></li>
        <li class="${r.missing.length ? 'down' : ''}"><strong>${r.missing.length}</strong> non trouvée${r.missing.length > 1 ? 's' : ''}</li>
      </ul>
      ${approx.length ? `<details class="imp-det"${st.picking !== undefined && st.picking !== null || st.approxOpen ? ' open' : ''} data-imp-approx><summary><span>À vérifier (${approx.length})</span>${CHEV}</summary><ul class="imp-list">${approx.slice(0, LIST_MAX).map(approxLine).join('')}</ul>${approx.length > LIST_MAX ? `<p class="pf-hint">… et ${approx.length - LIST_MAX} autres.</p>` : ''}</details>` : ''}
      ${issueList(r.missing.map((x) => ({ line: x.row.line, raw: x.row.raw, reason: x.reason })), `Non trouvées (${r.missing.length})`)}
      <div class="imp-opts">
        ${approx.length ? `<label class="imp-check"><input type="checkbox" data-imp-opt="approx"${st.withApprox ? ' checked' : ''}> Ajouter aussi ${approx.length > 1 ? `les ${approx.length} cartes` : 'la carte'} à vérifier (version peut-être différente)</label>` : ''}
        ${prices ? `<label class="imp-check"><input type="checkbox" data-imp-opt="prices"${st.withPrices ? ' checked' : ''}> Reprendre les prix d'achat (en euros)</label>` : ''}
      </div>
      <div class="pf-actions">
        <button type="button" class="btn primary" data-imp="apply"${n ? '' : ' disabled'}>Ajouter ${plural(cards, 'carte')} à la collection</button>
        ${notFound.length ? `<button type="button" class="btn" data-imp="download">${notFound.length > 1 ? `Télécharger les ${notFound.length} lignes non importées` : 'Télécharger la ligne non importée'}</button>` : ''}
        <button type="button" class="btn ghost" data-imp="reset">Annuler</button>
      </div>
      ${app.demo ? '<p class="pf-hint">Mode démo : l\'import ne sera pas enregistré.</p>' : ''}
    </div>`;
}

function doneHtml() {
  const d = st.done;
  return `${introHtml()}
    <div class="pf-preview imp-box">
      <p class="pf-msg up"><strong>Import terminé : ${plural(d.cards, 'carte ajoutée', 'cartes ajoutées')}</strong></p>
      <p class="pf-hint">${plural(d.fresh, 'nouvelle fiche', 'nouvelles fiches')}${d.bumped ? `, ${plural(d.bumped, 'carte déjà présente', 'cartes déjà présentes')} : quantités cumulées` : ''}.${d.unfound ? ` ${plural(d.unfound, 'ligne non importée', 'lignes non importées')}.` : ''}</p>
      <div class="pf-actions">
        ${d.unfound ? '<button type="button" class="btn" data-imp="download">Télécharger les lignes non importées</button>' : ''}
        ${d.undo ? '<button type="button" class="btn ghost" data-imp="undo">Annuler l\'import</button>' : ''}
        <button type="button" class="btn ghost" data-imp="reset">Nouvel import</button>
      </div>
    </div>`;
}

function html() {
  const body = { idle: idleHtml, parsed: parsedHtml, resolving: resolvingHtml, resolved: resolvedHtml, done: doneHtml }[st.stage] || idleHtml;
  return `<section class="pf-backup imp" aria-labelledby="imp-h">${body()}<p class="visually-hidden" role="status" aria-live="polite" data-imp-live></p>
    ${st.error ? `<p class="pf-msg down imp-err" role="alert">${esc(st.error)}</p>` : ''}</section>`;
}

function redraw(focusSel) {
  const el = panel();
  if (!el) return;
  el.innerHTML = html();
  if (focusSel) $(focusSel, el)?.focus({ preventScroll: false });
}
const announce = (t) => { const l = panel()?.querySelector('[data-imp-live]'); if (l) l.textContent = t; };

/* ---------------- Étapes ---------------- */

function setParsed(parsed) {
  st = { stage: 'parsed', parsed, game: guessGame(parsed.rows) || app.state.game };
  if (!parsed.rows.length) st.error = parsed.issues.length
    ? 'Aucune ligne exploitable : vérifiez le fichier (lignes à vérifier ci-dessous).'
    : 'Aucune carte reconnue dans ce fichier. Exportez la collection en CSV depuis l\'autre appli, ou collez une liste « 4 Lightning Bolt ».';
  redraw('.imp-format, .imp-counts');
  announce(`${parsed.label} : ${plural(parsed.rows.length, 'ligne reconnue', 'lignes reconnues')}, ${parsed.issues.length} à vérifier.`);
}

async function readFile(file) {
  st = { stage: 'idle' };
  if (file.size > MAX_FILE) { st.error = 'Fichier refusé : il dépasse 5 Mo.'; redraw(); return; }
  let text;
  try { text = await file.text(); } catch { st.error = 'Lecture du fichier impossible.'; redraw(); return; }
  if (/\u0000/.test(text.slice(0, 4096))) { st.error = 'Ce fichier n\'est pas un fichier texte (CSV ou liste).'; redraw(); return; }
  setParsed(parseImport(text));
}

async function runResolve() {
  const p = st.parsed;
  const game = isGame(st.game) ? st.game : app.state.game;
  const rows = p.rows.map((r) => ({ ...r, game: r.game || p.game || game }));
  ctl = { cancelled: false,
    onProgress: (done, total, label) => {
      st.progress = { done, total, label };
      const el = panel();
      const bar = el?.querySelector('[data-imp-bar]'), txt = el?.querySelector('[data-imp-prog]');
      if (bar) { bar.max = total; bar.value = done; }
      if (txt) txt.innerHTML = progressText(done, total, label);
    },
    onNote: (t) => announce(t) };
  st = { ...st, stage: 'resolving', progress: { done: 0, total: rows.length, label: '' }, error: '' };
  redraw('[data-imp="cancel"]');
  announce('Recherche des cartes en cours.');
  const res = await resolveRows(rows, ctl);
  ctl = null;
  // les « à vérifier » ne sont pas ajoutées d'office : la version retenue peut être la mauvaise
  st = { ...st, stage: 'resolved', res, withApprox: false, withPrices: true, picking: null, versions: {} };
  redraw('.imp-sum');
  const nApprox = res.results.filter((x) => x.approx).length;
  announce(`${plural(res.results.length - nApprox, 'carte sûre', 'cartes sûres')}, ${nApprox} à vérifier, ${plural(res.missing.length, 'non trouvée', 'non trouvées')}.`);
}

/** Ajoute les cartes trouvées : une fiche par carte, quantités cumulées si elle est déjà dans la collection. */
function applyImport() {
  const r = st.res;
  const picks = r.results.filter((x) => st.withApprox || !x.approx);
  if (app.demo) { st.error = 'Mode démo : rien n\'est enregistré. Ouvrez CardScan normalement pour importer votre collection.'; redraw(); return; }
  const byKey = new Map(app.state.collection.map((it) => [it.key, it]));
  const oldQty = new Map(); // fiches existantes : quantité avant l'import
  const added = [];
  let cards = 0;
  for (const { row, card } of picks) {
    const key = keyOf(card);
    let it = byKey.get(key);
    if (it) {
      if (!added.includes(it) && !oldQty.has(it)) oldQty.set(it, it.qty);
      it.qty = Math.min(9999, it.qty + row.qty);
    } else {
      it = { key, card, qty: Math.min(9999, row.qty), addedAt: Date.now(), history: [] };
      if (card.kind !== 'sealed') {
        if (row.condition && CONDITIONS.some((c) => c.id === row.condition)) it.condition = row.condition;
        const g = cleanGraded(row.graded);
        if (g) it.graded = g;
      }
      if (row.lang) it.lang = row.lang;
      if (row.finish && Array.isArray(card.finishes) && card.finishes.some((f) => f.id === row.finish)) it.finish = row.finish;
      if (st.withPrices && Number.isFinite(row.buyPrice)) it.buyPrice = row.buyPrice;
      app.pushHistory?.(it, card.mainPrice);
      byKey.set(key, it);
      added.push(it);
    }
    cards += row.qty;
  }
  app.state.collection = [...added, ...app.state.collection];
  const unfound = r.missing.length + st.parsed.issues.length + (st.withApprox ? 0 : r.results.length - picks.length);
  st = { ...st, stage: 'done', done: { cards, fresh: added.length, bumped: oldQty.size, unfound, undo: { added, oldQty } }, error: '' };
  app.saveCollection(); // re-dessine la collection et ce panneau (état « done »)
  redraw('.pf-msg');
  app.toast?.(`Import terminé : ${plural(cards, 'carte ajoutée', 'cartes ajoutées')}.`, { tone: 'success' });
}

function undoImport() {
  const u = st.done?.undo;
  if (!u) return;
  const gone = new Set(u.added);
  app.state.collection = app.state.collection.filter((it) => !gone.has(it));
  for (const [it, q] of u.oldQty) it.qty = q;
  st.done.undo = null;
  st = { stage: 'idle' };
  app.saveCollection();
  redraw('[data-imp-file]');
  announce('Import annulé : la collection est revenue à son état précédent.');
  app.toast?.('Import annulé.');
}

/* ---------------- Choix de la version d'une carte « à vérifier » ---------------- */

async function pickVersion(b) {
  const r = st.res;
  if (!r) return;
  if (b.dataset.impChoose) {
    const [i, j] = b.dataset.impChoose.split(':').map(Number);
    const x = r.results[i], o = st.versions?.[i]?.list?.[j];
    if (!x || !o) return;
    x.card = o; x.approx = false; x.chosen = true; // version confirmée par l'utilisateur : comptée parmi les sûres
    st.picking = null; st.approxOpen = true;
    redraw('.imp-sum');
    announce(`${x.row.name} : version ${o.set || ''} ${o.number || ''} retenue.`);
    return;
  }
  const i = Number(b.dataset.impPick);
  const x = r.results[i];
  if (!x) return;
  if (st.picking === i) { st.picking = null; redraw(`[data-imp-pick="${i}"]`); return; }
  st.picking = i;
  st.versions ||= {};
  if (!st.versions[i] || st.versions[i].error) {
    st.versions[i] = { loading: true };
    redraw(`[data-imp-pick="${i}"]`);
    try { st.versions[i] = { list: await versionsFor(x.row, x.row.game || x.card.game) }; }
    catch { st.versions[i] = { error: 'Recherche impossible pour l\'instant. Réessayez plus tard.' }; }
    if (st.stage !== 'resolved' || st.res !== r) return;
  }
  redraw(st.picking === i ? `[data-imp-choose^="${i}:"], [data-imp-pick="${i}"]` : undefined);
}

/* ---------------- Lignes non importées (CSV) ---------------- */

function cell(v) {
  let s = String(v ?? '').replace(/\r\n?|\n/g, ' ');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // pas de formule tableur
  return /[;"]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}
function downloadUnfound() {
  const r = st.res;
  const lines = [
    ...st.parsed.issues.map((x) => [x.line, x.raw, '', '', '', x.reason]),
    ...(r?.missing || []).map((x) => [x.row.line, x.row.raw, x.row.name, x.row.setCode || x.row.setName || '', x.row.number || '', x.reason]),
    ...(r && !st.withApprox && st.stage === 'done' ? r.results.filter((x) => x.approx).map((x) => [x.row.line, x.row.raw, x.row.name, x.row.setCode || x.row.setName || '', x.row.number || '', 'version à vérifier (non ajoutée)']) : []),
  ].sort((a, b) => a[0] - b[0]);
  const csv = '\uFEFF' + [['Ligne', 'Contenu', 'Nom', 'Extension', 'Numéro', 'Raison'], ...lines].map((l) => l.map(cell).join(';')).join('\r\n') + '\r\n';
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = `cardscan-import-non-trouvees-${today()}.csv`; a.hidden = true;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/* ---------------- Panneau ---------------- */

function bind(root) {
  root.addEventListener('click', (e) => {
    const pk = e.target.closest('[data-imp-pick], [data-imp-choose]');
    if (pk) { pickVersion(pk); return; }
    const b = e.target.closest('[data-imp]');
    if (!b) return;
    const act = b.dataset.imp;
    if (act === 'paste') {
      pasteOpen = !pasteOpen;
      b.setAttribute('aria-expanded', String(pasteOpen));
      $('#imp-paste', root).hidden = !pasteOpen;
      if (pasteOpen) $('#imp-text', root)?.focus();
    } else if (act === 'read-text') {
      const t = $('#imp-text', root);
      const text = (t?.value || '').slice(0, MAX_TEXT);
      if (!text.trim()) { t?.focus(); announce('Collez d\'abord une liste de cartes.'); return; }
      const g = $('#imp-text-game', root)?.value;
      const parsed = parseImport(text, { forceText: true });
      setParsed(parsed);
      if (isGame(g)) { st.game = g; redraw('.imp-format'); }
    } else if (act === 'resolve') {
      const g = $('#imp-game', root)?.value;
      if (isGame(g)) st.game = g;
      runResolve().catch((err) => { console.error(err); st = { stage: 'idle', error: 'La recherche a échoué. Réessayez.' }; redraw(); });
    } else if (act === 'cancel') {
      if (ctl) ctl.cancelled = true;
      b.disabled = true; b.textContent = 'Arrêt…';
    } else if (act === 'apply') applyImport();
    else if (act === 'download') downloadUnfound();
    else if (act === 'undo') undoImport();
    else if (act === 'reset') { if (ctl) ctl.cancelled = true; st = { stage: 'idle' }; redraw('[data-imp-file]'); }
  });
  root.addEventListener('change', (e) => {
    const t = e.target;
    if (t.matches('[data-imp-file]')) {
      const file = t.files?.[0];
      t.value = '';
      if (file) readFile(file);
    } else if (t.dataset.impOpt === 'approx') { st.withApprox = t.checked; redraw('[data-imp-opt="approx"]'); }
    else if (t.dataset.impOpt === 'prices') { st.withPrices = t.checked; }
    else if (t.id === 'imp-game' && isGame(t.value)) st.game = t.value;
  });
}

export const importPanel = {
  id: 'pf-import',
  order: 12,
  render() { return html(); },
  bind,
};

export function initImport(a) { app = a; }
