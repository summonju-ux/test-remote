{
  const C = window.SITE_CONFIG;
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const euro = (n) => n.toLocaleString("fr-FR", { style: "currency", currency: "EUR" });
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const val = (name) => $(`input[name="${name}"]:checked`)?.value;

  // ---------- Textes, marchés, contact ----------
  $$("[data-cfg]").forEach((el) => { if (C[el.dataset.cfg]) el.textContent = C[el.dataset.cfg]; });

  const today = new Date(); today.setHours(0, 0, 0, 0);
  const markets = C.marches.map((m) => ({ ...m, d: new Date(m.date + "T12:00:00") }))
    .filter((m) => m.d >= today).sort((a, b) => a.d - b.d);
  const fDay = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long" });
  const fShort = new Intl.DateTimeFormat("fr-FR", { weekday: "short", day: "numeric", month: "short" });
  const fMonth = new Intl.DateTimeFormat("fr-FR", { month: "short" });

  if (markets[0]) $("#nextMarket").textContent = `Prochain marché : ${fShort.format(markets[0].d)}`;
  $("#markets").innerHTML = markets.length
    ? markets.map((m) => `<li><div class="d"><b>${m.d.getDate()}</b><small>${fMonth.format(m.d)}</small></div>
        <p><strong>${esc(m.lieu)}</strong><br><small>${fDay.format(m.d)}${m.horaires ? " · " + esc(m.horaires) : ""}</small></p></li>`).join("")
    : "<li><p>Prochaines dates bientôt.</p></li>";
  $("#retrait").innerHTML = markets.map((m) => `<option>Au marché du ${fShort.format(m.d)} — ${esc(m.lieu)}</option>`).join("") + "<option>Envoi par la poste</option>";

  const contact = [];
  if (C.whatsapp) contact.push(`<a href="https://wa.me/${esc(C.whatsapp)}">WhatsApp</a>`);
  if (C.email) contact.push(`<a href="mailto:${esc(C.email)}">${esc(C.email)}</a>`);
  if (C.instagram) contact.push(`<a href="https://instagram.com/${esc(C.instagram)}">@${esc(C.instagram)}</a>`);
  $("#contact").innerHTML = contact.join(" · ");

  if (new URLSearchParams(location.search).has("merci")) {
    $("#thanks").hidden = false; $("#flow").hidden = true;
  }

  // ---------- Produits & total ----------
  $("#products").innerHTML = C.produits.map((p, i) => `
    <label><input type="radio" name="produit" value="${esc(p.id)}" ${i === 1 ? "checked" : ""}>
      <span><b>${esc(p.nom)}</b><small>${esc(p.detail)}</small><em class="price">${euro(p.prix)}</em></span></label>`).join("");
  let qty = 1;
  const product = () => C.produits.find((p) => p.id === val("produit"));
  function updateTotal() {
    const p = product();
    $("#qtyOut").textContent = qty;
    $("#total").textContent = euro(p.prix * qty);
    $("#sizeField").hidden = p.type !== "textile";
  }
  $("#minus").onclick = () => { qty = Math.max(1, qty - 1); updateTotal(); };
  $("#plus").onclick = () => { qty = Math.min(20, qty + 1); updateTotal(); };
  $$('input[name="produit"]').forEach((el) => el.addEventListener("change", () => {
    updateTotal(); schedule();
  }));
  updateTotal();

  // =====================================================================
  //  TRAITEMENT DE LA PHOTO
  // =====================================================================
  // state.comp : photo réduite ; state.alpha : détourage de l'animal (0..1) ; state.box : cadrage automatique
  const state = { img: null, comp: null, alpha: null, box: null, panX: 0, panY: 0 };
  const WORK = 1000;

  // ---------- Modèles d'IA exécutés dans le navigateur ----------
  // u2netp : détourage de l'animal ; trait / croquis : dessin au trait (Informative Drawings)
  const sessions = {};
  // Le modèle .onnx ; à défaut, sa copie en texte base64 (pour les hébergeurs qui refusent .onnx)
  const SIZES = { u2netp: 4.6e6, trait: 6.1e6, croquis: 6.1e6 }; // taille approximative, pour la progression
  const progress = {};
  function showProgress() {
    const vals = Object.values(progress);
    if (!vals.length || $("#busy").hidden) return;
    const pct = Math.min(99, Math.round((vals.reduce((a, p) => a + p.got, 0) / vals.reduce((a, p) => a + p.total, 0)) * 100));
    $("#busy").textContent = pct < 99 ? `Chargement de l'IA… ${pct} %` : $("#busy").dataset.label || "";
  }
  async function readAll(r, name, ratio) {
    const total = (+r.headers.get("Content-Length") || SIZES[name] * ratio);
    progress[name] = { got: 0, total };
    if (!r.body || !r.body.getReader) { const b = new Uint8Array(await r.arrayBuffer()); progress[name].got = total; return b; }
    const reader = r.body.getReader(), chunks = []; let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value); got += value.length; progress[name].got = Math.min(got, total); showProgress();
    }
    progress[name].got = total;
    const out = new Uint8Array(got); let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.length; }
    return out;
  }
  async function loadModel(name) {
    try {
      const r = await fetch(`models/${name}.onnx`);
      if (r.ok) return await readAll(r, name, 1);
    } catch {}
    const r = await fetch(`models/${name}.b64.txt`);
    if (!r.ok) throw new Error("modèle introuvable : " + name);
    const txt = await readAll(r, name, 4 / 3);
    // Décodage base64 par morceaux (évite une énorme chaîne en mémoire sur téléphone)
    const T = new Uint8Array(128); "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".split("").forEach((ch, i) => (T[ch.charCodeAt(0)] = i));
    let n = txt.length; while (n && (txt[n - 1] === 61 || txt[n - 1] < 48)) n--; // retire "=" et fin de ligne
    const out = new Uint8Array(Math.floor((n * 3) / 4));
    let j = 0;
    for (let i = 0; i + 3 < n; i += 4) {
      const v = (T[txt[i]] << 18) | (T[txt[i + 1]] << 12) | (T[txt[i + 2]] << 6) | T[txt[i + 3]];
      out[j++] = v >> 16; out[j++] = (v >> 8) & 255; out[j++] = v & 255;
    }
    const rest = n % 4;
    if (rest >= 2) { const v = (T[txt[n - rest]] << 18) | (T[txt[n - rest + 1]] << 12) | (rest === 3 ? T[txt[n - 1]] << 6 : 0); out[j++] = v >> 16; if (rest === 3) out[j++] = (v >> 8) & 255; }
    return out.subarray(0, j);
  }
  const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(what)), ms))]);
  function getSession(name) {
    if (!window.ort) return Promise.reject(new Error("onnxruntime absent"));
    if (!sessions[name]) {
      ort.env.wasm.wasmPaths = new URL("vendor/ort/", location.href).href;
      ort.env.wasm.numThreads = 1;
      sessions[name] = loadModel(name).then((bytes) => ort.InferenceSession.create(bytes, { executionProviders: ["wasm"] }));
      sessions[name].catch(() => { delete sessions[name]; });
    }
    return sessions[name];
  }

  async function cutout(c) {
    const N = 320, t = document.createElement("canvas");
    t.width = t.height = N;
    const tctx = t.getContext("2d", { willReadFrequently: true });
    tctx.drawImage(c, 0, 0, N, N);
    const d = tctx.getImageData(0, 0, N, N).data;
    const input = new Float32Array(3 * N * N), mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
    let mx = 1;
    for (let i = 0; i < N * N * 4; i++) if (i % 4 !== 3 && d[i] > mx) mx = d[i];
    for (let i = 0; i < N * N; i++) for (let ch = 0; ch < 3; ch++) input[ch * N * N + i] = (d[i * 4 + ch] / mx - mean[ch]) / std[ch];
    const session = await getSession("u2netp");
    const res = await session.run({ [session.inputNames[0]]: new ort.Tensor("float32", input, [1, 3, N, N]) });
    const o = res[session.outputNames[0]].data;
    let lo = Infinity, hi = -Infinity;
    for (const v of o) { if (v < lo) lo = v; if (v > hi) hi = v; }
    // Masque 320×320 → taille de travail, lissé par le redimensionnement du canvas
    const id = tctx.createImageData(N, N);
    for (let i = 0; i < N * N; i++) { const v = ((o[i] - lo) / (hi - lo || 1)) * 255; id.data[i * 4] = id.data[i * 4 + 1] = id.data[i * 4 + 2] = v; id.data[i * 4 + 3] = 255; }
    tctx.putImageData(id, 0, 0);
    const m = document.createElement("canvas"); m.width = c.width; m.height = c.height;
    const mctx = m.getContext("2d", { willReadFrequently: true });
    mctx.imageSmoothingQuality = "high";
    mctx.drawImage(t, 0, 0, c.width, c.height);
    return m;
  }

  // Cadrage carré autour de l'animal détouré
  function autoBox(m) {
    const { width: w, height: h } = m;
    const d = m.getContext("2d").getImageData(0, 0, w, h).data;
    let x0 = w, y0 = h, x1 = 0, y1 = 0, n = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4] > 128) {
      n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    if (n < w * h * 0.01 || n < (x1 - x0 + 1) * (y1 - y0 + 1) * 0.22) return null; // rien de fiable : on garde la photo entière
    const bw = x1 - x0, bh = y1 - y0;
    const full = { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, side: Math.max(bw, bh) * 1.08 };
    // Tête : on suit le haut de la silhouette (oreilles, crâne) pour trouver où elle se trouve
    const band = y0 + bh * 0.3;
    let sx = 0, cnt = 0, hx0 = w, hx1 = 0;
    for (let y = y0; y < band; y++) for (let x = x0; x <= x1; x++) if (d[(y * w + x) * 4] > 128) {
      sx += x; cnt++; if (x < hx0) hx0 = x; if (x > hx1) hx1 = x;
    }
    const hs = Math.min(full.side, Math.max(bh * 0.62, (hx1 - hx0) * 1.35, Math.max(bw, bh) * 0.45));
    const hcx = Math.max(x0 + hs / 2 * 0.9, Math.min(x1 - hs / 2 * 0.9, sx / cnt));
    const head = { cx: hcx, cy: y0 + hs * 0.46, side: hs };
    return { full, head };
  }

  async function loadFile(file) {
    if (!file || !file.type.startsWith("image/")) return;
    const img = new Image();
    img.src = URL.createObjectURL(file);
    try { await img.decode(); } catch { return; }
    const k = Math.min(1, WORK / Math.max(img.width, img.height));
    const comp = document.createElement("canvas");
    comp.width = Math.round(img.width * k); comp.height = Math.round(img.height * k);
    comp.getContext("2d", { willReadFrequently: true }).drawImage(img, 0, 0, comp.width, comp.height);
    Object.assign(state, { img, comp, alpha: null, box: null, panX: 0, panY: 0, ia: {} });
    $("#zoom").value = 100;
    $("#upload").hidden = true; $("#studio").hidden = false;
    $("#busy").textContent = "Détourage de votre animal…"; $("#busy").hidden = false;
    render(); // un premier aperçu tout de suite
    setStatus("La photo et l'aperçu partent avec la commande.");
    try {
      $("#busy").dataset.label = "Détourage de votre animal…";
      state.alpha = await withTimeout(cutout(comp), 90000, "détourage trop long");
      state.box = autoBox(state.alpha);
      if (!state.box) state.alpha = null;
    } catch (err) { console.warn("Détourage indisponible", err); }
    $("#busy").hidden = true;
    $("#bgRow").hidden = !state.alpha; $("#cadrageRow").hidden = !state.box;
    sketch = null;
    refresh(true);
  }
  $("#photo").addEventListener("change", (e) => loadFile(e.target.files[0]));
  const up = $("#upload");
  ["dragenter", "dragover"].forEach((t) => up.addEventListener(t, (e) => { e.preventDefault(); up.classList.add("over"); }));
  ["dragleave", "drop"].forEach((t) => up.addEventListener(t, (e) => { e.preventDefault(); up.classList.remove("over"); }));
  up.addEventListener("drop", (e) => loadFile(e.dataTransfer.files[0]));
  $("#changePhoto").onclick = () => $("#photo").click();
  if ("requestIdleCallback" in window) requestIdleCallback(() => { getSession("u2netp"); getSession("croquis"); }); // préchargement

  // ---------- Outils d'image ----------
  function boxBlur(src, w, r) {
    if (r < 1) return src;
    const tmp = new Float32Array(src.length), dst = new Float32Array(src.length);
    for (let pass = 0; pass < 2; pass++) {
      const a = pass ? tmp : src, b = pass ? dst : tmp;
      for (let line = 0; line < w; line++) {
        const at = (k) => (pass ? k * w + line : line * w + k);
        let s = 0, n = 0;
        for (let k = 0; k <= r && k < w; k++) { s += a[at(k)]; n++; }
        for (let k = 0; k < w; k++) {
          b[at(k)] = s / n;
          const add = k + r + 1, rem = k - r;
          if (add < w) { s += a[at(add)]; n++; }
          if (rem >= 0) { s -= a[at(rem)]; n--; }
        }
      }
    }
    return dst;
  }
  // Flou gaussien approché par 3 flous en boîte
  function gauss(src, w, sigma) {
    const r = Math.max(1, Math.round(Math.sqrt((12 * sigma * sigma) / 3 + 1) / 2));
    return boxBlur(boxBlur(boxBlur(src, w, r), w, r), w, r);
  }
  function percentile(g, a, p) {
    const hist = new Uint32Array(256); let n = 0;
    for (let i = 0; i < g.length; i++) if (!a || a[i] > 0.5) { hist[Math.max(0, Math.min(255, g[i] | 0))]++; n++; }
    let acc = 0;
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= n * p) return v; }
    return 255;
  }
  function majority(m, S) {
    const o = new Uint8Array(m.length);
    for (let y = 1; y < S - 1; y++) for (let x = 1; x < S - 1; x++) {
      const i = y * S + x;
      o[i] = m[i - S - 1] + m[i - S] + m[i - S + 1] + m[i - 1] + m[i] + m[i + 1] + m[i + S - 1] + m[i + S] + m[i + S + 1] >= 5 ? 1 : 0;
    }
    return o;
  }
  // Épaissit les traits d'un pixel
  function dilate(m, S) {
    const o = m.slice();
    for (let y = 1; y < S - 1; y++) for (let x = 1; x < S - 1; x++) {
      const i = y * S + x;
      if (!m[i] && (m[i - 1] || m[i + 1] || m[i - S] || m[i + S])) o[i] = 1;
    }
    return o;
  }
  function removeSmall(m, S, value, minArea) {
    const seen = new Uint8Array(m.length), stack = new Int32Array(m.length), comp = [];
    for (let s = 0; s < m.length; s++) {
      if (seen[s] || m[s] !== value) continue;
      let top = 0; stack[top++] = s; seen[s] = 1; comp.length = 0;
      while (top) {
        const i = stack[--top]; comp.push(i);
        const x = i % S;
        for (const j of [i - S, i + S, x > 0 ? i - 1 : -1, x < S - 1 ? i + 1 : -1]) {
          if (j >= 0 && j < m.length && !seen[j] && m[j] === value) { seen[j] = 1; stack[top++] = j; }
        }
      }
      if (comp.length < minArea) for (const i of comp) m[i] = 1 - value;
    }
  }

  // Zone de la photo utilisée (cadrage auto + zoom + déplacement)
  function cropRect() {
    const { comp, box } = state;
    const base = (box && box[val("cadrage") === "entier" ? "full" : "head"]) || { cx: comp.width / 2, cy: comp.height / 2, side: Math.min(comp.width, comp.height) };
    const side = base.side / (+$("#zoom").value / 100);
    let x = base.cx - side / 2 - state.panX, y = base.cy - side / 2 - state.panY;
    const fit = (v, max) => (max >= 0 ? Math.max(0, Math.min(max, v)) : max / 2);
    x = fit(x, comp.width - side); y = fit(y, comp.height - side);
    state.panX = base.cx - side / 2 - x; state.panY = base.cy - side / 2 - y;
    return { x, y, side };
  }

  // Niveaux de gris de l'animal seul (fond blanc), contraste calé sur l'animal
  function grayCrop(S) {
    const r = cropRect(), keepBg = !state.alpha || $("#keepBg").checked;
    const grab = (src, fill) => {
      const c = document.createElement("canvas"); c.width = c.height = S;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.fillStyle = fill; ctx.fillRect(0, 0, S, S);
      ctx.drawImage(src, r.x, r.y, r.side, r.side, 0, 0, S, S);
      return ctx.getImageData(0, 0, S, S).data;
    };
    const d = grab(state.comp, "#fff");
    const ad = state.alpha && !keepBg ? grab(state.alpha, "#000") : null;
    const g = new Float32Array(S * S), a = new Float32Array(S * S);
    for (let i = 0; i < g.length; i++) {
      g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
      a[i] = ad ? ad[i * 4] / 255 : 1;
    }
    const lo = percentile(g, a, 0.01), hi = percentile(g, a, 0.99);
    const k = 255 / Math.max(40, hi - lo), lum = +$("#lum").value;
    for (let i = 0; i < g.length; i++) {
      const v = Math.max(0, Math.min(255, (g[i] - lo) * k + lum));
      g[i] = v * a[i] + 255 * (1 - a[i]);
    }
    return { g, a: ad ? a : null };
  }

  // ---------- Dessin au trait par l'IA (512×512, gardé en cache) ----------
  let sketch = null, sketchQueue = Promise.resolve();
  const usesModel = () => val("style") !== "pochoir";
  const useCutout = () => state.alpha && !$("#keepBg").checked;
  function sketchKey() {
    const r = cropRect();
    return [val("style"), Math.round(r.x), Math.round(r.y), Math.round(r.side), useCutout() ? 1 : 0, $("#lum").value].join();
  }
  async function computeSketch() {
    const key = sketchKey();
    if (sketch && sketch.key === key) return sketch;
    const style = val("style"), N = 512, r = cropRect();
    const c = document.createElement("canvas"); c.width = c.height = N;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, N, N);
    ctx.drawImage(state.comp, r.x, r.y, r.side, r.side, 0, 0, N, N);
    const d = ctx.getImageData(0, 0, N, N).data;
    let a = null;
    if (useCutout()) {
      ctx.fillStyle = "#000"; ctx.fillRect(0, 0, N, N);
      ctx.drawImage(state.alpha, r.x, r.y, r.side, r.side, 0, 0, N, N);
      const ad = ctx.getImageData(0, 0, N, N).data;
      a = new Float32Array(N * N);
      for (let i = 0; i < a.length; i++) a[i] = ad[i * 4] / 255;
    }
    const lum = +$("#lum").value, x = new Float32Array(3 * N * N);
    for (let i = 0; i < N * N; i++) {
      const av = a ? a[i] : 1;
      for (let ch = 0; ch < 3; ch++) x[ch * N * N + i] = Math.max(0, Math.min(255, d[i * 4 + ch] + lum)) * av + 255 * (1 - av);
    }
    const session = await getSession(style);
    const res = await session.run({ [session.inputNames[0]]: new ort.Tensor("float32", x, [1, 3, N, N]) });
    const o = Float32Array.from(res[session.outputNames[0]].data);
    if (a) { const ag = gauss(a, N, 4); for (let i = 0; i < o.length; i++) if (ag[i] < 0.12) o[i] = 1; }
    const k = N / r.side, m = 5;
    const ex0 = -r.x * k, ey0 = -r.y * k, ex1 = (state.comp.width - r.x) * k, ey1 = (state.comp.height - r.y) * k;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      if (x < ex0 + m || y < ey0 + m || x > ex1 - m || y > ey1 - m) o[y * N + x] = 1;
    }
    sketch = { key, style, o, N };
    return sketch;
  }
  // ---------- Portrait par Nano Banana (via le relais, voir worker/) ----------
  const iaType = () => (product().type === "textile" ? "flex" : "gravure");
  const iaResult = () => state.ia && state.ia[iaType()];
  async function createWithIa() {
    const btn = $("#iaBtn"), type = iaType();
    btn.disabled = true;
    $("#busy").textContent = "L'artiste IA dessine votre animal… (10 à 30 s)"; $("#busy").hidden = false;
    try {
      // Photo réduite à 1024 px : suffisant pour l'IA, rapide à envoyer
      const { img } = state, k = Math.min(1, 1024 / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      const image = c.toDataURL("image/jpeg", 0.9).split(",")[1];
      const r = await fetch(C.iaUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ image, mime: "image/jpeg", type }) });
      const data = await r.json().catch(() => ({}));
      if (!r.ok || !data.image) throw new Error(data.error || "Le portrait n'a pas pu être créé. Réessayez.");
      const pic = new Image();
      pic.src = `data:${data.mime || "image/png"};base64,${data.image}`;
      await pic.decode();
      // En niveaux de gris 512×512 (image recadrée au centre)
      const N = 512, g = document.createElement("canvas"); g.width = g.height = N;
      const gctx = g.getContext("2d", { willReadFrequently: true });
      gctx.fillStyle = "#fff"; gctx.fillRect(0, 0, N, N);
      const side = Math.min(pic.width, pic.height);
      gctx.drawImage(pic, (pic.width - side) / 2, (pic.height - side) / 2, side, side, 0, 0, N, N);
      const d = gctx.getImageData(0, 0, N, N).data, o = new Float32Array(N * N);
      for (let i = 0; i < o.length; i++) o[i] = (0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]) / 255;
      // Contraste : les traits les plus foncés deviennent noirs, le fond reste blanc (l'IA rend parfois du gris)
      const sorted = Float32Array.from(o).sort(), lo = sorted[Math.floor(o.length * 0.005)], hi = sorted[Math.floor(o.length * 0.9)];
      for (let i = 0; i < o.length; i++) o[i] = Math.max(0, Math.min(1, (o[i] - lo) / Math.max(0.05, hi - lo)));
      state.ia[type] = { o, N };
      setStatus("La photo et le portrait partent avec la commande.");
    } catch (err) {
      setStatus(err.message || "Le portrait n'a pas pu être créé. Réessayez.", true);
    }
    btn.disabled = false; $("#busy").hidden = true;
    refresh();
  }
  $("#iaBtn").addEventListener("click", createWithIa);
  if (C.iaUrl) {
    $("#iaChip").hidden = false;
    $('input[name="style"][value="ia"]').checked = true;
  }

  const ensureSketch = () => (sketchQueue = sketchQueue.then(computeSketch, computeSketch));

  // Masque final : 1 = gravé / imprimé
  function makeMask(S) {
    const detail = +$("#detail").value / 100, sc = S / 500;
    let m = new Uint8Array(S * S);
    if (usesModel()) {
      const isIa = val("style") === "ia";
      const src = isIa ? iaResult() : sketch && sketch.style === val("style") ? sketch : null;
      if (src) {
      const N = src.N, c = document.createElement("canvas"); c.width = c.height = N;
      const ctx = c.getContext("2d"), id = ctx.createImageData(N, N);
      for (let i = 0; i < N * N; i++) {
        const v = Math.max(0, Math.min(255, src.o[i] * 255));
        id.data[i * 4] = id.data[i * 4 + 1] = id.data[i * 4 + 2] = v; id.data[i * 4 + 3] = 255;
      }
      ctx.putImageData(id, 0, 0);
      const big = document.createElement("canvas"); big.width = big.height = S;
      const bctx = big.getContext("2d", { willReadFrequently: true });
      bctx.imageSmoothingQuality = "high"; bctx.drawImage(c, 0, 0, S, S);
      const bd = bctx.getImageData(0, 0, S, S).data;
      const thr = 255 * (isIa ? 0.4 + detail * 0.45 : val("style") === "trait" ? 0.2 + detail * 0.6 : 0.45 + detail * 0.5);
      for (let i = 0; i < m.length; i++) m[i] = bd[i * 4] < thr ? 1 : 0;
      // Traits plus épais pour le flex (thermocollage) et pour le croquis
      const thick = !isIa && (val("style") === "croquis" || product().type === "textile");
      if (thick) for (let k = 0; k < Math.max(1, Math.round(sc * 0.8)); k++) m = dilate(m, S);
      removeSmall(m, S, 1, Math.round(8 * sc * sc));
      return m;
      }
    }
    const { g, a } = grayCrop(S);
    {
      // Aplats : le seuil suit la luminosité propre de l'animal (pelage clair ou foncé)
      const light = gauss(g, S, 40 * sc), ref = percentile(g, a, 0.5);
      const flat = new Float32Array(g.length);
      for (let i = 0; i < g.length; i++) flat[i] = (a && a[i] < 0.5) ? 255 : g[i] - 0.65 * (light[i] - ref);
      const b = gauss(flat, S, 1.6 * sc), b2 = gauss(flat, S, 5 * sc);
      // Seuil : suit le pelage (clair ou foncé) sans jamais noircir un animal blanc ni blanchir un animal noir
      const thr = Math.min(120 + detail * 40, Math.max(60 + detail * 30, percentile(b, a, 0.3 + detail * 0.2)));
      const c = 14 - detail * 6;
      for (let i = 0; i < m.length; i++) m[i] = b[i] <= thr || b[i] - b2[i] < -c ? 1 : 0;
      m = majority(majority(m, S), S);
      const area = Math.round(50 * sc * sc * (1.5 - detail));
      removeSmall(m, S, 1, area); removeSmall(m, S, 0, area);
    }
    // Contour de la silhouette : c'est lui qui rend l'animal reconnaissable
    if (a) {
      const as = gauss(a, S, 0.8 * sc), w = Math.max(1, Math.round(1.6 * sc));
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        const i = y * S + x;
        if (as[i] <= 0.5) { m[i] = 0; continue; }
        for (let dy = -w; dy <= w && !m[i]; dy++) for (let dx = -w; dx <= w; dx++) {
          const yy = y + dy, xx = x + dx;
          if (yy < 0 || xx < 0 || yy >= S || xx >= S || as[yy * S + xx] <= 0.5) { m[i] = 1; break; }
        }
      }
    }
    return m;
  }

  function shapePath(ctx, shape, x, y, s) {
    ctx.beginPath();
    if (shape === "rond") ctx.arc(x + s / 2, y + s / 2, s / 2, 0, Math.PI * 2);
    else if (shape === "carre") ctx.roundRect(x, y, s, s, s * 0.06);
    else {
      const cx = x + s / 2;
      ctx.moveTo(cx, y + s * 0.97);
      ctx.bezierCurveTo(x - s * 0.08, y + s * 0.56, x + s * 0.03, y + s * 0.02, cx, y + s * 0.22);
      ctx.bezierCurveTo(x + s * 0.97, y + s * 0.02, x + s * 1.08, y + s * 0.56, cx, y + s * 0.97);
      ctx.closePath();
    }
  }

  // Portrait seul (couleur donnée), découpé dans la forme, avec un contour
  function portrait(S, rgb) {
    const m = makeMask(S);
    const c = document.createElement("canvas"); c.width = c.height = S;
    const ctx = c.getContext("2d");
    const id = ctx.createImageData(S, S);
    for (let i = 0; i < m.length; i++) if (m[i]) {
      id.data[i * 4] = rgb[0]; id.data[i * 4 + 1] = rgb[1]; id.data[i * 4 + 2] = rgb[2]; id.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(id, 0, 0);
    const shape = val("forme"), lw = S * 0.016, pad = lw;
    if (shape === "libre") return c;
    ctx.globalCompositeOperation = "destination-in";
    shapePath(ctx, shape, pad + lw, pad + lw, S - 2 * (pad + lw)); ctx.fill();
    ctx.globalCompositeOperation = "source-over";
    ctx.strokeStyle = `rgb(${rgb})`; ctx.lineWidth = lw;
    shapePath(ctx, shape, pad, pad, S - 2 * pad); ctx.stroke();
    return c;
  }

  const petName = () => $("#petName").value.trim();
  const nameFont = (px) => `${px}px "Young Serif", Georgia, serif`;

  // ---------- Aperçu sur le support ----------
  const out = $("#out"), octx = out.getContext("2d");
  function render() {
    if (!state.comp) return;
    const W = out.width, H = out.height, ps = 400, px = (W - ps) / 2, py = 60;
    const textile = product().type === "textile";
    octx.clearRect(0, 0, W, H);
    if (!textile) {
      const g = octx.createLinearGradient(0, 0, W, H);
      g.addColorStop(0, "#86a19c"); g.addColorStop(1, "#3d5156");
      octx.fillStyle = g;
      octx.beginPath(); octx.roundRect(50, 18, W - 100, H - 90, 22); octx.fill();
      const sh = octx.createLinearGradient(0, 0, W, 0);
      sh.addColorStop(0, "rgba(255,255,255,.3)"); sh.addColorStop(.5, "rgba(255,255,255,0)"); sh.addColorStop(1, "rgba(255,255,255,.12)");
      octx.fillStyle = sh; octx.fill();
      octx.strokeStyle = "rgba(255,255,255,.6)"; octx.lineWidth = 3; octx.stroke();
      const wood = octx.createLinearGradient(0, H - 76, 0, H - 26);
      wood.addColorStop(0, "#a9805a"); wood.addColorStop(1, "#6b4b2e");
      octx.fillStyle = wood; octx.beginPath(); octx.roundRect(28, H - 78, W - 56, 50, 8); octx.fill();
      octx.globalAlpha = .9; octx.drawImage(portrait(ps, [246, 249, 249]), px, py, ps, ps); octx.globalAlpha = 1;
      octx.fillStyle = "rgba(246,249,249,.92)";
    } else {
      octx.fillStyle = "#e8dcc4";
      octx.beginPath(); octx.roundRect(60, 30, W - 120, H - 40, 8); octx.fill();
      octx.strokeStyle = "#c9b892"; octx.lineWidth = 2.5; octx.setLineDash([7, 6]);
      octx.strokeRect(76, 46, W - 152, H - 72); octx.setLineDash([]);
      octx.drawImage(portrait(ps, [28, 26, 24]), px, py + 10, ps, ps);
      octx.fillStyle = "#1c1a18";
    }
    if (petName()) {
      octx.font = nameFont(48); octx.textAlign = "center";
      octx.fillText(petName(), W / 2, py + ps + 72);
    }
  }
  let raf = 0, timer = 0, runId = 0;
  function refresh(now) {
    cancelAnimationFrame(raf); raf = requestAnimationFrame(render);
    $("#iaBtn").hidden = !(state.comp && val("style") === "ia" && !iaResult());
    if (val("style") === "ia") { $("#busy").hidden = true; return; }
    if (!state.comp || !usesModel() || (sketch && sketch.key === sketchKey())) { $("#busy").hidden = true; return; }
    clearTimeout(timer);
    const id = ++runId;
    timer = setTimeout(async () => {
      $("#busy").textContent = $("#busy").dataset.label = "Dessin de votre animal…"; $("#busy").hidden = false;
      showProgress();
      try { await withTimeout(ensureSketch(), 120000, "dessin trop long"); } catch (err) {
        // IA indisponible (téléphone trop lent, mémoire, hors ligne) : on passe au style Pochoir
        console.warn("Dessin indisponible", err);
        $('input[name="style"][value="pochoir"]').checked = true;
        setStatus("Le dessin détaillé n'a pas pu se faire sur cet appareil : voici le style Pochoir.", true);
      }
      if (id !== runId) return;
      $("#busy").hidden = true; render();
    }, now === true ? 0 : 350);
  }
  const schedule = () => refresh();
  ["#zoom", "#detail", "#lum", "#petName", "#keepBg"].forEach((s) => $(s).addEventListener("input", schedule));
  $$('input[name="style"], input[name="forme"], input[name="cadrage"]').forEach((el) => el.addEventListener("change", schedule));

  // Recentrer en glissant
  let drag = null;
  out.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, y: e.clientY }; out.setPointerCapture(e.pointerId); $(".hint").hidden = true; });
  out.addEventListener("pointermove", (e) => {
    if (!drag || !state.comp) return;
    const k = cropRect().side / (out.getBoundingClientRect().width * 400 / out.width);
    state.panX += (e.clientX - drag.x) * k; state.panY += (e.clientY - drag.y) * k;
    drag = { x: e.clientX, y: e.clientY }; schedule();
  });
  out.addEventListener("pointerup", () => { drag = null; });

  // =====================================================================
  //  FICHIERS JOINTS À LA COMMANDE
  // =====================================================================
  const toBlob = (c, type, q) => new Promise((res) => c.toBlob(res, type, q));

  // Portrait noir sur blanc, prénom compris
  function stencil(S) {
    const name = petName();
    const c = document.createElement("canvas");
    c.width = S; c.height = name ? Math.round(S * 1.18) : S;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(portrait(S, [0, 0, 0]), 0, 0);
    if (name) { ctx.fillStyle = "#000"; ctx.font = nameFont(S * 0.11); ctx.textAlign = "center"; ctx.fillText(name, S / 2, S * 1.13); }
    return c;
  }

  // Version vectorielle (SVG) prête pour Design Space : uniquement les formes noires
  function stencilSVG() {
    const c = stencil(900);
    const imgd = c.getContext("2d").getImageData(0, 0, c.width, c.height);
    const svg = ImageTracer.imagedataToSVG(imgd, {
      pal: [{ r: 0, g: 0, b: 0, a: 255 }, { r: 255, g: 255, b: 255, a: 255 }],
      colorquantcycles: 1, ltres: 0.5, qtres: 0.5, pathomit: 8, roundcoords: 1,
      blurradius: 0, linefilter: true, viewbox: true, strokewidth: 0,
    });
    return svg.replace(/<path[^>]*fill="rgb\(255,255,255\)"[^>]*\/>/g, "");
  }

  async function photoFile() {
    const { img } = state, max = 2000, k = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    return new File([await toBlob(c, "image/jpeg", 0.88)], "photo-originale.jpg", { type: "image/jpeg" });
  }

  async function buildFiles() {
    if (usesModel() && val("style") !== "ia") await ensureSketch();
    const slug = (petName() || "animal").toLowerCase().normalize("NFD").replace(/[^a-z0-9]+/g, "-");
    return {
      photo: await photoFile(),
      png: new File([await toBlob(stencil(1200), "image/png")], `portrait-${slug}.png`, { type: "image/png" }),
      svg: new File([stencilSVG()], `decoupe-${slug}.svg`, { type: "image/svg+xml" }),
    };
  }

  function setFile(input, file) {
    const dt = new DataTransfer(); dt.items.add(file); input.files = dt.files;
  }

  // =====================================================================
  //  ENVOI
  // =====================================================================
  const form = $("#order");
  function setStatus(text, error) { $("#status").textContent = text; $("#status").className = "status" + (error ? " error" : ""); }

  function check() {
    let ok = true;
    for (const id of ["#fNom", "#fTel"]) {
      const bad = !$(id).value.trim();
      $(id).parentElement.classList.toggle("bad", bad);
      if (bad) ok = false;
    }
    if (!state.img) { setStatus("Ajoutez d'abord la photo de votre animal (étape 1).", true); $("#upload").scrollIntoView({ behavior: "smooth", block: "center" }); return false; }
    if (!ok) { setStatus("Il manque votre nom ou votre téléphone.", true); return false; }
    return true;
  }

  function fillHidden() {
    const p = product();
    $("#hProduit").value = p.nom;
    $("#hQte").value = qty;
    $("#hTotal").value = euro(p.prix * qty);
    $("#hStyle").value = `${val("style")}, ${val("forme")}`;
    $("#hSubject").value = `Commande portrait — ${$("#fNom").value.trim()} — ${p.nom}`;
    $("#hNext").value = location.href.split(/[?#]/)[0] + "?merci";
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!check()) return;
    const btn = $("#sendBtn");
    btn.disabled = true; btn.textContent = "Préparation de la photo…";
    try {
      const f = await buildFiles();
      setFile($("#fPhoto"), f.photo); setFile($("#fPortrait"), f.png); setFile($("#fSvg"), f.svg);
      fillHidden();
      form.action = `https://formsubmit.co/${C.email.trim()}`;
      btn.textContent = "Envoi en cours…";
      form.submit();
    } catch (err) {
      btn.disabled = false; btn.textContent = "Envoyer ma commande";
      setStatus("L'envoi automatique n'a pas fonctionné sur cet appareil. Utilisez WhatsApp ci-dessous.", true);
      $("#waBtn").hidden = !C.whatsapp;
    }
  });

  // WhatsApp : sur téléphone, partage direct avec la photo et l'aperçu
  if (C.whatsapp) $("#waBtn").hidden = false;
  $("#waBtn").addEventListener("click", async () => {
    if (!check()) return;
    fillHidden();
    const p = product();
    const text = [
      `Bonjour, je souhaite commander : ${p.nom} × ${qty} (${euro(p.prix * qty)})`,
      petName() && `Prénom à graver : ${petName()}`,
      `Nom : ${$("#fNom").value.trim()} — Tél : ${$("#fTel").value.trim()}`,
      `Retrait : ${$("#retrait").value}`,
    ].filter(Boolean).join("\n");
    const f = await buildFiles();
    const files = [f.photo, f.png];
    if (navigator.canShare && navigator.canShare({ files })) {
      try { await navigator.share({ files, text }); return; } catch (err) { if (err.name === "AbortError") return; }
    }
    window.open(`https://wa.me/${C.whatsapp}?text=${encodeURIComponent(text + "\n\n(J'envoie la photo juste après.)")}`, "_blank");
    setStatus("Pensez à joindre la photo dans la conversation WhatsApp.");
  });
}
