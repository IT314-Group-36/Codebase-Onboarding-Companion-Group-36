import { useMemo, useState } from 'react';
import { CircleDot, ExternalLink, ListPlus, ListMinus, ChevronDown } from 'lucide-react';
import Button from './Button';
import './SyncedIssuesPanel.css';

/**
 * The repository's synced GitHub issues, kept apart from the task list.
 * Selecting issues and pressing "Add to to-do" / "Remove from to-do" only changes the user's own list: the issues
 * themselves are never deleted, here or on GitHub.
 */
export default function SyncedIssuesPanel({ issues, busy, onAdd, onRemove }) {
  const [selected, setSelected] = useState(() => new Set());
  const [collapsed, setCollapsed] = useState(false);

  // Drop selections for issues that vanished after a re-sync.
  const live = useMemo(() => new Set(issues.map((i) => i.number)), [issues]);
  const chosen = useMemo(() => issues.filter((i) => selected.has(i.number) && live.has(i.number)), [issues, selected, live]);
  const addable = chosen.filter((i) => !i.in_todo);
  const removable = chosen.filter((i) => i.in_todo);
  const onList = issues.filter((i) => i.in_todo).length;
  const allSelected = issues.length > 0 && chosen.length === issues.length;

  const toggle = (number, on) => setSelected((prev) => {
    const next = new Set(prev);
    if (on) next.add(number); else next.delete(number);
    return next;
  });
  const run = async (action, list) => {
    if (!list.length || busy) return;
    const done = await (action === 'add' ? onAdd : onRemove)(list.map((i) => i.number));
    if (done) setSelected(new Set());
  };

  return (
    <section className="cv-issues-panel" aria-labelledby="cv-issues-title">
      <header className="cv-issues-head">
        <div>
          <h2 id="cv-issues-title" className="cv-onboarding-section-title">Synced GitHub issues</h2>
          <p className="cv-onboarding-section-help">
            Pick the issues you want to work on and add them to your to-do list. Removing one only takes it off your list; the
            issue itself stays here and on GitHub.
          </p>
        </div>
        <button type="button" className="cv-issues-collapse" onClick={() => setCollapsed((c) => !c)} aria-expanded={!collapsed}>
          {issues.length} synced · {onList} on your to-do list
          <ChevronDown size={16} style={{ transform: collapsed ? 'none' : 'rotate(180deg)', transition: 'transform 0.2s ease' }} />
        </button>
      </header>

      {!collapsed && (issues.length === 0 ? (
        <div className="cv-onboarding-empty">
          <CircleDot size={32} />
          <h3>No synced issues yet</h3>
          <p>Press “Sync issues” to fetch this repository’s open issues from GitHub.</p>
        </div>
      ) : (
        <>
          <div className="cv-issues-toolbar">
            <label className="cv-issues-selectall">
              <input type="checkbox" checked={allSelected} aria-label="Select all synced issues"
                onChange={(e) => setSelected(e.target.checked ? new Set(issues.map((i) => i.number)) : new Set())} />
              <span>{chosen.length ? `${chosen.length} selected` : 'Select all'}</span>
            </label>
            <div className="cv-issues-actions">
              <Button variant="primary" size="sm" icon={<ListPlus size={14} />} disabled={busy || !addable.length}
                onClick={() => run('add', addable)}>Add selected to to-do{addable.length ? ` (${addable.length})` : ''}</Button>
              <Button variant="secondary" size="sm" icon={<ListMinus size={14} />} disabled={busy || !removable.length}
                onClick={() => run('remove', removable)}>Remove selected from to-do{removable.length ? ` (${removable.length})` : ''}</Button>
            </div>
          </div>
          <ul className="cv-issues-list">
            {issues.map((issue) => (
              <li key={issue.number} className={`cv-issues-row ${issue.in_todo ? 'cv-issues-row--added' : ''}`}>
                <input type="checkbox" checked={selected.has(issue.number)} onChange={(e) => toggle(issue.number, e.target.checked)}
                  aria-label={`Select issue #${issue.number}: ${issue.title}`} />
                <div className="cv-issues-main">
                  <div className="cv-onboarding-card__tags">
                    <span className="cv-onboarding-cat-tag">GitHub issue #{issue.number}</span>
                    <span className={`cv-onboarding-diff cv-onboarding-diff--${issue.difficulty}`}>{issue.difficulty}</span>
                    {issue.in_todo && <span className="cv-onboarding-cat-tag cv-issues-added">On your to-do list</span>}
                  </div>
                  <h3 className="cv-issues-title">{issue.title}</h3>
                  {issue.labels?.length > 0 && (
                    <div className="cv-onboarding-labels">
                      {issue.labels.map((label) => <span key={label} className="cv-onboarding-label-chip">{label}</span>)}
                    </div>
                  )}
                </div>
                <div className="cv-issues-row-actions">
                  {issue.url && (
                    <a className="cv-onboarding-issue-link" href={issue.url} target="_blank" rel="noopener noreferrer"
                      aria-label={`Open issue #${issue.number} on GitHub`}>
                      <ExternalLink size={13} /> GitHub
                    </a>
                  )}
                  <Button variant="secondary" size="sm" disabled={busy}
                    onClick={() => (issue.in_todo ? onRemove : onAdd)([issue.number])}
                    aria-label={`${issue.in_todo ? 'Remove from' : 'Add to'} to-do: issue #${issue.number}`}>
                    {issue.in_todo ? 'Remove from to-do' : 'Add to to-do'}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </>
      ))}
    </section>
  );
}
