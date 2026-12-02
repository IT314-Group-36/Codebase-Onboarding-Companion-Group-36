import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, FileCode, Folder, Search, X } from 'lucide-react';
import { buildPickerTree, filterPaths, selectionState, toggleFiles } from '../utils/filePicker';
import './FilePicker.css';

const SEARCH_LIMIT = 200; // rows shown while searching; narrow the search to see the rest

/** A checkbox that can show the "some children selected" state. */
function TriCheck({ state, label, onChange }) {
  const ref = useRef(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'some';
  }, [state]);
  return <input ref={ref} type="checkbox" checked={state === 'all'} aria-label={label} onChange={(e) => onChange(e.target.checked)} />;
}

function FolderRow({ folder, depth, open, onToggleOpen, selected, onSelect, expanded }) {
  const state = selectionState(folder.files, selected);
  const isOpen = expanded.has(folder.path);
  return (
    <>
      <li className="cv-fp-row cv-fp-row--folder" style={{ paddingLeft: 8 + depth * 16 }}>
        <button type="button" className="cv-fp-twisty" onClick={() => onToggleOpen(folder.path)}
          aria-expanded={isOpen} aria-label={`${isOpen ? 'Collapse' : 'Expand'} folder ${folder.path}`}>
          {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
        <label>
          <TriCheck state={state} label={`Select all files in ${folder.path}`} onChange={(checked) => onSelect(folder.files, checked)} />
          <Folder size={14} aria-hidden="true" />
          <span className="cv-fp-name">{folder.name}</span>
          <span className="cv-fp-count">{folder.files.length}</span>
        </label>
      </li>
      {isOpen && folder.children.map((child) => open(child, depth + 1))}
    </>
  );
}

/**
 * Optional, searchable, folder-wise multi-select for repository files.
 * `files`: repository paths. `value`: selected paths. `onChange(nextPaths)`.
 * Selecting a folder selects every file below it (or, while searching, every file that matches).
 */
export default function FilePicker({ files, value, onChange, loading = false, error = null, onRetry, disabled = false, id = 'cv-file-picker' }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(() => new Set());
  const rootRef = useRef(null);
  const searchRef = useRef(null);

  const selected = useMemo(() => new Set(value), [value]);
  const tree = useMemo(() => buildPickerTree(files || []), [files]);
  const matches = useMemo(() => (query.trim() ? filterPaths(files || [], query) : null), [files, query]);

  useEffect(() => {
    if (!open) return undefined;
    searchRef.current?.focus();
    const onPointer = (event) => { if (rootRef.current && !rootRef.current.contains(event.target)) setOpen(false); };
    const onKey = (event) => { if (event.key === 'Escape') { setOpen(false); event.stopPropagation(); } };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const toggleOpen = (path) => setExpanded((prev) => {
    const next = new Set(prev);
    if (next.has(path)) next.delete(path); else next.add(path);
    return next;
  });
  const select = (paths, checked) => onChange(toggleFiles(value, paths, checked));

  const renderNode = (node, depth) => {
    if (node.type === 'folder') {
      return (
        <FolderRow key={`d:${node.path}`} folder={node} depth={depth} open={renderNode}
          onToggleOpen={toggleOpen} selected={selected} onSelect={select} expanded={expanded} />
      );
    }
    return (
      <li key={`f:${node.path}`} className="cv-fp-row" style={{ paddingLeft: 8 + depth * 16 + 22 }}>
        <label>
          <input type="checkbox" checked={selected.has(node.path)} aria-label={node.path}
            onChange={(e) => select([node.path], e.target.checked)} />
          <FileCode size={14} aria-hidden="true" />
          <span className="cv-fp-name">{node.name}</span>
        </label>
      </li>
    );
  };

  const shown = matches ? matches.slice(0, SEARCH_LIMIT) : null;

  return (
    <div className="cv-fp" ref={rootRef}>
      <button type="button" id={id} className="cv-fp-trigger" disabled={disabled} aria-haspopup="true" aria-expanded={open}
        onClick={() => setOpen((o) => !o)}>
        <span>{value.length ? `${value.length} file${value.length === 1 ? '' : 's'} selected` : 'Select files (optional)'}</span>
        <ChevronDown size={16} style={{ transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s ease' }} />
      </button>

      {open && (
        <div className="cv-fp-panel" role="group" aria-label="Repository files">
          <div className="cv-fp-search">
            <Search size={14} aria-hidden="true" />
            <input ref={searchRef} type="search" value={query} placeholder="Search files and folders…"
              aria-label="Search files" onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} />
          </div>
          {loading && <p className="cv-fp-note">Loading files…</p>}
          {error && !loading && (
            <p className="cv-fp-note cv-fp-note--error" role="alert">
              {error} {onRetry && <button type="button" onClick={onRetry}>Try again</button>}
            </p>
          )}
          {!loading && !error && (files || []).length === 0 && <p className="cv-fp-note">No indexed files are available for this repository.</p>}
          {!loading && !error && (files || []).length > 0 && (
            shown ? (
              shown.length === 0 ? <p className="cv-fp-note">No files match “{query}”.</p> : (
                <>
                  <div className="cv-fp-bulk">
                    <button type="button" onClick={() => select(matches, true)}>Select all {matches.length} matches</button>
                  </div>
                  <ul className="cv-fp-list" aria-label="Matching files">
                    {shown.map((path) => (
                      <li key={path} className="cv-fp-row" style={{ paddingLeft: 8 }}>
                        <label>
                          <input type="checkbox" checked={selected.has(path)} aria-label={path} onChange={(e) => select([path], e.target.checked)} />
                          <FileCode size={14} aria-hidden="true" />
                          <span className="cv-fp-name cv-fp-name--path">{path}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                  {matches.length > SEARCH_LIMIT && <p className="cv-fp-note">Showing the first {SEARCH_LIMIT} of {matches.length} matches. Narrow your search to see more.</p>}
                </>
              )
            ) : (
              <ul className="cv-fp-list" aria-label="Files by folder">{tree.children.map((child) => renderNode(child, 0))}</ul>
            )
          )}
        </div>
      )}

      {value.length > 0 && (
        <ul className="cv-fp-chips" aria-label="Selected files">
          {value.map((path) => (
            <li key={path}>
              <code title={path}>{path}</code>
              <button type="button" aria-label={`Remove ${path}`} disabled={disabled} onClick={() => select([path], false)}><X size={12} /></button>
            </li>
          ))}
          <li className="cv-fp-clear"><button type="button" disabled={disabled} onClick={() => onChange([])}>Clear all</button></li>
        </ul>
      )}
    </div>
  );
}
