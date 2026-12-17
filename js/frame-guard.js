// Anti-clickjacking : l'appli ne s'affiche pas dans le cadre d'un autre site
// (frame-ancestors n'est pas utilisable dans une balise <meta>). Les pages du site peuvent l'intégrer.
if (window.top !== window.self) {
  let sameSite = false;
  try { sameSite = window.top.location.origin === window.location.origin; } catch { /* autre origine */ }
  if (!sameSite) {
    document.documentElement.hidden = true;
    try { window.top.location.replace(window.location.href); } catch { /* navigation bloquée : la page reste masquée */ }
  }
}
