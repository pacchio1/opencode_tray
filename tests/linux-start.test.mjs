// Tests for linux-start.sh with a sandboxed HOME and stubbed system commands:
// plasma restart freshness via the real process start time, --no-restart,
// KDE widget addition and GNOME disable+enable reload.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "linux-start.sh");
const TEMP_DIRS = [];

after(() => {
  for (const dir of TEMP_DIRS) fs.rmSync(dir, { recursive: true, force: true });
});

function writeExec(file, body) {
  fs.writeFileSync(file, body, { mode: 0o755 });
}

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linux-start-test-"));
  TEMP_DIRS.push(dir);
  const home = path.join(dir, "home");
  const bin = path.join(dir, "bin");
  const log = path.join(dir, "calls.log");
  const pidFile = path.join(dir, "pid");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(log, "");
  fs.writeFileSync(pidFile, `${process.pid}\n`);

  writeExec(path.join(bin, "ss"), `#!/bin/bash
echo "LISTEN 0 4096 127.0.0.1:47110 0.0.0.0:*"
`);
  writeExec(path.join(bin, "pgrep"), `#!/bin/bash
cat "$FAKE_PID_FILE"
`);
  writeExec(path.join(bin, "systemctl"), `#!/bin/bash
echo "systemctl $*" >> "$FAKE_CALL_LOG"
exit 0
`);
  writeExec(path.join(bin, "qdbus6"), `#!/bin/bash
echo "qdbus6 $*" >> "$FAKE_CALL_LOG"
if [[ "$*" == *evaluateScript* ]]; then
  echo present
fi
exit 0
`);
  writeExec(path.join(bin, "gnome-extensions"), `#!/bin/bash
echo "gnome-extensions $*" >> "$FAKE_CALL_LOG"
case "$1" in
  list) echo "opencode-tray@local"; echo "other@local" ;;
  info) echo "  State: ACTIVE" ;;
esac
exit 0
`);
  return { dir, home, bin, log, pidFile };
}

function runStart(sb, extraArgs = [], desktop = "KDE") {
  return spawnSync("bash", [SCRIPT, ...extraArgs], {
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: sb.home,
      PATH: `${sb.bin}:${process.env.PATH}`,
      FAKE_PID_FILE: sb.pidFile,
      FAKE_CALL_LOG: sb.log,
      XDG_CURRENT_DESKTOP: desktop,
      OPENCODE_TRAY_STATE_FILE: path.join(sb.dir, "state.json"),
    },
  });
}

function kdeFixture(sb, fileTime) {
  const plasmoid = path.join(sb.home, ".local", "share", "plasma", "plasmoids", "org.opencode.tray");
  const listener = path.join(plasmoid, "contents", "scripts", "listener", "opencode-tray-listener.py");
  const metadata = path.join(plasmoid, "metadata.json");
  const settings = path.join(sb.home, ".config", "opencode-tray", "settings.json");
  fs.mkdirSync(path.dirname(listener), { recursive: true });
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  fs.writeFileSync(listener, "#!/usr/bin/env python3\n");
  fs.writeFileSync(metadata, "{}\n");
  fs.writeFileSync(settings, JSON.stringify({ port: 47110 }));
  for (const file of [listener, metadata]) fs.utimesSync(file, fileTime, fileTime);
  return { plasmoid, listener, metadata, settings };
}

function gnomeFixture(sb) {
  const ext = path.join(sb.home, ".local", "share", "gnome-shell", "extensions", "opencode-tray@local");
  const listener = path.join(ext, "listener", "opencode-tray-listener.py");
  fs.mkdirSync(path.dirname(listener), { recursive: true });
  fs.writeFileSync(listener, "#!/usr/bin/env python3\n");
  return { ext, listener };
}

test("KDE: newer plasmoid triggers plasmashell restart", () => {
  const sb = sandbox();
  kdeFixture(sb, new Date(Date.now() + 5000));
  const res = runStart(sb);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const calls = fs.readFileSync(sb.log, "utf8");
  assert.match(calls, /systemctl --user restart plasma-plasmashell\.service/);
  assert.match(res.stdout, /riavvio plasmashell/);
  assert.match(res.stdout, /KDE widget already in the panel/);
});

test("KDE: --no-restart skips the plasmashell restart", () => {
  const sb = sandbox();
  kdeFixture(sb, new Date(Date.now() + 5000));
  const res = runStart(sb, ["--no-restart"]);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const calls = fs.readFileSync(sb.log, "utf8");
  assert.doesNotMatch(calls, /restart plasma-plasmashell/);
  assert.match(res.stdout, /salto il riavvio/);
});

test("KDE: older plasmoid does not restart plasmashell", () => {
  const sb = sandbox();
  kdeFixture(sb, new Date(Date.now() - 3600 * 1000));
  const res = runStart(sb);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const calls = fs.readFileSync(sb.log, "utf8");
  assert.doesNotMatch(calls, /restart plasma-plasmashell/);
});

test("GNOME: reloads (disable + enable) and waits for ACTIVE state", () => {
  const sb = sandbox();
  gnomeFixture(sb);
  const res = runStart(sb, [], "GNOME");
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const calls = fs.readFileSync(sb.log, "utf8");
  assert.match(calls, /gnome-extensions list --enabled/);
  assert.match(calls, /gnome-extensions disable opencode-tray@local/);
  assert.match(calls, /gnome-extensions enable opencode-tray@local/);
  assert.match(res.stdout, /GNOME extension active/);
});
