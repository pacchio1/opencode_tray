// Static checks on the GNOME extension: it must parse as ESM and keep the
// pieces that make it symmetric with the Windows tray. The real shell part
// runs in the nested-session harness (tests/gnome/), not here.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXT = path.join(ROOT, "gnome-extension");

function read(rel) {
  return fs.readFileSync(path.join(EXT, rel), "utf8");
}

function checkModule(rel) {
  const src = read(rel);
  const r = spawnSync(process.execPath, ["--input-type=module", "--check"], {
    input: src,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, `${rel} does not parse:\n${r.stderr}`);
}

test("extension and core parse as ES modules", () => {
  checkModule("extension.js");
  checkModule("lib/core.js");
});

test("extension delegates aggregation to lib/core.js", () => {
  const src = read("extension.js");
  assert.match(src, /import \* as Core from '\.\/lib\/core\.js'/);
  assert.match(src, /new Core\.TrayModel\(/);
  assert.match(src, /Core\.parseSettings/);
  assert.match(src, /Core\.timingLabel/);
});

test("extension keeps the Windows menu items and the four icon states", () => {
  const src = read("extension.js");
  for (const label of [
    "Tier modelli",
    "Popup di notifica",
    "Suono di avviso",
    "Avvia con la sessione",
    "Istanze opencode",
    "Esci",
  ]) {
    assert.ok(src.includes(label), `missing menu item: ${label}`);
  }
  for (const icon of ["icon-idle", "icon-working", "icon-shell", "icon-attention", "icon-quota"]) {
    assert.ok(src.includes(icon), `missing icon state: ${icon}`);
  }
  // removed from the menu on purpose: no cost UI and no folder shortcuts
  for (const gone of [
    "Azzera conteggio costi",
    "Info costi (modello - token)",
    "Apri configurazione opencode",
    "Apri cartella estensione",
    "Apri configurazione tray",
    "_statusItem",
    "_costItem",
  ]) {
    assert.ok(!src.includes(gone), `removed menu entry still present: ${gone}`);
  }
});

test("extension persists totals/bases from the shared model", () => {
  const src = read("extension.js");
  assert.match(src, /cost-totals\.json/);
  assert.match(src, /cost-base\.json/);
  assert.match(src, /toTotalsJSON/);
  assert.match(src, /loadTotalsJSON/);
  assert.match(src, /loadBasesJSON/);
  // the report window is no longer reachable from the menu
  assert.doesNotMatch(src, /cost-report\.txt/);
  assert.doesNotMatch(src, /buildReport/);
});

test("extension implements notifications, sound and session autostart", () => {
  const src = read("extension.js");
  assert.match(src, /Main\.notify/);
  assert.match(src, /canberra-gtk-play/);
  assert.match(src, /autostart\/opencode-tray\.desktop/);
  assert.match(src, /_syncAutostart/);
});

test("installer ships lib/ and the GNOME harness files", () => {
  const installer = fs.readFileSync(path.join(ROOT, "install-linux.sh"), "utf8");
  assert.match(installer, /cp -r "\$SCRIPT_DIR\/gnome-extension\/"\*/);
  assert.ok(fs.existsSync(path.join(EXT, "lib", "core.js")));
  assert.ok(fs.existsSync(path.join(ROOT, "tests", "gnome", "nested-session.sh")));
});

test("metadata supports GNOME 45 to 50", () => {
  const meta = JSON.parse(read("metadata.json"));
  for (const v of ["45", "46", "47", "48", "49", "50"]) {
    assert.ok(meta["shell-version"].includes(v), `missing shell-version ${v}`);
  }
});
