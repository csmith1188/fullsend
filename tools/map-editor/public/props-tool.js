// Props mode for the Full Send map editor: flag poles, light posts, dummy cars, sound
// emitters and POI zones in one mode. Clicking any visible prop selects it and switches the panel to its
// kind; Place New adds the kind picked in the panel. Each kind keeps its own tool
// (flag-pole-tool.js, light-post-tool.js, dummy-car-tool.js, sound-emitter-tool.js,
// poi-zone-tool.js); this only routes input between them.

const $ = (id) => document.getElementById(id);

// Topmost first: the order the 2D overlay draws them, reversed
const PICK_ORDER = ['soundemitter', 'lightpost', 'flagpole', 'dummycar', 'poizone'];
const DRAW_ORDER = ['poizone', 'dummycar', 'flagpole', 'lightpost', 'soundemitter'];
const LAYER_OF = {
  flagpole: 'flagPoles',
  lightpost: 'lightPosts',
  dummycar: 'dummyCars',
  soundemitter: 'soundEmitters',
  poizone: 'poiZones',
};

/**
 * @param {object} deps
 *  state, render2D,
 *  tools: { flagpole, lightpost, dummycar, soundemitter, poizone },
 *  showLayer(layerKey) -> make a hidden layer visible
 */
export function createPropsTool(deps) {
  const { state, render2D, tools, showLayer } = deps;
  const props = { kind: 'flagpole', mode: 'select' };
  const active = () => tools[props.kind];
  const layerVisible = (kind) => {
    const layer = state.layers[LAYER_OF[kind]];
    return !layer || layer.visible;
  };

  function ensureLayer() {
    if (!layerVisible(props.kind)) showLayer(LAYER_OF[props.kind]);
  }

  function setKind(kind) {
    if (!tools[kind]) return;
    if (kind !== props.kind) {
      if (active().selected >= 0) active().deselect();
      props.kind = kind;
    }
    ensureLayer();
    syncPanel();
    render2D();
  }

  function setToolMode(mode) {
    props.mode = mode;
    for (const k of DRAW_ORDER) tools[k].setToolMode(mode);
    syncPanel();
  }

  // A POI zone is a whole area: it must not catch the clicks that place a prop inside it.
  const pickable = (k) => k !== 'poizone' || props.mode === 'select';

  function onPointerDown(wx, wy, e) {
    if ((e.button === 0 || e.button === 2) && !active().hitTest(wx, wy)) {
      const other = PICK_ORDER.find((k) => k !== props.kind && pickable(k) && layerVisible(k) && tools[k].hitTest(wx, wy));
      if (other) setKind(other);
    }
    active().onPointerDown(wx, wy, e);
  }

  function onPointerUp() {
    let handled = false;
    for (const k of DRAW_ORDER) handled = tools[k].onPointerUp() || handled;
    return handled;
  }

  function drawOverlay(ctx, isMode) {
    for (const k of DRAW_ORDER) tools[k].drawOverlay(ctx, isMode && k === props.kind);
  }

  function syncPanel() {
    document.querySelectorAll('#prop-kind-buttons [data-prop-kind]').forEach((b) => {
      b.classList.toggle('active', b.dataset.propKind === props.kind);
    });
    document.querySelectorAll('[data-prop-panel]').forEach((p) => {
      p.classList.toggle('hidden', p.dataset.propPanel !== props.kind);
    });
    document.querySelectorAll('#prop-tool-buttons [data-ptool]').forEach((b) => {
      b.classList.toggle('active', b.dataset.ptool === props.mode);
    });
    active().syncPanel();
  }

  function bindPanel() {
    document.querySelectorAll('#prop-kind-buttons [data-prop-kind]').forEach((b) => {
      b.addEventListener('click', () => setKind(b.dataset.propKind));
    });
    document.querySelectorAll('#prop-tool-buttons [data-ptool]').forEach((b) => {
      b.addEventListener('click', () => setToolMode(b.dataset.ptool));
    });
    setToolMode(props.mode);
  }

  function onMapDefReplaced() {
    for (const k of DRAW_ORDER) tools[k].onMapDefReplaced();
  }

  return {
    onPointerDown,
    onPointerMove: (wx, wy, e) => active().onPointerMove(wx, wy, e),
    onPointerUp,
    onWheel: (e) => active().onWheel(e),
    onKeyDown: (e) => active().onKeyDown(e),
    drawOverlay,
    bindPanel,
    syncPanel,
    onMapDefReplaced,
    /** Select one prop from outside the canvas (the Studio list). */
    selectItem(kind, idx) {
      setKind(kind);
      setToolMode('select');
      tools[kind].select(idx);
    },
    /** Chunks have no POI zones: leave that kind before the grid opens. */
    leaveMapOnlyKind() {
      if (props.kind === 'poizone') setKind('flagpole');
    },
    onEnter() {
      ensureLayer();
      syncPanel();
    },
  };
}
