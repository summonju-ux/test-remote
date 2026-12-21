// CardScan Dock — support de scan imprimé en 3D, pensé pour un comptoir de boutique.
//
// Vu de côté, un seul profil : socle, colonne arrière, tablette de scan et capot.
//  1. On pose le téléphone à plat sur le capot, dos contre la butée, objectif au-dessus de la fenêtre.
//  2. On pose une carte sur la tablette inclinée : l'appli (mode « Rafale avec support ») la reconnaît.
//  3. On pousse la carte vers l'avant : elle passe la petite butée et tombe dans le tiroir.
//  4. On sort le tiroir par l'avant pour récupérer la pile.
// Côtés et avant ouverts : la lumière de la pièce éclaire la carte ; l'inclinaison renvoie les reflets.
//
// Impression (blanc mat conseillé) : le corps se pose COUCHÉ SUR LE CÔTÉ, sans aucun support
// (profil à plat sur le plateau, arrondis des flancs faits couche par couche, fenêtre en pont).
// Plateau d'au moins 220 × 220 mm. PLA ou PETG mat, 0,2 mm, 3 périmètres, 15-20 %.
// Le tiroir s'imprime à l'endroit, sans support.
// Le logo est gravé sur les deux flancs du capot (à hauteur d'yeux) et sur la façade du tiroir :
// l'ombre de la gravure le rend lisible même en blanc sur blanc. Pour un logo noir : un feutre fin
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
// Jeu autour de la carte
clear = 1.0;

/* [Téléphone] */
// Distance objectif–carte. Si l'image est floue, augmentez-la (certains téléphones ne font pas la mise au point à moins de 12-15 cm).
cam_dist = 130; // [100:5:180]
// Côté de la fenêtre sous l'objectif
window = 50;

/* [Support] */
// Inclinaison de la tablette (vers l'avant) : renvoie les reflets hors de l'objectif
tilt = 10; // [4:1:16]
// Largeur du support
width = 112;
// Hauteur utile du tiroir (≈ 100 cartes en pochette pour 40 mm)
drawer_h = 40;
// Logo gravé
logo = true;
// Fichier du logo (SVG, une seule couleur) : remplacez-le pour graver votre propre logo
logo_file = "logo-cardscan.svg";
// Profondeur de la gravure
logo_depth = 0.8;
// Logements de patins antidérapants sous le socle (diamètre, 0 = aucun)
pad_d = 12;
// Pièce à exporter
part = "all"; // [all, dock, tiroir, logo]

/* [Hidden] */
$fn = 64;
pw = card_w + (sleeve ? 4 : 0) + 2 * clear;   // largeur de la poche
ph = card_h + (sleeve ? 4 : 0) + 2 * clear;   // longueur de la poche
W = max(width, pw + 30);
base_t = 8;
shelf_t = 9;
hood_t = 16;
col_d = 22;
r_out = 3; r_in = 14; edge = 2;               // arrondis
recess = 1.4;                                 // creux de la carte dans la tablette (butée avant)
lip = 3;                                      // butée avant
tol = 0.6;                                    // jeu du tiroir
dw = pw + 14;                                 // largeur extérieure du tiroir
dh = drawer_h + 2;                            // hauteur extérieure du tiroir
s0 = 46;                                      // avant de la tablette
col_y0 = s0 + lip + ph / cos(tilt) + 2;       // face avant de la colonne
D = col_y0 + col_d;                           // profondeur totale
sf = base_t + dh + tol + 4 + shelf_t;         // dessus de la tablette, à l'avant (point bas)
sb = sf + (col_y0 - s0) * tan(tilt);          // dessus de la tablette, à l'arrière
function shelf_top(y) = sf + (y - s0) * tan(tilt);
card_cy = s0 + lip + (ph / 2) * cos(tilt);
card_cz = shelf_top(card_cy) - recess;
hood_top = card_cz + cam_dist;                // le dos du téléphone (et l'objectif) repose ici
hood_bot = hood_top - hood_t;
h0 = s0 - 6;                                  // avant du capot
stop_h = 3;

// Profil vu de côté (y vers l'arrière, z vers le haut)
module profile() {
  offset(r = r_out) offset(delta = -r_out)        // arrondis extérieurs
  offset(r = -r_in) offset(delta = r_in)          // congés intérieurs
  polygon([
    [0, 0], [D, 0], [D, hood_top + stop_h], [D - 10, hood_top + stop_h], [D - 10, hood_top],
    [h0, hood_top], [h0, hood_bot], [col_y0, hood_bot],
    [col_y0, sb], [s0, sf], [s0, sf - shelf_t], [col_y0, sb - shelf_t - 6],
    [col_y0, base_t], [0, base_t],
  ]);
}

// Extrusion du profil sur la largeur, flancs arrondis (marches de 0,25 mm : une couche à l'impression)
module body() {
  n = 8;
  for (i = [0 : n - 1]) {
    t = (i + 0.5) * edge / n;
    inset = edge - sqrt(edge * edge - (edge - t) * (edge - t));
    for (s = [-1, 1]) translate([s * (W / 2 - i * edge / n) - (s > 0 ? edge / n : 0), 0, 0])
      rotate([90, 0, 90]) linear_extrude(edge / n + 0.01) offset(delta = -inset) profile();
  }
  translate([-W / 2 + edge, 0, 0]) rotate([90, 0, 90]) linear_extrude(W - 2 * edge) profile();
}

module logo2d(len) resize([len, 0], auto = true) import(logo_file, center = true);

// Logo sur la bande du capot, des deux côtés, lisible de gauche à droite
module logo_cut() {
  len = min((hood_t - 2 * edge - 3) * 1132.7 / 104, D - h0 - 30);
  for (s = [-1, 1]) translate([s * (W / 2 + 0.01), (h0 + D) / 2 - 3, hood_bot + hood_t / 2])
    rotate([90, 0, s > 0 ? 90 : -90]) translate([0, 0, -logo_depth])
      linear_extrude(logo_depth + 0.01) logo2d(len);
}

module dock() {
  difference() {
    union() {
      body();
      // rails du tiroir sur le socle
      for (s = [-1, 1]) translate([s * (dw / 2 + tol + 1.5) - 1.5, 4, base_t - 0.01])
        cube([3, col_y0 - 6, 4]);
    }
    // poche de la carte dans la tablette inclinée, petite butée à l'avant ; la colonne sert de butée arrière
    translate([0, s0, sf]) rotate([tilt, 0, 0]) translate([-pw / 2, lip, -recess]) cube([pw, ph + 0.5, 20]);
    // fenêtre sous l'objectif
    translate([0, card_cy, hood_bot - 1]) linear_extrude(hood_t + 2) offset(r = 5) square(window - 10, center = true);
    // repères d'alignement de l'objectif sur le capot
    for (r = [0, 90]) translate([0, card_cy, hood_top - 0.6]) rotate([0, 0, r])
      for (s = [-1, 1]) translate([s * (window / 2 + 11), 0, 0]) cube([12, 1, 1.2], center = true);
    // patins antidérapants
    if (pad_d > 0) for (x = [-W / 2 + pad_d, W / 2 - pad_d], y = [pad_d, D - pad_d])
      translate([x, y, -1]) cylinder(d = pad_d + 0.5, h = 2);
    if (logo) logo_cut();
  }
}

// Tiroir : sous la tablette, il dépasse à l'avant pour recevoir la carte qui tombe ; se tire par l'avant
dl = col_y0 - 8;                              // longueur extérieure
module tiroir() {
  difference() {
    translate([-dw / 2, 0, 0]) rounded_box([dw, dl, dh], 4);
    translate([-dw / 2 + 2.4, 2.4, 2]) rounded_box([dw - 4.8, dl - 4.8, dh], 2);
    // poignée : creux dans la façade
    translate([0, -1, dh]) rotate([-90, 0, 0]) scale([1, 0.6, 1]) cylinder(r = 14, h = 5);
    if (logo) translate([0, 0.01, dh / 2 - 6]) rotate([90, 0, 0]) translate([0, 0, -logo_depth])
      linear_extrude(logo_depth + 0.01) logo2d(dw - 24);
  }
}
module rounded_box(size, r) {
  translate([r, r, 0]) linear_extrude(size[2]) offset(r = r) square([size[0] - 2 * r, size[1] - 2 * r]);
}

if (part == "dock") dock();
else if (part == "tiroir") tiroir();
else if (part == "logo") intersection() { body(); logo_cut(); }
else {
  color("#f2efe8") dock();
  color("#e9e5dc") translate([0, 4, base_t + 0.3]) tiroir();
}
