/* opencode-tray - KDE Plasma frontend controller.
 *
 * main.qml is only Plasma glue (icon, popup, file IO through
 * Plasma5Support): every decision - state freshness, cost model, settings,
 * autostart - lives here so qmltestrunner can exercise it headless.
 *
 * The aggregation model is the same core.mjs used by the GNOME extension
 * (copied from gnome-extension/lib/core.js at install time): no logic is
 * duplicated between the two Linux frontends.
 */

import * as Core from "./core.mjs";

// Single quote for bash: the only quoting the generated commands rely on.
export function shellQuote(text) {
  return "'" + String(text).replace(/'/g, "'\\''") + "'";
}

// file:///a/b -> /a/b (QML gives file URLs, the shell needs paths).
export function fileUrlToPath(url) {
  let s = String(url || "");
  if (s.indexOf("file://") === 0) s = s.slice("file://".length);
  return decodeURIComponent(s);
}

// Paths shared with the GNOME port and the Windows tray (same settings,
// same cost files); env overrides are used by the tests only.
export function trayPaths(home, env) {
  const e = env || {};
  const h = String(home || "").replace(/\/+$/, "");
  const configDir = e.OPENCODE_TRAY_CONFIG_DIR || h + "/.config/opencode-tray";
  const opencodeConfigDir = h + "/.config/opencode";
  const routingDir = opencodeConfigDir + "/routing";
  return {
    home: h,
    stateFile: e.OPENCODE_TRAY_STATE_FILE || "/tmp/opencode-tray-state.json",
    configDir: configDir,
    settingsFile: configDir + "/settings.json",
    totalsFile: configDir + "/cost-totals.json",
    baseFile: configDir + "/cost-base.json",
    reportFile: configDir + "/cost-report.txt",
    logFile: configDir + "/tray.log",
    autostartFile: h + "/.config/autostart/opencode-tray.desktop",
    opencodeConfigDir: opencodeConfigDir,
    routingDir: routingDir,
    activeTierLink: routingDir + "/active",
    ocTierScript: h + "/.local/bin/oc-tier",
  };
}

// bash commands used by the QML DataSource (engine "executable").
export function readCommand(path) {
  return "cat " + shellQuote(path);
}

export function writeCommand(path, text) {
  return "bash -c " + shellQuote("printf %s " + shellQuote(text) + " > " + shellQuote(path));
}

// Reads the tier symlink: stdout is the raw link target (empty if missing).
export function readTierCommand(activeTierLink) {
  return "bash -c " + shellQuote("readlink " + shellQuote(activeTierLink) + " 2>/dev/null || true");
}

// Switches the OpenCode routing tier (solo OpenCode / OpenRouter / complete free).
// Uses ~/.local/bin/oc-tier (symlink + opencode reload) when executable;
// otherwise flips the symlink itself and calls `opencode reload`.
export function setTierCommand(paths, tier) {
  const target = Core.tierFromLink(tier);
  if (!target) return "true";
  const nextDir = paths.routingDir + "/" + target;
  // Plasma's PATH lacks the user bins where opencode/oc-tier live: add them
  // or oc-tier flips the symlink without being able to reload OpenCode.
  const userBins = paths.home + "/.opencode/bin:" + paths.home + "/.local/bin";
  const inner = [
    `[ -d ${shellQuote(nextDir)} ] || exit 1;`,
    `export PATH=${shellQuote(userBins)}:"$PATH";`,
    `if [ -x ${shellQuote(paths.ocTierScript)} ]; then ${shellQuote(paths.ocTierScript)} ${shellQuote(target)};`,
    `else ln -sfn ${shellQuote(target)} ${shellQuote(paths.activeTierLink)} &&`,
    `(command -v opencode >/dev/null 2>&1 && opencode reload || true); fi`,
  ].join(" ");
  return "bash -c " + shellQuote(inner);
}

// "Modelli per slot": JSON cache written by the shared helper
// (gnome-extension/tools/slot-usage.py, staged into contents/scripts).
export function slotUsageFile(paths) {
  return paths.configDir + "/slot-usage.json";
}

export function slotUsageReportCommand(scriptPath, outPath) {
  const inner = "timeout 10s python3 " + shellQuote(scriptPath) + " report --out " + shellQuote(outPath);
  return "bash -c " + shellQuote(inner);
}

export function slotUsageSetCommand(scriptPath, tier, slot, model) {
  const inner = "timeout 30s python3 " + shellQuote(scriptPath) + " set " + shellQuote(tier) + " " +
    shellQuote(slot) + " " + shellQuote(model);
  return "bash -c " + shellQuote(inner);
}

// Signature (mtime + size) of the JSON cache: the UI skips the read/parse when
// it did not change.
export function slotUsageStampCommand(path) {
  const inner = "stat -c '%Y:%s' " + shellQuote(path) + " 2>/dev/null || true";
  return "bash -c " + shellQuote(inner);
}

export function removeCommand(path) {
  return "rm -f " + shellQuote(path);
}

export function appendLogCommand(path, message) {
  const stamp = new Date().toISOString().replace("T", " ").slice(0, 19);
  const line = stamp + "  " + String(message) + "\n";
  return "bash -c " + shellQuote("printf %s " + shellQuote(line) + " >> " + shellQuote(path));
}

// Same .desktop entry the GNOME extension writes: starts the listener with
// the session. Exec is a shell so the listener can detach.
export function autostartText(listenerPath) {
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Name=OpenCode Tray",
    'Exec=bash -c "python3 ' + shellQuote(listenerPath) + ' &"',
    "Hidden=false",
    "X-GNOME-Autostart-enabled=true",
    "",
  ].join("\n");
}

// Asset name for a state: icon-idle / icon-working / icon-attention / icon-quota.
export function iconForState(state) {
  return "icon-" + Core.normalizeState(state);
}

export class TrayController {
  constructor(options) {
    const o = options || {};
    this.paths = o.paths || trayPaths(o.homeDir || "", {});
    this.homeDir = o.homeDir || "";
    this.now = typeof o.now === "function" ? o.now : () => Date.now();
    this.model = new Core.TrayModel({ homeDir: o.homeDir || "" });
    this.settings = Core.parseSettings({});
    this.rawSettings = {};
    this.aggregate = { state: "idle", reason: "" };
    this.savedTotals = "";
    this.tier = "";
    this.slotUsage = Core.readSlotUsage(null);
  }

  parseJson(text) {
    try {
      return JSON.parse(text);
    } catch (e) {
      return null;
    }
  }

  // Routing tier from the active symlink raw text.
  applyTierText(text) {
    this.tier = Core.tierFromLink(text);
    return this.tier;
  }

  tierConfigured() {
    return !!Core.tierFromLink(this.tier);
  }

  tierLabel() {
    return Core.tierLabel(this.tier);
  }

  tierReadCommand() {
    return readTierCommand(this.paths.activeTierLink);
  }

  // One entry per selectable tier, already labeled for the radio group.
  tierOptions() {
    const out = [];
    for (const tier of Core.ROUTING_TIERS) out.push({tier, label: Core.tierLabel(tier)});
    return out;
  }

  tierSetCommand(tier) {
    return setTierCommand(this.paths, tier);
  }

  // "Modelli per slot": usage share per bucket + clickable model choices.
  slotUsageFile() {
    return slotUsageFile(this.paths);
  }

  slotRefreshCommand(scriptPath) {
    return slotUsageReportCommand(scriptPath, slotUsageFile(this.paths));
  }

  slotSetCommand(scriptPath, tier, slot, model) {
    return slotUsageSetCommand(scriptPath, tier, slot, model);
  }

  slotStampCommand() {
    return slotUsageStampCommand(slotUsageFile(this.paths));
  }

  applySlotUsageText(text) {
    this.slotUsage = Core.readSlotUsage(this.parseJson(text));
    return this.slotUsage;
  }

  slotUsageSummary() {
    return Core.slotUsageSummary(this.slotUsage);
  }

  slotBuckets() {
    return Core.slotBucketsView(this.slotUsage);
  }

  loadSettingsText(text) {
    this.rawSettings = this.parseJson(text) || {};
    this.settings = Core.parseSettings(this.rawSettings);
    return this.settings;
  }

  loadBasesText(text) {
    const obj = this.parseJson(text);
    if (obj) this.model.loadBasesJSON(obj);
  }

  loadTotalsText(text) {
    const obj = this.parseJson(text);
    if (obj) this.model.loadTotalsJSON(obj);
    this.savedTotals = JSON.stringify(this.model.toTotalsJSON());
  }

  /* Applies the raw text of the listener state file.
   * A payload older than heartbeatTimeoutSec is ignored: the file stays on
   * disk after opencode closes, exactly like the GNOME extension does.
   * Returns { changed, view }: changed means new tokens were accounted and
   * the totals should be persisted. */
  applyStateText(text) {
    const data = this.parseJson(text);
    if (!data || typeof data !== "object") return { changed: false, view: this.refresh() };
    const now = this.now();
    const d = Core.readStatePayload(data);
    const ts = d.ts;
    const fresh = ts === 0 || now - ts <= this.settings.heartbeatTimeoutSec * 1000;
    let changed = false;
    if (fresh) changed = this.model.applyUpdate(d, now);
    this.aggregate = this.model.recompute(now, this.settings.heartbeatTimeoutSec);
    return { changed, view: this.view() };
  }

  refresh() {
    this.aggregate = this.model.recompute(this.now(), this.settings.heartbeatTimeoutSec);
    return this.view();
  }

  // Everything the QML popup shows, as plain strings.
  view() {
    const agg = this.aggregate || { state: "idle", reason: "" };
    const instances = this.model.instanceList();
    return {
      state: Core.normalizeState(agg.state),
      reason: agg.reason || "",
      icon: iconForState(agg.state),
      statusLine: "stato: " + Core.stateLabel(agg.state) + " - " + this.model.liveCount() + " istanze opencode",
      costLine: "opencode: ca. " + Core.money(this.model.displayCost()),
      timeLine: Core.timingLabel(this.model.timing),
      instances: instances.map((inst) => this.model.instanceLabel(inst, this.slotUsage)),
    };
  }

  // Text to persist when something changed since the last save, else null.
  totalsTextIfChanged() {
    const text = JSON.stringify(this.model.toTotalsJSON());
    if (text === this.savedTotals) return null;
    this.savedTotals = text;
    return text;
  }

  resetCosts() {
    this.model.resetCosts();
    const totalsText = JSON.stringify(this.model.toTotalsJSON());
    this.savedTotals = totalsText;
    return {
      basesText: JSON.stringify(this.model.toBasesJSON()),
      totalsText: totalsText,
      view: this.view(),
    };
  }

  reportText() {
    return this.model.buildReport(this.now());
  }

  // Updates one setting and returns the JSON to write plus, for the
  // autostart switch, the desired autostart state (null = no side effect).
  setOption(key, value) {
    const raw = Object.assign({}, this.rawSettings);
    raw[key] = !!value;
    this.rawSettings = raw;
    this.settings = Core.parseSettings(raw);
    return {
      settingsText: JSON.stringify(raw, null, 2),
      autostart: key === "startWithSession" ? !!value : null,
    };
  }
}
