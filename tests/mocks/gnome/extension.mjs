// Minimal Extension base: GNOME sets path/metadata before enable().
export class Extension {
  constructor(metadata = {}) {
    this.metadata = metadata;
    this.path = metadata.path || "";
    this.enabled = false;
  }
  enable() {
    this.enabled = true;
  }
  disable() {
    this.enabled = false;
  }
}

export default { Extension };
