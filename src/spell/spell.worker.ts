// Runs Hunspell (compiled to WebAssembly) off the main thread, so checking a
// whole book never freezes the page.

import { loadModule } from 'hunspell-asm';

interface Speller {
  spell(word: string): boolean;
  suggest(word: string): string[];
  addWord(word: string): void;
}

let speller: Speller | null = null;

type Request =
  | { id: number; type: 'init'; aff: ArrayBuffer; dic: ArrayBuffer }
  | { id: number; type: 'check'; words: string[] }
  | { id: number; type: 'suggest'; word: string }
  | { id: number; type: 'add'; words: string[] };

/** A word is correct as written, or with a final apostrophe ("po" -> "po'"). */
const correct = (s: Speller, w: string) => s.spell(w) || s.spell(`${w}'`);

self.onmessage = async (e: MessageEvent<Request>) => {
  const msg = e.data;
  const reply = (result: unknown) => self.postMessage({ id: msg.id, result });
  try {
    if (msg.type === 'init') {
      const factory = await loadModule();
      const aff = factory.mountBuffer(new Uint8Array(msg.aff), 'book.aff');
      const dic = factory.mountBuffer(new Uint8Array(msg.dic), 'book.dic');
      speller = factory.create(aff, dic) as unknown as Speller;
      reply(true);
      return;
    }
    if (!speller) throw new Error('not initialised');
    if (msg.type === 'check') reply(msg.words.filter((w) => !correct(speller!, w)));
    else if (msg.type === 'suggest') reply(speller.suggest(msg.word).slice(0, 6));
    else if (msg.type === 'add') {
      msg.words.forEach((w) => speller!.addWord(w));
      reply(true);
    }
  } catch (err) {
    self.postMessage({ id: msg.id, error: String(err) });
  }
};
