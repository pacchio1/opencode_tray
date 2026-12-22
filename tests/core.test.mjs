// Parity tests for gnome-extension/lib/core.js, the pure-JS port of the
// aggregation logic in src/OpencodeTray.cs. Runs on any platform:
//   node --test "tests/**/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";

import * as Core from "../gnome-extension/lib/core.js";
import {
  modelRecord as modelRec,
  sessionRecord as sessionLine,
  trayPayload as payload,
} from "./helpers/protocol.mjs";

const NOW = 1_700_000_000_000;

test("timing percentages use <1% for a non-zero but tiny bucket", () => {
  assert.equal(Core.pct(1, 1000), "<1%");
  assert.equal(Core.pct(0, 0), "0%");
  assert.equal(Core.pct(1, 3), "33%");
  // C# Math.Round: midpoint to even (12.5 -> 12, 37.5 -> 38)
  assert.equal(Core.pct(1, 8), "12%");
  assert.equal(Core.pct(3, 8), "38%");
  assert.equal(
    Core.timingLabel("998|1|1"),
    "tempo: thinking 100% - comando <1% - edit <1%"
  );
  assert.equal(
    Core.timingLabel("10|5|1"),
    "tempo: thinking 62% - comando 31% - edit 6%"
  );
  assert.equal(
    Core.timingLabel(""),
    "tempo: thinking 0% - comando 0% - edit 0%"
  );
});

test("money/tok/pad match the Windows formatting", () => {
  assert.equal(Core.money(0), "0.00 $");
  assert.equal(Core.money(0.001), "0.0010 $");
  assert.equal(Core.money(0.5), "0.500 $");
  assert.equal(Core.money(1.234), "1.23 $");
  assert.equal(Core.money(1234), "1234 $");
  assert.equal(Core.tok(1234567), "1,234,567");
  assert.equal(Core.pad("abc", 6), "abc   ");
  assert.equal(Core.pad("abc", 6, true), "   abc");
});

test("parseModels accepts 9-field records and skips malformed ones", () => {
  const line = [
    modelRec({ model: "a", input: 10, output: 2, reasoning: 1, cacheRead: 3, cacheWrite: 4, cost: 0.5 }),
    "broken|record",
    modelRec({ model: "b", input: 1, cost: 0.25 }),
  ].join(",");
  const models = Core.parseModels(line);
  assert.equal(models.size, 2);
  const a = models.get("opencode/a");
  assert.deepEqual(
    [a.input, a.output, a.reasoning, a.cacheRead, a.cacheWrite, a.cost],
    [10, 2, 1, 3, 4, 0.5]
  );
  assert.equal(models.get("opencode/b").cost, 0.25);
});

test("parseSessions keeps the model field together (split limit 10)", () => {
  const line = sessionLine({
    sid: "s1",
    project: "p",
    cwd: "/w/p",
    state: "attention",
    reason: "r",
    activity: "a",
    cost24: 0.2,
    cost7: 0.6,
    firstAt: 123,
    models: [modelRec({ model: "m", input: 7, cost: 0.1 }), modelRec({ model: "n", input: 9, cost: 0.2 })],
  });
  const [s] = Core.parseSessions(line);
  assert.equal(s.sid, "s1");
  assert.equal(s.state, "attention");
  assert.equal(s.cost24h, 0.2);
  assert.equal(s.cost7d, 0.6);
  assert.equal(s.firstAt, 123);
  assert.equal(s.models.size, 2);
  assert.equal(s.models.get("opencode/m").input, 7);
});

test("deltaModel: first value, normal delta, and absolute reset", () => {
  const first = Core.newModel("p", "m");
  Object.assign(first, { input: 10, cost: 1 });
  assert.deepEqual(Core.deltaModel(first, null), { ...first, absolute: false });

  const second = { ...first, input: 15, cost: 1.5 };
  const d = Core.deltaModel(second, first);
  assert.equal(d.input, 5);
  assert.equal(d.cost, 0.5);
  assert.equal(d.absolute, false);

  const afterRestart = { ...first, input: 3, cost: 0.25 };
  const r = Core.deltaModel(afterRestart, second);
  assert.equal(r.absolute, true);
  assert.equal(r.input, 3);
  assert.equal(r.cost, 0.25);
});

test("effectiveCost falls back to the estimate table for iceman-free", () => {
  const m = Core.newModel("opencode", "iceman-free");
  m.input = 1_000_000;
  m.output = 1_000_000;
  // 0.15 + 0.6
  assert.ok(Math.abs(Core.effectiveCost(m) - 0.75) < 1e-12);
  m.cost = 2;
  assert.equal(Core.effectiveCost(m), 2);
  assert.equal(Core.hasEstimate("iceman-free"), true);
  assert.equal(Core.hasEstimate("unknown"), false);
});

test("applyUpdate accumulates deltas instead of re-adding cumulatives", () => {
  const t = new Core.TrayModel();
  t.applyUpdate(
    payload([sessionLine({ models: [modelRec({ input: 100, cost: 1 })] })]),
    NOW
  );
  assert.equal(t.displayCost(), 1);
  t.applyUpdate(
    payload([sessionLine({ models: [modelRec({ input: 150, cost: 1.5 })] })]),
    NOW + 1000
  );
  assert.equal(t.displayCost(), 1.5);
});

test("plugin restart (cumulative decreased) replaces the total", () => {
  const t = new Core.TrayModel();
  t.applyUpdate(payload([sessionLine({ models: [modelRec({ input: 150, cost: 1.5 })] })]), NOW);
  t.applyUpdate(payload([sessionLine({ models: [modelRec({ input: 20, cost: 0.25 })] })]), NOW + 1000);
  assert.equal(t.displayCost(), 0.25);
});

test("reset costs sets a baseline and only later increments are shown", () => {
  const t = new Core.TrayModel();
  t.applyUpdate(payload([sessionLine({ models: [modelRec({ input: 150, cost: 1.5 })] })]), NOW);
  t.resetCosts();
  assert.equal(t.displayCost(), 0);
  t.applyUpdate(payload([sessionLine({ models: [modelRec({ input: 200, cost: 2.0 })] })]), NOW + 1000);
  assert.ok(Math.abs(t.displayCost() - 0.5) < 1e-9);
});

test("recompute aggregates the worst state across sessions and instances", () => {
  const t = new Core.TrayModel();
  t.applyUpdate(payload([
    sessionLine({ sid: "a", cwd: "/w/a", state: "working" }),
    sessionLine({ sid: "b", cwd: "/w/b", state: "attention" }),
    sessionLine({ sid: "c", cwd: "/w/c", state: "quota" }),
  ]), NOW);
  assert.equal(t.recompute(NOW, 25).state, "quota");
  t.applyUpdate(payload([
    sessionLine({ sid: "a", cwd: "/w/a", state: "working" }),
    sessionLine({ sid: "b", cwd: "/w/b", state: "attention" }),
    sessionLine({ sid: "c", cwd: "/w/c", state: "idle" }),
  ]), NOW + 1000);
  assert.equal(t.recompute(NOW + 1000, 25).state, "attention");
});

test("working (green) beats shell (purple); purple alone, attention and quota stay on top", () => {
  const t = new Core.TrayModel();
  t.applyUpdate(payload([
    sessionLine({ sid: "a", cwd: "/w/a", state: "working" }),
    sessionLine({ sid: "b", cwd: "/w/b", state: "shell", activity: "shell" }),
  ]), NOW);
  assert.equal(t.recompute(NOW, 25).state, "working");
  const labels = t.instanceList().map((i) => t.instanceLabel(i));
  assert.ok(
    labels.some((l) => l.includes("shell/subagent in esecuzione")),
    `labels: ${labels.join(" / ")}`
  );

  // purple alone (no model working anywhere) still shows
  t.applyUpdate(payload([
    sessionLine({ sid: "a", cwd: "/w/a", state: "idle" }),
    sessionLine({ sid: "b", cwd: "/w/b", state: "shell", activity: "shell" }),
  ], { state: "shell" }), NOW + 500);
  assert.equal(t.recompute(NOW + 500, 25).state, "shell");

  t.applyUpdate(payload([
    sessionLine({ sid: "a", cwd: "/w/a", state: "working" }),
    sessionLine({ sid: "b", cwd: "/w/b", state: "attention", reason: "permesso" }),
  ], { state: "attention" }), NOW + 1000);
  assert.equal(t.recompute(NOW + 1000, 25).state, "attention");

  t.applyUpdate(payload([
    sessionLine({ sid: "a", cwd: "/w/a", state: "quota" }),
    sessionLine({ sid: "b", cwd: "/w/b", state: "shell", activity: "subagent" }),
  ], { state: "quota" }), NOW + 2000);
  assert.equal(t.recompute(NOW + 2000, 25).state, "quota");
});

test("heartbeat timeout turns sessions dead and the state idle", () => {
  const t = new Core.TrayModel();
  t.applyUpdate(payload([sessionLine({ state: "working" })]), NOW);
  assert.equal(t.recompute(NOW, 25).state, "working");
  assert.equal(t.liveCount(), 1);
  // 26 seconds without a payload (opencode closed)
  assert.equal(t.recompute(NOW + 26_000, 25).state, "idle");
  assert.equal(t.liveCount(), 0);
});

test("sessions of the same project share one instance; labels match Windows", () => {
  const t = new Core.TrayModel();
  t.applyUpdate(payload([
    sessionLine({ sid: "a", cwd: "/w/proj", project: "proj", state: "working" }),
    sessionLine({ sid: "b", cwd: "/w/proj", project: "proj", state: "attention", reason: "permesso" }),
  ]), NOW);
  t.recompute(NOW, 25);
  assert.equal(t.instances.size, 1);
  assert.equal(t.liveCount(), 1);
  const [inst] = t.instanceList();
  assert.equal(inst.state, "attention");
  // no per-project money in the instance list (it stays in the cost report)
  assert.equal(t.instanceLabel(inst), "proj - in attesa (permesso) - 2 sessioni");
});

test("an attention instance shows the request reason, not the running activity", () => {
  const t = new Core.TrayModel();
  t.applyUpdate(payload([
    sessionLine({ sid: "a", cwd: "/w/proj", project: "proj", state: "attention", reason: "opencode asks you for a response", activity: "modello" }),
  ]), NOW);
  t.recompute(NOW, 25);
  const [inst] = t.instanceList();
  // prima mostrava "(modello)": non si capiva quale istanza facesse la domanda
  assert.equal(t.instanceLabel(inst), "proj - in attesa (opencode asks you for a response)");
});

test("instance list shows only live non-idle instances", () => {
  const t = new Core.TrayModel();
  t.applyUpdate(payload([
    sessionLine({ sid: "a", project: "workingProj", cwd: "/w/a", state: "working" }),
    sessionLine({ sid: "b", project: "attentionProj", cwd: "/w/b", state: "attention" }),
    sessionLine({ sid: "c", project: "idleProj", cwd: "/w/c", state: "idle" }),
  ]), NOW);
  t.recompute(NOW, 25);
  assert.deepEqual(
    t.instanceList().map((i) => i.name).sort(),
    ["attentionProj", "workingProj"]
  );

  // after the heartbeat timeout nothing is open any more
  t.recompute(NOW + 26_000, 25);
  assert.equal(t.instanceList().length, 0);
});

test("a session with no project folder is skipped (no phantom instance)", () => {
  const t = new Core.TrayModel();
  t.applyUpdate(payload([sessionLine({ project: "", cwd: "" })]), NOW);
  assert.equal(t.instances.size, 0);
});

test("home folder is not a project, its subfolders are", () => {
  const t = new Core.TrayModel({homeDir: "/home/user"});
  t.applyUpdate(payload([
    sessionLine({ sid: "a", cwd: "/home/user", project: "user", models: [modelRec({ cost: 1 })] }),
  ]), NOW);
  assert.equal(t.instances.size, 0, "home must not become an instance");

  // no path but the project is named like the home folder: still the user
  t.applyUpdate(payload([
    sessionLine({ sid: "b", cwd: "", project: "user", models: [modelRec({ cost: 1 })] }),
  ]), NOW + 1);
  assert.equal(t.instances.size, 0);

  // a real project inside home is kept
  t.applyUpdate(payload([
    sessionLine({ sid: "c", cwd: "/home/user/work/proj", project: "proj" }),
  ]), NOW + 2);
  assert.equal(t.instances.size, 1);
  assert.equal([...t.instances.keys()][0], "/home/user/work/proj");
});

test("plugin top state drives the icon for sessions without a project (home)", () => {
  const t = new Core.TrayModel({homeDir: "/home/user"});
  // a subagent working in home: no instance line, but the plugin's top
  // state is purple and must be honoured while the payload is fresh
  t.applyUpdate(payload([], { state: "shell", reason: "subagent" }), NOW);
  let agg = t.recompute(NOW + 1000, 25);
  assert.equal(agg.state, "shell");
  assert.equal(agg.reason, "subagent");
  assert.equal(t.instances.size, 0, "home must not become an instance");
  assert.equal(t.instanceList().length, 0);

  // a fresh heartbeat keeps it alive, a stale payload goes back to idle
  t.applyUpdate(payload([], { state: "shell", reason: "subagent" }), NOW + 4000);
  assert.equal(t.recompute(NOW + 5000, 25).state, "shell");
  assert.equal(t.recompute(NOW + 4000 + 26_000, 25).state, "idle");

  // a real project working (green) still wins over the purple top state
  t.applyUpdate(payload([
    sessionLine({ sid: "w", cwd: "/home/user/work/p", project: "p", state: "working", activity: "modello" }),
  ], { state: "shell", reason: "subagent" }), NOW + 40_000);
  assert.equal(t.recompute(NOW + 40_100, 25).state, "working");
});

test("persisted home instances are dropped on load", () => {
  const t = new Core.TrayModel({homeDir: "/home/user"});
  t.loadTotalsJSON({
    version: 1,
    instances: {
      "/home/user": {
        path: "/home/user",
        name: "user",
        models: { "opencode/m": { provider: "opencode", model: "m", cost: 1 } },
      },
      "/home/user/work/proj": {
        path: "/home/user/work/proj",
        name: "proj",
        models: { "opencode/n": { provider: "opencode", model: "n", cost: 2 } },
      },
    },
    last: {},
  });
  assert.deepEqual([...t.instances.keys()], ["/home/user/work/proj"]);
  assert.equal(t.displayCost(), 2);
});

test("totals + last cumulative survive a restart without double counting", () => {
  const t = new Core.TrayModel();
  const line = sessionLine({ models: [modelRec({ input: 100, output: 10, cost: 1 })] });
  t.applyUpdate(payload([line]), NOW);

  const restored = new Core.TrayModel();
  restored.loadTotalsJSON(JSON.parse(JSON.stringify(t.toTotalsJSON())));
  assert.equal(restored.displayCost(), 1);

  // same cumulative payload arrives again after the restart: delta is zero
  restored.applyUpdate(payload([line]), NOW + 5000);
  assert.equal(restored.displayCost(), 1);
});

test("bases survive a restart", () => {
  const t = new Core.TrayModel();
  t.applyUpdate(payload([sessionLine({ models: [modelRec({ input: 100, cost: 1 })] })]), NOW);
  t.resetCosts();
  const bases = JSON.parse(JSON.stringify(t.toBasesJSON()));

  const restored = new Core.TrayModel();
  restored.loadBasesJSON(bases);
  restored.loadTotalsJSON(JSON.parse(JSON.stringify(t.toTotalsJSON())));
  assert.equal(restored.displayCost(), 0);
});

test("report contains project, model, tokens and the three totals", () => {
  const t = new Core.TrayModel();
  t.applyUpdate(payload([sessionLine({
    cwd: "/w/proj",
    project: "proj",
    cost24: 0.2,
    cost7: 0.6,
    firstAt: NOW - 2 * 86400000,
    models: [modelRec({ model: "minimax-m3", input: 1000, output: 200, cost: 1 })],
  })]), NOW);
  t.recompute(NOW, 25);
  const report = t.buildReport(NOW);
  assert.match(report, /STIMA COSTI OPENCODE/);
  assert.match(report, /== proj  \[sta lavorando\]/);
  assert.match(report, /opencode\/minimax-m3/);
  assert.match(report, /input\s+1,000 tok/);
  assert.match(report, /TOTALE STIMATO\s+1\.00 \$/);
  assert.match(report, /ultimi 24 ore\s+0\.200 \$/);
  assert.match(report, /ultimi 7 giorni\s+0\.600 \$/);
  assert.match(report, /media giornaliera \(2\.0 gg\)/);
  assert.match(report, /proiezione mensile \(30 gg\)\s+15\.00 \$/);
});

test("report without history: projection n/d, weekly uses the 7d window", () => {
  const t = new Core.TrayModel();
  t.applyUpdate(payload([sessionLine({
    firstAt: NOW - 3600_000,
    cost7: 0.6,
    models: [modelRec({ cost: 1 })],
  })]), NOW);
  t.recompute(NOW, 25);
  const report = t.buildReport(NOW);
  assert.match(report, /media giornaliera\s+n\/d/);
  assert.match(report, /proiezione settimanale\s+0\.600 \$/);
  assert.match(report, /proiezione mensile \(30 gg\)\s+n\/d/);
});

test("report marks estimated models and free-twin pricing", () => {
  const t = new Core.TrayModel();
  t.applyUpdate(payload([sessionLine({
    models: [
      modelRec({ model: "iceman-free", pricedAs: "iceman-free", input: 1_000_000 }),
      modelRec({ model: "minimax-m3.1-flash-free", pricedAs: "minimax-m3.1-flash", cost: 1 }),
    ],
  })]), NOW);
  t.recompute(NOW, 25);
  const report = t.buildReport(NOW);
  assert.match(report, /iceman-free  \(costo stimato\)/);
  assert.match(report, /minimax-m3\.1-flash-free  \(prezzo di minimax-m3\.1-flash\)/);
});

test("readStatePayload normalizes state and timestamp", () => {
  const d = Core.readStatePayload({ state: "QUOTA", ts: 123, timing: "1|2|3" });
  assert.equal(d.state, "quota");
  assert.equal(d.ts, 123);
  assert.equal(d.timing, "1|2|3");
  assert.equal(Core.readStatePayload({ state: "boh" }).state, "idle");
  assert.equal(Core.readStatePayload({ receivedAt: 55 }).ts, 55);
});

test("parseSettings keeps Windows/Linux keys compatible", () => {
  const defaults = Core.parseSettings(null);
  assert.equal(defaults.port, 47110);
  assert.equal(defaults.heartbeatTimeoutSec, 25);
  assert.equal(defaults.balloon, false);
  assert.equal(defaults.position, "right-right");

  const s = Core.parseSettings({
    port: 5000,
    balloon: true,
    sound: true,
    heartbeatTimeoutSec: 10,
    startWithWindows: true,
    position: "left-left",
  });
  assert.equal(s.port, 5000);
  assert.equal(s.balloon, true);
  assert.equal(s.sound, true);
  assert.equal(s.heartbeatTimeoutSec, 10);
  assert.equal(s.startWithSession, true);
  assert.equal(s.position, "left-left");

  // legacy names keep their slots in the right box
  assert.equal(Core.parseSettings({ position: "left" }).position, "right-left");
  assert.equal(Core.parseSettings({ position: "right" }).position, "right-right");
  assert.equal(Core.parseSettings({ position: "boh" }).position, "right-right");
  assert.deepEqual([...Core.PANEL_POSITIONS],
    ["left-left", "left-right", "center", "right-left", "right-right"]);
});

test("state labels use the same wording as the Windows menu", () => {
  assert.equal(Core.stateLabel("idle"), "nera, inattivo");
  assert.equal(Core.stateLabel("working"), "verde, sta lavorando");
  assert.equal(Core.stateLabel("attention"), "gialla, in attesa");
  assert.equal(Core.stateLabel("shell"), "viola, shell/subagent in esecuzione");
  assert.equal(Core.stateLabel("quota"), "rossa, crediti esauriti");
  assert.equal(Core.stateLabelShort("attention"), "in attesa");
});

test("routing tier helpers normalize the active symlink target", () => {
  assert.equal(Core.tierFromLink("opencode\n"), "opencode");
  assert.equal(Core.tierFromLink("/home/user/.config/opencode/routing/openrouter"), "openrouter");
  assert.equal(Core.tierFromLink("free"), "free");
  assert.equal(Core.tierFromLink("/home/user/.config/opencode/routing/free/"), "free");
  assert.equal(Core.tierFromLink("opencode/"), "opencode");
  assert.equal(Core.tierFromLink(""), "");
  assert.equal(Core.tierFromLink("other"), "");
  assert.deepEqual([...Core.ROUTING_TIERS], ["opencode", "openrouter", "free"]);
  assert.equal(Core.nextTier("opencode"), "openrouter");
  assert.equal(Core.nextTier("openrouter"), "free");
  assert.equal(Core.nextTier("free"), "opencode");
  assert.equal(Core.nextTier(""), "");
  assert.equal(Core.tierLabel("opencode"), "free OpenCode");
  assert.equal(Core.tierLabel("openrouter"), "OpenRouter");
  assert.equal(Core.tierLabel("free"), "complete free");
  assert.equal(Core.tierLabel(""), "non configurato");
});

// ------------------------------------------------------------ slot usage

test("slot usage summary uses bucket order and <1% for tiny shares", () => {
  const lines = [
    "# slot-usage v1",
    "B|search|1000|100",
    "B|coding|1|0",
    "B|review|1|0",
    "M|search|search|opencode|opencode/hy4-flash-free|600|60",
    "S|opencode|search|opencode/hy4-flash-free",
  ].join("\n");
  const u = Core.parseSlotUsageLines(lines);
  assert.equal(Core.slotUsageSummary(u), "100% search · <1% coding · <1% code review");
  const view = Core.slotBucketView(u, "search");
  assert.equal(view.share, "100%");
  assert.equal(view.rows[0].tierLabel, "free OpenCode");
  assert.equal(view.rows[0].activeLabel, "hy4-flash-free");
  // the active model is the plain line above, never repeated as a choice
  assert.equal(view.rows[0].candidates.length, 0);
  assert.equal(view.rows[1].tierLabel, "OpenRouter");
  assert.equal(view.rows[1].activeLabel, "non impostato");
  assert.equal(view.rows[2].tierLabel, "complete free");
  assert.equal(view.rows[2].activeLabel, "non impostato");
  assert.equal(Core.slotTierLabel("free"), "complete free");
  assert.deepEqual(view.activeLines,
    ["free OpenCode: hy4-flash-free", "OpenRouter: non impostato",
      "complete free: non impostato"]);
  assert.deepEqual(view.choices, []);
});

test("slot usage lists the top alternatives and never repeats the active model", () => {
  const u = Core.readSlotUsage({
    status: "ok",
    total: 100,
    buckets: [{
      key: "search",
      tokens: 100,
      slots: [{ slot: "search", tokens: 100 }],
      models: [
        { slot: "search", tier: "opencode", model: "opencode/a", tokens: 10 },
        { slot: "search", tier: "opencode", model: "opencode/b", tokens: 30 },
        { slot: "search", tier: "opencode", model: "opencode/c", tokens: 20 },
        { slot: "search", tier: "openrouter", model: "openrouter/z-ai/glm-5.3-flash", tokens: 40 },
      ],
    }],
    active: { opencode: { search: "opencode/c" }, openrouter: { search: "openrouter/z-ai/glm-5.3-flash" } },
  });
  const view = Core.slotBucketsView(u).find((b) => b.key === "search");
  const free = view.rows[0];
  assert.equal(free.activeLabel, "c");
  assert.deepEqual(free.candidates.map((c) => c.model), ["opencode/b", "opencode/a"]);
  const openrouter = view.rows[1];
  assert.equal(openrouter.activeLabel, "z-ai/glm-5.3-flash");
  assert.equal(openrouter.candidates.length, 0);
  assert.deepEqual(view.choices.map((c) => c.model), ["opencode/b", "opencode/a"]);
  assert.equal(view.choices[1].tier, "opencode");
  assert.equal(view.choices[1].slot, "search");
});

test("slot usage without data is n/d and never throws", () => {
  const empty = [
    null,
    undefined,
    {},
    { status: "ok" },
    { status: "nodata", buckets: [] },
    { status: "ok", buckets: "broken" },
    { status: "ok", buckets: [{ key: "search", tiers: null, models: "x" }] },
  ];
  for (const bad of empty) {
    const u = Core.readSlotUsage(bad);
    assert.equal(Core.slotUsageSummary(u), "n/d");
    assert.deepEqual(Core.slotBucketsView(u).map((b) => b.share), ["0%", "0%", "0%"]);
  }
  assert.equal(Core.slotUsageSummary(Core.parseSlotUsageLines("")), "n/d");
  assert.equal(Core.slotUsageSummary(Core.parseSlotUsageLines("# nodata")), "n/d");
  assert.equal(Core.slotUsageSummary(Core.parseSlotUsageLines("garbage")), "n/d");
  // an ok status with zero tokens still renders n/d, not "0% ..."
  assert.equal(Core.slotUsageSummary(Core.readSlotUsage({
    status: "ok", total: 0, buckets: [{ key: "search", tokens: 0 }],
  })), "n/d");
});

test("slot usage sessions map normalizes and rejects unknown buckets", () => {
  const u = Core.readSlotUsage({
    status: "ok", total: 10, buckets: [],
    sessions: {
      s1: { agent: "build", slot: "coding", bucket: "coding" },
      s2: { agent: "x", slot: "y", bucket: "bogus" },
    },
  });
  assert.equal(u.sessions.s1.agent, "build");
  assert.equal(u.sessions.s1.slot, "coding");
  assert.equal(u.sessions.s1.bucket, "coding");
  assert.equal(u.sessions.s2.bucket, "");
  const lines = Core.parseSlotUsageLines([
    "# slot-usage v1",
    "B|search|10|100",
    "A|s1|build|coding|coding",
  ].join("\n"));
  assert.equal(lines.sessions.s1.bucket, "coding");
});

test("instance label shows the live session buckets from the slot cache", () => {
  const t = new Core.TrayModel();
  t.applyUpdate(payload([
    sessionLine({ sid: "s1", project: "proj", cwd: "/w/proj", state: "working", activity: "modello" }),
    sessionLine({ sid: "s2", project: "proj", cwd: "/w/proj", state: "shell", activity: "shell" }),
  ]), NOW);
  t.recompute(NOW, 25);
  const [inst] = t.instanceList();
  assert.equal(t.instanceLabel(inst), "proj - sta lavorando (modello) - 2 sessioni");

  const usage = Core.readSlotUsage({
    status: "ok", total: 100, buckets: [],
    sessions: {
      s1: { agent: "build", slot: "coding", bucket: "coding" },
      s2: { agent: "plan", slot: "search", bucket: "search" },
    },
  });
  assert.equal(Core.instanceSlotText(inst, usage), "search, coding");
  assert.equal(t.instanceLabel(inst, usage),
    "proj - sta lavorando (search, coding \u00b7 modello) - 2 sessioni");

  // an idle session does not contribute its bucket; a missing one is ignored
  t.applyUpdate(payload([
    sessionLine({ sid: "s1", project: "proj", cwd: "/w/proj", state: "working", activity: "modello" }),
    sessionLine({ sid: "s2", project: "proj", cwd: "/w/proj", state: "idle", activity: "" }),
    sessionLine({ sid: "s3", project: "proj", cwd: "/w/proj", state: "idle", activity: "" }),
  ]), NOW + 1000);
  t.recompute(NOW + 1000, 25);
  const [inst2] = t.instanceList();
  assert.equal(t.instanceLabel(inst2, usage),
    "proj - sta lavorando (coding \u00b7 modello) - 3 sessioni");
  assert.equal(t.instanceLabel(inst2, Core.emptySlotUsage()),
    "proj - sta lavorando (modello) - 3 sessioni");
});

test("slot helpers: labels, primary slots and short model names", () => {
  assert.equal(Core.slotBucketLabel("search"), "search");
  assert.equal(Core.slotBucketLabel("coding"), "coding");
  assert.equal(Core.slotBucketLabel("review"), "code review");
  assert.equal(Core.slotBucketLabel("nope"), "nope");
  assert.equal(Core.slotPrimarySlot("search"), "search");
  assert.equal(Core.slotPrimarySlot("coding"), "coding");
  assert.equal(Core.slotPrimarySlot("review"), "review");
  assert.equal(Core.slotPrimarySlot("nope"), "");
  assert.equal(Core.shortModel("opencode/hy4-flash-free"), "hy4-flash-free");
  assert.equal(Core.shortModel("openrouter/tencent/hy4-flash"), "tencent/hy4-flash");
  assert.equal(Core.shortModel("plain"), "plain");
  assert.equal(Core.shortModel(""), "");
  assert.equal(Core.slotTierLabel("opencode"), "free OpenCode");
  assert.equal(Core.slotTierLabel("openrouter"), "OpenRouter");
  assert.equal(Core.slotTierLabel("x"), "non configurato");
  assert.deepEqual(Core.SLOT_BUCKETS.map((b) => b.key), ["search", "coding", "review"]);
  assert.deepEqual(Core.SLOT_BUCKETS[1].slots, ["coding", "coding-fast", "coding-hard"]);
  assert.deepEqual(Core.SLOT_BUCKETS[2].slots, ["review", "review-final"]);
});
