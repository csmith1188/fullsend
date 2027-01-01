// Stands in for the menu UI in main.js and picks who draws it: the default 1280x720 menus, or in
// 4:3 mode the 400x300 ones (canvas-ui-43.js). A view the 4:3 menus cannot draw yet falls back to
// the default menu, letterboxed inside the 4:3 picture (style.css, #viewport.mode-43 #ui-canvas).

export class MenuUIRouter {
  constructor({ standard, small, viewport }) {
    this.standard = standard;
    this.small = small;
    this.viewport = viewport;
    this.mode43 = false;
    this.active = standard;
    this.hidden = false;
    this._applyVisibility();
  }

  setMode43(on) {
    this.mode43 = Boolean(on);
    this.viewport.classList.toggle('mode-43', this.mode43);
    if (!this.mode43) this._setActive(this.standard);
    this.resize();
  }

  _setActive(ui) {
    if (ui === this.active) return;
    const old = this.active;
    old.commitBuildNameEdit();
    old.pointer.inside = false;
    old.hoveredId = null;
    old.activeDragItem = null;
    this.active = ui;
    this._applyVisibility();
  }

  _applyVisibility() {
    for (const ui of [this.standard, this.small]) {
      ui.canvas.classList.toggle('hidden', this.hidden || ui !== this.active);
    }
  }

  setHidden(hidden) {
    if (this.hidden === Boolean(hidden)) return;
    this.hidden = Boolean(hidden);
    this._applyVisibility();
  }

  setPointerEvents(value) {
    this.standard.canvas.style.pointerEvents = value;
    this.small.canvas.style.pointerEvents = value;
  }

  /** Canvas that fills the viewport, for layout checks; null while the letterboxed fallback shows. */
  get filledCanvas() {
    return this.mode43 && this.active === this.standard ? null : this.active.canvas;
  }

  render(vm, dt) {
    const small = this.mode43 && this.small.canRender(vm);
    this._setActive(small ? this.small : this.standard);
    if (this.mode43 && !small) {
      // Black bars behind a full menu; see-through ones when the race goes on underneath.
      const overRace = vm.mode === 'RACING' || vm.mode === 'COUNTDOWN';
      this.standard.canvas.classList.toggle('see-through-bars', overRace);
    }
    this.active.render(vm, dt);
  }

  resize() {
    this.standard.resize();
    this.small.resize();
  }

  /** Load both menu sets' pictures; settles when every one has loaded or failed. */
  loadArt() {
    return Promise.all([this.standard.loadArt(), this.small.loadArt()]);
  }

  resetScroll(key) {
    this.standard.resetScroll(key);
    this.small.resetScroll(key);
  }

  get hitItems() { return this.active.hitItems; }
  get scrollZones() { return this.active.scrollZones; }
  get editingBuildName() { return this.active.editingBuildName; }
  activateItemById(id) { return this.active.activateItemById(id); }
  ensureItemVisible(id) { this.active.ensureItemVisible(id); }
  commitBuildNameEdit() { this.active.commitBuildNameEdit(); }
  handleTextKeyDown(e) { return this.active.handleTextKeyDown(e); }
}
