// Talks to the spell-check worker. Nothing here is loaded until the user
// starts a spell check: the worker, Hunspell and the dictionary are fetched
// on demand and then cached by the browser.

export type SpellLang = 'it' | 'en';
export const SPELL_LANGS: SpellLang[] = ['it', 'en'];

export function spellLangFor(code: string): SpellLang | null {
  const c = code.toLowerCase();
  if (c.startsWith('it')) return 'it';
  if (c.startsWith('en')) return 'en';
  return null;
}

export class SpellChecker {
  private worker: Worker;
  private next = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  private constructor() {
    this.worker = new Worker(new URL('./spell.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e: MessageEvent<{ id: number; result?: unknown; error?: string }>) => {
      const p = this.pending.get(e.data.id);
      if (!p) return;
      this.pending.delete(e.data.id);
      if (e.data.error) p.reject(new Error(e.data.error));
      else p.resolve(e.data.result);
    };
    this.worker.onerror = (e) => {
      this.pending.forEach((p) => p.reject(new Error(e.message || 'worker error')));
      this.pending.clear();
    };
  }

  private call<T>(msg: Record<string, unknown>, transfer: Transferable[] = []): Promise<T> {
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage({ ...msg, id }, transfer);
    });
  }

  /** Download the dictionary (relative to the page) and start Hunspell. */
  static async create(lang: SpellLang): Promise<SpellChecker> {
    const base = new URL(`dictionaries/${lang}/`, document.baseURI);
    const [aff, dic] = await Promise.all(
      ['index.aff', 'index.dic'].map(async (f) => {
        const res = await fetch(new URL(f, base));
        if (!res.ok) throw new Error(`${f}: ${res.status}`);
        return res.arrayBuffer();
      }),
    );
    const checker = new SpellChecker();
    await checker.call({ type: 'init', aff, dic }, [aff, dic]);
    return checker;
  }

  /** The subset of `words` the dictionary does not know. */
  check(words: string[]): Promise<string[]> {
    return this.call({ type: 'check', words });
  }

  suggest(word: string): Promise<string[]> {
    return this.call({ type: 'suggest', word });
  }

  add(words: string[]): Promise<void> {
    return this.call({ type: 'add', words });
  }

  dispose() {
    this.worker.terminate();
    this.pending.clear();
  }
}
