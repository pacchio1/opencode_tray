// Minimal PanelMenu.Button: creates a PopupMenu and calls the subclass _init.
import * as PopupMenu from "./popupMenu.mjs";

export class Button {
  _init() {
    this.menu = new PopupMenu.Menu();
  }
  constructor(...args) {
    this._init(...args);
  }
  add_child(child) {
    this.child = child;
  }
  get_parent() {
    return this.parent ?? null;
  }
  destroy() {
    this.destroyed = true;
  }
}

export default { Button };
