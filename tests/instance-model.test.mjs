// New-feature tests: the model in use in instance details and the OpenRouter
// provider-prefix normalization in the slot menu. Kept in a separate file so
// the already-frozen suites stay untouched.
import assert from "node:assert/strict";
import test from "node:test";

import * as Core from "../gnome-extension/lib/core.js";
import {
  event,
  loadPlugin,
  pluginEnv,
  startMockTray,
  startPlugin,
} from "./helpers/harness.mjs";

const REC1 = "opencode|hy4-flash-free|tencent/hy4-flash|100|10|0|0|0|0";
const REC2 = "opencode|mimo-v2.6-flash-free|xiaomi/mimo-v2.6-flash|50|5|0|0|0|0";

// Old protocol: 10 fields, the last one being the models blob. lastModel is a
// "@last|..." pseudo-record inside that blob, invisible to 9-field readers.
function line(sid, project, activity, lastModel = "", models = "", state = "working", reason = "") {
  const blob = (lastModel ? "@last|" + lastModel + (models ? "," : "") : "") + models;
  return [sid, project, "/home/u/" + project, state, reason, activity,
    0, 0, 0, blob].join("|");
}

// Mirrors the pre-feature parseModels: only records with exactly 9 fields.
function oldReaderRecords(blob) {
  return String(blob || "").split(",").filter((rec) => rec && rec.split("|").length === 9);
}

test("parseSessions extracts lastModel from the pseudo-record, with any number of model records", () => {
  const [fresh] = Core.parseSessions(line("s1", "proj", "modello", "console-openrouter/tencent/hy4-flash", REC1));
  assert.equal(fresh.lastModel, "console-openrouter/tencent/hy4-flash");
  assert.equal(fresh.models.size, 1);
  assert.equal(fresh.models.get("opencode/hy4-flash-free").input, 100);

  const [multi] = Core.parseSessions(line("s2", "proj", "modello", "opencode/hy4-flash-free", REC1 + "," + REC2));
  assert.equal(multi.lastModel, "opencode/hy4-flash-free");
  assert.equal(multi.models.size, 2);
  assert.equal(multi.models.get("opencode/mimo-v2.6-flash-free").output, 5,
    "the last real record must not be corrupted by the pseudo-record");

  const [onlyLast] = Core.parseSessions(line("s3", "proj", "modello", "openrouter/x/y"));
  assert.equal(onlyLast.lastModel, "openrouter/x/y");
  assert.equal(onlyLast.models.size, 0);

  const [old] = Core.parseSessions(line("s4", "proj", "modello", "", REC1));
  assert.equal(old.lastModel, "");
  assert.equal(old.models.size, 1);

  const [structured] = Core.parseSessions([{
    id: "s5", project: "proj", cwd: "/home/u/proj", state: "working",
    activity: "modello", lastModel: "opencode/hy4-flash-free",
  }]);
  assert.equal(structured.lastModel, "opencode/hy4-flash-free");
});

test("old readers skip the pseudo-record and keep every real model record", () => {
  const fresh = line("s1", "proj", "modello", "console-openrouter/tencent/hy4-flash", REC1 + "," + REC2);
  const blob = fresh.split("|").slice(9).join("|");
  assert.equal(oldReaderRecords(blob).length, 2);
  assert.ok(!oldReaderRecords(blob).some((rec) => rec.indexOf("@last|") === 0));
  const parsed = Core.parseModels(blob);
  assert.equal(parsed.size, 2, "parseModels must ignore the 2-field pseudo-record");
});

test("instanceLabel shows the model in use, including paid OpenRouter models", () => {
  const model = new Core.TrayModel({ homeDir: "/home/u" });
  model.applyUpdate({ sessions: line("s1", "proj", "modello", "console-openrouter/tencent/hy4-flash") }, 1000);
  model.recompute(1000);
  const inst = model.instanceList()[0];
  assert.equal(Core.instanceModelText(inst), "tencent/hy4-flash");
  assert.equal(model.instanceLabel(inst), "proj - sta lavorando (modello: tencent/hy4-flash)");

  // with a real tool activity the model is appended, not substituted
  model.applyUpdate({ sessions: line("s1", "proj", "edit", "opencode/hy4-flash-free") }, 1000);
  model.recompute(1000);
  assert.equal(model.instanceLabel(model.instanceList()[0]),
    "proj - sta lavorando (edit · modello: hy4-flash-free)");

  // the reason wins in attention/quota, but the model is still shown
  model.applyUpdate({
    sessions: line("s1", "proj", "modello", "openrouter/x/y", "", "attention", "opencode asks you for a response"),
  }, 1000);
  model.recompute(1000);
  assert.equal(model.instanceLabel(model.instanceList()[0]),
    "proj - in attesa (opencode asks you for a response · modello: x/y)");

  // several live sessions on different models: distinct names, in order
  const multi = new Core.TrayModel({ homeDir: "/home/u" });
  multi.applyUpdate({
    sessions: [
      line("a", "proj", "modello", "opencode/hy4-flash-free"),
      line("b", "proj", "modello", "console-openrouter/tencent/hy4-flash"),
      line("c", "proj", "modello", "opencode/hy4-flash-free"),
    ].join("\n"),
  }, 2000);
  multi.recompute(2000);
  assert.equal(Core.instanceModelText(multi.instanceList()[0]),
    "hy4-flash-free, tencent/hy4-flash");
});

test("OpenRouter routing prefix is normalized in labels and active check marks", () => {
  assert.equal(Core.normalizeSlotModel("console-openrouter/tencent/hy4-flash"),
    "openrouter/tencent/hy4-flash");
  assert.equal(Core.normalizeSlotModel("opencode-go/hy4-flash-free"), "opencode/hy4-flash-free");
  assert.equal(Core.shortModel("console-openrouter/tencent/hy4-flash"), "tencent/hy4-flash");

  const usage = Core.readSlotUsage({
    status: "ok", total: 100,
    buckets: [{
      key: "search", tokens: 100, slots: [],
      tiers: { opencode: { tokens: 60 }, openrouter: { tokens: 40 } },
      models: [
        { slot: "search", tier: "opencode", model: "opencode/hy4-flash-free", tokens: 60, share: 60 },
        { slot: "search", tier: "openrouter", model: "openrouter/tencent/hy4-flash", tokens: 40, share: 40 },
      ],
    }],
    active: {
      opencode: { search: "opencode/hy4-flash-free" },
      openrouter: { search: "console-openrouter/tencent/hy4-flash" },
    },
    sessions: {}, other: [],
  });
  const view = Core.slotBucketView(usage, "search");
  assert.equal(view.activeLines[0], "free OpenCode: hy4-flash-free");
  assert.equal(view.activeLines[1], "OpenRouter: tencent/hy4-flash");
  const paid = view.choices.find((c) => c.tier === "openrouter");
  assert.equal(paid.label, "OpenRouter: tencent/hy4-flash (40%)");
  assert.equal(paid.active, true, "the active paid model must carry the check mark");
});

test("plugin reports the last assistant model for every provider, OpenRouter included", async (t) => {
  const tray = await startMockTray();
  const env = pluginEnv();
  const mod = await loadPlugin({ port: tray.port, appdata: env.appdata, home: env.home });
  const handlers = await startPlugin(mod, { captureHeartbeat: true });
  t.after(async () => {
    try { handlers.dispose?.(); } catch {}
    await tray.close();
  });

  await handlers.event(event("session.created", { sessionID: "s1", directory: "/work/proj" }));
  await handlers.event(event("message.updated", {
    info: {
      id: "m1", role: "assistant", sessionID: "s1",
      providerID: "console-openrouter", modelID: "tencent/hy4-flash",
      path: { cwd: "/work/proj" },
    },
  }));
  await handlers.event(event("session.execution.started", { sessionID: "s1" }));
  const payload = await tray.next((p) => p.state === "working");
  assert.match(payload.sessions, /@last\|console-openrouter\/tencent\/hy4-flash$/);

  // a later user message must not overwrite the model in use
  await handlers.event(event("message.updated", {
    info: { id: "m2", role: "user", sessionID: "s1" },
  }));
  handlers.__heartbeat();
  await new Promise((r) => setTimeout(r, 30));
  const last = tray.payloads[tray.payloads.length - 1];
  assert.match(last.sessions, /@last\|console-openrouter\/tencent\/hy4-flash$/);
});
