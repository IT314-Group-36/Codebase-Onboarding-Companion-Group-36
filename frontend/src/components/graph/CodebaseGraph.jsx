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
  useNodesState,
  useEdgesState,
  useReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';

import CodebaseNode from './CodebaseNode';
import CodebaseEdge from './CodebaseEdge';
import { computeVisibleGraph } from './graphAdapter';
import { getLayoutedElements } from './graphLayout';
import './CodebaseGraph.css';

const nodeTypes = {
  codebaseNode: CodebaseNode,
};

const edgeTypes = {
  codebaseEdge: CodebaseEdge,
};

/**
 * Inner Flow component that has direct access to useReactFlow()
 */
const FlowInner = forwardRef(function FlowInner(
  {
    graphModel,
    expandedNodeIds,
    selectedNodeId,
    searchQuery,
    selectedLayer,
    onSelectNode,
    onToggleExpand,
    direction = 'LR',
  },
  ref
) {
  const { fitView, zoomIn, zoomOut, setCenter, getNodes } = useReactFlow();
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);
  const hasInitializedFit = useRef(false);
  const lastDirection = useRef(direction);

  // Expose viewport controls to parent via imperative handle
  useImperativeHandle(ref, () => ({
    zoomIn: () => zoomIn({ duration: 250 }),
    zoomOut: () => zoomOut({ duration: 250 }),
    fitView: () => fitView({ padding: 0.18, duration: 450 }),
    resetView: () => {
      fitView({ padding: 0.18, duration: 400 });
    },
    focusNode: (nodeId) => {
      const currentNodes = getNodes();
      const target = currentNodes.find((n) => n.id === nodeId);
      if (target && target.position) {
        const width = target.measured?.width || target.width || 240;
        const height = target.measured?.height || target.height || 104;
        setCenter(target.position.x + width / 2, target.position.y + height / 2, {
          duration: 500,
          zoom: 1.05,
        });
      }
    },
  }));

  // Recompute layout whenever graph model, expansion state, search, or layer changes
  useEffect(() => {
    if (!graphModel || graphModel.nodesMap.size === 0) {
      setNodes([]);
      setEdges([]);
      return;
    }

    const { visibleNodes, visibleEdges } = computeVisibleGraph({
      graphModel,
      expandedNodeIds,
      searchQuery,
      selectedLayer,
    });

    // Attach expand toggle callback to node data
    const nodesWithCallbacks = visibleNodes.map((node) => ({
      ...node,
      data: {
        ...node.data,
        onToggleExpand,
      },
    }));

    const directionChanged = lastDirection.current !== direction;
    lastDirection.current = direction;

    // Calculate a hierarchical layout in the selected reading direction.
    const layouted = getLayoutedElements(nodesWithCallbacks, visibleEdges, {
      direction,
      nodesep: 50,
      ranksep: 110,
    });

    setNodes(layouted.nodes);
    setEdges(layouted.edges);

    // Initial automatic camera fit on initial load
    if ((!hasInitializedFit.current || directionChanged) && layouted.nodes.length > 0) {
      hasInitializedFit.current = true;
      setTimeout(() => {
        fitView({ padding: 0.2, duration: 400 });
      }, 80);
    }
  }, [
    graphModel,
    expandedNodeIds,
    searchQuery,
    selectedLayer,
    direction,
    onToggleExpand,
    fitView,
    setNodes,
    setEdges,
  ]);

  // Center on search match if query exists
  useEffect(() => {
    if (!searchQuery || !nodes.length) return;
    const match = nodes.find((n) => n.data.isSearchMatch);
    if (match && match.position) {
      setCenter(match.position.x + (match.measured?.width || match.width || 240) / 2, match.position.y + (match.measured?.height || match.height || 104) / 2, {
        duration: 400,
        zoom: 1.05,
      });
    }
  }, [searchQuery, nodes, setCenter]);

  // Transform edges dynamically with Dark Aurora (Warm Amber #DB5227 / Soft Blue #9AA9B8)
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
          color: isActive ? (isOutgoing ? '#DB5227' : '#9AA9B8') : 'rgba(118, 130, 142, 0.25)',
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

  // MiniMap node color generator (Dark Aurora palette)
  const getMiniMapNodeColor = useCallback(
    (node) => {
      if (node.id === selectedNodeId) return '#DB5227';
      if (node.data?.isSearchMatch) return '#DB5227';
      if (node.data?.type === 'entrypoint' || node.data?.isRoot) return '#76828E';
      return '#0E2034';
    },
    [selectedNodeId]
  );

  return (
    <ReactFlow
      nodes={nodes}
      edges={styledEdges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      onNodesChange={onNodesChange}
      onEdgesChange={onEdgesChange}
      onNodeClick={handleNodeClick}
      onPaneClick={handlePaneClick}
      minZoom={0.25}
      maxZoom={2.4}
      defaultViewport={{ x: 80, y: 60, zoom: 0.9 }}
      nodesDraggable={true}
      nodesConnectable={false}
      elementsSelectable={true}
      panOnScroll={false}
      selectionOnDrag={false}
      proOptions={{ hideAttribution: true }}
      className="cv-reactflow-instance"
    >
      {/* Subtle Dark Aurora grid pattern on Deep Background (#0A0C12) */}
      <Background
        variant="lines"
        gap={32}
        size={1}
        color="rgba(2, 54, 97, 0.16)"
        className="cv-graph-grid-bg"
      />

      {/* MiniMap in lower left */}
      <MiniMap
        nodeColor={getMiniMapNodeColor}
        nodeStrokeWidth={1}
        maskColor="rgba(10, 12, 18, 0.78)"
        className="cv-graph-minimap"
        pannable
        zoomable
      />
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
