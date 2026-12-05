import { useEffect, useMemo, useRef, useState } from 'react';
import type { Book } from '../epub/book';
import { readMetadata } from '../epub/metadata';
import { applyFixes } from '../epub/typos';
import type { FileMap } from '../epub/zip';
import { useI18n, type MessageKey } from '../i18n';
import { SPELL_LANGS, SpellChecker, spellLangFor, type SpellLang } from '../spell/client';
import { context, indexWords, replacementIssues } from '../spell/words';

interface Props {
  book: Book;
  labels: Record<string, string>;
  prepare(): Book;
  onCommit(files: FileMap, key: string): void;
  onGo(path: string, block: number): void;
}

type Status = 'idle' | 'loading' | 'ready' | 'error';
const PAGE = 30;

function loadIgnored(id: string): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(`ek-words:${id}`) ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}

function saveIgnored(id: string, words: Set<string>) {
  try {
    localStorage.setItem(`ek-words:${id}`, JSON.stringify([...words]));
  } catch {
    // storage unavailable: the list lasts for this session only
  }
}

export function SpellPanel({ book, labels, prepare, onCommit, onGo }: Props) {
  const { t } = useI18n();
  const meta = useMemo(() => readMetadata(book), [book]);
  const bookId = meta.identifier || meta.title || 'book';
  const [lang, setLang] = useState<SpellLang>(spellLangFor(meta.language) ?? 'it');
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState('');
  const checker = useRef<SpellChecker | null>(null);
  const known = useRef(new Map<string, boolean>());
  const [version, setVersion] = useState(0);
  const [ignored, setIgnored] = useState<Set<string>>(() => loadIgnored(bookId));
  const [open, setOpen] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<Record<string, string[]>>({});
  const [occurrence, setOccurrence] = useState<Record<string, number>>({});
  const [custom, setCustom] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => () => checker.current?.dispose(), []);
  useEffect(() => setIgnored(loadIgnored(bookId)), [bookId]);

  const index = useMemo(() => (status === 'ready' ? indexWords(book) : null), [status, book]);

  // Check only words not seen before; results are cached for the session.
  useEffect(() => {
    if (!index || !checker.current) return;
    const fresh = [...index.words.keys()].filter((w) => !known.current.has(w));
    if (!fresh.length) return;
    let cancelled = false;
    checker.current.check(fresh).then((unknown) => {
      if (cancelled) return;
      const bad = new Set(unknown);
      fresh.forEach((w) => known.current.set(w, !bad.has(w)));
      setVersion((v) => v + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [index]);

  const entries = useMemo(() => {
    if (!index) return [];
    return [...index.words.entries()]
      .filter(([w]) => known.current.get(w) === false && !ignored.has(w))
      .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, ignored, version]);

  useEffect(() => {
    if (!message) return;
    const id = window.setTimeout(() => setMessage(null), 4000);
    return () => window.clearTimeout(id);
  }, [message]);

  const start = async () => {
    prepare();
    setStatus('loading');
    setError('');
    try {
      checker.current?.dispose();
      known.current.clear();
      checker.current = await SpellChecker.create(lang);
      setStatus('ready');
    } catch (e) {
      setError(String((e as Error).message ?? e));
      setStatus('error');
    }
  };

  const expand = async (word: string) => {
    setCustom('');
    if (open === word) {
      setOpen(null);
      return;
    }
    setOpen(word);
    if (!suggestions[word] && checker.current) {
      const list = await checker.current.suggest(word);
      setSuggestions((s) => ({ ...s, [word]: list }));
    }
  };

  const replace = (word: string, replacement: string) => {
    if (!replacement.trim()) return;
    const latest = prepare();
    const hits = indexWords(latest).words.get(word) ?? [];
    const { files, applied } = applyFixes(latest, replacementIssues(hits, replacement.trim()));
    if (applied) onCommit(files, `spell-${Date.now()}`);
    setMessage(t('spell.replaced', { count: applied, word: replacement.trim() }));
    setOpen(null);
  };

  const ignore = (word: string) => {
    const next = new Set([...ignored, word]);
    setIgnored(next);
    saveIgnored(bookId, next);
    setOpen(null);
  };

  if (status !== 'ready') {
    return (
      <div className="panel-body">
        <p className="small muted">{t('spell.intro')}</p>
        <label className="field">
          <span>{t('spell.language')}</span>
          <select value={lang} onChange={(e) => setLang(e.target.value as SpellLang)} disabled={status === 'loading'}>
            {SPELL_LANGS.map((l) => (
              <option key={l} value={l}>
                {t(`spell.lang.${l}` as MessageKey)}
              </option>
            ))}
          </select>
        </label>
        {!spellLangFor(meta.language) && meta.language && (
          <p className="small muted">{t('spell.unsupported', { lang: meta.language })}</p>
        )}
        <button type="button" className="button secondary" onClick={start} disabled={status === 'loading'}>
          {status === 'loading' ? t('spell.loading') : t('spell.start')}
        </button>
        <p className="small muted">{t('spell.download')}</p>
        {status === 'error' && <p className="small error">{t('spell.error', { detail: error })}</p>}
      </div>
    );
  }

  const pending = index ? [...index.words.keys()].some((w) => !known.current.has(w)) : true;

  return (
    <div className="panel-body">
      <p className="small">
        {pending
          ? t('spell.checking')
          : entries.length
            ? t('spell.count', { count: entries.length, lang: t(`spell.lang.${lang}` as MessageKey) })
            : t('spell.none')}
        {ignored.size > 0 && (
          <>
            {' · '}
            <button
              type="button"
              className="link small"
              onClick={() => {
                setIgnored(new Set());
                saveIgnored(bookId, new Set());
              }}
            >
              {t('spell.resetIgnored', { count: ignored.size })}
            </button>
          </>
        )}
      </p>
      {message && <p className="small ok-text">{message}</p>}
      <ul className="words">
        {entries.slice(0, limit).map(([word, hits]) => {
          const n = occurrence[word] ?? 0;
          const hit = hits[n % hits.length];
          const ctx = context(index!, hit);
          const isOpen = open === word;
          return (
            <li key={word} className={isOpen ? 'open' : ''}>
              <button type="button" className="word-head" onClick={() => expand(word)} aria-expanded={isOpen}>
                <span className="word">{hit.text}</span>
                {hits.length > 1 && <span className="count">×{hits.length}</span>}
              </button>
              {isOpen && (
                <div className="word-body">
                  <div className="issue-where small muted">
                    {labels[hit.path] ?? hit.path}
                    {hits.length > 1 && ` · ${n % hits.length + 1}/${hits.length}`}
                  </div>
                  <div className="issue-text">
                    …{ctx.before}
                    <mark>{hit.text}</mark>
                    {ctx.after}…
                  </div>
                  <div className="issue-actions">
                    <button
                      type="button"
                      onClick={() => {
                        onGo(hit.path, hit.block);
                        setOccurrence({ ...occurrence, [word]: n + 1 });
                      }}
                    >
                      {hits.length > 1 ? t('spell.goNext') : t('text.go')}
                    </button>
                    <button type="button" onClick={() => ignore(word)}>
                      {t('spell.ignore')}
                    </button>
                  </div>
                  <div className="suggestions">
                    <span className="small muted">
                      {hits.length > 1 ? t('spell.replaceAll', { count: hits.length }) : t('spell.replaceOne')}
                    </span>
                    {suggestions[word] === undefined ? (
                      <span className="small muted">{t('spell.suggesting')}</span>
                    ) : suggestions[word].length ? (
                      suggestions[word].map((s) => (
                        <button key={s} type="button" className="primary" onClick={() => replace(word, s)}>
                          {s}
                        </button>
                      ))
                    ) : (
                      <span className="small muted">{t('spell.noSuggestions')}</span>
                    )}
                  </div>
                  <form
                    className="custom-replace"
                    onSubmit={(e) => {
                      e.preventDefault();
                      replace(word, custom);
                    }}
                  >
                    <input
                      value={custom}
                      placeholder={t('spell.customPlaceholder')}
                      aria-label={t('spell.customPlaceholder')}
                      onChange={(e) => setCustom(e.target.value)}
                    />
                    <button type="submit" disabled={!custom.trim()}>
                      {t('spell.replace')}
                    </button>
                  </form>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {entries.length > limit && (
        <button type="button" className="link small" onClick={() => setLimit(limit + PAGE)}>
          {t('text.more', { count: entries.length - limit })}
        </button>
      )}
    </div>
  );
}
