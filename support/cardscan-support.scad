// CardScan Dock — support de scan imprimé en 3D, pensé pour un comptoir de boutique.
//
// Vu de côté : un socle, une colonne arrière d'où part le capot (raccord arrondi), et une tablette
// de scan portée par une cloison. Tout en plaques fines et arrondies, d'une seule pièce.
//  1. Le téléphone se pose à plat sur le capot, dos contre la butée, objectif au-dessus de la fenêtre.
//  2. La carte se pose sur la tablette, entre les deux guides, calée contre le rebord avant :
//     l'appli (mode « Rafale avec support ») la reconnaît et l'ajoute toute seule.
//  3. On la pousse vers l'arrière (flèche gravée) : elle bascule dans le bac, debout, à la suite des autres.
//  4. Le bac se retire pour récupérer le lot, dans l'ordre du scan.
// Côtés et avant ouverts : la lumière de la pièce éclaire la carte ; l'inclinaison renvoie les reflets.
//
// Impression (blanc mat conseillé) : le corps se pose COUCHÉ SUR LE CÔTÉ, sans aucun support
// (profil à plat sur le plateau). Le bac s'imprime à l'endroit, sans support.
// PLA ou PETG mat, 0,2 mm, 3 périmètres, 20 %. Plateau d'au moins 200 × 200 mm.
// Logo gravé sur les deux flancs du bac et sur le socle, à l'avant. Pour un logo noir : un feutre fin
// dans la gravure, ou part = "logo" sur une imprimante multi-matériaux.
//
// Unités : millimètres. Ouvrir dans OpenSCAD (Fenêtre > Personnaliseur) pour régler.

/* [Carte] */
// Largeur d'une carte standard (Pokémon, Magic, One Piece, Lorcana : 63 ; Yu-Gi-Oh! : 59)
card_w = 63;
// Hauteur d'une carte standard (88 ; Yu-Gi-Oh! : 86)
card_h = 88;
// Place pour une pochette (sleeve)
sleeve = true;
// Jeu autour de la carte, entre les guides
clear = 1.0;

/* [Téléphone] */
// Distance objectif–carte. Si l'image est floue, augmentez-la (certains téléphones ne font pas la mise au point à moins de 12-15 cm).
cam_dist = 130; // [100:5:180]
// Fenêtre sous l'objectif (largeur × profondeur)
window_w = 56;
window_d = 44;

/* [Support] */
// Inclinaison de la tablette (bas à l'avant) : renvoie les reflets hors de l'objectif
tilt = 10; // [4:1:16]
// Épaisseur des plaques
t = 5;
// Hauteur utile du bac (les cartes y tiennent debout)
bin_h = 58;
// Profondeur utile du bac (≈ 100 cartes en pochette pour 40 mm)
bin_d = 44;
// Logo gravé
logo = true;
// Fichier du logo (SVG, une seule couleur) : remplacez-le pour graver votre propre logo
logo_file = "logo-cardscan.svg";
// Profondeur des gravures
engrave = 0.7;
// Pièce à exporter
part = "all"; // [all, dock, bac, logo]

/* [Hidden] */
$fn = 72;
pw = card_w + (sleeve ? 4 : 0) + 2 * clear;   // écart entre les guides
ph = card_h + (sleeve ? 4 : 0) + 2 * clear;
rail = 4;                                     // largeur d'un guide
W = pw + 2 * rail + 14;                       // largeur du support
lip = 4;                                      // rebord avant de la tablette (au-dessus du dessus)
Ls = t + ph * cos(tilt) + 4;                  // longueur de la tablette (y)
y0 = 0;                                       // avant de la tablette
yd = Ls - t;                                  // cloison sous l'arrière de la tablette
gap = 1.2;                                    // jeu du bac
bin_wall = 2.4;
bin_out_d = bin_d + 2 * bin_wall;
bin_y0 = Ls + gap;                            // le bac commence juste derrière la tablette
D = bin_y0 + bin_out_d + gap + t;             // profondeur totale
bin_top = t + bin_h + bin_wall;               // dessus du bac
sb = bin_top + 6;                             // dessus de la tablette à l'arrière : la carte bascule dans le bac
sf = sb - (Ls - t) * tan(tilt);               // dessus de la tablette à l'avant (derrière le rebord)
function shelf_top(y) = sf + (y - y0 - t) * tan(tilt);
card_cy = y0 + t + (ph / 2) * cos(tilt);
card_cz = shelf_top(card_cy);
hood_top = card_cz + cam_dist;
hood_bot = hood_top - t;
h0 = card_cy - window_d / 2 - 22;             // avant du capot
neck = 34;                                    // raccord arrondi capot–colonne
stop_h = 3;
edge = 1.2;                                   // arrondi des flancs

module fillet(c, r, q) { // congé concave dans le coin c, orienté par q = [±1, ±1]
  translate(c) scale(q) difference() { square(r); translate([r, r]) circle(r); }
}

// Profil vu de côté (y vers l'arrière, z vers le haut)
module profile() {
  offset(r = 1.2) offset(delta = -1.2) union() {
    square([D, t]);                                                  // socle
    translate([D - t, 0]) square([t, hood_top]);                     // colonne
    translate([h0, hood_bot]) square([D - h0, t]);                   // capot
    translate([D - 10, hood_top - 0.01]) square([10, stop_h]);       // butée du téléphone
    fillet([D - t, hood_bot], neck, [-1, -1]);                       // raccord capot–colonne
    fillet([D - t, t], 8, [-1, 1]);                                  // pied de colonne
    translate([yd, 0]) square([t, sb]);                              // cloison
    fillet([yd, t], 8, [-1, 1]); fillet([yd + t, t], 6, [1, 1]);     // pieds de cloison
    // tablette inclinée (plaque d'épaisseur t) et rebord avant
    polygon([[y0, sf - t], [Ls, sb - t], [Ls, sb], [y0 + t, sf], [y0 + t, sf + lip], [y0, sf + lip]]);
    fillet([yd, sb - t - 0.5], 10, [-1, -1]);                        // raccord tablette–cloison
  }
}

// Extrusion sur la largeur, flancs arrondis (marches fines : couches à l'impression)
module body() {
  n = 6;
  for (i = [0 : n - 1]) {
    tt = (i + 0.5) * edge / n;
    inset = edge - sqrt(edge * edge - (edge - tt) * (edge - tt));
    for (s = [-1, 1]) translate([s * (W / 2 - i * edge / n) - (s > 0 ? edge / n : 0), 0, 0])
      rotate([90, 0, 90]) linear_extrude(edge / n + 0.01) offset(delta = -inset) profile();
  }
  translate([-W / 2 + edge, 0, 0]) rotate([90, 0, 90]) linear_extrude(W - 2 * edge) profile();
}

module logo2d(len) resize([len, 0], auto = true) import(logo_file, center = true);

// guides de la carte sur la tablette (suivent la pente)
module rails() {
  for (s = [-1, 1]) translate([s * (pw / 2 + rail / 2), y0 + t, sf]) rotate([tilt, 0, 0])
    translate([-rail / 2, 0, -0.5]) cube([rail, (Ls - t - y0) / cos(tilt) - 0.5, 3.5]);
}

// flèche gravée sur la tablette : pousser vers le bac
module arrow2d() { polygon([[-2.5, 0], [2.5, 0], [2.5, 20], [8, 20], [0, 30], [-8, 20], [-2.5, 20]]); }

module engravings() {
  // flèche au centre de la tablette
  translate([0, y0 + t + 30, shelf_top(y0 + t + 30)]) rotate([tilt, 0, 0])
    translate([0, 0, -engrave]) linear_extrude(engrave + 1) arrow2d();
  // repères de l'objectif autour de la fenêtre
  for (r = [0, 90]) translate([0, card_cy, hood_top - 0.6]) rotate([0, 0, r])
    for (s = [-1, 1]) translate([s * ((r == 0 ? window_w : window_d) / 2 + 9), 0, 0]) cube([10, 1, 1.4], center = true);
  // logo sur le socle, à l'avant (visible sous la tablette)
  if (logo) translate([0, 14, t - engrave]) linear_extrude(engrave + 1) logo2d(min(W - 24, 70));
}

module dock() {
  difference() {
    union() { body(); rails(); }
    // fenêtre sous l'objectif
    translate([0, card_cy, hood_bot - 1]) linear_extrude(t + stop_h + 2)
      offset(r = 6) square([window_w - 12, window_d - 12], center = true);
    engravings();
  }
}

// Bac : fond, deux flancs évasés en haut (ils guident la carte qui bascule), paroi basse devant, dos plus haut
bw = W - 2;                                   // largeur extérieure (au pied)
flare = 4;                                    // évasement des flancs en haut
module flank(h, s) {
  // flanc vertical puis évasé vers l'extérieur sur les 14 derniers mm
  hull() {
    translate([s * (bw / 2 - bin_wall / 2), bin_out_d / 2, 0]) cube([bin_wall, bin_out_d, 0.01], center = true);
    translate([s * (bw / 2 - bin_wall / 2), bin_out_d / 2, h - 14]) cube([bin_wall, bin_out_d, 0.01], center = true);
  }
  hull() {
    translate([s * (bw / 2 - bin_wall / 2), bin_out_d / 2, h - 14]) cube([bin_wall, bin_out_d, 0.01], center = true);
    translate([s * (bw / 2 - bin_wall / 2 + flare), bin_out_d / 2, h]) cube([bin_wall, bin_out_d, 0.01], center = true);
  }
}
module bac() {
  h = bin_h + bin_wall;
  difference() {
    union() {
      translate([-bw / 2, 0, 0]) cube([bw, bin_out_d, bin_wall]);                    // fond
      for (s = [-1, 1]) flank(h, s);                                                // flancs
      translate([-bw / 2, 0, 0]) cube([bw, bin_wall, 14]);                          // paroi basse, avant
      translate([-bw / 2, bin_out_d - bin_wall, 0]) cube([bw, bin_wall, h * 0.7]);   // dos
    }
    // logo sur les deux flancs, lisible de l'extérieur
    if (logo) for (s = [-1, 1]) translate([s * (bw / 2 + 0.01), bin_out_d / 2, h * 0.42])
      rotate([90, 0, s > 0 ? 90 : -90]) translate([0, 0, -engrave]) linear_extrude(engrave + 0.01) logo2d(bin_out_d - 10);
  }
}

if (part == "dock") dock();
else if (part == "bac") bac();
else if (part == "logo") intersection() { body(); engravings(); }
else {
  color("#f2efe8") dock();
  color("#ebe6dc") translate([0, bin_y0, t + 0.2]) bac();
}
