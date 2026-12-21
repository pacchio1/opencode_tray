// End-to-end tests for gnome-extension/tools/slot-usage.py on a synthetic
// SQLite database (tests/tools/make-slot-usage-db.py): report lines, JSON
// cache, set mode and the "no database" path. No real data is touched.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import * as Core from "../gnome-extension/lib/core.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HELPER = path.join(ROOT, "gnome-extension", "tools", "slot-usage.py");
const MAKER = path.join(ROOT, "tests", "tools", "make-slot-usage-db.py");
const hasPython = spawnSync("python3", ["-V"]).status === 0;

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "slot-usage-"));
  execFileSync("python3", [MAKER, dir], { stdio: "pipe" });
  return {
    dir,
    db: path.join(dir, "opencode.db"),
    config: path.join(dir, "opencode.jsonc"),
    routing: path.join(dir, "routing"),
    out: path.join(dir, "slot-usage.json"),
  };
}

function runHelper(args) {
  return spawnSync("python3", [HELPER, ...args], { encoding: "utf8" });
}

test("report: 60/35/5 bucket shares, top-2 per tier and active slots", { skip: !hasPython }, () => {
  const f = fixture();
  const dbBefore = fs.statSync(f.db).mtimeMs;
  const res = runHelper([
    "report", "--db", f.db, "--config", f.config, "--routing", f.routing, "--out", f.out,
  ]);
  assert.equal(res.status, 0, res.stderr);
  const lines = res.stdout.trim().split("\n");
  assert.equal(lines[0], "# slot-usage v1");

  const buckets = lines.filter((l) => l.startsWith("B|"));
  assert.deepEqual(buckets, ["B|search|1200|60", "B|coding|700|35", "B|review|100|5"]);
  const sum = buckets.reduce((n, l) => n + Number(l.split("|")[3]), 0);
  assert.ok(Math.abs(sum - 100) <= 1, `sum ${sum}`);

  // top 2 per tier (free OpenCode): the 3rd model is not emitted
  const free = lines.filter((l) => l.startsWith("M|search|search|opencode|"));
  assert.deepEqual(free, [
    "M|search|search|opencode|opencode/hy4-flash-free|600|50",
    "M|search|search|opencode|opencode/minimax-m3.1-flash-free|300|25",
  ]);
  assert.ok(lines.includes("M|review|review|openrouter|openrouter/deepseek/deepseek-v4.1-flash-1214|100|100"));

  // unmapped agents stay out of the buckets and are reported apart
  assert.ok(lines.includes("O|unknown-agent|999"));
  assert.ok(lines.includes("A|ses-1|build|coding|coding"));
  assert.ok(lines.includes("A|ses-2|review|review|review"));
  assert.ok(lines.includes("A|ses-3|plan|search|search"));
  assert.ok(lines.includes("A|ses-4|unknown-agent||"));
  assert.ok(lines.includes("S|opencode|search|opencode/hy4-flash-free"));
  assert.ok(lines.includes("S|openrouter|search|openrouter/tencent/hy4-flash"));
  assert.ok(lines.includes("S|free|search|opencode/nemotron-3.5-lightning-free"));
  assert.equal(fs.statSync(f.db).mtimeMs, dbBefore, "report must not write the DB");

  // JSON cache and pipe lines normalize to the very same view
  const json = JSON.parse(fs.readFileSync(f.out, "utf8"));
  assert.equal(json.active.free.search, "opencode/nemotron-3.5-lightning-free");
  const fromJson = Core.readSlotUsage(json);
  const fromLines = Core.parseSlotUsageLines(res.stdout);
  assert.equal(Core.slotUsageSummary(fromJson), "60% search · 35% coding · 5% code review");
  assert.equal(Core.slotUsageSummary(fromLines), Core.slotUsageSummary(fromJson));
  assert.deepEqual(Core.slotBucketsView(fromJson), Core.slotBucketsView(fromLines));
  assert.equal(fromJson.sessions["ses-1"].bucket, "coding");
  assert.equal(fromJson.sessions["ses-2"].slot, "review");
  assert.equal(fromJson.sessions["ses-3"].bucket, "search");
  assert.equal(fromJson.sessions["ses-4"].bucket, "");
  assert.deepEqual(fromLines.sessions, fromJson.sessions);
});

test("actual model wins over the agent when routing maps it to one bucket", { skip: !hasPython }, () => {
  const f = fixture();
  // Make opencode/hy4-flash-free unique to search (it is also in coding and
  // review-final in the default fixture, where the agent decides).
  fs.writeFileSync(path.join(f.routing, "opencode", "coding"), "opencode/mimo-v2.6-flash-free\n");
  fs.writeFileSync(path.join(f.routing, "opencode", "review-final"), "opencode/subq-savant-1.4-free\n");
  // the complete-free profile must not change the historical attribution
  fs.writeFileSync(path.join(f.routing, "free", "coding"), "opencode/hy4-flash-free\n");
  const res = runHelper([
    "report", "--db", f.db, "--config", f.config, "--routing", f.routing, "--out", f.out,
  ]);
  assert.equal(res.status, 0, res.stderr);
  // build+hy4 (420) moves from coding to search; coding keeps only build+mimo (280)
  assert.ok(res.stdout.includes("B|search|1620|81"));
  assert.ok(res.stdout.includes("B|coding|280|14"));
  assert.ok(res.stdout.includes("B|review|100|5"));
  assert.ok(res.stdout.includes("M|search|search|opencode|opencode/hy4-flash-free|1020|63"));
  assert.ok(!res.stdout.includes("M|coding|coding|opencode|opencode/hy4-flash-free"));
  // the same rule applies to the live session bucket (session_v2.model)
  assert.ok(res.stdout.includes("A|ses-1|build|search|search"));
  assert.ok(res.stdout.includes("A|ses-2|review|review|review"));
  assert.ok(res.stdout.includes("A|ses-3|plan|search|search"));
  assert.ok(res.stdout.includes("A|ses-4|unknown-agent||"));
  assert.ok(res.stdout.includes("O|unknown-agent|999"));
  const json = JSON.parse(fs.readFileSync(f.out, "utf8"));
  assert.equal(json.sessions["ses-1"].bucket, "search");
});

test("agent -> slot mapping is derived from opencode.jsonc, not hardcoded", { skip: !hasPython }, () => {
  const f = fixture();
  const text = fs.readFileSync(f.config, "utf8");
  const moved = text.replace(
    /("build"\s*:\s*\{\s*"model"\s*:\s*"\{file:routing\/active\/)coding(\}"\s*\})/,
    "$1search$2"
  );
  assert.notEqual(moved, text);
  const alt = path.join(f.dir, "alt.jsonc");
  fs.writeFileSync(alt, moved);
  const res = runHelper(["report", "--db", f.db, "--config", alt, "--routing", f.routing]);
  assert.equal(res.status, 0, res.stderr);
  assert.ok(res.stdout.includes("B|coding|0|0"));
  assert.ok(res.stdout.includes("B|search|1900|95"));
  assert.ok(res.stdout.includes("B|review|100|5"));
});

test("set: writes only the chosen slot file and validates its arguments", { skip: !hasPython }, () => {
  const f = fixture();
  const target = path.join(f.routing, "opencode", "search");
  const otherTier = path.join(f.routing, "openrouter", "search");
  const otherSlot = path.join(f.routing, "opencode", "coding");

  const ok = runHelper([
    "set", "opencode", "search", "opencode/mimo-v2.6-flash-free", "--routing", f.routing, "--no-reload",
  ]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(fs.readFileSync(target, "utf8"), "opencode/mimo-v2.6-flash-free\n");
  assert.equal(fs.readFileSync(otherTier, "utf8"), "openrouter/tencent/hy4-flash\n");
  assert.equal(fs.readFileSync(otherSlot, "utf8"), "opencode/hy4-flash-free\n");

  // the complete-free profile is a writable tier too, isolated from the others
  const freeSlot = path.join(f.routing, "free", "search");
  const okFree = runHelper([
    "set", "free", "search", "opencode/subq-savant-1.4-free", "--routing", f.routing, "--no-reload",
  ]);
  assert.equal(okFree.status, 0, okFree.stderr);
  assert.equal(fs.readFileSync(freeSlot, "utf8"), "opencode/subq-savant-1.4-free\n");
  assert.equal(fs.readFileSync(target, "utf8"), "opencode/mimo-v2.6-flash-free\n");

  // invalid inputs: exit 2, file untouched
  for (const bad of [
    ["set", "opencode", "search", "bad model", "--routing", f.routing, "--no-reload"],
    ["set", "opencode", "search", "opencode/x\ny", "--routing", f.routing, "--no-reload"],
    ["set", "nope", "search", "opencode/x", "--routing", f.routing, "--no-reload"],
    ["set", "opencode", "nope", "opencode/x", "--routing", f.routing, "--no-reload"],
  ]) {
    assert.equal(runHelper(bad).status, 2, bad.join(" "));
  }
  assert.equal(fs.readFileSync(target, "utf8"), "opencode/mimo-v2.6-flash-free\n");

  const after = runHelper(["report", "--db", f.db, "--config", f.config, "--routing", f.routing]);
  assert.ok(after.stdout.includes("S|opencode|search|opencode/mimo-v2.6-flash-free"));
  assert.ok(after.stdout.includes("S|free|search|opencode/subq-savant-1.4-free"));
});

test("missing database -> nodata, never an exception", { skip: !hasPython }, () => {
  const f = fixture();
  const res = runHelper([
    "report", "--db", path.join(f.dir, "missing.db"), "--config", f.config,
    "--routing", f.routing, "--out", f.out,
  ]);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim(), "# nodata");
  const json = JSON.parse(fs.readFileSync(f.out, "utf8"));
  assert.equal(json.status, "nodata");
  assert.deepEqual(json.sessions, {});
  const usage = Core.readSlotUsage(json);
  assert.equal(Core.slotUsageSummary(usage), "n/d");
  assert.deepEqual(Core.slotBucketsView(usage).map((b) => b.share), ["0%", "0%", "0%"]);
  assert.deepEqual(usage.sessions, {});
});

test("missing session_v2 table -> report still works with no sessions", { skip: !hasPython }, () => {
  const f = fixture();
  execFileSync("python3", [
    "-c",
    "import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute('drop table session_v2'); c.commit()",
    f.db,
  ], { stdio: "pipe" });
  const res = runHelper([
    "report", "--db", f.db, "--config", f.config, "--routing", f.routing, "--out", f.out,
  ]);
  assert.equal(res.status, 0, res.stderr);
  assert.ok(res.stdout.includes("B|search|1200|60"));
  const json = JSON.parse(fs.readFileSync(f.out, "utf8"));
  assert.equal(json.status, "ok");
  assert.deepEqual(json.sessions, {});
});
