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
    // Le style suit le support : dessin pour la gravure, pochoir pour le thermocollage
    $(`input[name="style"][value="${product().type === "textile" ? "pochoir" : "dessin"}"]`).checked = true;
    updateTotal(); schedule();
  }));
  updateTotal();

  // =====================================================================
  //  TRAITEMENT DE LA PHOTO
  // =====================================================================
  const state = { img: null, file: null, panX: 0, panY: 0 };

  function loadFile(file) {
    if (!file || !file.type.startsWith("image/")) return;
    const img = new Image();
    img.onload = () => {
      Object.assign(state, { img, file, panX: 0, panY: 0 });
      $("#upload").hidden = true; $("#studio").hidden = false;
      setStatus("La photo et l'aperçu partent avec la commande.");
      render();
    };
    img.src = URL.createObjectURL(file);
  }
  $("#photo").addEventListener("change", (e) => loadFile(e.target.files[0]));
  const up = $("#upload");
  ["dragenter", "dragover"].forEach((t) => up.addEventListener(t, (e) => { e.preventDefault(); up.classList.add("over"); }));
  ["dragleave", "drop"].forEach((t) => up.addEventListener(t, (e) => { e.preventDefault(); up.classList.remove("over"); }));
  up.addEventListener("drop", (e) => loadFile(e.dataTransfer.files[0]));
  $("#changePhoto").onclick = () => $("#photo").click();

  // Flou rapide (somme glissante), horizontal puis vertical
  function blur(src, w, r) {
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

  // Recadrage carré + niveaux de gris + contraste automatique + fond éclairci sur les bords
  function grayCrop(S) {
    const { img } = state;
    const zoom = +$("#zoom").value / 100;
    const side = Math.min(img.width, img.height) / zoom;
    const mx = (img.width - side) / 2, my = (img.height - side) / 2;
    state.panX = Math.max(-mx, Math.min(mx, state.panX));
    state.panY = Math.max(-my, Math.min(my, state.panY));
    const c = document.createElement("canvas"); c.width = c.height = S;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, mx - state.panX, my - state.panY, side, side, 0, 0, S, S);
    const d = ctx.getImageData(0, 0, S, S).data;
    const g = new Float32Array(S * S), hist = new Uint32Array(256);
    for (let i = 0; i < g.length; i++) {
      const v = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
      g[i] = v; hist[v | 0]++;
    }
    let lo = 0, hi = 255, acc = 0;
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc < g.length * 0.02) lo = v; if (acc < g.length * 0.98) hi = v; }
    const k = 255 / Math.max(30, hi - lo), lum = +$("#lum").value;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const i = y * S + x;
      let v = (g[i] - lo) * k + lum;
      const dist = Math.hypot(x - S / 2, y - S / 2) / (S / 2);
      const t = Math.min(1, Math.max(0, (dist - 0.72) / 0.28));
      v += (255 - v) * t * t * (3 - 2 * t);
      g[i] = Math.max(0, Math.min(255, v));
    }
    return g;
  }

  // Lisse le masque (vote majoritaire 3×3)
  function majority(m, S) {
    const o = new Uint8Array(m.length);
    for (let y = 1; y < S - 1; y++) for (let x = 1; x < S - 1; x++) {
      const i = y * S + x;
      const n = m[i - S - 1] + m[i - S] + m[i - S + 1] + m[i - 1] + m[i] + m[i + 1] + m[i + S - 1] + m[i + S] + m[i + S + 1];
      o[i] = n >= 5 ? 1 : 0;
    }
    return o;
  }

  // Supprime les petites taches (value=1) ou bouche les petits trous (value=0)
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

  // Masque final : 1 = gravé / imprimé
  function makeMask(S) {
    const detail = +$("#detail").value / 100;
    const sc = S / 500;
    const g = grayCrop(S);
    let m = new Uint8Array(S * S);
    if (val("style") === "dessin") {
      const b = blur(g, S, Math.max(1, Math.round(sc)));
      const local = blur(b, S, Math.round(S / 30));
      const c = 13 - detail * 8, dark = 28 + detail * 30;
      for (let i = 0; i < m.length; i++) m[i] = b[i] < local[i] - c || b[i] < dark ? 1 : 0;
      m = majority(m, S);
      removeSmall(m, S, 1, Math.round(14 * sc * sc * (1.4 - detail)));
    } else {
      const b = blur(g, S, Math.round(2 * sc));
      const local = blur(b, S, Math.round(S / 18));
      const thr = 30 + detail * 60, c = 16 - detail * 8;
      for (let i = 0; i < m.length; i++) m[i] = b[i] < thr || b[i] < local[i] - c ? 1 : 0;
      m = majority(majority(m, S), S);
      const area = Math.round(60 * sc * sc * (1.4 - detail));
      removeSmall(m, S, 1, area); removeSmall(m, S, 0, area);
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
    if (!state.img) return;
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
  let raf = 0;
  const schedule = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(render); };
  ["#zoom", "#detail", "#lum", "#petName"].forEach((s) => $(s).addEventListener("input", schedule));
  $$('input[name="style"], input[name="forme"]').forEach((el) => el.addEventListener("change", schedule));

  // Recentrer en glissant
  let drag = null;
  out.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, y: e.clientY }; out.setPointerCapture(e.pointerId); $(".hint").hidden = true; });
  out.addEventListener("pointermove", (e) => {
    if (!drag || !state.img) return;
    const side = Math.min(state.img.width, state.img.height) / (+$("#zoom").value / 100);
    const k = side / (out.getBoundingClientRect().width * 400 / out.width);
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
