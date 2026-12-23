// Point d'entrée du worker de lecture du nom (CardScan) : charge tesseract.js depuis ce dossier.
// Le moteur écrit ses messages de diagnostic (« Error in boxClipToRectangle… », « Detected 12 diacritics »)
// sur la sortie d'erreur : ils sont sans gravité et passent en console.debug. Les vraies erreurs remontent
// à la page par les promesses de tesseract.js.
/* global importScripts */
console.error = (...a) => console.debug(...a);
importScripts('worker.min.js');
