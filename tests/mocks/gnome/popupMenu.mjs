// Minimal PopupMenu: enough actors for the extension menu, with signals.
export class Menu {
  constructor() {
    this.items = [];
    this._signals = new Map();
  }
  addMenuItem(item) {
    this.items.push(item);
  }
  removeAll() {
    this.items = [];
  }
  connect(signal, callback) {
    if (!this._signals.has(signal)) this._signals.set(signal, []);
    this._signals.get(signal).push(callback);
    return 1;
  }
  emit(signal, ...args) {
    for (const cb of this._signals.get(signal) ?? []) cb(this, ...args);
  }
}

class BaseItem {
  constructor(text, params = {}) {
    this.label = { text };
    this.params = params;
    this.ornament = 0;
    this._signals = new Map();
  }
  connect(signal, callback) {
    if (!this._signals.has(signal)) this._signals.set(signal, []);
    this._signals.get(signal).push(callback);
    return 1;
  }
  emit(signal, ...args) {
    for (const cb of this._signals.get(signal) ?? []) cb(this, ...args);
  }
  activate() {
    this.emit("activate");
  }
  setOrnament(o) {
    this.ornament = o;
  }
}

export class PopupMenuItem extends BaseItem {}

export class PopupSubMenuMenuItem extends BaseItem {
  constructor(text, params = {}) {
    super(text, params);
    this.menu = new Menu();
  }
}

export class PopupSwitchMenuItem extends BaseItem {
  constructor(text, active = false) {
    super(text);
    this.state = !!active;
  }
  toggle(value) {
    this.state = !!value;
    this.emit("toggled", this.state);
  }
  // like GNOME's PopupSwitchMenuItem: updates the switch without a signal
  setToggleState(value) {
    this.state = !!value;
  }
}

export class PopupSeparatorMenuItem extends BaseItem {
  constructor() {
    super("");
  }
}

export const Ornament = { NONE: 0, CHECK: 1 };

export default {
  Menu,
  PopupMenuItem,
  PopupSubMenuMenuItem,
  PopupSwitchMenuItem,
  PopupSeparatorMenuItem,
  Ornament,
};
