// Node loader hooks that let extension.js run outside GNOME Shell:
// gi:// and resource:/// imports are redirected to the mocks in tests/mocks.
const MOCKS = new URL("../mocks/gnome/", import.meta.url);

const MAP = {
  "gi://GObject": "GObject.mjs",
  "gi://St": "St.mjs",
  "gi://GLib": "GLib.mjs",
  "gi://Gio": "Gio.mjs",
  "resource:///org/gnome/shell/ui/main.js": "main.mjs",
  "resource:///org/gnome/shell/ui/panelMenu.js": "panelMenu.mjs",
  "resource:///org/gnome/shell/ui/popupMenu.js": "popupMenu.mjs",
  "resource:///org/gnome/shell/extensions/extension.js": "extension.mjs",
};

export function resolve(specifier, context, nextResolve) {
  const file = MAP[specifier];
  if (file) {
    return { url: new URL(file, MOCKS).href, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
