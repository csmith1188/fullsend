// The three workspace modes of the map editor. A mode decides which tools the left sidebar
// offers (in this order) and which elements tagged `data-ui-modes="..."` are on screen.
// No DOM at import time, so tools/test-map-editor-modes.mjs can load it in Node.

export const UI_MODES = Object.freeze({
  edit: {
    label: 'Editing',
    tools: ['track', 'height', 'mud', 'scenery', 'spline', 'structure', 'props', 'camera'],
  },
  studio: {
    label: 'Studio',
    tools: ['gates', 'cutcam', 'props', 'structure', 'camera'],
  },
  chunk: {
    label: 'Chunks',
    tools: ['track', 'height', 'mud', 'scenery', 'structure', 'props', 'spline', 'camera'],
  },
});

export const DEFAULT_UI_MODE = 'edit';
const STORAGE_KEY = 'fullsend.mapEditor.uiMode';

export function isUiMode(mode) {
  return Object.hasOwn(UI_MODES, mode);
}

/** The tool to open a mode with: the one last used there, or the mode's first. */
export function toolForUiMode(uiMode, lastTool) {
  const { tools } = UI_MODES[uiMode];
  return tools.includes(lastTool) ? lastTool : tools[0];
}

export function readStoredUiMode() {
  try {
    const mode = localStorage.getItem(STORAGE_KEY);
    return isUiMode(mode) ? mode : DEFAULT_UI_MODE;
  } catch {
    return DEFAULT_UI_MODE;
  }
}

export function storeUiMode(mode) {
  try {
    localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // Private windows can refuse storage; the mode just is not remembered.
  }
}

/** Show the sidebars, panels and tool buttons of one mode and hide the rest. */
export function applyUiLayout(uiMode, root = document) {
  const { tools } = UI_MODES[uiMode];
  root.body.dataset.uiMode = uiMode;
  root.querySelectorAll('[data-ui-modes]').forEach((el) => {
    el.classList.toggle('mode-hidden', !el.dataset.uiModes.split(' ').includes(uiMode));
  });
  root.querySelectorAll('#mode-buttons .mode-btn').forEach((btn) => {
    const order = tools.indexOf(btn.dataset.mode);
    btn.classList.toggle('mode-hidden', order < 0);
    btn.style.order = String(Math.max(0, order));
  });
  root.querySelectorAll('#ui-mode-switch [data-ui-mode]').forEach((btn) => {
    const active = btn.dataset.uiMode === uiMode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}
