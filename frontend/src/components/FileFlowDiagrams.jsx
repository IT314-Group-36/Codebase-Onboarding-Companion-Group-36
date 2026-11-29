import { useMemo } from 'react';
import dagre from 'dagre';
import { AlertCircle, GitBranch, Workflow } from 'lucide-react';
import { Background, Controls, MarkerType, MiniMap, ReactFlow } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './FileFlowDiagrams.css';

const MAX_FLOW_NODES = 42;
const SUPPORTED_CODE = /\.(py|js|jsx|mjs|cjs|ts|tsx)$/i;

function sourceRows(source) {
  return source.split('\n').map((raw, index) => ({
    raw,
    text: raw.trim(),
    line: index + 1,
    indent: raw.length - raw.trimStart().length,
  })).filter((row) => row.text && !row.text.startsWith('//') && !row.text.startsWith('#') && !row.text.startsWith('*'));
}

function controlKind(text) {
  if (/^(async\s+)?function\b|^def\s+|^class\s+|^export\s+(default\s+)?(async\s+)?function\b/.test(text)) return 'function';
  if (/^(if|elif|else\s*:?|switch|case|catch|except|finally)\b/.test(text)) return 'branch';
  if (/^(for|while|do\b|try\b)\b/.test(text)) return 'loop';
  if (/^(return|raise|throw|break|continue)\b/.test(text)) return 'exit';
  if (/^(await\b|yield\b)/.test(text)) return 'async';
  if (/^(const|let|var)\s+|^[\w$.[\]]+\s*(?::[^=]+)?=(?!=|>)/.test(text)) return 'data';
  if (/\w+\s*\(/.test(text)) return 'call';
  return null;
}

function controlGraph(source) {
  const rows = sourceRows(source);
  const events = rows.map((row) => ({ ...row, kind: controlKind(row.text) })).filter((row) => row.kind);
  if (events.length === 0) return { nodes: [], edges: [], truncated: false };
  const selected = events.slice(0, MAX_FLOW_NODES - 2);
  const nodes = [
    { id: 'start', position: { x: 300, y: 0 }, data: { label: 'Start' }, type: 'input', className: 'flow-node flow-node--start' },
    ...selected.map((item, index) => ({
      id: `step-${index}`,
      position: { x: 300, y: 100 + index * 104 },
      data: { label: <><span className="flow-node__kind">{item.kind}</span><span className="flow-node__text">{item.text}</span><small>Line {item.line}</small></> },
      className: `flow-node flow-node--${item.kind}`,
    })),
    { id: 'end', position: { x: 300, y: 120 + selected.length * 104 }, data: { label: 'End' }, type: 'output', className: 'flow-node flow-node--end' },
  ];
  const edges = [];
  let edgeId = 0;
  const addEdge = (source, target, label, animated = false) => edges.push({ id: `edge-${edgeId++}`, source, target, label, animated, type: 'smoothstep', markerEnd: { type: MarkerType.ArrowClosed, color: '#7c91a8' } });
  if (selected.length) addEdge('start', 'step-0');
  selected.forEach((item, index) => {
    const nextAtSameScope = selected.findIndex((candidate, candidateIndex) => candidateIndex > index && candidate.indent <= item.indent);
    const bodyIndex = selected.findIndex((candidate, candidateIndex) => candidateIndex > index && candidate.indent > item.indent);
    const nextIndex = index + 1 < selected.length ? index + 1 : -1;
    const fallthrough = nextAtSameScope >= 0 ? nextAtSameScope : -1;
    const hasBody = bodyIndex >= 0 && (fallthrough < 0 || bodyIndex < fallthrough);
    const isDecision = item.kind === 'branch' && /^(if|elif|switch|case|catch|except)\b/.test(item.text);
    const isLoop = item.kind === 'loop' && /^(for|while|do\b)/.test(item.text);

    if (isDecision || isLoop) {
      const body = hasBody ? bodyIndex : nextIndex;
      const afterBody = hasBody ? (fallthrough >= 0 ? fallthrough : -1) : fallthrough;
      if (body >= 0) addEdge(`step-${index}`, `step-${body}`, isDecision ? 'yes' : 'repeat');
      if (isLoop && hasBody) {
        let lastBody = body;
        for (let cursor = body + 1; cursor < selected.length && selected[cursor].indent > item.indent; cursor += 1) lastBody = cursor;
        addEdge(`step-${lastBody}`, `step-${index}`, 'next iteration', true);
      }
      if (afterBody >= 0) addEdge(`step-${index}`, `step-${afterBody}`, 'no');
      else if (isDecision || isLoop) addEdge(`step-${index}`, 'end', 'no');
    } else if (!/^(return|raise|throw)\b/.test(item.text)) {
      if (nextIndex >= 0) addEdge(`step-${index}`, `step-${nextIndex}`, undefined, item.kind === 'call');
      else addEdge(`step-${index}`, 'end');
    } else {
      addEdge(`step-${index}`, 'end', 'exit');
    }
  });
  if (!selected.length) addEdge('start', 'end');
  else if (!edges.some((edge) => edge.target === 'end')) addEdge(`step-${selected.length - 1}`, 'end');
  return { nodes, edges, truncated: events.length > selected.length };
}

function dataGraph(source) {
  const rows = sourceRows(source);
  const definitions = [];
  const uses = [];
  const usageRows = [];
  const identifier = '[A-Za-z_$][\\w$]*';
  const assignment = new RegExp(`^(?:export\\s+)?(?:(?:const|let|var)\\s+)?(${identifier})(?:\\s*:[^=]+)?\\s*(?:=|\\+=|-=|\\*=|\\|\\|=|\\?\\?=)\\s*(.*)$`);
  const keywords = new Set(['const', 'let', 'var', 'return', 'new', 'await', 'throw', 'raise', 'if', 'else', 'for', 'while', 'in', 'of', 'true', 'false', 'null', 'undefined', 'None', 'True', 'False', 'def', 'class', 'self', 'this', 'function', 'async', 'import', 'from', 'as']);

  rows.forEach((row) => {
    const clean = row.text.replace(/\/\/.*$/, '').replace(/#.*$/, '');
    const match = clean.match(assignment);
    if (match) definitions.push({ name: match[1], expression: match[2].trim() || 'assigned value', line: row.line, source: row.text });
    else usageRows.push({ ...row, code: clean });
  });
  const latest = new Map();
  definitions.forEach((definition, index) => {
    latest.set(definition.name, { ...definition, id: `def-${index}` });
    const expression = definition.expression;
    const identifiers = [...expression.matchAll(new RegExp(`\\b${identifier}\\b`, 'g'))].map((match) => match[0]);
    for (const name of new Set(identifiers.filter((value) => latest.has(value) && value !== definition.name))) {
      uses.push({ from: latest.get(name), to: { ...definition, id: `def-${index}` }, kind: 'dependency' });
    }
  });
  usageRows.forEach((row) => {
    const names = [...new Set([...row.code.matchAll(new RegExp(`\\b${identifier}\\b`, 'g'))].map((match) => match[0]))]
      .filter((name) => !keywords.has(name));
    names.forEach((name) => {
      const definitionIndex = definitions.findLastIndex((definition) => definition.name === name && definition.line < row.line);
      if (definitionIndex >= 0) uses.push({ from: { ...definitions[definitionIndex], id: `def-${definitionIndex}` }, name, line: row.line, text: row.text, kind: 'use' });
    });
  });
  const nodes = [];
  const shownDefinitions = definitions.slice(0, Math.min(definitions.length, MAX_FLOW_NODES - 1));
  shownDefinitions.forEach((definition, index) => {
    nodes.push({ id: `def-${index}`, position: { x: 100 + (index % 3) * 300, y: 80 + Math.floor(index / 3) * 190 },
      data: { label: <><span className="flow-node__kind">VALUE · {definition.name}</span><span className="flow-node__text">{definition.expression.slice(0, 130)}</span><small>Defined at line {definition.line}</small></> },
      className: 'flow-node flow-node--data' });
  });
  const usageCapacity = Math.max(0, MAX_FLOW_NODES - nodes.length);
  const usageEdges = uses.filter((use) => use.kind === 'use');
  const visibleUses = usageEdges.slice(0, usageCapacity);
  visibleUses.forEach((use, index) => nodes.push({ id: `use-${index}`, position: { x: 130 + (index % 3) * 300, y: 160 + Math.floor((index + definitions.length) / 3) * 190 },
    data: { label: <><span className="flow-node__kind">READ · {use.name}</span><span className="flow-node__text">{use.text.slice(0, 110)}</span><small>Used at line {use.line}</small></> }, className: 'flow-node flow-node--use' }));
  const edges = uses.filter((use) => Number(use.from.id.slice(4)) < shownDefinitions.length)
    .map((use, index) => ({ id: `data-${index}`, source: use.from.id, target: use.kind === 'use' ? `use-${usageEdges.indexOf(use)}` : use.to.id, label: use.kind === 'use' ? 'used at' : 'flows to', animated: true, type: 'smoothstep', markerEnd: { type: MarkerType.ArrowClosed, color: '#7c91a8' } }))
    .filter((edge) => edge.target.startsWith('def-') ? Number(edge.target.slice(4)) < shownDefinitions.length : Number(edge.target.slice(4)) < visibleUses.length);
  return { nodes, edges, definitionCount: definitions.length, truncated: definitions.length > shownDefinitions.length || uses.length > visibleUses.length };
}

function FlowCanvas({ graph, label }) {
  const layoutedNodes = useMemo(() => {
    if (!graph.nodes.length) return [];
    const layout = new dagre.graphlib.Graph();
    layout.setDefaultEdgeLabel(() => ({}));
    layout.setGraph({ rankdir: label.toLowerCase().includes('data') ? 'LR' : 'TB', ranksep: 72, nodesep: 38, marginx: 40, marginy: 40 });
    graph.nodes.forEach((node) => {
      const compact = node.className?.includes('--start') || node.className?.includes('--end');
      layout.setNode(node.id, { width: compact ? 190 : 310, height: compact ? 56 : 100 });
    });
    graph.edges.forEach((edge) => layout.setEdge(edge.source, edge.target));
    dagre.layout(layout);
    return graph.nodes.map((node) => {
      const { x, y } = layout.node(node.id);
      const compact = node.className?.includes('--start') || node.className?.includes('--end');
      return { ...node, position: { x: x - (compact ? 95 : 155), y: y - (compact ? 28 : 50) } };
    });
  }, [graph, label]);

  if (!graph.nodes.length) return <div className="flow-empty"><AlertCircle size={19} /><strong>No flow found</strong><span>This file has no recognizable statements for this view.</span></div>;
  return <div className="flow-canvas" aria-label={label}>
    <ReactFlow nodes={layoutedNodes} edges={graph.edges} fitView fitViewOptions={{ padding: 0.25 }} nodesDraggable nodesConnectable={false} elementsSelectable minZoom={0.25} maxZoom={1.6}>
      <Background color="var(--flow-grid)" gap={22} size={1} />
      <MiniMap pannable zoomable nodeColor={(node) => node.className?.includes('branch') ? '#ef9f4a' : node.className?.includes('data') ? '#5ec3b0' : '#8b7cf6'} />
      <Controls showInteractive={false} />
    </ReactFlow>
  </div>;
}

export default function FileFlowDiagrams({ filePath, source, mode }) {
  const graph = useMemo(() => mode === 'control' ? controlGraph(source) : dataGraph(source), [source, mode]);
  if (!SUPPORTED_CODE.test(filePath || '')) return <div className="flow-empty"><AlertCircle size={19} /><strong>Diagram unavailable for this file</strong><span>Choose a Python, JavaScript, JSX, TypeScript, or TSX source file.</span></div>;
  const isControl = mode === 'control';
  return <section className="file-flow-view" aria-label={isControl ? 'Control flow diagram' : 'Data flow diagram'}>
    <header className="file-flow-view__header">
      <div className="file-flow-view__icon">{isControl ? <Workflow size={18} /> : <GitBranch size={18} />}</div>
      <div><h2>{isControl ? 'Control flow' : 'Data flow'}</h2><p>{isControl ? 'Follow the key execution steps in this file.' : `${graph.definitionCount} variable assignments detected in this file.`}</p></div>
      <span className="file-flow-view__badge">Static analysis</span>
    </header>
    <FlowCanvas graph={graph} label={isControl ? 'Interactive control flow graph' : 'Interactive data flow graph'} />
    <p className="file-flow-view__note">Approximation from source text. Dynamic dispatch, complex scopes, and runtime behavior may not be represented.</p>
    {graph.truncated && <p className="file-flow-view__note">Showing the first {MAX_FLOW_NODES} flow items to keep the diagram readable.</p>}
  </section>;
}
