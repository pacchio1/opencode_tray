// Minimal shell main: panel boxes and notifications.
class Box {
  constructor(name) {
    this.name = name;
    this.children = [];
  }
  get_n_children() {
    return this.children.length;
  }
  insert_child_at_index(child, index) {
    this.children.splice(index, 0, child);
    child.parent = this;
  }
  remove_child(child) {
    const at = this.children.indexOf(child);
    if (at >= 0) this.children.splice(at, 1);
  }
}

export const notifications = [];

export function notify(title, body) {
  notifications.push({ title, body });
}

export const panel = {
  _leftBox: new Box("left"),
  _centerBox: new Box("center"),
  _rightBox: new Box("right"),
  lastAdded: null,
  addToStatusArea(name, indicator, index = 0, section = "right") {
    const box =
      section === "left" ? this._leftBox : section === "center" ? this._centerBox : this._rightBox;
    box.insert_child_at_index(indicator, Math.min(index, box.get_n_children()));
    this.lastAdded = { name, indicator, index, section };
  },
};

export default { panel, notify, notifications };
