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

test("a subagent working in the home folder is purple but not an instance", async (t) => {
  const { tray, env, handlers } = await setup(t);
  await handlers.event(event("session.created", { sessionID: "parent", directory: env.home }));
  await handlers.event(event("session.created", {
    sessionID: "child",
    directory: env.home,
    parentID: "parent",
  }));
  await handlers.event(event("session.step.started", { sessionID: "child" }));
  const shell = await tray.next((p) => p.state === "shell");
  assert.equal(shell.sessions, "", "home sessions must not be listed as projects");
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
  // 9 session fields, then the models blob: a 2-field "@last" pseudo-record
  // (ignored by old readers) followed by the real 9-field model record.
  const fields = p.sessions.split("|");
  const blob = fields.slice(9).join("|");
  assert.match(blob, /^@last\|opencode\/minimax-m3,/);
  const records = blob.split(",").filter((r) => r.split("|").length === 9);
  assert.equal(records.length, 1);
  const model = records[0].split("|");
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

test("a running shell tool turns the tray purple (shell), then green again", async (t) => {
  const { tray, handlers } = await setup(t);
  await handlers.event(event("session.created", { sessionID: "s1", directory: "/work/proj" }));
  await handlers.event(event("session.step.started", { sessionID: "s1" }));
  await tray.next((p) => p.state === "working");

  await handlers["tool.execute.before"]({ tool: "shell", sessionID: "s1" });
  const shell = await tray.next((p) => p.state === "shell");
  assert.match(shell.sessions, /^s1\|proj\|\/work\/proj\|shell\|/m);

  await handlers["tool.execute.after"]({ tool: "shell", sessionID: "s1" });
  await tray.next((p) => p.state === "working");
});

test("a running subagent tool is purple, an edit tool stays green", async (t) => {
  const { tray, handlers } = await setup(t);
  await handlers.event(event("session.created", { sessionID: "s1", directory: "/work/proj" }));
  await handlers.event(event("session.step.started", { sessionID: "s1" }));
  await tray.next((p) => p.state === "working");

  await handlers["tool.execute.before"]({ tool: "subagent", sessionID: "s1" });
  await tray.next((p) => p.state === "shell");

  await handlers["tool.execute.after"]({ tool: "subagent", sessionID: "s1" });
  await tray.next((p) => p.state === "working" && p.reason === "modello");

  await handlers["tool.execute.before"]({ tool: "edit", sessionID: "s1" });
  const edit = await tray.next((p) => p.state === "working" && /\|edit\|/.test(p.sessions));
  assert.equal(edit.state, "working");
});

test("a child (subagent) session still working is purple even with model activity", async (t) => {
  const { tray, handlers } = await setup(t);
  await handlers.event(event("session.created", { sessionID: "parent", directory: "/work/proj" }));
  await handlers.event(event("session.created", {
    sessionID: "child",
    info: { parentID: "parent", location: { directory: "/work/proj" } },
  }));
  // the child session's own model steps look like normal work, but the
  // session is a subagent: purple while it is still working
  await handlers.event(event("session.step.started", { sessionID: "child" }));
  const shell = await tray.next((p) => p.state === "shell");
  assert.match(shell.sessions, /^child\|proj\|\/work\/proj\|shell\|/m);
});

test("green beats purple across sessions, but attention beats both", async (t) => {
  const { tray, handlers } = await setup(t);
  await handlers.event(event("session.created", { sessionID: "s1", directory: "/work/proj" }));
  await handlers.event(event("session.created", { sessionID: "s2", directory: "/work/other" }));
  await handlers.event(event("session.step.started", { sessionID: "s1" }));
  await tray.next((p) => p.state === "working");

  // s2 runs a shell (purple per-session) but s1's model is working: green wins
  await handlers["tool.execute.before"]({ tool: "bash", sessionID: "s2" });
  handlers.__heartbeat();
  const green = await tray.next((p) => p.state === "working" && /\|shell\|/.test(p.sessions));
  assert.match(green.sessions, /^s2\|other\|\/work\/other\|shell\|/m);

  await handlers.event(event("permission.asked", { sessionID: "s2" }));
  await tray.next((p) => p.state === "attention");
});

test("a background shell keeps the tray purple after the turn ends", async (t) => {
  const { tray, handlers } = await setup(t);
  await handlers.event(event("session.created", { sessionID: "s1", directory: "/work/proj" }));
  await handlers.event(event("session.step.started", { sessionID: "s1" }));
  await tray.next((p) => p.state === "working");

  const part = (state) => ({
    sessionID: "s1",
    part: {
      id: "call1", type: "tool", tool: "shell", sessionID: "s1",
      state,
    },
  });

  // a foreground shell part that completes normally never turns purple
  await handlers.event(event("message.part.updated", part({
    status: "completed", input: { command: "ls" }, metadata: { status: "completed", exit: 0 },
  })));
  await tray.expectNo((p) => p.state === "shell", 150);

  // background shell: the tool part completes at once, metadata still running
  await handlers.event(event("message.part.updated", part({
    status: "completed",
    input: { command: "sleep 60", background: true },
    metadata: { status: "running" },
  })));
  await tray.next((p) => p.state === "shell");

  // turn ends while the shell is still running: still purple, not idle
  await handlers.event(event("session.idle", { sessionID: "s1" }));
  const still = await tray.next((p) => p.state === "shell" && /\|idle\|/.test(p.sessions) === false);
  assert.match(still.sessions, /^s1\|proj\|\/work\/proj\|shell\|/m);

  // the shell exits: the part metadata completes and purple clears
  await handlers.event(event("message.part.updated", part({
    status: "completed",
    input: { command: "sleep 60", background: true },
    metadata: { status: "completed", exit: 0 },
  })));
  const idle = await tray.next((p) => p.state === "idle");
  assert.match(idle.sessions, /^s1\|proj\|\/work\/proj\|idle\|/m);
});

test("shell.created/exited events turn the tray purple until the shell exits", async (t) => {
  const { tray, handlers } = await setup(t);
  await handlers.event(event("session.created", { sessionID: "s1", directory: "/work/proj" }));

  // real opencode shape: sessionID only inside info.metadata on created,
  // and exited/deleted carry just {"id": ...} (owner learned at created)
  await handlers.event(event("shell.created", {
    info: { id: "sh1", status: "running", metadata: { sessionID: "s1" } },
  }));
  const shell = await tray.next((p) => p.state === "shell");
  assert.match(shell.sessions, /^s1\|proj\|\/work\/proj\|shell\|/m);

  await handlers.event(event("shell.exited", { id: "sh1" }));
  await tray.next((p) => p.state === "idle");
});

test("two plugin instances sharing one config agree on background shells", async (t) => {
  // opencode loads several plugin instances in the serve process (one per
  // client/workspace). An instance started after shell.created must still
  // report the session as purple, not overwrite it with an idle view.
  const env = pluginEnv();
  const trayA = await startMockTray();
  const trayB = await startMockTray();
  const modA = await loadPlugin({ port: trayA.port, appdata: env.appdata, home: env.home });
  const handlersA = await startPlugin(modA, { captureHeartbeat: true });
  const modB = await loadPlugin({ port: trayB.port, appdata: env.appdata, home: env.home });
  const handlersB = await startPlugin(modB, { captureHeartbeat: true });
  t.after(async () => {
    for (const h of [handlersB, handlersA]) {
      try { h.dispose?.() } catch {}
    }
    await trayB.close();
    await trayA.close();
  });

  await handlersA.event(event("session.created", { sessionID: "s1", directory: "/work/proj" }));
  await handlersA.event(event("shell.created", {
    info: { id: "sh1", status: "running", cwd: "/work/proj", metadata: { sessionID: "s1" } },
  }));
  await trayA.next((p) => p.state === "shell");

  // instance B never saw shell.created, but shares the bg-shell tracking
  await handlersB.event(event("session.created", { sessionID: "s1", directory: "/work/proj" }));
  handlersB.__heartbeat();
  const fromB = await trayB.next((p) => p.sessions && p.sessions.includes("s1|"));
  assert.match(fromB.sessions, /^s1\|proj\|\/work\/proj\|shell\|/m);

  // a fresh instance (plugin reload) that never saw ANY event for s1 seeds
  // the session from the shared bg-shell registry and reports it purple
  const trayC = await startMockTray();
  const modC = await loadPlugin({ port: trayC.port, appdata: env.appdata, home: env.home });
  const handlersC = await startPlugin(modC, { captureHeartbeat: true });
  t.after(async () => {
    try { handlersC.dispose?.() } catch {}
    await trayC.close();
  });
  const fromC = await trayC.next((p) => p.sessions && p.sessions.includes("s1|"));
  assert.match(fromC.sessions, /^s1\|proj\|\/work\/proj\|shell\|/m);
});
