// Runs the real gnome-extension/extension.js outside GNOME Shell with the
// gi:// and shell:// modules mocked (tests/mocks/gnome). This covers the shell
// half that core.test.mjs cannot: polling, menu labels, icon choice, reset,
// notifications, autostart and panel position.
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { fakeClock } from "./helpers/harness.mjs";
import { modelRecord, sessionRecord } from "./helpers/protocol.mjs";

register("./helpers/gnome-loader.mjs", import.meta.url);

const GLib = (await import("gi://GLib")).default;
const Main = (await import("resource:///org/gnome/shell/ui/main.js")).default;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXT_DIR = path.join(ROOT, "gnome-extension");
let importCounter = 0;

const modelRec = modelRecord;
// defaults of the shell fixtures (a live session with some window cost)
const sessionLine = (options = {}) => sessionRecord({
  cwd: "/work/proj",
  activity: "modello",
  cost24: 0.1,
  cost7: 0.3,
  ...options,
});

function writeState(stateFile, lines, { ts = Date.now(), timing = "10|5|1", state = "working" } = {}) {
  fs.writeFileSync(stateFile, JSON.stringify({ state, reason: "", timing, sessions: lines.join("\n"), ts }));
}

async function loadExtension(t, settings = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-gnome-shell-"));
  const home = path.join(base, "home");
  const configDir = path.join(base, "config", "opencode-tray");
  const stateFile = path.join(base, "opencode-tray-state.json");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(
    path.join(configDir, "settings.json"),
    JSON.stringify({ heartbeatTimeoutSec: 25, position: "right", ...settings }, null, 2)
  );

  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.OPENCODE_TRAY_STATE_FILE = stateFile;
  process.env.OPENCODE_TRAY_CONFIG_DIR = configDir;

  GLib.clearTimeouts();
  GLib.clearSpawned();
  Main.notifications.length = 0;
  for (const box of [Main.panel._leftBox, Main.panel._centerBox, Main.panel._rightBox]) {
    box.children = [];
  }

  const url = pathToFileURL(path.join(EXT_DIR, "extension.js")).href + "?test=" + ++importCounter;
  const mod = await import(url);
  const ext = new mod.default({ path: EXT_DIR });
  ext.enable();
  t.after(() => {
    try {
      ext.disable();
    } catch {}
    GLib.clearTimeouts();
  });
  return { ext, indicator: ext._indicator, home, configDir, stateFile };
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

test("state file drives icon, status, cost, time and project menu", async (t) => {
  const { indicator, stateFile } = await loadExtension(t);
  writeState(stateFile, [sessionLine({ models: [modelRec({ input: 1000, cost: 1 })] })]);
  GLib.runTimeouts();

  assert.equal(indicator._state, "working");
  assert.match(indicator._icon.gicon.path, /icon-working\.svg$/);
  assert.equal(indicator._statusItem.label.text, "stato: verde, sta lavorando - 1 istanze opencode");
  assert.equal(indicator._costItem.label.text, "opencode: ca. 1.00 $");
  assert.equal(indicator._timeItem.label.text, "tempo: thinking 62% - comando 31% - edit 6%");
  assert.equal(indicator._projectsItem.label.text, "Istanze opencode (1)");
  assert.equal(indicator._projectsItem.menu.items[0].label.text,
    "proj - sta lavorando (modello)");
});

test("idle instances are not listed in the menu", async (t) => {
  const { indicator, stateFile } = await loadExtension(t);
  writeState(stateFile, [sessionLine({ state: "idle", activity: "" })], { state: "idle" });
  GLib.runTimeouts();
  assert.equal(indicator._projectsItem.label.text, "Istanze opencode (0)");
  assert.equal(indicator._projectsItem.menu.items[0].label.text,
    "nessuna istanza opencode attiva");
});

test("the home folder is not listed as an opencode instance", async (t) => {
  const { indicator, stateFile, home } = await loadExtension(t);
  const user = path.basename(home);

  writeState(stateFile, [
    sessionLine({ sid: "home1", project: user, cwd: home, activity: "modello" }),
    sessionLine({ sid: "home2", project: user, cwd: home, activity: "modello" }),
  ]);
  GLib.runTimeouts();
  assert.equal(indicator._projectsItem.label.text, "Istanze opencode (0)");
  assert.equal(indicator._projectsItem.menu.items.length, 1);
  assert.equal(indicator._projectsItem.menu.items[0].label.text,
    "nessuna istanza opencode attiva");

  writeState(stateFile, [sessionLine({ project: "proj", cwd: "/work/proj" })]);
  GLib.runTimeouts();
  assert.equal(indicator._projectsItem.label.text, "Istanze opencode (1)");
  assert.match(indicator._projectsItem.menu.items[0].label.text, /^proj - /);
});

test("repeated cumulative payloads are not counted twice", async (t) => {
  const { indicator, stateFile } = await loadExtension(t);
  writeState(stateFile, [sessionLine({ models: [modelRec({ input: 100, cost: 1 })] })]);
  GLib.runTimeouts();
  assert.equal(indicator._costItem.label.text, "opencode: ca. 1.00 $");

  writeState(stateFile, [sessionLine({ models: [modelRec({ input: 100, cost: 1 })] })]);
  GLib.runTimeouts();
  assert.equal(indicator._costItem.label.text, "opencode: ca. 1.00 $");

  writeState(stateFile, [sessionLine({ models: [modelRec({ input: 150, cost: 1.5 })] })]);
  GLib.runTimeouts();
  assert.equal(indicator._costItem.label.text, "opencode: ca. 1.50 $");
});

test("reset writes the baseline and the menu restarts from zero", async (t) => {
  const { indicator, stateFile, configDir } = await loadExtension(t);
  writeState(stateFile, [sessionLine({ models: [modelRec({ input: 150, cost: 1.5 })] })]);
  GLib.runTimeouts();
  assert.equal(indicator._costItem.label.text, "opencode: ca. 1.50 $");

  indicator._resetItem.activate();
  assert.equal(indicator._costItem.label.text, "opencode: ca. 0.00 $");
  const base = readJson(path.join(configDir, "cost-base.json"));
  assert.ok(base.resetAt > 0);
  assert.equal(Object.keys(base.instances).length, 1);

  writeState(stateFile, [sessionLine({ models: [modelRec({ input: 200, cost: 2.0 })] })]);
  GLib.runTimeouts();
  assert.equal(indicator._costItem.label.text, "opencode: ca. 0.500 $");
});

test("attention alerts once according to the popup setting", async (t) => {
  const { indicator, stateFile } = await loadExtension(t, { balloon: true });
  writeState(stateFile, [sessionLine({ state: "attention", reason: "permission", activity: "" })],
    { state: "attention" });
  GLib.runTimeouts();
  assert.equal(indicator._state, "attention");
  assert.equal(Main.notifications.length, 1);
  assert.equal(Main.notifications[0].title, "opencode - attenzione");
  assert.match(Main.notifications[0].body, /permission\./);

  // still attention: no second notification
  writeState(stateFile, [sessionLine({ state: "attention", reason: "permission", activity: "" })],
    { state: "attention" });
  GLib.runTimeouts();
  assert.equal(Main.notifications.length, 1);
});

test("quota state selects the red icon and does not notify", async (t) => {
  const { indicator, stateFile } = await loadExtension(t, { balloon: true });
  writeState(stateFile, [sessionLine({ state: "quota", activity: "", reason: "credits" })],
    { state: "quota" });
  GLib.runTimeouts();
  assert.equal(indicator._state, "quota");
  assert.match(indicator._icon.gicon.path, /icon-quota\.svg$/);
  assert.equal(Main.notifications.length, 0);
});

test("shell state selects the purple icon", async (t) => {
  const { indicator, stateFile } = await loadExtension(t);
  writeState(stateFile, [sessionLine({ state: "shell", activity: "shell" })],
    { state: "shell" });
  GLib.runTimeouts();
  assert.equal(indicator._state, "shell");
  assert.match(indicator._icon.gicon.path, /icon-shell\.svg$/);
  assert.equal(indicator._statusItem.label.text,
    "stato: viola, shell/subagent in esecuzione - 1 istanze opencode");
});

test("a stale heartbeat lets the icon go back to idle", async (t) => {
  const clock = fakeClock();
  t.after(() => clock.restore());
  const { indicator, stateFile } = await loadExtension(t);
  const start = Date.now();

  writeState(stateFile, [sessionLine()], { ts: start });
  GLib.runTimeouts();
  assert.equal(indicator._state, "working");

  clock.advance(26_000);
  // opencode closed: the file is still there but its timestamp is old
  writeState(stateFile, [sessionLine()], { ts: start });
  GLib.runTimeouts();
  assert.equal(indicator._state, "idle");
  assert.match(indicator._icon.gicon.path, /icon-idle\.svg$/);
});

test("autostart switch creates and removes the desktop entry", async (t) => {
  const { indicator, home } = await loadExtension(t);
  const desktop = path.join(home, ".config", "autostart", "opencode-tray.desktop");

  indicator._autostartItem.toggle(true);
  assert.ok(fs.existsSync(desktop));
  assert.match(fs.readFileSync(desktop, "utf8"), /opencode-tray-listener\.py/);

  indicator._autostartItem.toggle(false);
  assert.equal(fs.existsSync(desktop), false);
});

test("index override from settings is applied at startup", async (t) => {
  const { indicator } = await loadExtension(t, { position: "left", index: 1 });
  assert.equal(Main.panel.lastAdded.section, "right");
  assert.equal(Main.panel.lastAdded.index, 1);
  assert.equal(Main.panel._rightBox.children[0], indicator);
});

test("panel position is applied at enable and can be changed live", async (t) => {
  const { indicator } = await loadExtension(t);
  assert.equal(Main.panel.lastAdded.section, "right");
  assert.equal(Main.panel.lastAdded.index, 4);

  indicator._moveTo("left");
  assert.equal(Main.panel._rightBox.children[0], indicator);
  assert.equal(indicator._posItems.left.ornament, 1); // CHECK
  assert.equal(indicator._posItems.right.ornament, 0); // NONE
});

test("routing tier switch reads the active symlink and toggles free <-> OpenRouter", async (t) => {
  const { indicator, home } = await loadExtension(t);
  const routing = path.join(home, ".config", "opencode", "routing");

  // no routing layout: menu reports unconfigured and toggling does nothing
  assert.equal(indicator._tierItem.label.text, "Tier modelli: non configurato");
  indicator._tierItem.toggle(true);
  assert.equal(GLib.spawned.length, 0);

  fs.mkdirSync(path.join(routing, "opencode"), { recursive: true });
  fs.mkdirSync(path.join(routing, "openrouter"), { recursive: true });
  fs.symlinkSync("opencode", path.join(routing, "active"));
  GLib.runTimeouts();
  assert.equal(indicator._tierItem.label.text, "Tier modelli: free OpenCode");
  assert.equal(indicator._tierItem.state, true);

  // switching off asks for OpenRouter through oc-tier (or the symlink fallback)
  indicator._tierItem.toggle(false);
  assert.equal(GLib.spawned.length, 1);
  assert.match(GLib.spawned[0], /oc-tier/);
  assert.match(GLib.spawned[0], /openrouter/);

  // oc-tier updated the symlink; next poll reflects it
  fs.unlinkSync(path.join(routing, "active"));
  fs.symlinkSync("openrouter", path.join(routing, "active"));
  GLib.runTimeouts();
  assert.equal(indicator._tierItem.label.text, "Tier modelli: OpenRouter");
  assert.equal(indicator._tierItem.state, false);

  indicator._tierItem.toggle(true);
  assert.equal(GLib.spawned.length, 2);
  assert.match(GLib.spawned[1], /oc-tier/);
  assert.match(GLib.spawned[1], /opencode/);
  assert.doesNotMatch(GLib.spawned[1], /openrouter/);
});
