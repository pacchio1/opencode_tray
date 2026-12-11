// End-to-end tests of the real plugin against a mock tray listener.
// These cover the protocol the GNOME extension consumes.
import assert from "node:assert/strict";
import test from "node:test";

import {
  event,
  fakeClock,
  loadPlugin,
  pluginEnv,
  startMockTray,
  startPlugin,
} from "./helpers/harness.mjs";

async function setup(t, { prices = null, captureHeartbeat = true } = {}) {
  const tray = await startMockTray();
  const env = pluginEnv({ prices });
  const mod = await loadPlugin({ port: tray.port, appdata: env.appdata, home: env.home });
  const handlers = await startPlugin(mod, { captureHeartbeat });
  t.after(async () => {
    try {
      handlers.dispose?.();
    } catch {}
    await tray.close();
  });
  return { tray, env, handlers };
}

test("plugin sends session lines with project, cwd and state", async (t) => {
  const { tray, handlers } = await setup(t);
  // session.created alone posts nothing: idle was already the sent state
  await handlers.event(event("session.created", { sessionID: "s1", directory: "/work/proj" }));
  await handlers.event(event("session.execution.started", { sessionID: "s1" }));
  const working = await tray.next((p) => p.state === "working");
  assert.match(working.sessions, /^s1\|proj\|\/work\/proj\|working\|/);
});

test("v2: the session directory comes from data.location.directory", async (t) => {
  const { tray, handlers } = await setup(t);
  // opencode 2.x session.created event: { data: { sessionID, location: { directory } } }
  await handlers.event(event("session.created", { sessionID: "s1", location: { directory: "/work/v2proj" } }));
  await handlers.event(event("session.execution.started", { sessionID: "s1" }));
  const working = await tray.next((p) => p.state === "working");
  assert.match(working.sessions, /^s1\|v2proj\|\/work\/v2proj\|working\|/);
});

test("v2: an existing session resolves its directory through the server", async (t) => {
  const tray = await startMockTray();
  const env = pluginEnv();
  const mod = await loadPlugin({ port: tray.port, appdata: env.appdata, home: env.home });
  const asked = [];
  const handlers = await mod.OpencodeTrayPlugin({
    resolveDirectory: async (sid) => {
      asked.push(sid);
      return "/work/lazy";
    },
  });
  t.after(async () => {
    try { handlers.dispose?.(); } catch {}
    await tray.close();
  });

  // nessun evento porta la cartella: la si chiede al server una sola volta
  await handlers.event(event("session.execution.started", { sessionID: "s1" }));
  const working = await tray.next((p) => p.state === "working");
  assert.match(working.sessions, /^s1\|lazy\|\/work\/lazy\|working\|/);
  await handlers.event(event("session.step.started", { sessionID: "s1" }));
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(asked, ["s1"], "la cartella di una sessione si chiede una volta sola");
});

test("a session launched from home is not reported as a project", async (t) => {  const { tray, env, handlers } = await setup(t);
  await handlers.event(event("session.created", { sessionID: "s1", directory: env.home }));
  await handlers.event(event("session.execution.started", { sessionID: "s1" }));

  const homePayload = await tray.next((p) => p.state === "working");
  assert.equal(homePayload.sessions, "", "home session must not be listed");

  // once a real project folder is known the session appears there
  await handlers.event(event("message.updated", {
    info: {
      id: "m1",
      role: "assistant",
      sessionID: "s1",
      providerID: "opencode",
      modelID: "minimax-m3",
      path: { cwd: "/work/real" },
    },
  }));
  handlers.__heartbeat();
  const real = await tray.next((p) => String(p.sessions || "").startsWith("s1|real|/work/real|"));
  assert.match(real.sessions, /^s1\|real\|\/work\/real\|working\|/);
});

test("quota state is held against immediate recovery events", async (t) => {
  const clock = fakeClock();
  t.after(() => clock.restore());
  const { tray, handlers } = await setup(t);

  await handlers.event(event("session.created", { sessionID: "s1", directory: "/work/proj" }));

  await handlers.event(event("session.error", {
    sessionID: "s1",
    error: { message: "Free usage limit reached: subscribe to OpenCode Go" },
  }));
  const quota = await tray.next((p) => p.state === "quota");
  assert.match(quota.reason, /credits exhausted/);

  // retry/step events arriving right after the error must not clear red
  await handlers.event(event("session.execution.started", { sessionID: "s1" }));
  await tray.expectNo((p) => p.state === "working", 200);

  clock.advance(31_000);
  await handlers.event(event("session.step.started", { sessionID: "s1" }));
  await tray.next((p) => p.state === "working");
});

test("an open permission keeps attention even while the model works", async (t) => {
  const { tray, handlers } = await setup(t);
  await handlers.event(event("session.created", { sessionID: "s1", directory: "/work/proj" }));

  await handlers.event(event("permission.asked", { sessionID: "s1" }));
  await tray.next((p) => p.state === "attention");

  await handlers.event(event("session.step.started", { sessionID: "s1" }));
  await tray.expectNo((p) => p.state === "working", 200);

  await handlers.event(event("permission.replied", { sessionID: "s1" }));
  await tray.next((p) => p.state === "working");
});

test("step tokens produce a 9-field model record with an estimated cost", async (t) => {
  const prices = {
    opencode: {
      models: {
        "minimax-m3": {
          cost: { input: 1, output: 2, cache_read: 0.1, cache_write: 0.2 },
        },
      },
    },
  };
  const { tray, handlers } = await setup(t, { prices });
  await handlers.event(event("session.created", { sessionID: "s1", directory: "/work/proj" }));

  await handlers.event(event("message.updated", {
    info: {
      id: "m1",
      role: "assistant",
      sessionID: "s1",
      providerID: "opencode",
      modelID: "minimax-m3",
      path: { cwd: "/work/proj" },
    },
  }));
  await handlers.event(event("message.part.updated", {
    part: {
      id: "p1",
      type: "step-finish",
      sessionID: "s1",
      messageID: "m1",
      tokens: { input: 1000, output: 100, reasoning: 0, cache: { read: 0, write: 0 } },
      cost: 0,
    },
  }));
  handlers.__heartbeat();

  const p = await tray.next((x) => String(x.sessions || "").includes("opencode|minimax-m3|"));
  // 9 session fields then the models blob (its own "|" separated records):
  // split without a limit gives 9 + 9 fields for one model, like the C# parser
  // which splits the session line with limit 10.
  const fields = p.sessions.split("|");
  assert.equal(fields.length, 18, "one model record of 9 fields after 9 session fields");
  const model = fields.slice(9);
  assert.equal(model.length, 9);
  assert.deepEqual(model.slice(0, 3), ["opencode", "minimax-m3", "minimax-m3"]);
  assert.equal(model[3], "1000");
  assert.equal(model[4], "100");
  assert.ok(Math.abs(Number(model[8]) - 0.0012) < 1e-9, `cost ${model[8]}`);
});

test("timing buckets split model, shell and edit time", async (t) => {
  const clock = fakeClock();
  t.after(() => clock.restore());
  const { tray, handlers } = await setup(t);
  await handlers.event(event("session.created", { sessionID: "s1", directory: "/work/proj" }));

  await handlers.event(event("session.step.started", { sessionID: "s1" })); // thinking
  clock.advance(1000);
  await handlers["tool.execute.before"]({ tool: "shell", sessionID: "s1" }); // command
  clock.advance(500);
  await handlers["tool.execute.after"]({ tool: "shell", sessionID: "s1" }); // thinking again
  clock.advance(200);
  await handlers["tool.execute.before"]({ tool: "edit", sessionID: "s1" }); // edit
  clock.advance(300);
  // close the edit interval, otherwise it is still open at heartbeat time
  await handlers["tool.execute.after"]({ tool: "edit", sessionID: "s1" });
  handlers.__heartbeat();

  const p = await tray.next((x) => {
    const [think, command, edit] = String(x.timing || "0|0|0").split("|").map(Number);
    return think >= 1000 && command >= 500 && edit >= 300;
  });
  const [think, command, edit] = p.timing.split("|").map(Number);
  assert.ok(think >= 1000, `thinking ${think}`);
  assert.ok(command >= 500, `command ${command}`);
  assert.ok(edit >= 300, `edit ${edit}`);
});
