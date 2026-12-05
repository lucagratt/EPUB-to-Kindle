# epub-kindle

*[English below](#english)*

Modifica metadati e testo di un EPUB direttamente nel browser, controlla come si vede su un e-reader e preparalo per Kindle. Il libro non lascia mai il tuo computer.

## Cosa fa

- **Apre EPUB 2 e EPUB 3** senza DRM (i file protetti vengono riconosciuti e rifiutati).
- **Metadati**: titolo, autori, lingua, descrizione, editore, data, identificativo, argomenti, copertina.
- **Testo**: correggi un paragrafo facendo clic sull'anteprima. Si modificano solo le parole: struttura e formattazione restano intatte.
- **Anteprima impaginata** come su un e-reader, con dimensione dello schermo, corpo del testo e tema regolabili.
- **Controllo testo**: trova con regole fisse (niente dizionario, niente IA) paragrafi spezzati, sillabazione rimasta, parole ripetute, spazi e punteggiatura sbagliati, cifre lette al posto di lettere, virgolette dritte. Ogni correzione chiede conferma e si può annullare.
- **Ortografia**: controllo con i dizionari Hunspell (italiano e inglese, gli stessi di LibreOffice), eseguito nel browser senza IA. Motore e dizionario si scaricano solo quando si avvia il controllo (circa 0,7 MB la prima volta). Sostituzione di tutte le occorrenze, parole ignorate ricordate per ogni libro.
- **Controlli prima dell'invio**: titolo, autore, lingua, copertina, indice, file mancanti, collegamenti rotti, capitoli non validi, entità HTML, codifica, script, dimensione rispetto ai limiti di Send to Kindle.
- **Correzioni automatiche**, una per volta o tutte insieme: ripara i capitoli non validi, converte in UTF-8, rimuove riferimenti rotti e script, crea l'indice dai titoli, imposta la lingua riconosciuta dal testo, crea una copertina con titolo e autore. Per i contenuti che Kindle gestisce male: converte SVG in PNG e MathML in testo, sposta le note annidate, rimuove audio/video, font incorporati, risorse esterne ed elementi interattivi, riduce le immagini enormi, rende riflowable l'impaginazione fissa, rinomina i file con nomi strani, semplifica il CSS. Tutto si può annullare.
- **Export** di un EPUB valido, pronto da caricare su [Send to Kindle](https://www.amazon.com/sendtokindle).
- **Annulla/ripristina**, ritorno all'originale, salvataggio automatico nel browser.
- Interfaccia in italiano e inglese.

## Come si usa

1. Apri l'app e scegli un file `.epub` (o trascinalo nella pagina).
2. Correggi metadati e testo; controlla l'anteprima.
3. Apri *Controlli ed export*, scarica l'EPUB e caricalo su Send to Kindle.

## Sviluppo

Serve Node.js 20 o successivo.

```bash
npm install
npm run dev      # server di sviluppo
npm test         # test unitari
npm run build    # build statica in dist/
npx vite-node scripts/make-sample.ts samples   # libri di prova in samples/
npx vite-node scripts/kindle-test-books.ts     # EPUB con problemi noti per Kindle, in test-books/ (--big: anche uno da ~60 MB)
```

Struttura:

| Cartella | Contenuto |
| --- | --- |
| `src/epub/` | Motore EPUB senza interfaccia: lettura, metadati, capitoli, controlli, scrittura. Testato con Vitest. |
| `src/ui/` | Componenti React: anteprima, metadati, export, salvataggio automatico. |
| `src/spell/` | Controllo ortografico: Hunspell in un Web Worker, indice delle parole. |
| `public/dictionaries/` | Dizionari Hunspell, con licenze proprie (vedi il README della cartella). |
| `src/i18n.ts` | Testi dell'interfaccia (it, en). |
| `.github/workflows/` | Test, build, EPUBCheck sui libri di prova, pubblicazione su GitHub Pages. |

## Roadmap

- Cerca e sostituisci su tutto il libro; modalità codice per utenti esperti.
- Export AZW3 tramite un container Docker opzionale con Calibre, da avviare sul proprio computer.

Vedi [CONTRIBUTING.md](CONTRIBUTING.md) per partecipare.

## Licenza

[MIT](LICENSE). I dizionari in `public/dictionaries/` hanno licenze proprie (il dizionario italiano è GPL-3.0): vedi [public/dictionaries/README.md](public/dictionaries/README.md).

---

## English

Edit an EPUB's metadata and text in the browser, check how it looks on an e-reader, and get it ready for Kindle. The book never leaves your computer.

**Features:** opens DRM-free EPUB 2 and 3 (protected files are detected and refused); edits title, authors, language, description, publisher, date, identifier, subjects and cover; corrects paragraph text in place without touching markup; rule-based text check (split paragraphs, leftover hyphenation, repeated words, spacing and punctuation, OCR digit errors, straight quotes) with confirmed, undoable fixes; Hunspell spell check (Italian, English) loaded on demand, running in a Web Worker; paginated e-reader preview with adjustable screen, text size and theme; pre-flight checks (metadata, cover, table of contents, missing files, broken links, invalid XHTML, HTML entities, encoding, scripts, Send to Kindle size limits) with one-click or fix-all repairs (XHTML repair, UTF-8 conversion, broken references, scripts, generated table of contents, detected language, generated cover, SVG to PNG, MathML to text, nested footnotes, audio/video, embedded fonts, remote resources, interactive elements, huge images, fixed layout, odd file names, unsupported CSS); exports a valid EPUB for [Send to Kindle](https://www.amazon.com/sendtokindle); undo/redo, revert to original, autosave in the browser; Italian and English interface.

**Development:** `npm install`, `npm run dev`, `npm test`, `npm run build`. The EPUB engine lives in `src/epub/` and has no UI dependencies.

**License:** [MIT](LICENSE). The dictionaries in `public/dictionaries/` keep their own licenses (Italian: GPL-3.0).
