import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  ZoomIn,
  ZoomOut,
  Maximize2,
  FolderTree,
  ArrowRight,
  GitBranch,
  Search,
  ArrowLeft,
  FileCode,
  Compass,
  X,
  Maximize,
  Minimize,
  RefreshCw,
  Plus,
  Minus,
  AlertTriangle,
  RotateCcw,
  Eye,
} from 'lucide-react';
import { getDependencyGraph, getFileDetails, getRepositoryById } from '../services/api';
import LoadingState from '../components/LoadingState';
import EmptyState from '../components/EmptyState';
import StaticAnalysisBadge from '../components/StaticAnalysisBadge';
import Button from '../components/Button';
import CodebaseGraph from '../components/graph/CodebaseGraph';
import { computeVisibleGraph, normalizeGraphData } from '../components/graph/graphAdapter';
import { showToast } from '../utils/toast';
import './DependencyMapPage.css';

/**
 * Page: Codebase Dependency Graph
 *
 * Professional, interactive, animated codebase dependency graph
 * built with @xyflow/react, Dagre hierarchical layout, and data-driven
 * branch expansion/collapse.
 *
 * Strictly adheres to the final 4-colour brand palette:
 * - Classic Black: #000000
 * - Golden Pitch: #3D3A2B
 * - Power Orange: #FF4E08
 * - Off White: #E6E5C7
 */
export default function DependencyMapPage() {
  const { repoId } = useParams();
  return <RepositoryDependencyMap key={repoId} repoId={repoId} />;
}

function RepositoryDependencyMap({ repoId }) {
  const navigate = useNavigate();
  const graphRef = useRef(null);
  const inspectorRef = useRef(null);
  const detailsButtonRef = useRef(null);
  const explorerRequestRef = useRef(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [repo, setRepo] = useState(null);
  const [rawGraphData, setRawGraphData] = useState(null);
  const [reloadTrigger, setReloadTrigger] = useState(0);

  // Interaction states
  const [selectedNodeId, setSelectedNodeId] = useState(null);
  const [expandedNodeIds, setExpandedNodeIds] = useState(new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedLayer, setSelectedLayer] = useState('ALL');
  const [isInspectorOpen, setIsInspectorOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [layoutDirection, setLayoutDirection] = useState('LR');
  const [fitRevision, setFitRevision] = useState(0);
  const [focusRequest, setFocusRequest] = useState(null);
  const [openingExplorer, setOpeningExplorer] = useState(false);

  useEffect(() => () => explorerRequestRef.current?.abort(), []);

  // Load backend data asynchronously without synchronous effect setState
  useEffect(() => {
    let isMounted = true;
    async function executeLoad() {
      try {
        const [repoRes, graphRes] = await Promise.all([
          getRepositoryById(repoId),
          getDependencyGraph(repoId),
        ]);

        if (!isMounted) return;

        if (repoRes && repoRes.success) {
          setRepo(repoRes.repository);
        }

        if (graphRes && (graphRes.graph || graphRes.nodes || graphRes.data)) {
          const normalized = normalizeGraphData(graphRes);
          setRawGraphData(graphRes);
          if (normalized.rootNodeIds.length > 0) {
            setExpandedNodeIds(new Set(normalized.rootNodeIds));
            setSelectedNodeId(normalized.rootNodeIds[0]);
          }
        } else {
          throw new Error('Invalid graph data format returned by server.');
        }
      } catch (err) {
        if (!isMounted) return;
        console.error('Failed to load dependency graph:', err);
        setError(err.message || 'Failed to communicate with codebase analysis backend.');
      } finally {
        if (isMounted) {
          setLoading(false);
        }
      }
    }

    executeLoad();

    return () => {
      isMounted = false;
    };
  }, [repoId, reloadTrigger]);

  const handleRetry = useCallback(() => {
    setLoading(true);
    setError(null);
    setReloadTrigger((v) => v + 1);
  }, []);

  // Normalize raw backend payload into indexed model
  const graphModel = useMemo(() => {
    return normalizeGraphData(rawGraphData);
  }, [rawGraphData]);
  const { visibleNodes, visibleEdges } = useMemo(() => computeVisibleGraph({
    graphModel,
    expandedNodeIds,
    searchQuery,
    selectedLayer,
    revealedNodeId: focusRequest?.nodeId,
  }), [graphModel, expandedNodeIds, searchQuery, selectedLayer, focusRequest]);
  const canExpand = graphModel.rawEdges.some(({ source }) => !expandedNodeIds.has(source));
  const searchMatchCount = visibleNodes.filter((node) => node.data.isSearchMatch).length;

  // Escape key exits fullscreen
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && isFullscreen) {
        setIsFullscreen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isFullscreen]);

  // Branch expand / collapse handler
  const handleToggleExpand = useCallback((nodeId) => {
    setExpandedNodeIds((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) {
        next.delete(nodeId);
      } else {
        next.add(nodeId);
      }
      return next;
    });
  }, []);

  // Expand all branches
  const handleExpandAll = useCallback(() => {
    const allExpandable = new Set();
    for (const [id, children] of graphModel.outEdgesMap.entries()) {
      if (children.length > 0) {
        allExpandable.add(id);
      }
    }
    setExpandedNodeIds(allExpandable);
    setFitRevision((revision) => revision + 1);
  }, [graphModel.outEdgesMap]);

  // Collapse all branches back to root seeds
  const handleCollapseAll = useCallback(() => {
    setExpandedNodeIds(new Set());
    setFocusRequest(null);
    if (!graphModel.rootNodeIds.includes(selectedNodeId)) {
      setSelectedNodeId(graphModel.rootNodeIds[0] ?? null);
      setIsInspectorOpen(false);
    }
    setFitRevision((revision) => revision + 1);
  }, [graphModel.rootNodeIds, selectedNodeId]);

  // Node selection & camera focus
  const handleSelectNode = useCallback((nodeId) => {
    setSelectedNodeId(nodeId);
    if (nodeId) {
      setIsInspectorOpen(true);
    }
  }, []);

  const handleSelectAndFocusNode = useCallback((nodeId) => {
    setSelectedNodeId(nodeId);
    setIsInspectorOpen(true);
    setFocusRequest({ nodeId });
  }, []);

  // Open file in Code Explorer
  const handleOpenInExplorer = useCallback(
    (filePath) => {
      navigate(filePath ? `/explorer/${repoId}?file=${encodeURIComponent(filePath)}` : `/explorer/${repoId}`);
    },
    [navigate, repoId]
  );

  // Selected node details object
  const selectedNode = useMemo(() => {
    if (!selectedNodeId) return null;
    return graphModel.nodesMap.get(selectedNodeId) || null;
  }, [selectedNodeId, graphModel.nodesMap]);

  // Connected incoming (dependents) and outgoing (dependencies)
  const connectedLists = useMemo(() => {
    if (!selectedNodeId) return { incoming: [], outgoing: [] };
    const incoming = graphModel.inEdgesMap.get(selectedNodeId) || [];
    const outgoing = graphModel.outEdgesMap.get(selectedNodeId) || [];
    return { incoming, outgoing };
  }, [selectedNodeId, graphModel.inEdgesMap, graphModel.outEdgesMap]);

  const selectedModule = useMemo(() => {
    if (!selectedNode?.path || !rawGraphData?.modules) return null;
    const normalizePath = (path) => String(path || '').replace(/\/+$/, '');
    return rawGraphData.modules.find((module) => normalizePath(module.path) === normalizePath(selectedNode.path)) || null;
  }, [selectedNode, rawGraphData]);
  const keyFiles = selectedModule?.key_files || selectedNode?.metadata?.keyFiles || [];

  async function openSelectedInExplorer() {
    if (explorerRequestRef.current) return;
    if (keyFiles.length) {
      handleOpenInExplorer(keyFiles[0]);
      return;
    }
    const path = selectedNode.path;
    const controller = new AbortController();
    explorerRequestRef.current = controller;
    setOpeningExplorer(true);
    try {
      // Paths can refer to either a file or a folder, including names with dots
      // or files without an extension. Use the indexed file endpoint to tell.
      await getFileDetails(repoId, path, { signal: controller.signal });
      if (!controller.signal.aborted) handleOpenInExplorer(path);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error.status === 404) handleOpenInExplorer();
      else showToast(error.message || 'Could not open this module in Explore code.', 'error');
    } finally {
      explorerRequestRef.current = null;
      if (!controller.signal.aborted) setOpeningExplorer(false);
    }
  }

  const moduleGroups = useMemo(() => {
    const counts = new Map();
    graphModel.rawNodes.forEach((node) => {
      const group = node.path.split('/')[0] || 'root';
      counts.set(group, (counts.get(group) || 0) + 1);
    });
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [graphModel.rawNodes]);

  if (loading) {
    return <LoadingState message="Synthesizing module dependency graph via AST analysis..." fullPage />;
  }

  if (error) {
    return (
      <div className="cv-depmap-error-view">
        <div className="cv-depmap-error-card">
          <AlertTriangle size={38} className="cv-depmap-error-icon" />
          <h2 className="cv-depmap-error-title">Codebase Graph Unavailable</h2>
          <p className="cv-depmap-error-desc">{error}</p>
          <div className="cv-depmap-error-actions">
            <Button variant="primary" icon={<RefreshCw size={15} />} onClick={handleRetry}>
              Retry Analysis
            </Button>
            <Button variant="secondary" onClick={() => navigate(`/repository/${repoId}`)}>
              Back to Repository
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (graphModel.nodesMap.size === 0) {
    return (
      <div className="cv-depmap-empty-view">
        <EmptyState
          icon={<FolderTree size={40} />}
          title="No Module Dependencies Found"
          description="The repository does not currently expose detectable import or call relationships."
          actionLabel="Return to Repository"
          onAction={() => navigate(`/repository/${repoId}`)}
        />
      </div>
    );
  }

  const effectiveRepo = repo || {
    id: repoId,
    name: `Repository ${repoId}`,
    owner: 'GitHub',
    branch: 'main',
  };

  return (
    <div className={`cv-depmap-page ${isFullscreen ? 'cv-depmap-page--fullscreen' : ''}`}>
      {/* Top Application Toolbar */}
      <header className="cv-depmap-header">
        <div className="cv-depmap-header__left">
          <button
            type="button"
            className="cv-depmap-back-btn"
            onClick={() => navigate(`/repository/${repoId}`)}
            title="Back to Repository Overview"
            aria-label="Back to Repository Overview"
          >
            <ArrowLeft size={16} />
          </button>

          <div className="cv-depmap-header__title-box">
            <div className="cv-depmap-header__repo-line">
              <span className="cv-depmap-owner">{effectiveRepo.owner} /</span>
              <h1 className="cv-depmap-repo-name">{effectiveRepo.name}</h1>
              <span className="cv-depmap-branch-chip">
                <GitBranch size={12} /> {effectiveRepo.branch}
              </span>
            </div>
          </div>
        </div>

        <div className="cv-depmap-header__tools">
          <div className="cv-depmap-header__stats" aria-label="Map statistics" role="group">
            <div className="cv-depmap-stat-pill" title="How many parts of the project we found">
              <span className="cv-depmap-stat-num">{graphModel.stats.totalNodes}</span>
              <span className="cv-depmap-stat-label">Parts</span>
            </div>
            <div className="cv-depmap-stat-pill" title="How many links connect those parts">
              <span className="cv-depmap-stat-num">{graphModel.stats.totalEdges}</span>
              <span className="cv-depmap-stat-label">Links</span>
            </div>
            <div className="cv-depmap-stat-pill" title="Strongly connected groups of modules">
              <span className="cv-depmap-stat-num cv-depmap-stat-num--cycles">{graphModel.stats.circularDependencies}</span>
              <span className="cv-depmap-stat-label">Cycles</span>
            </div>
            <div className="cv-depmap-stat-pill" title="Maximum hierarchy depth">
              <span className="cv-depmap-stat-num">{graphModel.stats.maxDepth}</span>
              <span className="cv-depmap-stat-label">{graphModel.stats.maxDepth === 1 ? 'Level' : 'Levels'}</span>
            </div>
          </div>
          <StaticAnalysisBadge kind="graph" className="cv-depmap-analysis" />
          <Button
            variant="secondary"
            size="sm"
            icon={<FolderTree size={14} />}
            onClick={() => navigate(`/explorer/${repoId}`)}
            className="cv-depmap-explorer-nav-btn"
          >
            Explore code
          </Button>

        </div>
      </header>

      {/* Interactive Controls & Filters Bar */}
      <section className="cv-depmap-controls">
        {/* Search Input */}
        <div className="cv-depmap-controls__search">
          <Search size={14} className="cv-depmap-search-icon" />
          <input
            type="text"
            className="cv-depmap-search-input"
            placeholder="Search for a part of the project..."
            value={searchQuery}
            onChange={(event) => {
              const query = event.target.value;
              setSearchQuery(query);
              if (!query.trim()) setFitRevision((revision) => revision + 1);
            }}
            aria-label="Search for a part of the project"
          />
          {searchQuery && (
            <button
              type="button"
              className="cv-depmap-clear-search"
              onClick={() => {
                setSearchQuery('');
                setFitRevision((revision) => revision + 1);
              }}
              aria-label="Clear search"
            >
              <X size={13} />
            </button>
          )}
        </div>

        <select
          className="cv-depmap-filter"
          value={selectedLayer}
          aria-label="Highlight a module group"
          onChange={(event) => {
            setSelectedLayer(event.target.value);
            setFitRevision((revision) => revision + 1);
          }}
        >
          <option value="ALL">All modules ({graphModel.stats.totalNodes})</option>
          {moduleGroups.map(([group, count]) => (
            <option key={group} value={`folder:${group}`}>{group} ({count})</option>
          ))}
        </select>

        {/* Viewport & Hierarchy Tools */}
        <div className="cv-depmap-viewport-tools">
          <button
            type="button"
            className="cv-depmap-tool-btn"
            disabled={visibleEdges.length === 0}
            onClick={() => setLayoutDirection((direction) => direction === 'LR' ? 'TB' : 'LR')}
            title={visibleEdges.length === 0 ? 'Unconnected modules use a grid' : layoutDirection === 'LR' ? 'Switch to vertical layout' : 'Switch to horizontal layout'}
            aria-label={layoutDirection === 'LR' ? 'Switch to vertical layout' : 'Switch to horizontal layout'}
          >
            <GitBranch size={15} />
            <span className="cv-depmap-tool-btn-text">{layoutDirection === 'LR' ? 'Vertical' : 'Horizontal'}</span>
          </button>

          {selectedNode && (
            <button
              type="button"
              className={`cv-depmap-tool-btn${isInspectorOpen ? ' cv-depmap-tool-btn--active' : ''}`}
              ref={detailsButtonRef}
              onClick={() => {
                setIsInspectorOpen(!isInspectorOpen);
                if (!isInspectorOpen && !isFullscreen && window.matchMedia('(max-width: 700px)').matches) {
                  requestAnimationFrame(() => inspectorRef.current?.scrollIntoView({ block: 'start' }));
                }
              }}
              title={isInspectorOpen ? 'Hide module details' : 'Open module details'}
              aria-label={isInspectorOpen ? 'Hide module details' : 'Open module details'}
              aria-expanded={isInspectorOpen}
            >
              <Eye size={15} /><span className="cv-depmap-tool-btn-text">Details</span>
            </button>
          )}

          <button
            type="button"
            className="cv-depmap-tool-btn"
            onClick={handleExpandAll}
            disabled={!canExpand}
            title={graphModel.rawEdges.length ? 'Expand all module branches' : 'No connections to expand'}
            aria-label="Expand all module branches"
          >
            <Plus size={15} />
            <span className="cv-depmap-tool-btn-text">Show all</span>
          </button>

          <button
            type="button"
            className="cv-depmap-tool-btn"
            onClick={handleCollapseAll}
            disabled={graphModel.rawEdges.length === 0 || (!expandedNodeIds.size && !focusRequest)}
            title={graphModel.rawEdges.length ? 'Collapse to root modules' : 'No connections to collapse'}
            aria-label="Collapse to root seeds"
          >
            <Minus size={15} />
            <span className="cv-depmap-tool-btn-text">Hide all</span>
          </button>

          <div className="cv-depmap-tools-divider" />

          <button
            type="button"
            className="cv-depmap-tool-btn"
            onClick={() => graphRef.current?.zoomIn()}
            title="Zoom In"
            aria-label="Zoom in"
          >
            <ZoomIn size={15} />
          </button>

          <button
            type="button"
            className="cv-depmap-tool-btn"
            onClick={() => graphRef.current?.zoomOut()}
            title="Zoom Out"
            aria-label="Zoom out"
          >
            <ZoomOut size={15} />
          </button>

          <button
            type="button"
            className="cv-depmap-tool-btn"
            onClick={() => graphRef.current?.fitView()}
            title="Fit Graph to Viewport"
            aria-label="Fit graph to viewport"
          >
            <Maximize2 size={15} />
          </button>

          <button
            type="button"
            className="cv-depmap-tool-btn"
            onClick={() => graphRef.current?.resetView()}
            title="Restore the starting camera view"
            aria-label="Reset camera"
          >
            <RotateCcw size={14} />
          </button>

          <div className="cv-depmap-tools-divider" />

          <button
            type="button"
            className={`cv-depmap-tool-btn ${isFullscreen ? 'cv-depmap-tool-btn--active' : ''}`}
            onClick={() => setIsFullscreen(!isFullscreen)}
            title={isFullscreen ? 'Exit Fullscreen' : 'Full-Screen Graph Mode'}
            aria-label="Toggle fullscreen mode"
            aria-pressed={isFullscreen}
          >
            {isFullscreen ? <Minimize size={15} /> : <Maximize size={15} />}
          </button>
        </div>
      </section>

      {/* Main Workspace Canvas Area */}
      <div className="cv-depmap-workspace">
        <div className="cv-depmap-canvas">
          <CodebaseGraph
            ref={graphRef}
            visibleNodes={visibleNodes}
            visibleEdges={visibleEdges}
            fitRevision={fitRevision}
            focusRequest={focusRequest}
            selectedNodeId={selectedNodeId}
            searchQuery={searchQuery}
            direction={layoutDirection}
            onSelectNode={handleSelectNode}
            onToggleExpand={handleToggleExpand}
            isFullscreen={isFullscreen}
          />
          {searchQuery.trim() && (
            <div className="cv-depmap-canvas-notice" role="status">
              {searchMatchCount ? `${searchMatchCount} matching ${searchMatchCount === 1 ? 'module' : 'modules'}` : 'No matching modules'}
            </div>
          )}
          {!searchQuery.trim() && graphModel.stats.totalEdges === 0 && (
            <p className="cv-depmap-canvas-notice">No links detected. Select a module for details.</p>
          )}
          {visibleEdges.length > 0 && (
            <div className="cv-depmap-hud-legend">
              <div className="cv-depmap-hud-item">
                <span className="cv-depmap-hud-dot cv-depmap-hud-dot--active" />
                <span>Selected connection</span>
              </div>
              <div className="cv-depmap-hud-item">
                <span className="cv-depmap-hud-dot cv-depmap-hud-dot--inactive" />
                <span>Other connections</span>
              </div>
            </div>
          )}
        </div>

        {/* Module Details Inspector Drawer (Right Side) */}
        {isInspectorOpen && selectedNode && (
          <aside ref={inspectorRef} className="cv-depmap-inspector" aria-label="Module Details Inspector">
            <div className="cv-depmap-inspector__header">
              <div className="cv-depmap-inspector__title-box">
                <FileCode size={18} className="cv-depmap-inspector__icon" />
                <div>
                  <h3 className="cv-depmap-inspector__name">{selectedNode.name}</h3>
                  <code className="cv-depmap-inspector__path">{selectedNode.path}</code>
                </div>
              </div>
              <button
                type="button"
                className="cv-depmap-inspector__close"
                onClick={() => {
                  setIsInspectorOpen(false);
                  detailsButtonRef.current?.focus({ preventScroll: true });
                }}
                title="Close Inspector"
                aria-label="Close inspector"
              >
                <X size={16} />
              </button>
            </div>

            <div className="cv-depmap-inspector__content">
              {/* Layer & Complexity Strip */}
              <div className="cv-depmap-inspector__meta-grid">
                <div className="cv-depmap-inspector__meta-item">
                  <span className="cv-depmap-inspector__meta-label">Type</span>
                  <span className="cv-depmap-inspector__meta-val">{selectedNode.layer}</span>
                </div>
                <div className="cv-depmap-inspector__meta-item">
                    <span className="cv-depmap-inspector__meta-label">Key files</span>
                  <span className="cv-depmap-inspector__meta-val">
                    {keyFiles.length || 'Not listed'}
                  </span>
                </div>
                <div className="cv-depmap-inspector__meta-item">
                  <span className="cv-depmap-inspector__meta-label">Uses</span>
                  <span className="cv-depmap-inspector__meta-val">{connectedLists.outgoing.length}</span>
                </div>
                <div className="cv-depmap-inspector__meta-item">
                  <span className="cv-depmap-inspector__meta-label">Used by</span>
                  <span className="cv-depmap-inspector__meta-val">{connectedLists.incoming.length}</span>
                </div>
              </div>

              {/* Action Button: Open in Code Explorer */}
              <div className="cv-depmap-inspector__cta">
                <Button
                  variant="primary"
                  size="md"
                  icon={<FolderTree size={16} />}
                  onClick={openSelectedInExplorer}
                  loading={openingExplorer}
                  className="cv-depmap-open-explorer-btn"
                >
                  Open in Explorer
                </Button>
              </div>

              {keyFiles.length > 0 && (
                <div className="cv-depmap-inspector__section">
                  <h4 className="cv-depmap-inspector__section-title">Key files</h4>
                  <div className="cv-depmap-key-files">
                    {keyFiles.slice(0, 8).map((path) => (
                      <button type="button" key={path} title={`Open ${path} in Explorer`} onClick={() => handleOpenInExplorer(path)}>{path}</button>
                    ))}
                    {keyFiles.length > 8 && <span>+{keyFiles.length - 8} more</span>}
                  </div>
                </div>
              )}

              {/* Upstream Dependents (Imported by) */}
              <div className="cv-depmap-inspector__section">
                <h4 className="cv-depmap-inspector__section-title">
                  <span className="cv-depmap-section-dot cv-depmap-section-dot--incoming" />
                  Used by ({connectedLists.incoming.length})
                </h4>
                {connectedLists.incoming.length === 0 ? (
                  <p className="cv-depmap-empty-hint">Nothing uses this part. It is a starting point.</p>
                ) : (
                  <div className="cv-depmap-pill-list">
                    {connectedLists.incoming.map((edge) => (
                      <button
                        key={edge.edgeId}
                        type="button"
                        className="cv-depmap-rel-chip cv-depmap-rel-chip--incoming"
                        onClick={() => handleSelectAndFocusNode(edge.source)}
                        title={`Select & focus ${edge.source}`}
                      >
                        <span className="cv-depmap-rel-chip__name">{edge.source}</span>
                        {edge.label && <span className="cv-depmap-rel-chip__rel">{edge.label}</span>}
                        <ArrowRight size={11} />
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Downstream Dependencies (Imports) */}
              <div className="cv-depmap-inspector__section">
                <h4 className="cv-depmap-inspector__section-title">
                  <span className="cv-depmap-section-dot cv-depmap-section-dot--outgoing" />
                  Uses ({connectedLists.outgoing.length})
                </h4>
                {connectedLists.outgoing.length === 0 ? (
                  <p className="cv-depmap-empty-hint">This part does not use any other part.</p>
                ) : (
                  <div className="cv-depmap-pill-list">
                    {connectedLists.outgoing.map((edge) => (
                      <button
                        key={edge.edgeId}
                        type="button"
                        className="cv-depmap-rel-chip cv-depmap-rel-chip--outgoing"
                        onClick={() => handleSelectAndFocusNode(edge.target)}
                        title={`Select & focus ${edge.target}`}
                      >
                        <span className="cv-depmap-rel-chip__name">{edge.target}</span>
                        {edge.label && <span className="cv-depmap-rel-chip__rel">{edge.label}</span>}
                        <ArrowRight size={11} />
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Architectural Insight / Purpose */}
              <div className="cv-depmap-inspector__section cv-depmap-inspector__box">
                <div className="cv-depmap-inspector__box-head">
                  <Compass size={14} className="cv-depmap-compass-icon" />
                  <span>What it does</span>
                </div>
                <p className="cv-depmap-inspector__box-text">
                  {selectedNode.purpose ||
                    (selectedNode.type === 'entrypoint' && 'Where the app starts. It sets up the rest of the project.') ||
                    (selectedNode.type === 'page' && 'A screen or page of the app.') ||
                    (selectedNode.type === 'component' && 'A reusable piece of a screen.') ||
                    (selectedNode.type === 'hook' && 'Shared logic that several parts use.') ||
                    (selectedNode.type === 'api' && 'Talks to the server or other services.') ||
                    (selectedNode.type === 'util' && 'A small helper used in many places.') ||
                    'A part of the project.'}
                </p>
                {selectedModule?.relationship_summary && (
                  <p className="cv-depmap-inspector__box-text" style={{ marginTop: '0.5rem', opacity: 0.85 }}>
                    {selectedModule.relationship_summary}
                  </p>
                )}
              </div>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
