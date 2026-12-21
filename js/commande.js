// Bon de commande du CardScan Dock (commande.html).
// Boutique : saisit ses coordonnées et ses prix (gardés sur ce téléphone, clé cardscan.shop.v1), obtient un lien
//   dont le fragment #b=… contient cette configuration (jamais envoyé au serveur), et une affiche avec QR code.
// Client : ouvre le lien, remplit, obtient un bon de commande qu'il envoie lui-même (e-mail, SMS, partage, impression).
// Aucune donnée n'est envoyée par la page : tout passe par la messagerie du client.

import { qrEncode, qrSvg } from './qr.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = (v) => new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' }).format(v);
const KEY = 'cardscan.shop.v1';

/* ---------- Configuration de la boutique (validée à l'entrée comme à la lecture du lien) ---------- */

const str = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '');
const price = (v) => {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(String(v).replace(',', '.').replace(/\s|€/g, ''));
  return Number.isFinite(n) && n >= 0 && n <= 10000 ? Math.round(n * 100) / 100 : undefined;
};
const EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,180}\.[A-Za-z]{2,24}$/;
const TEL = /^\+?[0-9 .()-]{6,20}$/;

/** Configuration propre, ou { error } avec un message pour la personne. */
function cleanConfig(raw) {
  const c = {
    n: str(raw.n, 60), e: str(raw.e, 120), t: str(raw.t, 20), d: str(raw.d, 60),
    p: price(raw.p), l: price(raw.l), s: price(raw.s), r: raw.r === 0 || raw.r === '0' ? 0 : 1,
  };
  if (!c.n) return { error: 'Indiquez le nom de la boutique.' };
  if (c.e && !EMAIL.test(c.e)) return { error: 'L\'adresse e-mail ne semble pas valide.' };
  if (c.t && !TEL.test(c.t)) return { error: 'Le numéro de téléphone ne semble pas valide.' };
  if (!c.e && !c.t) return { error: 'Indiquez au moins un e-mail ou un téléphone pour recevoir les commandes.' };
  if (c.p === undefined || c.l === undefined || c.s === undefined) return { error: 'Les prix s\'écrivent en euros, par exemple 29,90.' };
  if (!c.r && c.s === null) return { error: 'Proposez au moins le retrait en boutique ou l\'envoi postal.' };
  return { config: c };
}

const b64 = {
  enc: (obj) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(obj)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
  dec: (s) => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0)))),
};
const compact = (c) => Object.fromEntries(Object.entries(c).filter(([, v]) => v !== null && v !== ''));
const linkFor = (c) => new URL(`commande.html#b=${b64.enc(compact(c))}`, location.href).href;

function readLink() {
  const m = location.hash.match(/^#b=([A-Za-z0-9_-]{4,3000})$/);
  if (!m) return null;
  try {
    const raw = b64.dec(m[1]);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: true };
    const r = cleanConfig(raw);
    return r.config ? r : { error: true };
  } catch { return { error: true }; }
}

/* ---------- Vue client ---------- */

function clientView(c) {
  $('#client').hidden = false;
  document.title = `Commander un CardScan Dock — ${c.n}`;
  $('#shop-badge').hidden = false; $('#shop-badge').textContent = c.n;
  $('#c-shop').textContent = `Proposé par ${c.n}`;
  $('#c-price').innerHTML = c.p !== null ? `<span class="price price--lg">${eur(c.p)}</span> <small>l'unité</small>` : '<span class="price price--md">Prix sur devis</span>';
  $('#c-facts').innerHTML = [
    '112 × 168 mm au sol, 20 cm de haut', 'Tiroir amovible ≈ 100 cartes en pochette', 'Blanc mat, logo gravé sur les flancs',
    c.d ? `Délai annoncé : ${esc(c.d)}` : '',
  ].filter(Boolean).map((x) => `<li>${x}</li>`).join('');

  const form = $('#order');
  const fin = form.elements.finish;
  fin.innerHTML = '<option value="blanc">Blanc mat, logo gravé</option>'
    + (c.l !== null ? `<option value="noir">Blanc mat, logo noir (+ ${esc(eur(c.l))})</option>` : '');
  $('#f-finish').hidden = c.l === null;
  const modes = [c.r ? ['retrait', 'Retrait en boutique'] : null, c.s !== null ? ['envoi', `Envoi postal (${c.s ? `+ ${eur(c.s)}` : 'offert'})`] : null].filter(Boolean);
  form.elements.mode.innerHTML = modes.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('');
  $('#f-mode').hidden = modes.length < 2;

  const read = () => {
    const f = form.elements;
    const qty = Math.min(20, Math.max(1, Math.round(Number(f.qty.value) || 1)));
    const mode = f.mode.value || modes[0][0];
    return {
      qty, mode, format: f.format.value === 'ygo' ? 'ygo' : 'std', sleeve: f.sleeve.value === 'non' ? 'non' : 'oui',
      finish: f.finish.value === 'noir' && c.l !== null ? 'noir' : 'blanc',
      phone: str(f.phone.value, 60), name: str(f.name.value, 80), contact: str(f.contact.value, 120),
      address: mode === 'envoi' ? str(f.address.value, 300) : '', note: str(f.note.value, 500),
    };
  };
  const totalOf = (o) => (c.p === null ? null
    : Math.round((o.qty * (c.p + (o.finish === 'noir' ? c.l : 0)) + (o.mode === 'envoi' ? c.s || 0 : 0)) * 100) / 100);
  const update = () => {
    const o = read();
    $('#f-address').hidden = o.mode !== 'envoi';
    const t = totalOf(o);
    $('#c-total').textContent = t === null ? 'sur devis' : eur(t);
  };
  form.addEventListener('input', update);
  form.addEventListener('change', update);
  update();

  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const o = read();
    const err = !o.name ? 'Indiquez votre nom ou un pseudo.'
      : !o.contact ? 'Indiquez un téléphone ou un e-mail pour que la boutique vous réponde.'
      : o.mode === 'envoi' && !o.address ? 'Indiquez l\'adresse de livraison.' : '';
    $('#form-error').textContent = err;
    if (err) { form.querySelector(':invalid, [aria-invalid]')?.focus(); return; }
    showBon(c, o, totalOf(o));
  });
  $('#edit').addEventListener('click', () => { $('#bon').hidden = true; form.hidden = false; form.elements.qty.focus(); });
}

const ref = () => {
  const d = new Date();
  return `CMD-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
};

function bonText(c, o, total, id) {
  const lines = [
    `Bon de commande ${id} — ${c.n}`,
    `Date : ${new Date().toLocaleDateString('fr-FR')}`,
    '',
    `Article : CardScan Dock (support de scan de cartes, impression 3D)`,
    `Quantité : ${o.qty}`,
    `Format des cartes : ${o.format === 'ygo' ? 'Yu-Gi-Oh! 59 × 86 mm' : 'standard 63 × 88 mm'}, ${o.sleeve === 'oui' ? 'en pochette' : 'sans pochette'}`,
    `Finition : ${o.finish === 'noir' ? 'blanc mat, logo noir' : 'blanc mat, logo gravé'}`,
    o.phone ? `Téléphone utilisé : ${o.phone}` : '',
    `Réception : ${o.mode === 'envoi' ? 'envoi postal' : 'retrait en boutique'}`,
    o.address ? `Adresse : ${o.address}` : '',
    '',
    `Client : ${o.name}`,
    `Contact : ${o.contact}`,
    o.note ? `Message : ${o.note}` : '',
    '',
    total === null ? 'Prix : sur devis' : `Total indicatif : ${eur(total)}${c.p !== null ? ` (${o.qty} × ${eur(c.p + (o.finish === 'noir' ? c.l : 0))}${o.mode === 'envoi' && c.s ? ` + envoi ${eur(c.s)}` : ''})` : ''}`,
    'Commande à confirmer par la boutique (prix, délai, paiement).',
  ];
  return lines.filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n');
}

function showBon(c, o, total) {
  const id = ref();
  const text = bonText(c, o, total, id);
  const rows = [
    ['Article', 'CardScan Dock'], ['Quantité', String(o.qty)],
    ['Cartes', `${o.format === 'ygo' ? 'Yu-Gi-Oh! 59 × 86' : 'Standard 63 × 88'} · ${o.sleeve === 'oui' ? 'en pochette' : 'sans pochette'}`],
    ['Finition', o.finish === 'noir' ? 'Blanc mat, logo noir' : 'Blanc mat, logo gravé'],
    o.phone ? ['Téléphone', o.phone] : null,
    ['Réception', o.mode === 'envoi' ? 'Envoi postal' : 'Retrait en boutique'],
    o.address ? ['Adresse', o.address] : null,
    ['Client', o.name], ['Contact', o.contact], o.note ? ['Message', o.note] : null,
  ].filter(Boolean);
  $('#sheet').innerHTML = `
    <p class="eyebrow">Bon de commande · ${esc(id)}</p>
    <h2 class="cm-h2" id="t-bon">${esc(c.n)}</h2>
    <dl class="cm-dl">${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
    <p class="cm-total"><span>Total indicatif</span><strong class="price price--md">${total === null ? 'sur devis' : esc(eur(total))}</strong></p>
    <p class="cm-note">Commande à confirmer par la boutique : prix, délai et paiement. ${new Date().toLocaleDateString('fr-FR')}.</p>`;
  const subject = `Commande CardScan Dock ${id}`;
  const acts = [];
  if (c.e) acts.push(`<a class="btn btn--primary" href="mailto:${c.e}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}">Envoyer par e-mail</a>`);
  if (c.t) acts.push(`<a class="btn${c.e ? '' : ' btn--primary'}" href="sms:${encodeURIComponent(c.t.replace(/[^\d+]/g, ''))}?body=${encodeURIComponent(text)}">Envoyer par SMS</a>`);
  if (navigator.share) acts.push('<button type="button" class="btn" data-act="share">Partager</button>');
  acts.push('<button type="button" class="btn" data-act="copy">Copier le texte</button>', '<button type="button" class="btn" data-act="print">Imprimer / PDF</button>');
  const box = $('#send');
  box.innerHTML = acts.join('');
  box.onclick = async (e) => {
    const a = e.target.closest('[data-act]')?.dataset.act;
    if (a === 'print') window.print();
    if (a === 'copy') { try { await navigator.clipboard.writeText(text); e.target.textContent = 'Texte copié'; } catch { e.target.textContent = 'Copie impossible'; } }
    if (a === 'share') navigator.share({ title: subject, text }).catch(() => {});
  };
  $('#order').hidden = true;
  $('#bon').hidden = false;
  $('#bon').focus();
}

/* ---------- Vue boutique ---------- */

function shopView() {
  $('#shop').hidden = false;
  const form = $('#cfg');
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { saved = null; }
  if (saved && typeof saved === 'object') {
    for (const k of ['n', 'e', 't', 'd']) if (typeof saved[k] === 'string') form.elements[k].value = saved[k];
    for (const k of ['p', 'l', 's']) if (typeof saved[k] === 'number') form.elements[k].value = String(saved[k]).replace('.', ',');
    if (saved.r === 0) form.elements.r.value = '0';
  }
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const raw = Object.fromEntries(['n', 'e', 't', 'd', 'p', 'l', 's', 'r'].map((k) => [k, form.elements[k].value]));
    const res = cleanConfig(raw);
    $('#cfg-error').textContent = res.error || '';
    if (res.error) return;
    try { localStorage.setItem(KEY, JSON.stringify(res.config)); } catch { /* stockage plein : le lien marche quand même */ }
    showShare(res.config);
  });
  if (saved) { const r = cleanConfig(saved); if (r.config) showShare(r.config, false); }
}

function showShare(c, focus = true) {
  const link = linkFor(c);
  let qr = null;
  try { qr = qrEncode(link); } catch { qr = null; }
  $('#poster').innerHTML = `
    <div class="cm-poster__in">
      <p class="eyebrow">${esc(c.n)}</p>
      <p class="cm-poster__t">Commandez votre<br>CardScan Dock</p>
      <p class="cm-poster__s">Le support pour scanner vos cartes à la chaîne. ${c.p !== null ? `<b>${esc(eur(c.p))}</b>` : 'Prix sur devis'}${c.d ? ` · ${esc(c.d)}` : ''}</p>
      ${qr ? `<div class="cm-qr">${qrSvg(qr, { label: 'QR code du bon de commande' })}</div>` : '<p class="cm-note">Lien trop long pour un QR code : raccourcissez les champs.</p>'}
      <p class="cm-poster__f">Scannez avec l'appareil photo, remplissez, envoyez.</p>
    </div>`;
  $('#open').href = link;
  $('#copy').onclick = async (e) => { try { await navigator.clipboard.writeText(link); e.target.textContent = 'Lien copié'; } catch { e.target.textContent = 'Copie impossible'; } };
  $('#share-btn').hidden = !navigator.share;
  $('#share-btn').onclick = () => navigator.share({ title: `Commander un CardScan Dock — ${c.n}`, url: link }).catch(() => {});
  $('#print').onclick = () => { document.body.classList.add('print-poster'); window.print(); };
  window.addEventListener('afterprint', () => document.body.classList.remove('print-poster'));
  $('#share').hidden = false;
  if (focus) $('#share').focus();
}

/* ---------- Démarrage ---------- */

const link = readLink();
if (link?.config) clientView(link.config);
else {
  shopView();
  if (link?.error) $('#cfg-error').textContent = 'Le lien de commande ouvert est incomplet ou abîmé. Demandez un nouveau lien à la boutique.';
}
window.addEventListener('hashchange', () => location.reload());
