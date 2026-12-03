/**
 * CODEVERSE — Dagre Hierarchical Layout Engine
 *
 * Automatically arranges codebase dependency nodes in a clean,
 * readable Left-to-Right (LR) hierarchical flow with stable positioning.
 */

import dagre from 'dagre';

const NODE_WIDTH = 240;
const NODE_BASE_HEIGHT = 104;
const NODE_NAME_LINE_HEIGHT = 20;
const NODE_PATH_LINE_HEIGHT = 15;

// Keep Dagre's node bounds large enough for text wrapped in the browser. This
// estimates rendered width without needing DOM measurement before layout, and
// counts wide Unicode characters conservatively. CSS also breaks long tokens.
function estimatedLines(value, maxLineWidthEm) {
  const text = String(value ?? '');
  if (!text) return 1;

  let lineWidth = 0;
  let lineCount = 1;
  for (const character of text) {
    const codePoint = character.codePointAt(0);
    let characterWidth;
    if (/\s/.test(character)) characterWidth = 0.35;
    else if (/[ilI.,'`!:;|]/.test(character)) characterWidth = 0.35;
    else if (/[MW@#%&]/.test(character)) characterWidth = 0.9;
    else if (/[A-Z0-9]/.test(character)) characterWidth = 0.68;
    else if (codePoint > 0x7f) characterWidth = 1;
    else characterWidth = 0.58;

    if (lineWidth + characterWidth > maxLineWidthEm) {
      lineCount += 1;
      lineWidth = characterWidth;
    } else {
      lineWidth += characterWidth;
    }
  }
  return lineCount;
}

function getNodeHeight(node) {
  const nameLines = estimatedLines(node.data?.name, 12.5);
  const pathLines = estimatedLines(node.data?.path, 15);
  return NODE_BASE_HEIGHT
    + (nameLines - 1) * NODE_NAME_LINE_HEIGHT
    + (pathLines - 1) * NODE_PATH_LINE_HEIGHT;
}

export function getLayoutedElements(nodes, edges, options = {}) {
  const {
    direction = 'LR',
    nodesep = 55,
    ranksep = 110,
    marginx = 80,
    marginy = 60,
    columns = Math.ceil(Math.sqrt(nodes?.length || 1)),
  } = options;

  if (!nodes || nodes.length === 0) {
    return { nodes: [], edges: [] };
  }

  if (edges.length === 0) {
    const grid = [];
    let y = marginy;
    for (let start = 0; start < nodes.length; start += columns) {
      const row = nodes.slice(start, start + columns).map((node, column) => ({
        ...node,
        width: NODE_WIDTH,
        height: getNodeHeight(node),
        position: { x: marginx + column * (NODE_WIDTH + nodesep), y },
      }));
      grid.push(...row);
      y += Math.max(...row.map((node) => node.height)) + nodesep;
    }
    return { nodes: grid, edges };
  }

  const dagreGraph = new dagre.graphlib.Graph();
  dagreGraph.setDefaultEdgeLabel(() => ({}));

  dagreGraph.setGraph({
    rankdir: direction,
    nodesep,
    ranksep,
    marginx,
    marginy,
    ranker: 'network-simplex', // Cleanest hierarchical alignment for software architectures
  });

  const nodeHeights = new Map();
  nodes.forEach((node) => {
    const height = getNodeHeight(node);
    nodeHeights.set(node.id, height);
    dagreGraph.setNode(node.id, { width: NODE_WIDTH, height });
  });

  edges.forEach((edge) => {
    dagreGraph.setEdge(edge.source, edge.target);
  });

  dagre.layout(dagreGraph);

  const layoutedNodes = nodes.map((node) => {
    const nodeWithPosition = dagreGraph.node(node.id);
    const height = nodeHeights.get(node.id) || NODE_BASE_HEIGHT;

    // Shift Dagre center coordinates (x, y) to top-left for React Flow
    const x = nodeWithPosition
      ? nodeWithPosition.x - NODE_WIDTH / 2
      : node.position?.x || 0;
    const y = nodeWithPosition
      ? nodeWithPosition.y - height / 2
      : node.position?.y || 0;

    return {
      ...node,
      position: { x, y },
      // React Flow needs these dimensions even when a relayout has not triggered a resize measurement.
      width: NODE_WIDTH,
      height,
    };
  });

  return {
    nodes: layoutedNodes,
    edges,
  };
}
