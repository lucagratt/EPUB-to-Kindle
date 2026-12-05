# Contribuire / Contributing

Grazie per l'interesse! / Thanks for your interest!

## Principi / Principles

- **Tutto nel browser.** Nessun libro viene inviato a un server. / **Everything in the browser.** No book is ever sent to a server.
- **Non rompere il libro.** Si riscrive solo ciò che l'utente ha cambiato; il resto resta byte per byte. / **Don't break the book.** Only what the user changed is rewritten.
- **Niente DRM.** L'app riconosce i file protetti e si ferma; non verranno accettati contributi che rimuovono protezioni. / **No DRM.** Contributions that remove protection will not be accepted.

## Come / How

1. Apri una issue per discutere modifiche non banali. / Open an issue for non-trivial changes.
2. `npm install`, poi `npm test` e `npm run build` devono passare. / Both must pass.
3. Aggiungi test in `src/epub/*.test.ts` per ogni modifica al motore EPUB. / Add tests for engine changes.
4. Nuovi testi dell'interfaccia vanno in `src/i18n.ts`, in tutte le lingue. / New UI strings go in `src/i18n.ts`, in every language.

## Libri di prova / Test books

Usa solo libri di pubblico dominio o scritti da te (es. [Standard Ebooks](https://standardebooks.org), [Project Gutenberg](https://www.gutenberg.org)). / Use only public-domain or self-written books.
