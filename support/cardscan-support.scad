// CardScan Dock — support imprimé en 3D pour scanner ses cartes en rafale.
// On pose le téléphone à plat sur le plateau, objectif au-dessus de la fenêtre,
// puis on glisse les cartes une à une dans le bac : l'appli (mode « Support »)
// les reconnaît et les ajoute à la pile toute seule.
//
// Deux pièces, imprimables sans supports :
//   part = "base"  : socle, bac à carte incliné, deux parois (imprimé debout)
//   part = "shelf" : plateau du téléphone (imprimé à plat, il s'emboîte sur les tétons)
// Conseils : PLA ou PETG mat ; socle dans une couleur vive et unie (bleu, vert) : elle contraste
// avec les bordures noires, blanches et jaunes des cartes et aide la détection des bords
// (à défaut, une feuille de papier de couleur au fond du bac). 0,2 mm, 3 périmètres, 15 %.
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
cam_dist = 140; // [100:5:220]
// Largeur du plateau (plus large que le téléphone pour pouvoir le décaler)
shelf_w = 124;
// Profondeur du plateau
shelf_d = 104;
// Côté de la fenêtre sous l'objectif
window = 46;

/* [Support] */
// Inclinaison du bac : renvoie le reflet des lampes (et du flash) hors de l'objectif
tilt = 10; // [0:1:20]
// Épaisseur des parois
wall = 4;
// Pièce à exporter
part = "all"; // [all, base, shelf]

/* [Hidden] */
$fn = 48;
pw = card_w + (sleeve ? 4 : 0) + 2 * clear;   // largeur de la poche
ph = card_h + (sleeve ? 4 : 0) + 2 * clear;   // longueur de la poche
rim = 5;                                      // bords du bac autour de la poche
tray_w = pw + 2 * rim;
tray_d = ph + rim + 2;                        // ouvert à l'avant, butée à l'arrière
gap = 3;                                      // entre bac et parois
base_w = tray_w + 2 * gap + 2 * wall;
base_d = tray_d + 16;
plate_t = 3;                                  // épaisseur du socle
front_h = 6;                                  // hauteur du bac à l'avant
recess = 2.2;                                 // profondeur de la poche (carte + pochette)
tray_y0 = 4;                                  // début du bac
// centre de la carte (sur la surface inclinée)
card_cy = tray_y0 + (ph / 2) * cos(tilt);
card_cz = plate_t + front_h + tray_d * sin(tilt) - recess - (ph / 2) * sin(tilt);
shelf_t = 4;
shelf_z = card_cz + cam_dist - shelf_t;       // dessous du plateau (= haut des parois)
peg_d = 6; peg_h = 4; peg_tol = 0.4;
peg_y = [card_cy - 32, card_cy + 32];
wall_x = base_w / 2 - wall / 2;

module rounded_box(size, r) {
  // pavé aux arêtes verticales arrondies, coin à l'origine
  hull() for (x = [r, size[0] - r], y = [r, size[1] - r]) translate([x, y, 0]) cylinder(r = r, h = size[2]);
}

// Bac incliné : le dessus descend vers l'arrière ; la carte glisse dedans par l'avant
// et vient se caler contre la butée arrière.
back_h = front_h;                              // hauteur du bac à l'arrière (point bas)
top_front = plate_t + back_h + tray_d * sin(tilt);
module tray() {
  difference() {
    hull() {
      translate([-tray_w / 2, tray_y0, 0]) cube([tray_w, 0.01, top_front]);
      translate([-tray_w / 2, tray_y0 + tray_d * cos(tilt), 0]) cube([tray_w, 0.01, plate_t + back_h]);
    }
    // la poche, dans le plan incliné, qui déborde à l'avant pour glisser la carte
    translate([0, tray_y0, top_front]) rotate([-tilt, 0, 0])
      translate([-pw / 2, -10, -recess]) cube([pw, ph + 10, recess + 40]);
    // encoche pour attraper la carte
    translate([0, tray_y0 - 1, top_front]) rotate([-tilt, 0, 0])
      scale([1, 0.8, 1]) cylinder(r = 14, h = 40, center = true);
  }
  // butée arrière
  translate([0, tray_y0, top_front]) rotate([-tilt, 0, 0])
    translate([-tray_w / 2, ph, -recess]) cube([tray_w, tray_d - ph, recess + 4]);
}

module side_wall(side) {
  h = shelf_z;
  translate([side * wall_x - wall / 2, 0, 0]) difference() {
    cube([wall, base_d, h]);
    // grande fenêtre : lumière, vue sur la carte, moins de matière
    translate([-1, 14, plate_t + 30]) rotate([0, 90, 0]) translate([-(h - plate_t - 30 - 16), 0, 0])
      rounded_box([h - plate_t - 30 - 16, base_d - 28, wall + 2], 8);
  }
  // tétons qui tiennent le plateau
  for (y = peg_y) translate([side * wall_x, y, h]) cylinder(d = peg_d, h = peg_h);
}

module base() {
  // socle
  translate([-base_w / 2, 0, 0]) rounded_box([base_w, base_d, plate_t], 4);
  tray();
  side_wall(-1);
  side_wall(1);
  // entretoise arrière basse : rigidifie sans gêner la lumière
  translate([-base_w / 2, base_d - wall, 0]) cube([base_w, wall, plate_t + 22]);
}

module shelf() {
  difference() {
    translate([-shelf_w / 2, card_cy - shelf_d / 2, 0]) rounded_box([shelf_w, shelf_d, shelf_t], 6);
    // fenêtre sous l'objectif, centrée au-dessus de la carte
    translate([-window / 2, card_cy - window / 2, -1]) rounded_box([window, window, shelf_t + 2], 4);
    // logements des tétons
    for (s = [-1, 1], y = peg_y) translate([s * wall_x, y, -1]) cylinder(d = peg_d + peg_tol, h = peg_h + 1.5);
    // repères d'alignement de l'objectif (petites rainures en croix)
    for (r = [0, 90]) translate([0, card_cy, shelf_t - 0.6]) rotate([0, 0, r])
      translate([-(window / 2 + 10), -0.5, 0]) cube([window + 20, 1, 1]);
  }
}

if (part == "base") base();
else if (part == "shelf") shelf();
else {
  color("#2f6fb3") base();
  color("#f2b544") translate([0, 0, shelf_z]) shelf();
}
