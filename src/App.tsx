import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EpubError, parseBook, spineLabels, type Book } from './epub/book';
import { makeSampleEpub } from './epub/sample';
import { readZip, type FileMap } from './epub/zip';
import { detectLang, I18nContext, makeT, type Lang, type MessageKey } from './i18n';
import { ExportPanel } from './ui/ExportPanel';
import { MetadataPanel } from './ui/MetadataPanel';
import { ConfirmButton } from './ui/ConfirmButton';
import { TextCheckPanel } from './ui/TextCheckPanel';
import { SpellPanel } from './ui/SpellPanel';
import { DEVICES, Preview, type DeviceId, type Mode, type PreviewHandle, type Theme } from './ui/Preview';
import { clearSession, loadSession, saveSession, type Session } from './ui/storage';

interface State {
  book: Book | null;
  original: FileMap | null;
  fileName: string;
  past: FileMap[];
  future: FileMap[];
  lastKey: string | null;
}

const EMPTY: State = { book: null, original: null, fileName: '', past: [], future: [], lastKey: null };
const HISTORY_LIMIT = 100;

export function App() {
  const [lang, setLangState] = useState<Lang>(detectLang);
  const t = useMemo(() => makeT(lang), [lang]);
  const setLang = (l: Lang) => {
    setLangState(l);
    try {
      localStorage.setItem('ek-lang', l);
    } catch {
      // storage unavailable
    }
  };
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  // State lives in a ref as well, so commits and undo always see the latest value.
  const [state, setStateRaw] = useState<State>(EMPTY);
  const stateRef = useRef(state);
  const setState = useCallback((s: State) => {
    stateRef.current = s;
    setStateRaw(s);
  }, []);

  const [error, setError] = useState<MessageKey | null>(null);
  const [chapter, setChapter] = useState(0);
  const [startAtEnd, setStartAtEnd] = useState(false);
  const [mode, setMode] = useState<Mode>('read');
  const [device, setDevice] = useState<DeviceId>('ereader6');
  const [fontScale, setFontScale] = useState(1);
  const [theme, setTheme] = useState<Theme>('light');
  const [exportOpen, setExportOpen] = useState(false);
  const [textOpen, setTextOpen] = useState(false);
  const [spellOpen, setSpellOpen] = useState(false);
  const [spellUsed, setSpellUsed] = useState(false);
  const [target, setTarget] = useState<{ path: string; block: number; key: number } | undefined>();
  const [session, setSession] = useState<Session | undefined>();
  const [autosave, setAutosave] = useState<boolean | null>(null);
  const [dragging, setDragging] = useState(false);
  const preview = useRef<PreviewHandle>(null);
  const flush = () => preview.current?.flush();

  useEffect(() => {
    loadSession().then(setSession);
  }, []);

  const openFiles = (files: FileMap, fileName: string, original?: FileMap) => {
    try {
      const book = parseBook(files);
      setState({ ...EMPTY, book, original: original ?? files, fileName });
      const first = book.spine.findIndex((s) => s.linear);
      setChapter(Math.max(0, first));
      setStartAtEnd(false);
      setMode('read');
      setError(null);
    } catch (e) {
      setError(e instanceof EpubError ? (`error.${e.code}` as MessageKey) : 'error.generic');
    }
  };

  const openFile = async (file: File) => {
    try {
      const files = readZip(new Uint8Array(await file.arrayBuffer()));
      openFiles(files, file.name);
    } catch {
      setError('error.not-epub');
    }
  };

  const commit = useCallback(
    (files: FileMap, key: string) => {
      const s = stateRef.current;
      if (!s.book) return;
      let book: Book;
      try {
        book = parseBook(files);
      } catch {
        return;
      }
      // Consecutive edits of the same paragraph become one undo step.
      const merge = key.includes('#') && key === s.lastKey;
      setState({
        ...s,
        book,
        past: merge ? s.past : [...s.past, s.book.files].slice(-HISTORY_LIMIT),
        future: [],
        lastKey: key,
      });
    },
    [setState],
  );

  const undo = () => {
    flush();
    const s = stateRef.current;
    const prev = s.past.at(-1);
    if (!s.book || !prev) return;
    setState({ ...s, book: parseBook(prev), past: s.past.slice(0, -1), future: [s.book.files, ...s.future], lastKey: null });
  };
  const redo = () => {
    flush();
    const s = stateRef.current;
    const next = s.future[0];
    if (!s.book || !next) return;
    setState({ ...s, book: parseBook(next), past: [...s.past, s.book.files], future: s.future.slice(1), lastKey: null });
  };

  // Autosave a second after the last change.
  useEffect(() => {
    const { book, original, fileName } = state;
    if (!book || !original) return;
    const id = window.setTimeout(() => {
      saveSession(fileName, book.files, original).then(setAutosave);
    }, 1000);
    return () => window.clearTimeout(id);
  }, [state]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z') return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const { book, original } = state;
  const labels = useMemo(() => (book ? spineLabels(book) : []), [book]);
  const ctx = useMemo(() => ({ lang, t, setLang }), [lang, t]);

  const selectChapter = (i: number, atEnd = false) => {
    flush();
    setChapter(i);
    setStartAtEnd(atEnd);
  };

  const langSwitch = (
    <div className="lang">
      {(['it', 'en'] as Lang[]).map((l) => (
        <button key={l} type="button" className={l === lang ? 'active' : ''} onClick={() => setLang(l)}>
          {l.toUpperCase()}
        </button>
      ))}
    </div>
  );

  if (!book) {
    return (
      <I18nContext.Provider value={ctx}>
        <div
          className={`welcome ${dragging ? 'dragging' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            const file = e.dataTransfer.files[0];
            if (file) openFile(file);
          }}
        >
          <header className="welcome-header">
            <span className="brand"><img src="./icon.svg" alt="" width="24" height="24" />epub-kindle</span>
            {langSwitch}
          </header>
          <main className="welcome-main">
            <img src="./icon.svg" alt="" width="88" height="88" className="hero-icon" />
            <h1>epub-kindle</h1>
            <p className="tagline">{t('app.tagline')}</p>
            <label className="button big">
              {t('welcome.open')}
              <input
                type="file"
                accept=".epub,application/epub+zip"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) openFile(file);
                }}
              />
            </label>
            <p className="muted">{t('welcome.drop')}</p>
            <button type="button" className="link" onClick={() => openFiles(makeSampleEpub(), 'sample.epub')}>
              {t('welcome.sample')}
            </button>
            {error && <p className="error">{t(error)}</p>}
            {session && (
              <div className="resume">
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => openFiles(new Map(session.files), session.fileName, new Map(session.original))}
                >
                  {t('welcome.resume', { name: session.fileName })}
                </button>
                <small className="muted">{t('welcome.resumeSaved', { date: new Date(session.savedAt).toLocaleString(lang) })}</small>
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    clearSession();
                    setSession(undefined);
                  }}
                >
                  {t('welcome.discard')}
                </button>
              </div>
            )}
            <p className="small muted">{t('welcome.privacy')}</p>
            <p className="small muted">{t('welcome.drm')}</p>
          </main>
          <footer className="muted small">{t('footer.license')}</footer>
        </div>
      </I18nContext.Provider>
    );
  }

  const path = book.spine[chapter]?.path ?? book.spine[0]?.path;
  const spineLabelMap = Object.fromEntries(book.spine.map((s, i) => [s.path, labels[i]]));
  const latestBook = () => {
    flush();
    return stateRef.current.book ?? book;
  };
  const goToBlock = (p: string, block: number) => {
    const i = book.spine.findIndex((s) => s.path === p);
    if (i < 0) return;
    flush();
    setChapter(i);
    setStartAtEnd(false);
    setMode('edit');
    setTarget({ path: p, block, key: Date.now() });
  };

  return (
    <I18nContext.Provider value={ctx}>
      <div className="app">
        <header className="topbar">
          <span className="brand"><img src="./icon.svg" alt="" width="24" height="24" />epub-kindle</span>
          <span className="file-name" title={state.fileName}>
            {state.fileName}
          </span>
          <div className="actions">
            <button type="button" onClick={undo} disabled={!state.past.length} title={t('toolbar.undo')}>
              ↶ {t('toolbar.undo')}
            </button>
            <button type="button" onClick={redo} disabled={!state.future.length} title={t('toolbar.redo')}>
              ↷ {t('toolbar.redo')}
            </button>
            <ConfirmButton
              label={t('toolbar.revert')}
              question={t('toolbar.revertConfirm')}
              disabled={!original || book.files === original}
              onConfirm={() => {
                flush();
                if (original) commit(original, 'revert');
              }}
            />
            <ConfirmButton
              label={t('toolbar.close')}
              question={t('toolbar.closeConfirm')}
              onConfirm={() => {
                clearSession();
                setSession(undefined);
                setState(EMPTY);
              }}
            />
            {langSwitch}
          </div>
        </header>

        <aside className="sidebar">
          <details open>
            <summary>{t('section.metadata')}</summary>
            <MetadataPanel book={book} onCommit={commit} />
          </details>
          <details open>
            <summary>{t('section.chapters')}</summary>
            <ol className="chapters">
              {book.spine.map((s, i) => (
                <li key={s.path}>
                  <button type="button" className={i === chapter ? 'active' : ''} onClick={() => selectChapter(i)}>
                    <span>{labels[i]}</span>
                    {original && book.files.get(s.path) !== original.get(s.path) && (
                      <em className="badge">{t('chapters.edited')}</em>
                    )}
                    {!s.linear && <em className="badge quiet">{t('chapters.hidden')}</em>}
                  </button>
                </li>
              ))}
            </ol>
          </details>
          <details
            open={spellOpen}
            onToggle={(e) => {
              const isOpen = (e.target as HTMLDetailsElement).open;
              setSpellOpen(isOpen);
              if (isOpen) setSpellUsed(true);
            }}
          >
            <summary>{t('section.spell')}</summary>
            {/* Kept mounted once opened, so the loaded dictionary is not thrown away. */}
            {spellUsed && (
              <div hidden={!spellOpen}>
                <SpellPanel book={book} labels={spineLabelMap} prepare={latestBook} onCommit={commit} onGo={goToBlock} />
              </div>
            )}
          </details>
          <details open={textOpen} onToggle={(e) => setTextOpen((e.target as HTMLDetailsElement).open)}>
            <summary>{t('section.text')}</summary>
            {textOpen && (
              <TextCheckPanel
                book={book}
                labels={spineLabelMap}
                prepare={latestBook}
                onCommit={commit}
                onGo={goToBlock}
              />
            )}
          </details>
          <details open={exportOpen} onToggle={(e) => setExportOpen((e.target as HTMLDetailsElement).open)}>
            <summary>{t('section.export')}</summary>
            {exportOpen && (
              <ExportPanel
                book={book}
                prepare={() => {
                  flush();
                  return stateRef.current.book?.files ?? book.files;
                }}
                onCommit={commit}
              />
            )}
          </details>
          <p className="muted small autosave">{autosave === false ? t('autosave.off') : autosave ? t('autosave.on') : ''}</p>
        </aside>

        <main className="main">
          <div className="view-toolbar">
            <div className="segmented">
              {(['read', 'edit'] as Mode[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  className={mode === m ? 'active' : ''}
                  onClick={() => {
                    flush();
                    setMode(m);
                    setStartAtEnd(false);
                  }}
                >
                  {t(m === 'read' ? 'preview.read' : 'preview.edit')}
                </button>
              ))}
            </div>
            <label>
              {t('preview.device')}
              <select value={device} onChange={(e) => setDevice(e.target.value as DeviceId)}>
                {(Object.keys(DEVICES) as DeviceId[]).map((d) => (
                  <option key={d} value={d}>
                    {t(`preview.device.${d}` as MessageKey)}
                  </option>
                ))}
              </select>
            </label>
            <div className="tool" role="group" aria-label={t('preview.font')}>
              {t('preview.font')}
              <span className="stepper">
                <button type="button" aria-label={`${t('preview.font')} −`} onClick={() => setFontScale((f) => Math.max(0.7, +(f - 0.1).toFixed(1)))}>
                  A−
                </button>
                <span>{Math.round(fontScale * 100)}%</span>
                <button type="button" aria-label={`${t('preview.font')} +`} onClick={() => setFontScale((f) => Math.min(2, +(f + 0.1).toFixed(1)))}>
                  A+
                </button>
              </span>
            </div>
            <label>
              {t('preview.theme')}
              <select value={theme} onChange={(e) => setTheme(e.target.value as Theme)}>
                {(['light', 'sepia', 'dark'] as Theme[]).map((th) => (
                  <option key={th} value={th}>
                    {t(`preview.theme.${th}` as MessageKey)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {path && (
            <Preview
              ref={preview}
              book={book}
              path={path}
              mode={mode}
              device={device}
              fontScale={fontScale}
              theme={theme}
              startAtEnd={startAtEnd}
              onCommit={commit}
              target={target}
              onNavigate={(p) => {
                const i = book.spine.findIndex((s) => s.path === p);
                if (i >= 0) selectChapter(i);
              }}
              onEdge={(dir) => {
                const i = chapter + dir;
                if (i >= 0 && i < book.spine.length) selectChapter(i, dir < 0);
              }}
            />
          )}
        </main>
      </div>
    </I18nContext.Provider>
  );
}
