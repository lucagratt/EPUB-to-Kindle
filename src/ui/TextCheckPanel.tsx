import { useEffect, useMemo, useState } from 'react';
import type { Book } from '../epub/book';
import { applyFixes, isFixable, RULES, scanText, type RuleId, type TextIssue } from '../epub/typos';
import type { FileMap } from '../epub/zip';
import { useI18n, type MessageKey } from '../i18n';

interface Props {
  book: Book;
  labels: Record<string, string>;
  /** Save pending edits and return the latest book. */
  prepare(): Book;
  onCommit(files: FileMap, key: string): void;
  onGo(path: string, block: number): void;
}

const PAGE = 15;

/** Make invisible characters visible in the "found" part. */
const show = (s: string) => s.replace(/ /g, '␣').replace(/ /g, '⍽');

export function TextCheckPanel({ book, labels, prepare, onCommit, onGo }: Props) {
  const { t } = useI18n();
  const [active, setActive] = useState(false);
  const [ignored, setIgnored] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<Set<RuleId>>(new Set());
  const [shown, setShown] = useState<Record<string, number>>({});
  const [message, setMessage] = useState<string | null>(null);

  // Rescan whenever the book changes once the user has started a check.
  const issues = useMemo(() => (active ? scanText(book) : []), [active, book]);
  const visible = issues.filter((i) => !ignored.has(i.key));
  const groups = RULES.map((rule) => ({ rule, items: visible.filter((i) => i.rule === rule) })).filter((g) => g.items.length);

  useEffect(() => {
    if (!message) return;
    const id = window.setTimeout(() => setMessage(null), 4000);
    return () => window.clearTimeout(id);
  }, [message]);

  const fix = (list: TextIssue[]) => {
    // Rescan the latest book so offsets match what is really there.
    const latest = prepare();
    const keys = new Set(list.map((i) => i.key));
    const fresh = scanText(latest).filter((i) => keys.has(i.key));
    const { files, applied } = applyFixes(latest, fresh);
    if (applied) onCommit(files, `textfix-${Date.now()}`);
    setMessage(t('text.fixed', { count: applied }));
  };

  if (!active) {
    return (
      <div className="panel-body">
        <p className="small muted">{t('text.intro')}</p>
        <button
          type="button"
          className="button secondary"
          onClick={() => {
            prepare();
            setActive(true);
          }}
        >
          {t('text.scan')}
        </button>
      </div>
    );
  }

  return (
    <div className="panel-body">
      <p className="small">
        {visible.length ? t('text.count', { count: visible.length }) : t('text.none')}
        {ignored.size > 0 && (
          <>
            {' · '}
            <button type="button" className="link small" onClick={() => setIgnored(new Set())}>
              {t('text.showIgnored', { count: ignored.size })}
            </button>
          </>
        )}
      </p>
      {message && <p className="small ok-text">{message}</p>}
      {groups.map(({ rule, items }) => {
        const fixable = items.filter(isFixable);
        const isOpen = open.has(rule);
        const limit = shown[rule] ?? PAGE;
        return (
          <section key={rule} className="rule">
            <button
              type="button"
              className="rule-head"
              aria-expanded={isOpen}
              onClick={() => {
                const next = new Set(open);
                if (isOpen) next.delete(rule);
                else next.add(rule);
                setOpen(next);
              }}
            >
              <span className="caret">{isOpen ? '▾' : '▸'}</span>
              <span className="rule-name">{t(`rule.${rule}` as MessageKey)}</span>
              <span className="count">{items.length}</span>
            </button>
            {isOpen && (
              <div className="rule-body">
                <p className="small muted">{t(`rule.${rule}.help` as MessageKey)}</p>
                {fixable.length > 1 && (
                  <button type="button" className="button secondary small-button" onClick={() => fix(fixable)}>
                    {t('text.fixAll', { count: fixable.length })}
                  </button>
                )}
                <ul className="issues">
                  {items.slice(0, limit).map((issue) => (
                    <li key={issue.key + issue.start}>
                      <div className="issue-where small muted">{labels[issue.path] ?? issue.path}</div>
                      <div className="issue-text">
                        …{issue.before}
                        {issue.merge ? (
                          <>
                            {issue.found}
                            <mark title="¶">¶</mark>{' '}
                          </>
                        ) : (
                          <mark>{show(issue.found)}</mark>
                        )}
                        {issue.after}…
                      </div>
                      <div className="issue-actions">
                        <button type="button" onClick={() => onGo(issue.path, issue.block)}>
                          {t('text.go')}
                        </button>
                        {isFixable(issue) ? (
                          <button type="button" className="primary" onClick={() => fix([issue])}>
                            {issue.merge
                              ? t('text.merge')
                              : `${t('text.fix')}: ${issue.replacement === '' ? t('text.remove') : `“${show(issue.replacement!)}”`}`}
                          </button>
                        ) : (
                          <span className="small muted">{t('text.manual')}</span>
                        )}
                        <button
                          type="button"
                          onClick={() => setIgnored(new Set([...ignored, issue.key]))}
                        >
                          {t('text.ignore')}
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
                {items.length > limit && (
                  <button type="button" className="link small" onClick={() => setShown({ ...shown, [rule]: limit + PAGE })}>
                    {t('text.more', { count: items.length - limit })}
                  </button>
                )}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
