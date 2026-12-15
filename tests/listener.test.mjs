// End-to-end test of the Python listener: real process, real HTTP POSTs,
// real atomic state file. Skips when no Python 3 is available.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LISTENER = path.join(ROOT, "gnome-extension", "listener", "opencode-tray-listener.py");

function findPython() {
  const candidates = [
    process.env.PYTHON,
    "python3",
    "python",
    // Windows: the "py" launcher and the per-user install are often the only
    // working interpreters (the "python" on PATH can be the Store stub).
    "py",
    process.platform === "win32"
      ? path.join(process.env.LOCALAPPDATA || "", "Python", "bin", "python.exe")
      : null,
  ].filter(Boolean);
  for (const c of candidates) {
    const r = spawnSync(c, ["--version"], { encoding: "utf8" });
    const out = String(r.stdout || "") + String(r.stderr || "");
    if (r.status === 0 && /Python 3/.test(out)) return c;
  }
  return null;
}

const PYTHON = findPython();

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForServer(url, timeoutMs = 5000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await sleep(50);
  }
  throw new Error("listener did not start");
}

test("listener: valid POST is stored atomically, invalid ones are rejected", { skip: !PYTHON }, async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-listener-"));
  const stateFile = path.join(base, "nested", "opencode-tray-state.json");
  const port = await freePort();
  const child = spawn(PYTHON, [LISTENER], {
    env: {
      ...process.env,
      OPENCODE_TRAY_PORT: String(port),
      OPENCODE_TRAY_STATE_FILE: stateFile,
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (c) => (stderr += c.toString()));
  t.after(() => {
    try {
      child.kill();
    } catch {}
  });

  const url = `http://127.0.0.1:${port}/state`;
  await waitForServer(url);

  // first payload: the state file does not exist yet (nested dir)
  let res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ state: "working", sessions: "s1|p|/w/p|working", ts: 111 }),
  });
  assert.equal(res.status, 200);
  let saved = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  assert.equal(saved.state, "working");
  assert.equal(saved.ts, 111);
  assert.ok(saved.receivedAt > 0, "listener adds receivedAt");

  // invalid JSON -> 400 and the file is untouched
  res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{not json",
  });
  assert.equal(res.status, 400);
  assert.equal(JSON.parse(fs.readFileSync(stateFile, "utf8")).state, "working");

  // missing state -> 400 (same check as the Windows StateServer)
  res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ reason: "x" }),
  });
  assert.equal(res.status, 400);

  // second payload replaces the file
  res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ state: "attention", reason: "question", ts: 222 }),
  });
  assert.equal(res.status, 200);
  saved = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  assert.equal(saved.state, "attention");
  assert.equal(saved.reason, "question");

  // GET returns the current state for debugging
  const got = await (await fetch(url)).json();
  assert.equal(got.state, "attention");
  assert.equal(stderr.includes("Traceback"), false, stderr);
});

test("listener: concurrent POSTs do not race on the state file", { skip: !PYTHON }, async (t) => {
  // Regression: ThreadingTCPServer + a shared OUT+".tmp" made parallel
  // heartbeats (multiple opencode instances) fail with FileNotFoundError
  // on os.replace, dropping updates and flooding the log with tracebacks.
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-listener-storm-"));
  const stateFile = path.join(base, "opencode-tray-state.json");
  const port = await freePort();
  const child = spawn(PYTHON, [LISTENER], {
    env: {
      ...process.env,
      OPENCODE_TRAY_PORT: String(port),
      OPENCODE_TRAY_STATE_FILE: stateFile,
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (c) => (stderr += c.toString()));
  t.after(() => {
    try {
      child.kill();
    } catch {}
  });

  const url = `http://127.0.0.1:${port}/state`;
  await waitForServer(url);

  const N = 40;
  const results = await Promise.all(
    Array.from({ length: N }, (_, i) =>
      fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ state: "working", ts: 1000 + i }),
      }).then((r) => r.status)
    )
  );
  assert.deepEqual(results, Array(N).fill(200), "every concurrent POST must succeed");

  const saved = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  assert.equal(saved.state, "working");
  assert.ok(saved.ts >= 1000 && saved.ts < 1000 + N, "final file is a valid payload");
  assert.equal(stderr.includes("Traceback"), false, stderr);
  assert.equal(stderr.includes("ERRORE"), false, stderr);
});
