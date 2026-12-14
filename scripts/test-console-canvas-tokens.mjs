import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// The shipped stylesheet is the value authority; these browser-free fixtures
// deliberately change a few resolved tokens to prove consumers read the system.
const css = await readFile(new URL('../console/design/tokens.css', import.meta.url), 'utf8');
const values = new Map([...css.matchAll(/(--[\w-]+)\s*:\s*([^;{}]+);/g)].map(([, name, value]) => [name, value.trim()]));
const styles = { getPropertyValue: (name) => values.get(name) || '' };
const { operationalPositions, readableViewportPlan } = await import('../console/canvas-layout-policy.js');
const model = { graph_type: 'run', nodes: [{ id: 'source', kind: 'source' }, { id: 'output', kind: 'output', actual: true }], edges: [] };
values.set('--canvas-column-gap', '300px');
values.set('--canvas-column-start', '80px');
values.set('--canvas-column-center-y', '220px');
assert.deepEqual(operationalPositions(model, styles), { source: { x: 80, y: 220 }, output: { x: 1280, y: 220 } });
values.set('--canvas-zoom-min-run', '0.83');
assert.equal(readableViewportPlan(model, 0.2, styles).zoom, 0.83);
assert.equal(readableViewportPlan(model, 0.9, styles).zoom, 0.9);

const events = new Map();
const motionEvents = new Map();
const media = { matches: false, addEventListener: (name, callback) => motionEvents.set(name, callback), removeEventListener: (name) => motionEvents.delete(name) };
const browser = { matchMedia: () => media, addEventListener: (name, callback) => events.set(name, callback), removeEventListener: (name) => events.delete(name) };
globalThis.document = { documentElement: {} };
globalThis.getComputedStyle = () => styles;
const frames = new Map();
let frameId = 0;
globalThis.requestAnimationFrame = (callback) => { frames.set(++frameId, callback); return frameId; };
globalThis.cancelAnimationFrame = (id) => frames.delete(id);
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
const classes = new Set();
const container = { ownerDocument: { defaultView: browser }, clientWidth: 640, clientHeight: 480, dataset: {},
  style: { setProperty() {} }, replaceChildren() {}, addEventListener() {}, removeEventListener() {},
  querySelectorAll: () => [{ dataset: { nodeId: 'output' }, classList: { add: (...items) => items.forEach((item) => classes.add(item)), remove: (...items) => items.forEach((item) => classes.delete(item)) } }],
};
let graph;
class Renderer {
  constructor(options) { graph = this; this.options = options; this.zoom = 1; this.states = {}; this.draws = 0; this.positions = { source: [80, 220], output: [1280, 220] }; }
  on() {} async render() {} async fitView() { this.zoom = 0.2; } getZoom() { return this.zoom; }
  getZoomRange() { return [0.01, 10]; } async zoomTo(zoom) { this.zoom = zoom; } async focusElement() {}
  async setElementState(states) { this.states = states; } getRelatedEdgesData(id) { return this.related?.[id] || []; }
  getNodeData() { return this.options.data.nodes; } getElementPosition(id) { return this.positions[id]; }
  setSize() {} setOptions(options) { this.options = { ...this.options, ...options }; }
  getPluginInstance(key) { return { updateMember: () => { (this.hullRepaints ||= []).push(key); } }; }
  async draw() { this.draws += 1; classes.clear(); } destroy() { this.destroyed = true; }
}
globalThis.__canvasTokenRenderer = Renderer;
const source = await readFile(new URL('../console/canvas.js', import.meta.url), 'utf8');
const moduleSource = source.replace(/import\s+\{([\s\S]*?)\}\s+from\s+['"]([^'"]+)['"];?/g, (statement, names, specifier) => {
  if (specifier.startsWith('./')) return statement.replace(specifier, new URL(`../console/${specifier.slice(2)}`, import.meta.url).href);
  if (specifier === '@antv/g6') return 'const Graph = globalThis.__canvasTokenRenderer; const NodeEvent = { CLICK: "node:click", DRAG_END: "node:dragend" };';
  assert.ok(['@lucide/icons', '@lucide/icons/build', 'simple-icons'].includes(specifier));
  return `const { ${names} } = new Proxy({}, { get: () => () => '' });`;
});
const { mountOperationalCanvas } = await import(`data:text/javascript;base64,${Buffer.from(moduleSource).toString('base64')}`);
const controller = await mountOperationalCanvas({ container, model });
assert.equal(graph.zoom, 0.83, 'framing reads the design-system policy');
await controller.focus('output');
const before = { zoom: graph.zoom, positions: controller.positions(), states: structuredClone(graph.states) };
values.set('--run', '#123456');
values.set('--bg', '#abcdef');
values.set('--canvas-edge-width-actual', '3px');
values.set('--canvas-node-default-width', '144px');
events.get('cerebro:theme-change')();
for (const callback of [...frames.values()]) { frames.clear(); await callback(); }
assert.equal(graph.draws, 1, 'theme refresh redraws the existing G6 instance');
assert.equal(graph.options.background, 'transparent', 'CSS viewport owns the surface without a stale opaque G6 layer');
assert.equal(graph.options.edge.state.actual.stroke, '#123456');
assert.equal(graph.options.edge.style.lineWidth({ data: { actual: true } }), 3);
assert.equal(graph.options.node.style.size({ data: { kind: 'output' } })[0], 144);
assert.deepEqual(controller.positions(), before.positions, 'theme changes preserve user positions');
assert.equal(graph.zoom, before.zoom, 'theme changes preserve viewport zoom');
assert.deepEqual(graph.states, before.states, 'theme changes preserve selected and replay states');
assert.ok(classes.has('is-focused'), 'redrawn HTML nodes retain selected-neighborhood focus');
media.matches = true;
motionEvents.get('change')();
for (const callback of [...frames.values()]) { frames.clear(); await callback(); }
assert.equal(graph.options.animation, false, 'reduced-motion changes disable renderer transitions');
events.get('cerebro:theme-change')();
controller.destroy();
assert.equal(events.has('cerebro:theme-change'), false);
assert.equal(motionEvents.has('change'), false);
assert.equal(frames.size, 0, 'destroy cancels queued theme redraws');
assert.equal(graph.destroyed, true);
values.set('--canvas-brain-cluster-spacing', '200px');
values.set('--canvas-brain-handoff-stack-gap', '42px');
const brainModel = { graph_type: 'brain', nodes: [
  { id: 'system:left', kind: 'system' }, { id: 'system:right', kind: 'system' },
  ...Array.from({ length: 4 }, (_, index) => ({ id: `handoff:${index}`, kind: 'handoff' })),
], edges: Array.from({ length: 4 }, (_, index) => [
  { id: `in:${index}`, source: 'system:left', target: `handoff:${index}` },
  { id: `out:${index}`, source: `handoff:${index}`, target: 'system:right' },
]).flat() };
const brainController = await mountOperationalCanvas({ container, model: brainModel });
const nodeData = (id) => graph.options.data.nodes.find((node) => node.id === id);
const golden = Math.PI * (3 - Math.sqrt(5));
const pair = Math.hypot(nodeData('system:left').style.x - nodeData('system:right').style.x, nodeData('system:left').style.y - nodeData('system:right').style.y);
assert.ok(Math.abs(pair - Math.sqrt(200 ** 2 + 2 * 200 ** 2 - 2 * 200 * 200 * Math.SQRT2 * Math.cos(golden))) < 1e-6, 'cluster spacing comes from shared geometry tokens');
const firstLane = nodeData('handoff:0').style.y;
assert.equal(nodeData('handoff:2').style.y - firstLane, 84, 'handoff spacing comes from shared geometry tokens');
assert.equal(nodeData('handoff:3').style.y, firstLane, 'handoff lane count is a shared display policy');
brainController.destroy();

for (const [name, value] of Object.entries({ blue: '#3570c4', violet: '#7652c2', teal: '#1e8580', rose: '#bc4270', orange: '#c0612b', green: '#25754b', 'accent-indigo': '#4b5bd6' })) values.set(`--${name}`, value);
const hullModel = { graph_type: 'brain', nodes: [
  { id: 'area:sales', kind: 'area' }, { id: 'area:empty', kind: 'area' },
  { id: 'system:crm', kind: 'system' }, { id: 'routine:weekly', kind: 'routine' },
], edges: [
  { id: 'edge:area:sales:crm', source: 'area:sales', target: 'system:crm', relation: 'contains' },
  { id: 'edge:op', source: 'system:crm', target: 'routine:weekly', relation: 'operates' },
] };
const hullController = await mountOperationalCanvas({ container, model: hullModel });
const hulls = graph.options.plugins;
assert.deepEqual(hulls.map((hull) => hull.key), ['hull:area:sales'], 'one hull per Area that has Systems');
assert.equal(hulls[0].type, 'hull');
assert.deepEqual(hulls[0].members, ['area:sales', 'system:crm', 'routine:weekly']);
assert.equal(hulls[0].fillOpacity, Number.parseFloat(values.get('--canvas-hull-fill-opacity')), 'hull paint reads design tokens');
assert.equal(hulls[0].fill, hulls[0].stroke);
const repaintedBefore = graph.hullRepaints?.length || 0;
values.set('--canvas-hull-fill-opacity', '.2');
values.set('--blue', '#000001'); values.set('--violet', '#000002'); values.set('--teal', '#000003');
values.set('--rose', '#000004'); values.set('--orange', '#000005'); values.set('--green', '#000006'); values.set('--accent-indigo', '#000007');
events.get('cerebro:theme-change')();
for (const callback of [...frames.values()]) { frames.clear(); await callback(); }
assert.equal(graph.options.plugins[0].fillOpacity, 0.2, 'theme change repaints hull options');
assert.match(graph.options.plugins[0].fill, /^#00000\d$/, 'hull color follows the theme');
assert.equal(graph.hullRepaints.length, repaintedBefore + 1, 'theme change repaints the mounted hull');
hullController.destroy();

const latentModel = { graph_type: 'brain', nodes: [
  { id: 'area:sales', kind: 'area' }, { id: 'system:crm', kind: 'system' }, { id: 'source:drive', kind: 'source' },
], edges: [
  { id: 'edge:contains', source: 'area:sales', target: 'system:crm', relation: 'contains' },
  { id: 'edge:source', source: 'source:drive', target: 'system:crm', relation: 'primary' },
] };
const latentController = await mountOperationalCanvas({ container, model: latentModel });
const edgeOpacity = (id) => graph.options.edge.style.opacity({ id, data: latentModel.edges.find((edge) => edge.id === id) });
assert.equal(edgeOpacity('edge:source'), 0, 'Source edges are hidden at rest');
assert.equal(edgeOpacity('edge:contains'), 0.3, 'Area to System edges stay visible');
graph.related = { 'area:sales': [latentModel.edges[0]], 'system:crm': latentModel.edges, 'source:drive': [latentModel.edges[1]] };
await latentController.focus('area:sales');
assert.deepEqual(graph.states['edge:source'], [], 'unrelated Source edges stay latent instead of dimmed');
assert.deepEqual(graph.states['edge:contains'], ['neighbor']);
await latentController.focus('system:crm');
assert.deepEqual(graph.states['edge:source'], ['neighbor'], 'focus on a System reveals its Source edges');
await latentController.focus('source:drive');
assert.deepEqual(graph.states['edge:source'], ['neighbor'], 'focus on a Source reveals its edges');
assert.deepEqual(graph.states['edge:contains'], ['inactive'], 'other edges still dim');
latentController.destroy();
delete globalThis.__canvasTokenRenderer;
console.log('✓ Canvas tokens: shared geometry, paint, theme refresh, reduced motion and lifecycle');
