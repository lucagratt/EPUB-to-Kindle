// @vitest-environment node
// Checks the shipped dictionaries with the same Hunspell build the worker uses.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadModule } from 'hunspell-asm';

async function speller(lang: string) {
  const factory = await loadModule();
  const read = (f: string) => readFileSync(new URL(`../../public/dictionaries/${lang}/${f}`, import.meta.url));
  return factory.create(factory.mountBuffer(read('index.aff'), `${lang}.aff`), factory.mountBuffer(read('index.dic'), `${lang}.dic`));
}

describe('hunspell dictionaries', () => {
  it('Italian: accepts elisions and accents, flags typos, suggests fixes', async () => {
    const it = await speller('it');
    for (const w of ["l'altra", "dell'anno", 'perché', 'più', 'Marta', "po'"]) expect(it.spell(w), w).toBe(true);
    for (const w of ['perche', 'canzzone', 'rnodo']) expect(it.spell(w), w).toBe(false);
    expect(it.suggest('perche')).toContain('perché');
  });

  it('English: flags typos', async () => {
    const en = await speller('en');
    expect(en.spell('lighthouse')).toBe(true);
    expect(en.spell('recieve')).toBe(false);
    expect(en.suggest('recieve')).toContain('receive');
  });
});
