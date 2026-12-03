(() => {
  const C = window.SITE_CONFIG;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const euro = (n) => n.toLocaleString("fr-FR", { style: "currency", currency: "EUR" });

  // ---------- Textes de configuration ----------
  $$("[data-cfg]").forEach((el) => { if (C[el.dataset.cfg]) el.textContent = C[el.dataset.cfg]; });
  document.title = `${C.nom} — portrait gravé de votre animal`;

  // ---------- Produits ----------
  $("#products").innerHTML = C.produits.map((p) => `
    <article class="product">
      <span class="tag">${p.type === "acrylique" ? "Gravure acrylique" : "Thermocollage"}</span>
      <h3>${p.nom}</h3>
      <p>${p.detail}</p>
      <span class="price">${euro(p.prix)}</span>
    </article>`).join("");

  const produitSelect = $("#produitSelect");
  produitSelect.innerHTML = C.produits.map((p) => `<option value="${p.id}">${p.nom} — ${euro(p.prix)}</option>`).join("");

  // ---------- Marchés ----------
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const upcoming = C.marches
    .map((m) => ({ ...m, d: new Date(m.date + "T12:00:00") }))
    .filter((m) => m.d >= today)
    .sort((a, b) => a.d - b.d);
  const fmtDay = new Intl.DateTimeFormat("fr-FR", { weekday: "long" });
  const fmtMonth = new Intl.DateTimeFormat("fr-FR", { month: "short" });
  const fmtShort = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long" });
  $("#markets").innerHTML = upcoming.length
    ? upcoming.map((m) => `
      <li>
        <div class="date"><b>${m.d.getDate()}</b><small>${fmtMonth.format(m.d)}</small></div>
        <div><strong>${m.lieu}</strong><br><span class="small">${fmtDay.format(m.d)}</span></div>
        <div class="hours">${m.horaires || ""}</div>
      </li>`).join("")
    : `<li><div></div><div>Les prochaines dates arrivent bientôt.</div></li>`;
  $("#retraitSelect").innerHTML =
    upcoming.map((m) => `<option>Retrait au marché du ${fmtShort.format(m.d)} — ${m.lieu}</option>`).join("") +
    `<option>Envoi postal</option>`;

  // ---------- Pied de page ----------
  const contacts = [];
  if (C.email) contacts.push(`<a href="mailto:${C.email}">${C.email}</a>`);
  if (C.whatsapp) contacts.push(`<a href="https://wa.me/${C.whatsapp}">WhatsApp</a>`);
  if (C.instagram) contacts.push(`<a href="https://instagram.com/${C.instagram}">Instagram @${C.instagram}</a>`);
  $("#footerContact").innerHTML = contacts.join(" · ");

  // =====================================================================
  //  STUDIO D'APERÇU
  // =====================================================================
  const out = $("#out");
  const octx = out.getContext("2d");
  const mock = $("#mock");
  const state = { img: null, panX: 0, panY: 0 };
  const val = (name) => $(`input[name="${name}"]:checked`).value;

  function loadFile(file) {
    if (!file || !file.type.startsWith("image/")) return;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      state.img = img; state.panX = 0; state.panY = 0;
      mock.classList.add("has-img");
      $("#dlStencil").disabled = false;
      render();
    };
    img.src = url;
  }
  $("#photo").addEventListener("change", (e) => loadFile(e.target.files[0]));
  const drop = $("#drop");
  ["dragenter", "dragover"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add("over"); }));
  ["dragleave", "drop"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
  drop.addEventListener("drop", (e) => loadFile(e.dataTransfer.files[0]));

  // Recadrage carré du centre de la photo (avec zoom et déplacement), en niveaux de gris
  function grayCrop(size) {
    const { img } = state;
    const zoom = +$("#zoom").value / 100;
    const side = Math.min(img.width, img.height) / zoom;
    const maxX = (img.width - side) / 2, maxY = (img.height - side) / 2;
    state.panX = Math.max(-maxX, Math.min(maxX, state.panX));
    state.panY = Math.max(-maxY, Math.min(maxY, state.panY));
    const sx = (img.width - side) / 2 - state.panX;
    const sy = (img.height - side) / 2 - state.panY;
    const c = document.createElement("canvas");
    c.width = c.height = size;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
    const d = ctx.getImageData(0, 0, size, size).data;
    const lum = +$("#lum").value;
    const g = new Float32Array(size * size);
    for (let i = 0; i < g.length; i++) {
      g[i] = Math.max(0, Math.min(255, 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2] + lum));
    }
    return g;
  }

  function boxBlur(src, w, r) {
    const tmp = new Float32Array(src.length), dst = new Float32Array(src.length);
    for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
      let s = 0, n = 0;
      for (let k = -r; k <= r; k++) { const xx = x + k; if (xx >= 0 && xx < w) { s += src[y * w + xx]; n++; } }
      tmp[y * w + x] = s / n;
    }
    for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
      let s = 0, n = 0;
      for (let k = -r; k <= r; k++) { const yy = y + k; if (yy >= 0 && yy < w) { s += tmp[yy * w + x]; n++; } }
      dst[y * w + x] = s / n;
    }
    return dst;
  }

  // Renvoie un masque : 1 = zone gravée / imprimée
  function makeMask(size) {
    const style = val("style");
    const detail = +$("#detail").value / 100;
    const g = grayCrop(size);
    const mask = new Uint8Array(size * size);
    const scale = size / 500;

    if (style === "trait") {
      const b = boxBlur(g, size, Math.max(1, Math.round((2.2 - detail * 1.4) * scale)));
      const thr = 140 - detail * 105;
      for (let y = 1; y < size - 1; y++) for (let x = 1; x < size - 1; x++) {
        const i = y * size + x;
        const gx = -b[i - size - 1] - 2 * b[i - 1] - b[i + size - 1] + b[i - size + 1] + 2 * b[i + 1] + b[i + size + 1];
        const gy = -b[i - size - 1] - 2 * b[i - size] - b[i - size + 1] + b[i + size - 1] + 2 * b[i + size] + b[i + size + 1];
        if (Math.hypot(gx, gy) > thr) mask[i] = 1;
      }
      // Les zones très sombres (yeux, truffe) sont pleines
      for (let i = 0; i < g.length; i++) if (b[i] < 40 + detail * 20) mask[i] = 1;
    } else if (style === "gravure") {
      // Tramage Floyd–Steinberg avec contraste réglable
      const contrast = 1 + detail * 1.2;
      const e = Float32Array.from(g, (v) => (v - 128) * contrast + 128);
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const i = y * size + x, old = e[i], nv = old < 128 ? 0 : 255, err = old - nv;
        if (nv === 0) mask[i] = 1;
        if (x + 1 < size) e[i + 1] += err * 7 / 16;
        if (y + 1 < size) {
          if (x > 0) e[i + size - 1] += err * 3 / 16;
          e[i + size] += err * 5 / 16;
          if (x + 1 < size) e[i + size + 1] += err / 16;
        }
      }
    } else {
      // Pochoir : aplats, idéal pour le thermocollage
      const b = boxBlur(g, size, Math.max(1, Math.round(3 * scale)));
      const thr = 70 + detail * 90;
      for (let i = 0; i < b.length; i++) if (b[i] < thr) mask[i] = 1;
    }
    return mask;
  }

  function shapePath(ctx, shape, x, y, s) {
    ctx.beginPath();
    if (shape === "rond") ctx.arc(x + s / 2, y + s / 2, s / 2, 0, Math.PI * 2);
    else if (shape === "carre") ctx.roundRect(x, y, s, s, s * 0.08);
    else {
      const cx = x + s / 2;
      ctx.moveTo(cx, y + s * 0.96);
      ctx.bezierCurveTo(x - s * 0.1, y + s * 0.55, x + s * 0.05, y + s * 0.02, cx, y + s * 0.24);
      ctx.bezierCurveTo(x + s * 0.95, y + s * 0.02, x + s * 1.1, y + s * 0.55, cx, y + s * 0.96);
      ctx.closePath();
    }
  }

  // Dessine le portrait (couleur + forme) sur un canvas de taille "size"
  function portraitCanvas(size, color) {
    const mask = makeMask(size);
    const c = document.createElement("canvas");
    c.width = c.height = size;
    const ctx = c.getContext("2d");
    const id = ctx.createImageData(size, size);
    const [r, g, b] = color;
    for (let i = 0; i < mask.length; i++) if (mask[i]) {
      id.data[i * 4] = r; id.data[i * 4 + 1] = g; id.data[i * 4 + 2] = b; id.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(id, 0, 0);
    const shape = val("forme");
    const pad = size * 0.02;
    ctx.globalCompositeOperation = "destination-in";
    shapePath(ctx, shape, pad, pad, size - pad * 2);
    ctx.fill();
    ctx.globalCompositeOperation = "source-over";
    ctx.strokeStyle = `rgb(${r},${g},${b})`;
    ctx.lineWidth = size * 0.012;
    shapePath(ctx, shape, pad, pad, size - pad * 2);
    ctx.stroke();
    return c;
  }

  function petName() { return $("#petName").value.trim(); }

  function render() {
    if (!state.img) return;
    const W = out.width, H = out.height;
    const support = val("support");
    octx.clearRect(0, 0, W, H);
    const ps = 400, px = (W - ps) / 2, py = 70;

    if (support === "acrylique") {
      // Plaque acrylique sur socle bois
      const grad = octx.createLinearGradient(0, 0, W, H);
      grad.addColorStop(0, "#7d9897"); grad.addColorStop(1, "#3a4c52");
      octx.fillStyle = grad;
      octx.beginPath(); octx.roundRect(40, 20, W - 80, H - 100, 26); octx.fill();
      const shine = octx.createLinearGradient(0, 0, W, 0);
      shine.addColorStop(0, "rgba(255,255,255,.28)"); shine.addColorStop(.45, "rgba(255,255,255,0)"); shine.addColorStop(1, "rgba(255,255,255,.12)");
      octx.fillStyle = shine; octx.fill();
      octx.strokeStyle = "rgba(255,255,255,.55)"; octx.lineWidth = 3; octx.stroke();
      const wood = octx.createLinearGradient(0, H - 80, 0, H - 30);
      wood.addColorStop(0, "#a57a4d"); wood.addColorStop(1, "#6f4f2f");
      octx.fillStyle = wood; octx.beginPath(); octx.roundRect(20, H - 82, W - 40, 50, 8); octx.fill();
      octx.globalAlpha = 0.88;
      octx.drawImage(portraitCanvas(ps, [245, 248, 248]), px, py, ps, ps);
      octx.globalAlpha = 1;
      octx.fillStyle = "rgba(245,248,248,.9)";
    } else {
      // Tote bag en coton
      octx.fillStyle = "#e9dfcc";
      octx.beginPath(); octx.roundRect(50, 40, W - 100, H - 60, 10); octx.fill();
      octx.strokeStyle = "#cbbd9f"; octx.lineWidth = 3;
      octx.setLineDash([8, 7]); octx.strokeRect(66, 56, W - 132, H - 92); octx.setLineDash([]);
      octx.drawImage(portraitCanvas(ps, [30, 27, 24]), px, py + 10, ps, ps);
      octx.fillStyle = "#1e1b18";
    }
    const name = petName();
    if (name) {
      octx.font = '400 46px "Young Serif", Georgia, serif';
      octx.textAlign = "center";
      octx.fillText(name, W / 2, py + ps + 70);
    }
  }

  ["#detail", "#lum", "#zoom"].forEach((s) => $(s).addEventListener("input", render));
  $$('input[name="style"], input[name="forme"], input[name="support"]').forEach((el) => el.addEventListener("change", render));
  $("#petName").addEventListener("input", () => { $("#orderPetName").value = $("#petName").value; render(); });

  // Déplacer la photo en glissant sur l'aperçu
  let drag = null;
  out.addEventListener("pointerdown", (e) => { if (state.img) { drag = { x: e.clientX, y: e.clientY }; out.setPointerCapture(e.pointerId); } });
  out.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const zoom = +$("#zoom").value / 100;
    const k = (Math.min(state.img.width, state.img.height) / zoom) / out.getBoundingClientRect().width * 1.4;
    state.panX += (e.clientX - drag.x) * k; state.panY += (e.clientY - drag.y) * k;
    drag = { x: e.clientX, y: e.clientY };
    render();
  });
  out.addEventListener("pointerup", () => { drag = null; });
  out.style.touchAction = "none";
  out.style.cursor = "grab";

  // Télécharger le portrait seul, en noir sur blanc, haute définition
  $("#dlStencil").addEventListener("click", () => {
    const S = 1200, name = petName();
    const c = document.createElement("canvas");
    c.width = S; c.height = name ? S + 200 : S;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(portraitCanvas(S, [0, 0, 0]), 0, 0);
    if (name) {
      ctx.fillStyle = "#000"; ctx.font = '400 120px "Young Serif", Georgia, serif'; ctx.textAlign = "center";
      ctx.fillText(name, S / 2, S + 140);
    }
    const a = document.createElement("a");
    a.download = `portrait-${(name || "animal").toLowerCase().replace(/[^a-z0-9]+/gi, "-")}.png`;
    a.href = c.toDataURL("image/png");
    a.click();
  });

  // =====================================================================
  //  COMMANDE
  // =====================================================================
  const form = $("#orderForm");
  const msg = $("#formMsg");

  function updateTotal() {
    const p = C.produits.find((x) => x.id === produitSelect.value);
    const q = Math.max(1, +form.qte.value || 1);
    $("#total").textContent = p ? euro(p.prix * q) : "—";
  }
  form.addEventListener("input", updateTotal);
  updateTotal();

  function buildOrder() {
    for (const el of [form.nom, form.tel]) el.classList.add("touched");
    if (!form.nom.value.trim() || !form.tel.value.trim()) {
      msg.textContent = "Merci d'indiquer au moins votre nom et votre téléphone.";
      msg.className = "small error";
      return null;
    }
    const p = C.produits.find((x) => x.id === produitSelect.value);
    const q = Math.max(1, +form.qte.value || 1);
    const lines = [
      "Bonjour, je souhaite commander un portrait de mon animal.",
      "",
      `Nom : ${form.nom.value.trim()}`,
      `Téléphone : ${form.tel.value.trim()}`,
      form.email.value.trim() && `E-mail : ${form.email.value.trim()}`,
      `Produit : ${p.nom} × ${q} (${euro(p.prix * q)} indicatif)`,
      `Animal : ${form.animal.value}`,
      form.prenom.value.trim() && `Prénom à graver : ${form.prenom.value.trim()}`,
      form.taille.value.trim() && `Taille / couleur : ${form.taille.value.trim()}`,
      state.img && `Style choisi dans l'aperçu : ${val("style")}, forme ${val("forme")}`,
      `Retrait : ${form.retrait.value}`,
      form.message.value.trim() && `\nMessage : ${form.message.value.trim()}`,
      "",
      "(Je joins la photo de mon animal à ce message.)",
    ];
    msg.textContent = "N'oubliez pas de joindre la photo de votre animal (et l'aperçu si vous l'avez téléchargé) avant d'envoyer.";
    msg.className = "small";
    return lines.filter(Boolean).join("\n");
  }

  $("#sendMail").addEventListener("click", () => {
    const body = buildOrder(); if (!body) return;
    const subject = `Commande portrait — ${form.nom.value.trim()}`;
    location.href = `mailto:${C.email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  });
  $("#sendWa").addEventListener("click", () => {
    const body = buildOrder(); if (!body) return;
    window.open(`https://wa.me/${C.whatsapp}?text=${encodeURIComponent(body)}`, "_blank", "noopener");
  });
})();
