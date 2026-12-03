import {
  useEffect,
  useMemo,
  useCallback,
  useRef,
  useImperativeHandle,
  forwardRef,
} from 'react';
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  MiniMap,
  MarkerType,
  getViewportForBounds,
  useNodesState,
  useEdgesState,
  useReactFlow,
  useStore,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';

import CodebaseNode from './CodebaseNode';
import CodebaseEdge from './CodebaseEdge';
import { getLayoutedElements } from './graphLayout';
import './CodebaseGraph.css';

const nodeTypes = {
  codebaseNode: CodebaseNode,
};

const edgeTypes = {
  codebaseEdge: CodebaseEdge,
};

const MIN_ZOOM = 0.02;
const MAX_ZOOM = 2.4;

/**
 * Inner Flow component that has direct access to useReactFlow()
 */
const FlowInner = forwardRef(function FlowInner(
  {
    visibleNodes,
    visibleEdges,
    fitRevision,
    focusRequest,
    selectedNodeId,
    searchQuery,
    onSelectNode,
    onToggleExpand,
    direction = 'LR',
    isFullscreen,
  },
  ref
) {
  const { getNodesBounds, zoomIn, zoomOut, setCenter, setViewport, viewportInitialized } = useReactFlow();
  const width = useStore((state) => state.width);
  const height = useStore((state) => state.height);
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);
  const overview = useRef(null);
  const lastFitRevision = useRef(fitRevision);
  const lastFocusRequest = useRef(null);
  const lastSearchMatch = useRef('');
  // Take advantage of the available aspect ratio when there are no edges.
  const columns = visibleEdges.length ? undefined : Math.min(visibleNodes.length, Math.max(2, Math.round(
    Math.sqrt(visibleNodes.length * (width / Math.max(height, 1)) * 0.55),
  )));
  const layout = useMemo(() => getLayoutedElements(visibleNodes, visibleEdges, { direction, columns, nodesep: 36 }),
    [visibleNodes, visibleEdges, direction, columns]);

  function fitBounds(targets) {
    return getViewportForBounds(getNodesBounds(targets), width, height, MIN_ZOOM, MAX_ZOOM, 0.18);
  }

  useImperativeHandle(ref, () => ({
    zoomIn: () => zoomIn({ duration: 250 }),
    zoomOut: () => zoomOut({ duration: 250 }),
    fitView: () => {
      if (nodes.length) setViewport(fitBounds(nodes), { duration: 300 });
    },
    resetView: () => {
      if (overview.current) setViewport(overview.current.viewport, { duration: 300 });
    },
  }));

  useEffect(() => {
    setNodes(layout.nodes);
    setEdges(layout.edges);
  }, [layout, setNodes, setEdges]);

  useEffect(() => {
    if (!viewportInitialized || width <= 1 || height <= 1 || !layout.nodes.length) return;
    const key = `${direction}:${width}:${height}`;
    const changedViewport = overview.current?.key !== key;
    const requestedFit = lastFitRevision.current !== fitRevision;
    lastFitRevision.current = fitRevision;
    if (!changedViewport && !requestedFit) return;

    const viewport = getViewportForBounds(getNodesBounds(layout.nodes), width, height, MIN_ZOOM, MAX_ZOOM, 0.18);
    if (changedViewport) overview.current = { key, viewport };
    setViewport(viewport);
  }, [layout, direction, width, height, viewportInitialized, fitRevision, getNodesBounds, setViewport]);

  useEffect(() => {
    if (!viewportInitialized) return;
    const query = searchQuery.trim();
    const match = query ? layout.nodes.find((node) => node.data.isSearchMatch) : null;
    const searchKey = match ? `${query}:${match.id}` : '';
    const focusChanged = focusRequest && lastFocusRequest.current !== focusRequest;
    const target = focusChanged ? layout.nodes.find((node) => node.id === focusRequest.nodeId)
      : searchKey !== lastSearchMatch.current ? match : null;
    lastSearchMatch.current = searchKey;
    if (target) {
      if (focusChanged) lastFocusRequest.current = focusRequest;
      const { x, y } = target.position;
      setCenter(x + target.width / 2, y + target.height / 2, { duration: 300, zoom: 1.05 });
    }
  }, [focusRequest, searchQuery, layout, setCenter, viewportInitialized]);

  const displayNodes = useMemo(() => nodes.map((node) => ({
    ...node,
    selected: node.id === selectedNodeId,
    data: { ...node.data, direction, onSelectNode, onToggleExpand },
  })), [nodes, selectedNodeId, direction, onSelectNode, onToggleExpand]);

  // Match each arrowhead to its edge in the shared palette.
  const styledEdges = useMemo(() => {
    return edges.map((edge) => {
      const isOutgoing = edge.source === selectedNodeId;
      const isIncoming = edge.target === selectedNodeId;
      const isActive = isOutgoing || isIncoming;

      return {
        ...edge,
        animated: isActive,
        data: {
          ...edge.data,
          isOutgoing,
          isIncoming,
        },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: isActive ? (isOutgoing ? 'var(--primary)' : 'var(--text-secondary)') : 'var(--cv-graph-edge)',
          width: isActive ? 15 : 12,
          height: isActive ? 15 : 12,
        },
        zIndex: isActive ? 10 : 1,
      };
    });
  }, [edges, selectedNodeId]);

  // Handle node selection
  const handleNodeClick = useCallback(
    (_, node) => {
      if (onSelectNode) {
        onSelectNode(node.id);
      }
    },
    [onSelectNode]
  );

  const handlePaneClick = useCallback(() => {
    if (onSelectNode) {
      onSelectNode(null);
    }
  }, [onSelectNode]);

  // Highlight selected nodes and search results on the minimap.
  const getMiniMapNodeColor = useCallback(
    (node) => {
      if (node.id === selectedNodeId || node.data?.isSearchMatch) return 'var(--primary)';
      if (node.data?.type === 'entrypoint' || node.data?.isRoot) return 'var(--text-strong)';
      return 'var(--cv-graph-edge)';
    },
    [selectedNodeId]
  );

  return (
    <ReactFlow
      nodes={displayNodes}
      edges={styledEdges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      onNodesChange={onNodesChange}
      onEdgesChange={onEdgesChange}
      onNodeClick={handleNodeClick}
      onPaneClick={handlePaneClick}
      minZoom={MIN_ZOOM}
      maxZoom={MAX_ZOOM}
      nodesDraggable={true}
      nodesConnectable={false}
      nodesFocusable={false}
      deleteKeyCode={null}
      elementsSelectable={true}
      zoomOnScroll={isFullscreen}
      preventScrolling={isFullscreen}
      panOnScroll={false}
      selectionOnDrag={false}
      proOptions={{ hideAttribution: true }}
      className="cv-reactflow-instance"
    >
      <Background
        variant="lines"
        gap={32}
        size={1}
        color="var(--cv-graph-grid)"
        className="cv-graph-grid-bg"
      />

      {/* MiniMap in lower left */}
      {edges.length > 0 && <MiniMap
        nodeColor={getMiniMapNodeColor}
        nodeStrokeWidth={1}
        className="cv-graph-minimap"
        pannable
        zoomable
      />}
    </ReactFlow>
  );
});

/**
 * Main CodebaseGraph wrapper with ReactFlowProvider
 */
const CodebaseGraph = forwardRef(function CodebaseGraph(props, ref) {
  return (
    <div className="cv-graph-wrapper">
      <ReactFlowProvider>
        <FlowInner ref={ref} {...props} />
      </ReactFlowProvider>
    </div>
  );
});

export default CodebaseGraph;
