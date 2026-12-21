// Tests for gnome-extension/tools/model-routing-log.py on the synthetic
// fixture in tests/tools/make-slot-usage-db.py: used vs expected model per
// slot, normalization of routing refs, --limit/--all, missing DB/table,
// NULL timestamps, config fallback and URI-safe paths.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HELPER = path.join(ROOT, "gnome-extension", "tools", "model-routing-log.py");
const MAKER = path.join(ROOT, "tests", "tools", "make-slot-usage-db.py");
const hasPython = spawnSync("python3", ["-V"]).status === 0;
const TEMP_DIRS = [];

after(() => {
  for (const dir of TEMP_DIRS) fs.rmSync(dir, { recursive: true, force: true });
});

function fixture(prefix = "model-routing-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  TEMP_DIRS.push(dir);
  execFileSync("python3", [MAKER, dir], { stdio: "pipe" });
  return {
    dir,
    db: path.join(dir, "opencode.db"),
    config: path.join(dir, "opencode.jsonc"),
    routing: path.join(dir, "routing"),
  };
}

function runHelper(args) {
  return spawnSync("python3", [HELPER, ...args], { encoding: "utf8" });
}

function rowsOf(stdout) {
  return stdout.split("\n").filter((line) => line && !line.startsWith("#"));
}

function setActive(routing, tier) {
  const link = path.join(routing, "active");
  fs.unlinkSync(link);
  fs.symlinkSync(tier, link);
}

test("--all: used vs expected status per message (OK / DIVERSO / N/D)", { skip: !hasPython }, () => {
  const f = fixture();
  const res = runHelper([
    "--all", "--db", f.db, "--config", f.config, "--routing", f.routing,
  ]);
  assert.equal(res.status, 0, res.stderr);
  const lines = res.stdout.trim().split("\n");
  assert.match(lines[0], /^# model-routing log  tier=opencode  db=/);
  const rows = rowsOf(res.stdout);
  assert.equal(rows.length, 9);

  // build + hy4 -> expected coding in fixture is hy4 => OK
  assert.match(rows[0], /agent=build  slot=coding  bucket=coding  used=opencode\/hy4-flash-free  expected=opencode\/hy4-flash-free  tokens=420  OK$/);
  // build + mimo -> DIVERSO; plan/explore + hy4 -> OK
  assert.match(rows[1], /agent=build  slot=coding  bucket=coding  used=opencode\/mimo-v2\.6-flash-free  expected=opencode\/hy4-flash-free  tokens=280  DIVERSO$/);
  assert.match(rows[2], /agent=plan  slot=search  bucket=search  used=opencode\/hy4-flash-free  expected=opencode\/hy4-flash-free  tokens=300  OK$/);
  assert.match(rows[3], /agent=explore  slot=search  bucket=search  used=opencode\/hy4-flash-free  expected=opencode\/hy4-flash-free  tokens=300  OK$/);
  // unknown agent has no slot/expected => N/D (not crash)
  assert.match(rows[8], /agent=unknown-agent  slot=\?  bucket=\?  used=opencode\/hy4-flash-free  expected=n\/d  tokens=999  N\/D$/);
});

test("normalizes console-openrouter/... and opencode-... like Core.normalizeSlotModel", { skip: !hasPython }, () => {
  const f = fixture();
  setActive(f.routing, "openrouter");
  // openrouter routing files use console-openrouter/... in real installs
  fs.writeFileSync(path.join(f.routing, "openrouter", "search"), "console-openrouter/tencent/hy4-flash\n");
  fs.writeFileSync(path.join(f.routing, "openrouter", "coding"), "console-openrouter/xiaomi/mimo-v2.6-flash\n");
  const res = runHelper([
    "--all", "--db", f.db, "--config", f.config, "--routing", f.routing,
  ]);
  assert.equal(res.status, 0, res.stderr);
  const rows = rowsOf(res.stdout);
  // harness-auditor used openrouter/tencent/hy4-flash, expected console-openrouter/... -> OK
  assert.match(rows[5], /agent=harness-auditor  slot=search  bucket=search  used=openrouter\/tencent\/hy4-flash  expected=openrouter\/tencent\/hy4-flash  tokens=200  OK$/);
  // opencode-* provider prefix collapses to opencode/...
  fs.writeFileSync(path.join(f.routing, "openrouter", "search"), "opencode-go/hy4-flash-free\n");
  const res2 = runHelper([
    "--all", "--db", f.db, "--config", f.config, "--routing", f.routing,
  ]);
  assert.equal(res2.status, 0, res2.stderr);
  const rows2 = rowsOf(res2.stdout);
  assert.match(rows2[2], /used=opencode\/hy4-flash-free  expected=opencode\/hy4-flash-free  tokens=300  OK$/);
});

test("--limit: last N messages in chronological order", { skip: !hasPython }, () => {
  const f = fixture();
  const res = runHelper([
    "--limit", "2", "--db", f.db, "--config", f.config, "--routing", f.routing,
  ]);
  assert.equal(res.status, 0, res.stderr);
  const rows = rowsOf(res.stdout);
  assert.equal(rows.length, 2);
  assert.match(rows[0], /agent=review  slot=review/);
  assert.match(rows[1], /agent=unknown-agent  slot=\?/);
});

test("config missing: falls back to the static agent -> slot map", { skip: !hasPython }, () => {
  const f = fixture();
  const res = runHelper([
    "--all", "--db", f.db, "--config", path.join(f.dir, "missing.jsonc"),
    "--routing", f.routing,
  ]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stderr, /config non leggibile/);
  const rows = rowsOf(res.stdout);
  assert.match(rows[1], /agent=build  slot=coding  bucket=coding/);
  assert.match(rows[2], /agent=plan  slot=search  bucket=search/);
});

test("missing DB and missing table: clean error, no stack trace", { skip: !hasPython }, () => {
  const f = fixture();
  const missing = runHelper([
    "--all", "--db", path.join(f.dir, "nope.db"), "--config", f.config,
    "--routing", f.routing,
  ]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /database non trovato/);
  assert.doesNotMatch(missing.stderr, /Traceback/);

  const empty = path.join(f.dir, "empty.db");
  const made = spawnSync("python3", ["-c", "import sqlite3,sys; sqlite3.connect(sys.argv[1]).close()", empty], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  const noTable = runHelper([
    "--all", "--db", empty, "--config", f.config, "--routing", f.routing,
  ]);
  assert.equal(noTable.status, 1);
  assert.match(noTable.stderr, /query fallita/);
  assert.doesNotMatch(noTable.stderr, /Traceback/);
});

test("NULL time_created does not crash (stamp '?')", { skip: !hasPython }, () => {
  const f = fixture();
  const res = spawnSync("python3", [
    "-c",
    "import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute(\"UPDATE session_message SET time_created=NULL WHERE id='msg-08'\"); c.commit(); c.close()",
    f.db,
  ], { encoding: "utf8" });
  assert.equal(res.status, 0, res.stderr);
  const out = runHelper([
    "--all", "--db", f.db, "--config", f.config, "--routing", f.routing,
  ]);
  assert.equal(out.status, 0, out.stderr);
  const rows = rowsOf(out.stdout);
  assert.equal(rows.length, 9);
  const nullRow = rows.find((line) => line.includes("agent=unknown-agent "));
  assert.ok(nullRow, "unknown-agent row missing");
  assert.match(nullRow, /^\?  ses-1  agent=unknown-agent /);
  assert.doesNotMatch(out.stderr, /Traceback/);
});

test("DB path containing ? and # is opened via a quoted file URI", { skip: !hasPython }, () => {
  const f = fixture("model-routing-#?");
  const res = runHelper([
    "--limit", "1", "--db", f.db, "--config", f.config, "--routing", f.routing,
  ]);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(rowsOf(res.stdout).length, 1);
});

test("--follow: emits new messages and reloads on tier change", { skip: !hasPython }, async () => {
  const f = fixture();
  const child = spawn("python3", [
    HELPER, "--follow", "--interval", "0.1", "--limit", "0",
    "--db", f.db, "--config", f.config, "--routing", f.routing,
  ], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { out += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { err += chunk; });
  const waitFor = async (re) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (re.test(out)) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`timeout waiting for ${re}\nstdout:\n${out}\nstderr:\n${err}`);
  };
  const addMessage = (index, agent, provider, model) => {
    const snippet = [
      "import json, sqlite3, sys, time",
      "db, index, agent, provider, model = sys.argv[1:6]",
      "payload = {'agent': agent, 'model': {'providerID': provider, 'id': model},",
      "  'tokens': {'input': 10, 'output': 0, 'reasoning': 0, 'cache': {'read': 0, 'write': 0}}}",
      "con = sqlite3.connect(db)",
      "con.execute('INSERT INTO session_message VALUES (?,?,?,?,?,?,?)',",
      "  ('follow-' + index, 'ses-1', 'assistant', 100 + int(index),",
      "   int(time.time() * 1000), 0, json.dumps(payload)))",
      "con.commit(); con.close()",
    ].join("\n");
    const res = spawnSync("python3", ["-c", snippet, f.db, String(index), agent, provider, model], { encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr);
  };
  try {
    await waitFor(/# model-routing log  tier=opencode/);
    addMessage(1, "build", "opencode", "hy4-flash-free");
    await waitFor(/agent=build  slot=coding  bucket=coding  used=opencode\/hy4-flash-free  expected=opencode\/hy4-flash-free  tokens=10  OK/);

    setActive(f.routing, "openrouter");
    fs.writeFileSync(path.join(f.routing, "openrouter", "coding"), "console-openrouter/xiaomi/mimo-v2.6-flash\n");
    addMessage(2, "build", "openrouter", "xiaomi/mimo-v2.6-flash");
    await waitFor(/tier=openrouter/);
    await waitFor(/agent=build  slot=coding  bucket=coding  used=openrouter\/xiaomi\/mimo-v2\.6-flash  expected=openrouter\/xiaomi\/mimo-v2\.6-flash  tokens=10  OK/);
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolve) => {
      const timer = setTimeout(() => { child.kill("SIGKILL"); resolve(); }, 1000);
      child.once("close", () => { clearTimeout(timer); resolve(); });
    });
  }
});
