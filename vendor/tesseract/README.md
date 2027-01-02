# Lecture du nom des cartes (OCR) — fichiers tiers

Copie locale, sans modification du code (seuls les commentaires `sourceMappingURL` ont été retirés), de :

- tesseract.js 7.0.0 (`dist/tesseract.esm.min.js`, `dist/worker.min.js`) — licence Apache 2.0 ;
- tesseract.js-core 7.0.0 (moteur Tesseract en WebAssembly, variantes « LSTM seul » avec et sans SIMD) — licence Apache 2.0 ;
- données de langue anglaises `@tesseract.js-data/eng` 1.0.0, modèle `4.0.0_best_int` (`lang/eng.traineddata.gz`) — licence Apache 2.0. Les noms français (Pokémon) se lisent avec ce modèle : la correspondance ignore les accents.

`ocr-worker.js` est propre à CardScan : il charge `worker.min.js` et range en `console.debug` les messages de diagnostic du moteur.

Chargés à la demande par `js/ocr.js`, uniquement au premier besoin de lire le nom d'une carte. Rien n'est envoyé : la lecture se fait sur l'appareil.
