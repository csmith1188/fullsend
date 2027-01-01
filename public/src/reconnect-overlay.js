// "Connection lost" countdown over the frozen game. Plain DOM above every canvas, so it looks the
// same while driving, in menus and in 4:3 mode. It has no buttons: it only waits.

const SWALLOWED_KEYS = ['keydown', 'keyup', 'keypress'];
const SWALLOWED_POINTER = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'click', 'touchstart', 'touchmove', 'wheel'];

export class ReconnectOverlay {
  constructor(parent) {
    this.visible = false;
    this.el = document.createElement('div');
    this.el.id = 'reconnect-overlay';
    this.el.hidden = true;
    this.el.setAttribute('role', 'alert');
    const box = document.createElement('div');
    const line = (tag, text) => {
      const node = document.createElement(tag);
      node.textContent = text;
      box.append(node);
      return node;
    };
    line('h2', 'CONNECTION LOST');
    line('p', 'Waiting to reconnect to the server...');
    this.count = line('strong', '');
    line('p', 'The game is paused. If the server does not answer in time, you go back to the start screen.');
    this.el.append(box);
    parent.append(this.el);
    const stop = (e) => e.stopPropagation();
    for (const type of SWALLOWED_POINTER) this.el.addEventListener(type, stop);
    // Capture on window runs before the game's own key handlers. Browser shortcuts still work.
    for (const type of SWALLOWED_KEYS) {
      window.addEventListener(type, (e) => { if (this.visible) e.stopImmediatePropagation(); }, true);
    }
  }

  show(seconds) {
    this.visible = true;
    this.el.hidden = false;
    const text = String(seconds);
    if (this.count.textContent !== text) this.count.textContent = text;
  }

  hide() {
    this.visible = false;
    this.el.hidden = true;
  }
}
