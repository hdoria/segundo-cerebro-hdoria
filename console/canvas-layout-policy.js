import { readDesignNumber } from './design/tokens.js';

function distribute(nodes, level, styles) {
  const columnStart = readDesignNumber('--canvas-column-start', styles);
  const levelGap = readDesignNumber('--canvas-column-gap', styles);
  const centerY = readDesignNumber('--canvas-column-center-y', styles);
  const rowGap = readDesignNumber('--canvas-column-row-gap', styles);
  const height = Math.max(0, (nodes.length - 1) * rowGap);
  return Object.fromEntries(nodes.map((node, index) => [node.id, {
    x: columnStart + (level * levelGap),
    y: centerY - (height / 2) + (index * rowGap),
  }]));
}

function artifactLevel(node, model, outputLevel) {
  if (node.id.includes('artifact-contract:consume:')) return 2;
  if (node.id.includes('artifact-contract:produce:')) return outputLevel + 1;
  const inbound = model.edges.filter((edge) => edge.target === node.id);
  const outbound = model.edges.filter((edge) => edge.source === node.id);
  const sourceKinds = new Set(inbound.map((edge) => model.nodes.find((item) => item.id === edge.source)?.kind));
  const targetKinds = new Set(outbound.map((edge) => model.nodes.find((item) => item.id === edge.target)?.kind));
  if ([...targetKinds].some((kind) => ['retrieval', 'capability', 'model', 'source'].includes(kind))) return 2;
  if (sourceKinds.has('run')) return 1;
  if ([...sourceKinds].some((kind) => ['capability', 'output'].includes(kind)) || targetKinds.has('judgment')) {
    return outputLevel + 1;
  }
  return outputLevel;
}

export function operationalLevels(model) {
  const stages = model.nodes.filter((node) => node.kind === 'stage')
    .sort((left, right) => left.id.localeCompare(right.id));
  const stageLevel = new Map(stages.map((node, index) => [node.id, 4 + index]));
  const outputLevel = stages.length ? 4 + stages.length : 4;
  return Object.fromEntries(model.nodes.map((node) => {
    let level;
    if (['source', 'run'].includes(node.kind)) level = 0;
    else if (node.kind === 'collector') level = 1;
    else if (['retrieval', 'handoff'].includes(node.kind)) level = 2;
    else if (['skill', 'capability', 'model', 'system', 'routine'].includes(node.kind)) level = 3;
    else if (node.kind === 'stage') level = stageLevel.get(node.id);
    else if (node.kind === 'output') level = outputLevel;
    else if (node.kind === 'artifact') level = artifactLevel(node, model, outputLevel);
    else if (node.kind === 'gate') level = outputLevel + 1;
    else if (node.kind === 'judgment') level = outputLevel + 2;
    else level = outputLevel;
    return [node.id, level];
  }));
}

export function operationalPositions(model, styles) {
  const levels = operationalLevels(model);
  const columns = new Map();
  for (const node of model.nodes) {
    const level = levels[node.id];
    columns.set(level, [...(columns.get(level) || []), node]);
  }
  const positions = {};
  for (const [level, nodes] of [...columns.entries()].sort(([left], [right]) => left - right)) {
    Object.assign(positions, distribute(nodes, level, styles));
  }
  return positions;
}

function focusIds(model) {
  if (model.graph_type === 'brain') return [];
  const preferredKinds = model.graph_type === 'run'
    ? ['retrieval', 'capability', 'output', 'gate', 'judgment']
    : ['retrieval', 'capability', 'stage', 'output'];
  const selected = [];
  for (const kind of preferredKinds) {
    const candidates = model.nodes.filter((node) => node.kind === kind);
    const candidate = candidates.find((node) => node.actual) || candidates[0];
    if (candidate) selected.push(candidate.id);
  }
  return selected;
}

export function readableViewportPlan(model, fittedZoom, styles) {
  const scale = ['brain', 'system', 'run'].includes(model.graph_type) ? model.graph_type : 'system';
  const minimumZoom = readDesignNumber(`--canvas-zoom-min-${scale}`, styles);
  const clamp = fittedZoom < minimumZoom;
  return {
    zoom: clamp ? minimumZoom : fittedZoom,
    focus_ids: clamp ? focusIds(model) : [],
    clamped: clamp,
  };
}

// Area -> [area, its Systems, the Routines those Systems operate]. An Area without
// Systems has no members to enclose, so it is absent from the map.
export function areaHullMembers(model) {
  const nodeIds = new Set(model.nodes.map((node) => node.id));
  const routinesBySystem = new Map();
  for (const edge of model.edges) {
    if (edge.relation !== 'operates') continue;
    routinesBySystem.set(edge.source, [...(routinesBySystem.get(edge.source) || []), edge.target]);
  }
  const members = new Map();
  for (const edge of model.edges) {
    if (edge.relation !== 'contains' || !nodeIds.has(edge.source) || !nodeIds.has(edge.target)) continue;
    const owned = members.get(edge.source) || [edge.source];
    owned.push(edge.target, ...(routinesBySystem.get(edge.target) || []).filter((id) => nodeIds.has(id)));
    members.set(edge.source, owned);
  }
  return members;
}
