// Runs the real gnome-extension/extension.js outside GNOME Shell with the
// gi:// and shell:// modules mocked (tests/mocks/gnome). This covers the shell
// half that core.test.mjs cannot: polling, menu labels, icon choice, the cost
// model, notifications, autostart and panel position.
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
    JSON.stringify({ heartbeatTimeoutSec: 25, position: "right-right", ...settings }, null, 2)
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

test("state file drives icon, cost, time and project menu", async (t) => {
  const { indicator, stateFile } = await loadExtension(t);
  writeState(stateFile, [sessionLine({ models: [modelRec({ input: 1000, cost: 1 })] })]);
  GLib.runTimeouts();

  assert.equal(indicator._state, "working");
  assert.match(indicator._icon.gicon.path, /icon-working\.svg$/);
  assert.equal(indicator._model.displayCost(), 1);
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
  assert.equal(indicator._model.displayCost(), 1);

  writeState(stateFile, [sessionLine({ models: [modelRec({ input: 100, cost: 1 })] })]);
  GLib.runTimeouts();
  assert.equal(indicator._model.displayCost(), 1);

  writeState(stateFile, [sessionLine({ models: [modelRec({ input: 150, cost: 1.5 })] })]);
  GLib.runTimeouts();
  assert.equal(indicator._model.displayCost(), 1.5);
});

test("model reset restarts the cost from zero", async (t) => {
  const { indicator, stateFile } = await loadExtension(t);
  writeState(stateFile, [sessionLine({ models: [modelRec({ input: 150, cost: 1.5 })] })]);
  GLib.runTimeouts();
  assert.equal(indicator._model.displayCost(), 1.5);

  indicator._model.resetCosts();
  assert.equal(indicator._model.displayCost(), 0);

  writeState(stateFile, [sessionLine({ models: [modelRec({ input: 200, cost: 2.0 })] })]);
  GLib.runTimeouts();
  assert.equal(indicator._model.displayCost(), 0.5);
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
});

test("payload state drives the icon for sessions without a project (home)", async (t) => {
  const clock = fakeClock();
  t.after(() => clock.restore());
  const { indicator, stateFile } = await loadExtension(t);
  // home session (subagent): never an instance, still purple
  writeState(stateFile, [], { state: "shell", reason: "subagent" });
  GLib.runTimeouts();
  assert.equal(indicator._state, "shell");
  assert.match(indicator._icon.gicon.path, /icon-shell\.svg$/);
  assert.equal(indicator._projectsItem.label.text, "Istanze opencode (0)");

  // a stale file (opencode closed) drops the reported state
  clock.advance(26_000);
  writeState(stateFile, [], { state: "shell", reason: "subagent", ts: Date.now() - 60_000 });
  GLib.runTimeouts();
  assert.equal(indicator._state, "idle");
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
  const { indicator } = await loadExtension(t, { position: "right-left", index: 1 });
  assert.equal(Main.panel.lastAdded.section, "right");
  assert.equal(Main.panel.lastAdded.index, 1);
  assert.equal(Main.panel._rightBox.children[0], indicator);
});

test("legacy left/right settings keep their right-box slots", async (t) => {
  const { indicator } = await loadExtension(t, { position: "left" });
  assert.equal(Main.panel.lastAdded.section, "right");
  assert.equal(Main.panel.lastAdded.index, 0);
  assert.equal(indicator._posItems["right-left"].ornament, 1);
  assert.equal(indicator._posItems["right-right"].ornament, 0);
});

test("panel position is applied at enable and can be changed live", async (t) => {
  const { indicator } = await loadExtension(t);
  assert.equal(Main.panel.lastAdded.section, "right");
  assert.equal(Main.panel.lastAdded.index, 4);

  indicator._moveTo("right-left");
  assert.equal(Main.panel._rightBox.children[0], indicator);
  assert.equal(indicator._posItems["right-left"].ornament, 1); // CHECK
  assert.equal(indicator._posItems["right-right"].ornament, 0); // NONE

  indicator._moveTo("left-left");
  assert.equal(Main.panel._leftBox.children[0], indicator);
  assert.equal(indicator._posItems["left-left"].ornament, 1);
  assert.equal(indicator._posItems["right-left"].ornament, 0);

  indicator._moveTo("left-right");
  assert.equal(Main.panel._leftBox.children.at(-1), indicator);
  assert.equal(indicator._posItems["left-right"].ornament, 1);
  assert.equal(indicator._posItems["left-left"].ornament, 0);
});

test("routing tier menu reads the active symlink and switches between the three tiers", async (t) => {
  const { indicator, home } = await loadExtension(t);
  const routing = path.join(home, ".config", "opencode", "routing");

  // no routing layout: menu reports unconfigured and selecting does nothing
  assert.equal(indicator._tierItem.label.text, "Tier modelli: non configurato");
  indicator._tierItems.free.activate();
  assert.equal(GLib.spawned.length, 0);

  for (const tier of ["opencode", "openrouter", "free"])
    fs.mkdirSync(path.join(routing, tier), { recursive: true });
  fs.symlinkSync("opencode", path.join(routing, "active"));
  GLib.runTimeouts();
  assert.equal(indicator._tierItem.label.text, "Tier modelli: free OpenCode");
  assert.equal(indicator._tierItems.opencode.ornament, 1); // CHECK
  assert.equal(indicator._tierItems.openrouter.ornament, 0); // NONE
  assert.equal(indicator._tierItems.free.ornament, 0);

  // selecting another tier asks oc-tier for exactly that tier
  indicator._tierItems.openrouter.activate();
  assert.equal(GLib.spawned.length, 1);
  assert.match(GLib.spawned[0], /oc-tier/);
  assert.match(GLib.spawned[0], /'openrouter'/);
  assert.match(GLib.spawned[0], /\.opencode\/bin/);
  assert.match(GLib.spawned[0], /export PATH=/);

  // oc-tier updated the symlink; next poll reflects it
  fs.unlinkSync(path.join(routing, "active"));
  fs.symlinkSync("openrouter", path.join(routing, "active"));
  GLib.runTimeouts();
  assert.equal(indicator._tierItem.label.text, "Tier modelli: OpenRouter");
  assert.equal(indicator._tierItems.openrouter.ornament, 1);
  assert.equal(indicator._tierItems.opencode.ornament, 0);

  indicator._tierItems.free.activate();
  assert.equal(GLib.spawned.length, 2);
  assert.match(GLib.spawned[1], /oc-tier/);
  assert.match(GLib.spawned[1], /'free'/);

  fs.unlinkSync(path.join(routing, "active"));
  fs.symlinkSync("free", path.join(routing, "active"));
  GLib.runTimeouts();
  assert.equal(indicator._tierItem.label.text, "Tier modelli: complete free");
  assert.equal(indicator._tierItems.free.ornament, 1);
  // selecting the active tier is a no-op
  indicator._tierItems.free.activate();
  assert.equal(GLib.spawned.length, 2);
});

const slotUsageFixture = () => ({
  version: 1,
  status: "ok",
  total: 2000,
  buckets: [
    {
      key: "search",
      label: "search",
      tokens: 1200,
      slots: [{ slot: "search", tokens: 1200, share: 100 }],
      tiers: {
        opencode: { tokens: 900, share: 75, slots: [{ slot: "search", models: [
          { model: "opencode/hy4-flash-free", tokens: 600, share: 50 },
          { model: "opencode/minimax-m3.1-flash-free", tokens: 300, share: 25 },
        ] }] },
        openrouter: { tokens: 300, share: 25, slots: [{ slot: "search", models: [
          { model: "openrouter/tencent/hy4-flash", tokens: 200, share: 17 },
          { model: "openrouter/z-ai/glm-5.3-flash", tokens: 100, share: 8 },
        ] }] },
      },
    },
    { key: "coding", label: "coding", tokens: 700, slots: [], tiers: {} },
    { key: "review", label: "code review", tokens: 100, slots: [], tiers: {} },
  ],
  active: {
    opencode: { search: "opencode/hy4-flash-free" },
    openrouter: { search: "openrouter/tencent/hy4-flash" },
    free: { search: "opencode/subq-savant-1.4-free" },
  },
  sessions: {
    ses_1: { agent: "build", slot: "coding", bucket: "coding" },
    ses_2: { agent: "review", slot: "review", bucket: "review" },
  },
  other: [],
});

test("Modelli per slot: usage summary and bucket submenus with the active model per tier", async (t) => {
  const { indicator, home, configDir } = await loadExtension(t);

  // without local OpenCode data: n/d and nothing spawned
  assert.equal(indicator._slotsItem.label.text, "Modelli per slot: n/d");
  assert.equal(GLib.spawned.length, 0);

  // with DB + routing layout the report is spawned in background
  fs.mkdirSync(path.join(home, ".local", "share", "opencode"), { recursive: true });
  fs.writeFileSync(path.join(home, ".local", "share", "opencode", "opencode.db"), "");
  fs.mkdirSync(path.join(home, ".config", "opencode", "routing"), { recursive: true });
  GLib.runTimeouts();
  assert.ok(GLib.spawned.some((c) => /slot-usage\.py' report --out /.test(c)),
    "the helper report should be spawned in background");
  assert.ok(GLib.spawned.some((c) => /slot-usage\.json/.test(c)));

  const cache = path.join(configDir, "slot-usage.json");
  fs.writeFileSync(cache, JSON.stringify(slotUsageFixture()));
  GLib.clearSpawned();
  GLib.runTimeouts();

  assert.equal(indicator._slotsItem.label.text,
    "Modelli per slot: 60% search · 35% coding · 5% code review");
  // fresh cache: no new report spawn
  assert.equal(GLib.spawned.length, 0);

  const buckets = ["search", "coding", "review"].map((key) => indicator._slotMenuItems[key]);
  assert.deepEqual(buckets.map((s) => s.label.text),
    ["search 60%", "coding 35%", "code review 5%"]);
  // one level only: bucket submenus are direct children of the tray menu
  assert.equal(indicator.menu.items.filter((i) => i === indicator._slotsItem).length, 1);
  assert.ok(indicator.menu.items.includes(buckets[0]));
  assert.equal(indicator._slotsItem.menu, undefined);
  // slots block sits right under the tempo line, before Istanze opencode
  const items = indicator.menu.items;
  assert.equal(items.indexOf(indicator._slotsItem), items.indexOf(indicator._timeItem) + 1);
  assert.equal(items.indexOf(buckets[0]), items.indexOf(indicator._slotsItem) + 1);
  assert.equal(items.indexOf(buckets[1]), items.indexOf(indicator._slotsItem) + 2);
  assert.equal(items.indexOf(buckets[2]), items.indexOf(indicator._slotsItem) + 3);
  assert.equal(items.indexOf(indicator._projectsItem), items.indexOf(indicator._slotsItem) + 4);

  const search = buckets[0].menu.items;
  // only the 3 default lines: active model per tier, no separator, no
  // alternative candidates (nothing clickable)
  assert.equal(search.length, 3);
  assert.equal(search[0].label.text, "free OpenCode: hy4-flash-free");
  assert.equal(search[1].label.text, "OpenRouter: tencent/hy4-flash");
  assert.equal(search[2].label.text, "complete free: subq-savant-1.4-free");
  assert.deepEqual(search.map((c) => c.ornament), [0, 0, 0]);
  GLib.clearSpawned();
  for (const item of search) item.activate();
  assert.equal(GLib.spawned.length, 0);

  const codingIds = buckets[1].menu.items;
  assert.equal(codingIds[0].label.text, "free OpenCode: non impostato");
  // empty bucket: still the 3 plain lines, nothing to click
  GLib.clearSpawned();
  for (const item of buckets[2].menu.items) item.activate();
  assert.equal(GLib.spawned.length, 0);

  // opening the menu forces a fresh report (at most one spawn every 5 s)
  GLib.clearSpawned();
  indicator.menu.emit("open-state-changed", true);
  assert.equal(GLib.spawned.length, 0);
  indicator._slotUsageSpawnAt = Date.now() - 6000;
  indicator.menu.emit("open-state-changed", true);
  assert.equal(GLib.spawned.length, 1);
  assert.match(GLib.spawned[0], /^timeout 10s python3 /);
  assert.match(GLib.spawned[0], /slot-usage\.py' report --out /);
  indicator.menu.emit("open-state-changed", false);
  assert.equal(GLib.spawned.length, 1);

  // cache freshness uses mtime + size: rewriting the cache rebuilds the menu
  const old = JSON.parse(fs.readFileSync(cache, "utf8"));
  old.total = 2600;
  old.buckets[0].tokens = 1800;
  fs.writeFileSync(cache, JSON.stringify(old));
  GLib.runTimeouts();
  assert.equal(indicator._slotsItem.label.text,
    "Modelli per slot: 69% search · 27% coding · 4% code review");
  assert.equal(buckets[0].label.text, "search 69%");
});

test("Modelli per slot: no rebuild for ts-only changes or while the menu is open", async (t) => {
  const { indicator, home, configDir } = await loadExtension(t);
  fs.mkdirSync(path.join(home, ".local", "share", "opencode"), { recursive: true });
  fs.writeFileSync(path.join(home, ".local", "share", "opencode", "opencode.db"), "");
  fs.mkdirSync(path.join(home, ".config", "opencode", "routing"), { recursive: true });
  const cache = path.join(configDir, "slot-usage.json");
  fs.writeFileSync(cache, JSON.stringify(slotUsageFixture()));
  GLib.runTimeouts();
  const search = indicator._slotMenuItems.search;
  const activeLine = search.menu.items[2];

  // report rewrites the cache with a new ts only: no rebuild, same objects
  const raw = JSON.parse(fs.readFileSync(cache, "utf8"));
  raw.ts = 9999999999999;
  fs.writeFileSync(cache, JSON.stringify(raw, null, 2));
  GLib.runTimeouts();
  assert.equal(indicator._slotMenuItems.search, search);
  assert.equal(indicator._slotMenuItems.search.menu.items[2], activeLine);

  // while the menu is open, changed numbers stay pending until it closes
  indicator.menu.emit("open-state-changed", true);
  const changed = slotUsageFixture();
  changed.total = 2600;
  changed.buckets[0].tokens = 1800;
  fs.writeFileSync(cache, JSON.stringify(changed, null, 2));
  GLib.runTimeouts();
  assert.equal(indicator._slotsItem.label.text,
    "Modelli per slot: 60% search · 35% coding · 5% code review");
  assert.equal(indicator._slotMenuItems.search.menu.items[2], activeLine);

  indicator.menu.emit("open-state-changed", false);
  assert.equal(indicator._slotsItem.label.text,
    "Modelli per slot: 69% search · 27% coding · 4% code review");
  assert.equal(indicator._slotMenuItems.search.label.text, "search 69%");
  assert.notEqual(indicator._slotMenuItems.search.menu.items[2], activeLine);
});

test("Istanze opencode: active session buckets come from the helper cache", async (t) => {
  const { indicator, stateFile, configDir } = await loadExtension(t);
  const cache = path.join(configDir, "slot-usage.json");
  fs.writeFileSync(cache, JSON.stringify(slotUsageFixture()));
  writeState(stateFile, [
    sessionLine({ sid: "ses_1", project: "proj", cwd: "/work/proj", state: "working", activity: "modello" }),
    sessionLine({ sid: "ses_2", project: "proj", cwd: "/work/proj", state: "shell", activity: "shell" }),
  ]);
  GLib.runTimeouts();
  assert.equal(indicator._projectsItem.label.text, "Istanze opencode (1)");
  assert.equal(indicator._projectsItem.menu.items[0].label.text,
    "proj - sta lavorando (coding, code review \u00b7 modello) - 2 sessioni");

  // while the menu is open the instance labels update live (same cache read)
  indicator.menu.emit("open-state-changed", true);
  const changed = slotUsageFixture();
  changed.sessions = {
    ses_1: { agent: "plan", slot: "search", bucket: "search" },
    ses_2: { agent: "review", slot: "review", bucket: "review" },
  };
  fs.writeFileSync(cache, JSON.stringify(changed));
  GLib.runTimeouts();
  assert.equal(indicator._projectsItem.menu.items[0].label.text,
    "proj - sta lavorando (search, code review \u00b7 modello) - 2 sessioni");
  assert.equal(indicator._slotMenuPending, true);
  indicator.menu.emit("open-state-changed", false);
});

test("Modelli per slot recovers from a broken cache without throwing", async (t) => {
  const { indicator, configDir } = await loadExtension(t);
  const cache = path.join(configDir, "slot-usage.json");
  fs.writeFileSync(cache, "{not json");
  GLib.runTimeouts();
  assert.equal(indicator._slotsItem.label.text, "Modelli per slot: n/d");
  fs.writeFileSync(cache, JSON.stringify({ status: "nodata" }));
  GLib.runTimeouts();
  assert.equal(indicator._slotsItem.label.text, "Modelli per slot: n/d");
});
