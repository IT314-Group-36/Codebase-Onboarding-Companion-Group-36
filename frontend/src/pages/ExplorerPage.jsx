import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import {
  ChevronRight,
  ChevronDown,
  Folder,
  FolderOpen,
  Info,
  Copy,
  Check,
  FileCode,
  FileJson,
  FileText,
  Braces,
  Share2,
  ShieldAlert,
  Zap,
  Sparkles,
} from 'lucide-react';
import SearchInput from '../components/SearchInput';
import Button from '../components/Button';
import LoadingState from '../components/LoadingState';
import ErrorState from '../components/ErrorState';
import ExplanationCard from '../components/ExplanationCard';
import ImpactReport from '../components/ImpactReport';
import {
  getRepositoryById,
  getFileTree,
  getFileDetails,
  getFileContent,
  getImpactAnalysis,
} from '../services/api';
import { showToast } from '../utils/toast';
import './ExplorerPage.css';

const CODE_TOKEN_PATTERN = /(\/\/.*|#.*|\/\*.*?\*\/|"[^"]*"|'[^']*'|`[^`]*`|<\/?[A-Za-z][\w.-]*|\b\d+(?:\.\d+)?\b|\b(?:const|let|var|function|return|if|else|for|while|class|extends|new|this|import|from|export|default|async|await|try|catch|throw|def|lambda|pass|yield|with|as|in|is|not|and|or|None|True|False|null|undefined|interface|type|enum|implements|public|private|static|void|int|string|boolean)\b|[A-Za-z_$][\w$]*)/g;

function highlightLine(line) {
  const parts = [];
  let cursor = 0;
  let previousWord = '';
  for (const match of line.matchAll(CODE_TOKEN_PATTERN)) {
    const token = match[0];
    const index = match.index;
    if (index > cursor) parts.push(line.slice(cursor, index));
    let kind = '';
    if (/^(\/\/|#|\/\*)/.test(token)) kind = 'comment';
    else if (/^("|'|`)/.test(token)) kind = 'string';
    else if (/^<\/?[A-Za-z]/.test(token)) kind = 'tag';
    else if (/^\d/.test(token)) kind = 'number';
    else if (/^(const|let|var|function|return|if|else|for|while|class|extends|new|this|import|from|export|default|async|await|try|catch|throw|def|lambda|pass|yield|with|as|in|is|not|and|or|None|True|False|null|undefined|interface|type|enum|implements|public|private|static|void|int|string|boolean)$/.test(token)) kind = 'keyword';
    else if (/^[A-Za-z_$][\w$]*$/.test(token) && ['class', 'interface', 'type', 'enum'].includes(previousWord)) kind = 'class';
    else if (/^[A-Za-z_$][\w$]*$/.test(token) && /\($/.test(line.slice(index + token.length).match(/^\s*\(/)?.[0] || '')) kind = 'function';
    if (kind) parts.push(<span key={index} className={`cv-token cv-token--${kind}`}>{token}</span>);
    else parts.push(token);
    if (/^[A-Za-z_$][\w$]*$/.test(token)) previousWord = token;
    else if (!/^\s*$/.test(token)) previousWord = '';
    cursor = index + token.length;
  }
  if (cursor < line.length) parts.push(line.slice(cursor));
  return parts;
}

/**
 * Page 5: Codebase Structure Explorer
 * Professional IDE-style layout with tree browser, source editor viewport,
 * and secondary architectural insights inspector connected to real backend AST.
 */
// Config, docs and test folders are tucked away at the top level so new users start from the real code
const HIDDEN_ROOT_FOLDERS = /^(\.|docs?$|website$|examples?$|scripts?$|tests?$|__tests__$|node_modules$|dist$|build$|coverage$)/i;
const HIDDEN_ROOT_FILES = /\.(md|json|ya?ml|lock|txt|toml|ini|cfg)$|^(license|licence|codeowners|dockerfile|makefile)/i;
function isNoiseRoot(node) {
  if (node.type === 'folder') return HIDDEN_ROOT_FOLDERS.test(node.name);
  return node.name.startsWith('.') || HIDDEN_ROOT_FILES.test(node.name);
}

const IMPORTANCE_TEXT = {
  critical: 'Very important · many parts depend on it',
  high: 'Important · several parts depend on it',
};
const COMPLEXITY_TEXT = { high: 'Complex · take your time', medium: 'Moderate · some effort' };

export default function ExplorerPage() {
  const { repoId } = useParams();
  const [searchParams] = useSearchParams();

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [repo, setRepo] = useState(null);
  const [tree, setTree] = useState([]);
  const [selectedFileId, setSelectedFileId] = useState('');
  const expectedCommit = selectedFileId === searchParams.get('file') ? searchParams.get('commit') : null;
  const targetLine = selectedFileId === searchParams.get('file') && Number(searchParams.get('line')) > 0
    ? Number(searchParams.get('line')) : null;
  const targetEndLine = Number(searchParams.get('end')) || targetLine;
  const [expandedFolders, setExpandedFolders] = useState(new Set());
  const [treeSearch, setTreeSearch] = useState('');
  const [detailsPanelOpen, setDetailsPanelOpen] = useState(false);
  const [showHiddenFiles, setShowHiddenFiles] = useState(false);
  const [mobileTreeOpen, setMobileTreeOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [editorTheme, setEditorTheme] = useState(() => localStorage.getItem('codeverse_editor_theme') || 'github-light');

  const [currentFileContent, setCurrentFileContent] = useState('');
  const [fileContentLoading, setFileContentLoading] = useState(false);
  const [fileContentError, setFileContentError] = useState('');
  const [currentFileDetails, setCurrentFileDetails] = useState(null);
  const [impactData, setImpactData] = useState(null);
  const [analyzingImpact, setAnalyzingImpact] = useState(false);
  // Function picked for a plain-English explanation. Tied to the file it was picked in, so it resets on file change.
  const [explainPick, setExplainPick] = useState(null); // { file, uid }

  useEffect(() => {
    localStorage.setItem('codeverse_editor_theme', editorTheme);
  }, [editorTheme]);

  // 1. Initial Load: Repository specifications & File tree
  useEffect(() => {
    let isMounted = true;
    async function loadExplorerData() {
      setLoading(true);
      try {
        const [repoRes, treeRes] = await Promise.all([
          getRepositoryById(repoId),
          getFileTree(repoId),
        ]);

        if (!isMounted) return;

        if (repoRes.success) {
          setRepo(repoRes.repository);
        }

        if (treeRes.success && treeRes.tree) {
          setTree(treeRes.tree);

          // Auto-expand top 2 levels of folders
          const initialExpanded = new Set();
          treeRes.tree.forEach((node) => {
            if (node.type === 'folder') {
              initialExpanded.add(node.id);
              (node.children || []).forEach((c) => {
                if (c.type === 'folder') initialExpanded.add(c.id);
              });
            }
          });
          setExpandedFolders(initialExpanded);

          // Select file: from query param, or repo default file, or first file in tree
          const queryFile = searchParams.get('file');
          if (queryFile) {
            setSelectedFileId(queryFile);
          } else if (repoRes.repository?.defaultFile) {
            setSelectedFileId(repoRes.repository.defaultFile);
          } else if (treeRes.files?.[0]?.path) {
            setSelectedFileId(treeRes.files[0].path);
          }
        }
      } catch (err) {
        console.error('Explorer load failed:', err);
        showToast(err.message || 'Failed to load file tree from backend.', 'error');
        if (isMounted) setLoadError(err.message || 'Failed to load file tree from backend.');
      } finally {
        if (isMounted) setLoading(false);
      }
    }

    loadExplorerData();
    return () => {
      isMounted = false;
    };
  }, [repoId, searchParams, reloadKey]);

  // 2. Load File Details & Content when selected file changes
  useEffect(() => {
    if (!selectedFileId) return;
    let isMounted = true;

    async function loadFileDetails() {
      setCurrentFileContent('');
      setCurrentFileDetails(null);
      setFileContentError('');
      setFileContentLoading(true);
      try {
        const [detailsResult, contentResult] = await Promise.allSettled([
          getFileDetails(repoId, selectedFileId),
          getFileContent(repoId, selectedFileId, expectedCommit),
        ]);

        if (!isMounted) return;
        setImpactData(null);

        if (detailsResult.status === 'fulfilled' && detailsResult.value.success) {
          setCurrentFileDetails(detailsResult.value.details);
        } else if (detailsResult.status === 'rejected') {
          console.warn('Failed to load file details:', detailsResult.reason?.message);
        }

        if (contentResult.status === 'fulfilled' && contentResult.value.success) {
          setCurrentFileContent(contentResult.value.content);
        } else {
          const error = contentResult.status === 'rejected' ? contentResult.reason : null;
          setFileContentError(error?.message || 'The source file could not be retrieved.');
        }
      } catch (err) {
        if (!isMounted) return;
        setFileContentError(err.message || 'Unable to retrieve this source file.');
        console.warn('Failed to load file details:', err.message);
      } finally {
        if (isMounted) setFileContentLoading(false);
      }
    }

    loadFileDetails();

    return () => {
      isMounted = false;
    };
  }, [repoId, selectedFileId, expectedCommit]);

  const codeViewportRef = useRef(null);

  useEffect(() => {
    if (!targetLine || loading || fileContentLoading) return;
    const frame = requestAnimationFrame(() => {
      const viewport = codeViewportRef.current;
      const line = document.getElementById(`cv-source-line-${targetLine}`);
      if (!viewport || !line) return;

      if (viewport.scrollHeight > viewport.clientHeight) {
        const offset = line.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
        viewport.scrollTop += offset - (viewport.clientHeight - line.clientHeight) / 2;
      } else {
        line.scrollIntoView({ block: 'center', inline: 'nearest' });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [targetLine, targetEndLine, selectedFileId, currentFileContent, loading, fileContentLoading]);

  const handleRunImpact = useCallback(async () => {
    if (!selectedFileId || analyzingImpact) return;
    setAnalyzingImpact(true);
    try {
      let res;
      let staticOnly = false;
      try {
        res = await getImpactAnalysis(repoId, { file: selectedFileId, depth: 3, explain: true });
      } catch (err) {
        if (err.status !== 429 && !(err.status >= 500)) throw err;
        res = await getImpactAnalysis(repoId, { file: selectedFileId, depth: 3 });
        staticOnly = true;
      }
      if (res.success) {
        setImpactData(res);
        const summary = `Impact analysis complete: ${res.affectedFiles?.length || 0} files affected.`;
        showToast(staticOnly ? `${summary} The AI explanation is unavailable; showing static analysis.` : summary, 'info');
      }
    } catch (err) {
      showToast(err.message || 'Impact analysis could not be completed.', 'error');
    } finally {
      setAnalyzingImpact(false);
    }
  }, [repoId, selectedFileId, analyzingImpact]);

  const toggleFolder = (id) => {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const getFileIcon = (fileName = '') => {
    if (fileName.endsWith('.jsx') || fileName.endsWith('.tsx')) {
      return <FileCode size={14} className="cv-icon--jsx" />;
    }
    if (fileName.endsWith('.js') || fileName.endsWith('.ts')) {
      return <Braces size={14} className="cv-icon--js" />;
    }
    if (fileName.endsWith('.json')) {
      return <FileJson size={14} className="cv-icon--json" />;
    }
    if (fileName.endsWith('.css')) {
      return <FileText size={14} className="cv-icon--css" />;
    }
    if (fileName.endsWith('.md')) {
      return <FileText size={14} className="cv-icon--md" />;
    }
    return <FileText size={14} className="cv-icon--generic" />;
  };

  const visibleNodes = useMemo(() => {
    const flattenTree = (nodes, depth = 0, includeAll = false) => {
      const flat = [];
      for (const node of nodes) {
        flat.push({ ...node, depth });
        if (node.type === 'folder' && (includeAll || expandedFolders.has(node.id)) && node.children) {
          flat.push(...flattenTree(node.children, depth + 1, includeAll));
        }
      }
      return flat;
    };

    const roots = showHiddenFiles || treeSearch.trim() ? tree : tree.filter((n) => !isNoiseRoot(n));
    const flat = flattenTree(roots, 0, Boolean(treeSearch.trim()));
    if (!treeSearch.trim()) return flat;
    const query = treeSearch.toLowerCase();
    return flat.filter((n) => n.name.toLowerCase().includes(query));
  }, [tree, expandedFolders, treeSearch, showHiddenFiles]);

  const hiddenRootCount = useMemo(() => tree.filter(isNoiseRoot).length, [tree]);

  const handleCopyCode = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard access is unavailable in this browser.');
      await navigator.clipboard.writeText(currentFileContent);
      setCopied(true);
      showToast('Source copied to clipboard.', 'success', 2000);
      setTimeout(() => setCopied(false), 1800);
    } catch (err) {
      showToast(err.message || 'The source could not be copied.', 'error');
    }
  };

  if (loading) {
    return <LoadingState message="Loading Codebase Explorer..." fullPage />;
  }

  if (loadError && tree.length === 0) {
    return (
      <div style={{ padding: 24 }}>
        <ErrorState
          title="Couldn't load the file tree"
          message={loadError}
          onAction={() => { setLoadError(null); setLoading(true); setReloadKey((k) => k + 1); }}
        />
      </div>
    );
  }

  const effectiveRepo = repo || {
    id: repoId,
    name: 'repository',
    branch: 'main',
  };

  const codeLines = (currentFileContent || '').split('\n');
  const importanceText = IMPORTANCE_TEXT[currentFileDetails?.importance] || 'Supporting file';
  const complexityText = COMPLEXITY_TEXT[currentFileDetails?.complexity] || 'Easy to read';

  return (
    <div className="cv-explorer">
      {/* 3-Pane Workspace */}
      <div className="cv-explorer-workspace">
        {/* Pane 1: File Tree (Left) */}
        <aside
          className={`cv-explorer-tree-pane ${mobileTreeOpen ? 'cv-explorer-tree-pane--mobile-open' : ''}`}
          aria-label="Repository File Tree"
        >
          <div className="cv-explorer-tree-head">
            <span className="cv-explorer-tree-title">FILES</span>
            <span className="cv-explorer-branch-tag">{effectiveRepo.branch}</span>
          </div>

          <div className="cv-explorer-tree-search-box">
            <SearchInput
              value={treeSearch}
              onChange={setTreeSearch}
              placeholder="Search files..."
            />
          </div>

          <div className="cv-tree-scroll" role="tree">
            {visibleNodes.length > 0 ? (
              visibleNodes.map((node) => {
                const isFolder = node.type === 'folder';
                const isExpanded = expandedFolders.has(node.id);
                const isSelected = selectedFileId === node.id;

                return (
                  <div
                    key={node.id}
                    className={`cv-tree-node ${isSelected ? 'cv-tree-node--selected' : ''}`}
                    style={{ paddingLeft: `${node.depth * 14 + 10}px` }}
                    role="treeitem"
                    tabIndex={0}
                    aria-expanded={isFolder ? isExpanded : undefined}
                    aria-selected={isFolder ? undefined : isSelected}
                    onClick={() => {
                      if (isFolder) {
                        toggleFolder(node.id);
                      } else {
                        setSelectedFileId(node.id);
                        setMobileTreeOpen(false);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        if (isFolder) toggleFolder(node.id);
                        else setSelectedFileId(node.id);
                      }
                    }}
                  >
                    <span className="cv-tree-node__toggle-icon" aria-hidden="true">
                      {isFolder ? (
                        isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />
                      ) : null}
                    </span>

                    <span className="cv-tree-node__type-icon" aria-hidden="true">
                      {isFolder ? (
                        isExpanded ? (
                          <FolderOpen size={14} className="cv-icon--folder" />
                        ) : (
                          <Folder size={14} className="cv-icon--folder" />
                        )
                      ) : (
                        getFileIcon(node.name)
                      )}
                    </span>

                    <span className="cv-tree-node__name" title={node.name}>
                      {node.name}
                    </span>

                    {!isFolder && node.size && (
                      <span className="cv-tree-node__size">{node.size}</span>
                    )}
                  </div>
                );
              })
            ) : (
              <p style={{ color: 'var(--text-muted)', padding: '1.5rem', fontSize: '0.8125rem' }}>
                No files found matching filter.
              </p>
            )}
            {hiddenRootCount > 0 && !treeSearch.trim() && (
              <button type="button" className="cv-tree-hidden-toggle" onClick={() => setShowHiddenFiles((v) => !v)} aria-pressed={showHiddenFiles}>
                {showHiddenFiles ? 'Hide docs and config' : `Docs and config (${hiddenRootCount}) · Show hidden files`}
              </button>
            )}
          </div>
        </aside>

        {/* Pane 2: Code Viewer (Center) */}
        <main className="cv-explorer-code-pane" data-editor-theme={editorTheme} aria-label="Code viewer">
          {selectedFileId && currentFileDetails && (
            <section className="cv-file-intro" aria-label="What is this file?">
              <div className="cv-file-intro__top">
                <div>
                  <span className="cv-file-intro__kicker">What is this file?</span>
                  <p className="cv-file-intro__text">{currentFileDetails.purpose}</p>
                </div>
                <Button variant="primary" size="sm" icon={<Sparkles size={13} />} onClick={() => setDetailsPanelOpen(true)}>
                  Explain this file
                </Button>
              </div>
              <div className="cv-file-intro__chips">
                <span className="cv-file-chip">{importanceText}</span>
                <span className="cv-file-chip">{complexityText}</span>
                <span className="cv-file-chip">Based on static analysis</span>
              </div>
            </section>
          )}
          <div className="cv-code-head">
            <div className="cv-code-head__meta">
              {getFileIcon(selectedFileId)}
              <span className="cv-code-head__path">{selectedFileId || 'No file selected'}</span>
              <span className="cv-code-head__lines">{codeLines.length} lines</span>
              <span className="cv-code-spatial-pill">
                <span className="cv-code-spatial-dot" />
                Read from GitHub
              </span>
              {targetLine && <span className="cv-code-spatial-pill" title="Where the cited code is in this file">
                Citation: lines {targetLine}{targetEndLine && targetEndLine !== targetLine ? `-${targetEndLine}` : ''}
              </span>}
            </div>

            <div className="cv-code-head__actions">
              <div className="cv-code-head__tools">
          <Button
                  variant="secondary"
                  size="sm"
                  icon={<Zap size={13} />}
                  onClick={handleRunImpact}
                  loading={analyzingImpact}
                  disabled={!selectedFileId || analyzingImpact}
                  title="See what could break if you change this file"
                >
                  Impact Analysis
                </Button>

                <Button
                  variant="secondary"
                  size="sm"
                  className="cv-explorer-mobile-toggle-btn"
                  onClick={() => setMobileTreeOpen(!mobileTreeOpen)}
                >
                  Files
                </Button>

                <Button
                  variant="secondary"
                  size="sm"
                  icon={<Info size={13} />}
                  onClick={() => setDetailsPanelOpen(!detailsPanelOpen)}
                >
                  {detailsPanelOpen ? 'Hide technical details' : 'Show technical details'}
                </Button>
              </div>
              <label className="cv-editor-theme-control" title="Choose the colours used to show the code">
                <span className="cv-editor-theme-control__label">Theme</span>
                <select aria-label="Editor theme" value={editorTheme} onChange={(e) => setEditorTheme(e.target.value)}>
                  <option value="github-light">GitHub Light (default)</option>
                  <option value="dark-plus">Dark+</option>
                  <option value="monokai">Monokai</option>
                  <option value="dracula">Dracula</option>
                </select>
              </label>
              <button
                type="button"
                className="cv-code-copy-btn"
                onClick={handleCopyCode}
                title="Copy source code"
              >
                {copied ? <Check size={13} /> : <Copy size={13} />}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>

          <div className="cv-code-viewport" ref={codeViewportRef} tabIndex={0} role="region" aria-label="Source code">
              {fileContentLoading ? <div className="cv-file-content-state">Loading source code…</div> : fileContentError ? <div className="cv-file-content-state cv-file-content-state--error">Unable to load source: {fileContentError}</div> : currentFileContent ? (
                <pre className="cv-code-syntax" style={{ '--line-number-digits': String(codeLines.length).length }}><code>{codeLines.map((line, index) => {
                  const lineNumber = index + 1;
                  const isCitationLine = targetLine && lineNumber >= targetLine && lineNumber <= (targetEndLine || targetLine);
                  return (
                    <span
                      id={`cv-source-line-${lineNumber}`}
                      key={lineNumber}
                      className={isCitationLine ? 'cv-source-line cv-source-line--citation' : 'cv-source-line'}
                    >
                      <span className="cv-code-line-number" data-line-number={lineNumber} aria-hidden="true" />
                      <span className="cv-source-line__text">{highlightLine(line)}{'\n'}</span>
                    </span>
                  );
                })}</code></pre>
              ) : <div className="cv-file-content-state">No source content is available for this file.</div>}
          </div>

          <div className="cv-code-footer-banner">
            <span>
              {fileContentLoading ? 'Loading the code…' : fileContentError ? 'Could not load the code.' : 'This is the code exactly as it was when we analyzed your project.'}
            </span>
          </div>
        </main>

        {/* Pane 3: Architectural Details & Module Relationships (Right) */}
        {detailsPanelOpen && (
          <aside className="cv-explorer-details-pane" aria-label="Module Insights">
            <div className="cv-details-head">
              <span className="cv-details-title">MODULE DETAILS</span>
              <span className="cv-details-sub">Architectural Role &amp; Dependencies</span>
            </div>

            {currentFileDetails ? (
              <div className="cv-details-body">
                {/* Sensitive Badge if flagged */}
                {currentFileDetails.sensitive && (
                  <div
                    style={{
                      padding: '0.75rem',
                      background: 'rgba(235, 87, 87, 0.12)',
                      border: '1px solid rgba(235, 87, 87, 0.35)',
                      borderRadius: 'var(--cv-radius-sm)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.5rem',
                    }}
                  >
                    <ShieldAlert size={16} style={{ color: 'var(--cv-error)' }} />
                    <span style={{ fontSize: '0.8125rem', color: 'var(--cv-error)', fontWeight: 600 }}>
                      Sensitive File (Secrets Redacted)
                    </span>
                  </div>
                )}

                {/* Purpose */}
                <div className="cv-detail-card">
                  <h4 className="cv-detail-label">Purpose</h4>
                  <p className="cv-detail-text">{currentFileDetails.purpose}</p>
                </div>

                {/* Plain-English explanation of the file (and of a function picked below) */}
                <ExplanationCard
                  key={`file:${selectedFileId}`}
                  repoId={repoId}
                  kind="file"
                  target={selectedFileId}
                  onOpenFile={(path) => path && setSelectedFileId(path)}
                  onSelectSymbol={(uid) => setExplainPick({ file: selectedFileId, uid })}
                />
                {explainPick && explainPick.file === selectedFileId && (
                  <ExplanationCard
                    key={`symbol:${explainPick.uid}`}
                    repoId={repoId}
                    kind="symbol"
                    target={explainPick.uid}
                    autoLoad
                    onOpenFile={(path) => path && setSelectedFileId(path)}
                  />
                )}

                {/* Status Badges */}
                <div className="cv-detail-card cv-detail-card--row">
                  <div>
                    <h4 className="cv-detail-label">Importance</h4>
                    <span
                      className={`cv-badge cv-badge--${
                        currentFileDetails.importance === 'critical'
                          ? 'error'
                          : currentFileDetails.importance === 'high'
                          ? 'analyzing'
                          : 'analyzed'
                      }`}
                    >
                      {currentFileDetails.importance}
                    </span>
                  </div>
                  <div>
                    <h4 className="cv-detail-label">Complexity</h4>
                    <span
                      className={`cv-badge cv-badge--${
                        currentFileDetails.complexity === 'high' ? 'error' : 'connected'
                      }`}
                    >
                      {currentFileDetails.complexity}
                    </span>
                  </div>
                </div>

                {/* Impact Analysis Results (if triggered) */}
                {impactData && (
                  <div className="cv-detail-card" style={{ border: '1px solid var(--cv-primary)' }}>
                    <h4 className="cv-detail-label" style={{ color: 'var(--cv-primary)' }}>
                      Impact Analysis (Depth {impactData.depth})
                    </h4>
                    <p style={{ fontSize: '0.8125rem', color: 'var(--cv-text-secondary)', marginBottom: '0.5rem', whiteSpace: 'pre-line' }}>
                      {impactData.explanation ||
                        (impactData.report?.summary ? impactData.report.summary.split('\n')[0] : impactData.caveat)}
                    </p>
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                      Affected Files: {impactData.affectedFiles?.length || 0} · Affected Symbols:{' '}
                      {impactData.affectedSymbols?.length || 0}
                    </span>
                    {impactData.report && (
                      <ImpactReport report={impactData.report} onOpenFile={(path) => path && setSelectedFileId(path)} />
                    )}
                  </div>
                )}

                {/* Module Relationships Diagram */}
                <div className="cv-detail-card">
                  <div className="cv-detail-card__header">
                    <h4 className="cv-detail-label">Direct Import Dependencies</h4>
                    <Share2 size={12} className="cv-detail-card__icon" />
                  </div>

                  <div className="cv-rel-flow-graph">
                    {currentFileDetails.dependencies && currentFileDetails.dependencies.length > 0 ? (
                      <div className="cv-rel-fallback">
                        <ul className="cv-rel-fallback-list">
                          {currentFileDetails.dependencies.map((dep) => (
                            <li key={dep}>
                              <span>•</span> <code>{dep}</code>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : (
                      <span style={{ fontSize: '0.8125rem', color: 'var(--text-muted)' }}>
                        No internal imports detected.
                      </span>
                    )}
                  </div>
                </div>

                {/* Referenced By */}
                <div className="cv-detail-card">
                  <h4 className="cv-detail-label">Used By (Dependents)</h4>
                  <div className="cv-dep-chips">
                    {currentFileDetails.dependents && currentFileDetails.dependents.length > 0 ? (
                      currentFileDetails.dependents.map((dep) => (
                        <span key={dep} className="cv-dep-chip">
                          <code>{dep}</code>
                        </span>
                      ))
                    ) : (
                      <span style={{ fontSize: '0.8125rem', color: 'var(--text-muted)' }}>
                        No incoming imports detected.
                      </span>
                    )}
                  </div>
                </div>

                {/* Exported Signatures & Symbols */}
                <div className="cv-detail-card">
                  <h4 className="cv-detail-label">
                    Detected Symbols ({currentFileDetails.symbols?.length || 0})
                  </h4>
                  <div className="cv-dep-chips">
                    {currentFileDetails.symbols && currentFileDetails.symbols.length > 0 ? (
                      currentFileDetails.symbols.map((sym) => (
                        <button
                          type="button"
                          key={sym.uid || sym.name}
                          className="cv-dep-chip cv-dep-chip--export cv-expl__chip"
                          onClick={() => sym.uid && setExplainPick({ file: selectedFileId, uid: sym.uid })}
                          title={`${sym.kind} at lines ${sym.start_line}-${sym.end_line}: ${sym.signature || sym.name}. Click for a plain-English explanation.`}
                        >
                          <code>{sym.signature || sym.qualname || sym.name}</code>
                        </button>
                      ))
                    ) : (
                      <span style={{ fontSize: '0.8125rem', color: 'var(--text-muted)' }}>
                        No symbols extracted for this file.
                      </span>
                    )}
                  </div>
                </div>

                {/* Suggestions */}
                {currentFileDetails.suggestions && currentFileDetails.suggestions.length > 0 && (
                  <div className="cv-detail-card">
                    <h4 className="cv-detail-label">Onboarding &amp; Refactor Notes</h4>
                    <ul className="cv-tips-list">
                      {currentFileDetails.suggestions.map((s, idx) => (
                        <li key={idx}>{s}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            ) : (
              <div style={{ padding: '2rem 1rem', textAlign: 'center', color: 'var(--text-muted)' }}>
                Select a file to inspect AST symbols and dependency relations.
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
