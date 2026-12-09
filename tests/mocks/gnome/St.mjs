// Minimal St: the extension only creates an icon and changes its gicon/opacity.
export class Icon {
  constructor(params = {}) {
    Object.assign(this, params);
    this.opacity = 255;
  }
}

export default { Icon };
