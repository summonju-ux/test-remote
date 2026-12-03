// =====================================================================
//  Relais Nano Banana (Gemini) pour le site — Cloudflare Worker
//  La clé API reste ici, côté serveur : elle n'apparaît jamais sur le site.
//  Secrets / variables (voir worker/README.md) :
//    GEMINI_API_KEY   clé Google AI Studio (secret)
//    ALLOWED_ORIGINS  adresses autorisées, séparées par des virgules
//    MODEL            facultatif, modèle d'image (défaut : gemini-2.5-flash-image)
// =====================================================================

const PROMPTS = {
  gravure:
    "Turn this photo into a hand-drawn ink portrait of this exact animal, made to be engraved on clear acrylic. " +
    "Keep only the head and top of the chest, centered and filling the frame, same pose and angle as the photo. " +
    "Stay faithful to this individual animal: shape of the eyes, nose, ears, fur markings, stripes and whiskers. " +
    "Pure black lines on a pure white background, fine but clearly separated strokes, like a pen illustration. " +
    "No grey, no gradients, no shading fills, no color, no background, no frame, no text. Square image.",
  flex:
    "Turn this photo into a one-color stencil portrait of this exact animal, to be cut from heat transfer vinyl. " +
    "Keep only the head and top of the chest, centered and filling the frame, same pose and angle as the photo. " +
    "Stay faithful to this individual animal: eyes, nose, ears and fur markings must stay recognizable. " +
    "Solid pure black shapes on a pure white background only: no grey, no gradients, no thin hairlines, no tiny isolated dots, " +
    "every black shape large enough to be cut and weeded. No background, no frame, no text. Square image.",
};

const json = (data, status, headers) =>
  new Response(JSON.stringify(data), { status, headers: { ...headers, "Content-Type": "application/json" } });

export default {
  async fetch(req, env) {
    const origin = req.headers.get("Origin") || "";
    const allowed = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
    const okOrigin = allowed.includes(origin);
    const cors = {
      "Access-Control-Allow-Origin": okOrigin ? origin : "null",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      Vary: "Origin",
    };
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (req.method !== "POST") return json({ error: "POST uniquement" }, 405, cors);
    if (!okOrigin) return json({ error: "Site non autorisé." }, 403, cors);
    if (!env.GEMINI_API_KEY) return json({ error: "Clé API manquante sur le serveur." }, 500, cors);

    // Limite par visiteur (protège la facture) : voir [[ratelimits]] dans wrangler.toml
    if (env.LIMITEUR) {
      const { success } = await env.LIMITEUR.limit({ key: req.headers.get("CF-Connecting-IP") || "inconnu" });
      if (!success) return json({ error: "Trop de demandes. Réessayez dans une minute." }, 429, cors);
    }

    let body;
    try { body = await req.json(); } catch { return json({ error: "Requête invalide." }, 400, cors); }
    const { image, mime = "image/jpeg", type = "gravure" } = body || {};
    if (typeof image !== "string" || !image || image.length > 4_000_000 || !/^[A-Za-z0-9+/=]+$/.test(image))
      return json({ error: "Photo manquante ou trop lourde." }, 400, cors);
    if (!/^image\/(jpeg|png|webp)$/.test(mime)) return json({ error: "Format de photo non accepté." }, 400, cors);

    const model = env.MODEL || "gemini-2.5-flash-image";
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify({
        contents: [{ parts: [{ text: PROMPTS[type] || PROMPTS.gravure }, { inline_data: { mime_type: mime, data: image } }] }],
        generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: "1:1" } },
      }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      console.log("Erreur Gemini", r.status, JSON.stringify(data).slice(0, 1000));
      return json({ error: "Le service d'images n'a pas pu créer le portrait. Réessayez." }, 502, cors);
    }
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const out = parts.map((p) => p.inlineData || p.inline_data).find((d) => d && d.data);
    if (!out) {
      console.log("Pas d'image dans la réponse", JSON.stringify(data).slice(0, 1000));
      return json({ error: "Aucune image reçue. Essayez avec une autre photo." }, 502, cors);
    }
    return json({ image: out.data, mime: out.mimeType || out.mime_type || "image/png" }, 200, cors);
  },
};
