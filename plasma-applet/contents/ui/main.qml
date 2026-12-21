/* opencode-tray - KDE Plasma 6 applet
 *
 * Bridge: plugin opencode-tray.js -> HTTP POST 127.0.0.1:47110
 *         -> python listener -> /tmp/opencode-tray-state.json
 *         -> this applet reads the file every 2s.
 *
 * This file is only the Plasma glue (popup, file IO, actions); the model and
 * every decision live in lib/tray.mjs + lib/core.mjs, shared with GNOME.
 *
 * States: idle (black) / working (green) / attention (yellow) / quota (red).
 */

import QtQuick
import org.kde.plasma.core as PlasmaCore
import org.kde.plasma.plasmoid
import org.kde.plasma.plasma5support as P5Support
import "../lib/core.mjs" as Core
import "../lib/tray.mjs" as Tray

PlasmoidItem {
    id: root

    // ---- view state (updated by poll()/refreshView) ----
    property string stateName: "idle"
    property string statusLine: "stato: nera, inattivo - 0 istanze opencode"
    property string costLine: "opencode: ca. 0.00 $"
    property string timeLine: "tempo: thinking 0% - comando 0% - edit 0%"
    property var instanceLabels: []
    property bool balloon: false
    property bool sound: false
    property bool flash: false
    property bool autostart: false
    property string tier: ""
    property string tierLabel: "non configurato"
    property bool tierAvailable: false
    property string slotUsageLine: "n/d"
    property var slotBuckets: []
    property string slotUsageStamp: ""
    property double lastSlotUsageAt: 0

    // ---- runtime ----
    property string home: ""
    property var paths: ({})
    property var controller: null
    property bool ready: false
    property string lastAlertState: "idle"

    readonly property string iconSource: Qt.resolvedUrl("../icons/" + Tray.iconForState(stateName) + ".svg")

    Plasmoid.icon: iconSource
    Plasmoid.status: PlasmaCore.Types.ActiveStatus
    toolTipMainText: "OpenCode Tray"
    toolTipSubText: statusLine + "\n" + costLine

    compactRepresentation: CompactRepresentation {
        iconSource: root.iconSource
        plasmoidItem: root
    }

    fullRepresentation: FullRepresentation {
        iconSource: root.iconSource
        statusLine: root.statusLine
        costLine: root.costLine
        timeLine: root.timeLine
        instanceLabels: root.instanceLabels
        balloon: root.balloon
        sound: root.sound
        flash: root.flash
        autostart: root.autostart
        tier: root.tier
        tierLabel: root.tierLabel
        tierAvailable: root.tierAvailable
        slotUsageLine: root.slotUsageLine
        slotBuckets: root.slotBuckets

        onResetRequested: root.resetCosts()
        onInfoRequested: root.infoCosts()
        onTierToggleRequested: function (freeTier) { root.toggleTier(freeTier); }
        onSlotModelRequested: function (tier, slot, model) { root.setSlotModel(tier, slot, model); }
        onOptionChanged: function (key, value) { root.setOption(key, value); }
        onOpenFolderRequested: function (which) { root.openFolder(which); }
        onExitRequested: root.exitApplet()
    }

    // File IO through the executable DataSource: QML cannot read local files
    // with XMLHttpRequest by default. One command per source, disconnected
    // as soon as its output arrives.
    P5Support.DataSource {
        id: io
        engine: "executable"
        connectedSources: []
        property var callbacks: ({})

        onNewData: function (source, data) {
            io.disconnectSource(source);
            const callback = io.callbacks[source];
            if (callback) {
                delete io.callbacks[source];
                callback(String(data["stdout"] !== undefined ? data["stdout"] : ""));
            }
        }

        function run(command, callback) {
            if (callback) callbacks[command] = callback;
            connectSource(command);
        }
    }

    Timer {
        id: pollTimer
        interval: 2000
        repeat: true
        running: root.ready
        onTriggered: root.poll()
    }

    Component.onCompleted: {
        io.run("bash -c " + Tray.shellQuote('printf %s "$HOME"'), function (text) {
            root.home = String(text).trim();
            root.initAfterHome();
        });
    }

    function readText(path, callback) {
        io.run(Tray.readCommand(path), callback);
    }

    function writeText(path, text) {
        io.run(Tray.writeCommand(path, text));
    }

    // Settings, then bases, then totals, then start polling: each read is
    // asynchronous, so the order matters.
    function initAfterHome() {
        root.paths = Tray.trayPaths(root.home, ({}));
        root.controller = new Tray.TrayController({ homeDir: root.home, paths: root.paths });
        root.refreshTier();
        readText(root.paths.settingsFile, function (text) {
            root.controller.loadSettingsText(text);
            root.syncSettings();
            readText(root.paths.baseFile, function (baseText) {
                root.controller.loadBasesText(baseText);
                readText(root.paths.totalsFile, function (totalsText) {
                    root.controller.loadTotalsText(totalsText);
                    root.ready = true;
                    root.poll();
                });
            });
        });
    }

    function syncSettings() {
        root.balloon = root.controller.settings.balloon;
        root.sound = root.controller.settings.sound;
        root.flash = root.controller.settings.flash;
        root.autostart = root.controller.settings.startWithSession;
    }

    function refreshView(view) {
        if (!view) return;
        root.stateName = view.state;
        root.statusLine = view.statusLine;
        root.costLine = view.costLine;
        root.timeLine = view.timeLine;
        root.instanceLabels = view.instances;
    }

    // Routing tier (free OpenCode <-> OpenRouter): symlink target under
    // ~/.config/opencode/routing/active. Refreshed on init and every poll so
    // a switch made from the terminal (oc-tier) is reflected too.
    function refreshTier() {
        if (!root.controller) return;
        io.run(root.controller.tierReadCommand(), function (text) {
            root.controller.applyTierText(text);
            root.tier = root.controller.tier;
            root.tierLabel = root.controller.tierLabel();
            root.tierAvailable = root.controller.tierConfigured();
        });
    }

    function toggleTier(freeTier) {
        if (!root.controller || !root.controller.tierConfigured()) return;
        if (root.controller.tier === "opencode" && freeTier) return;
        if (root.controller.tier === "openrouter" && !freeTier) return;
        io.run(root.controller.tierToggleCommand(), function () {
            root.refreshTier();
        });
    }

    function slotUsageScript() {
        return Tray.fileUrlToPath(Qt.resolvedUrl("../scripts/slot-usage.py"));
    }

    // "Modelli per slot": il report gira in background (executable DataSource)
    // al massimo ogni 30 s e all'apertura del popup; il menu legge il JSON.
    function refreshSlotUsage() {
        if (!root.controller) return;
        const now = Date.now();
        if (now - root.lastSlotUsageAt < 30000) return;
        root.lastSlotUsageAt = now;
        io.run(root.controller.slotRefreshCommand(root.slotUsageScript()), function () {
            io.run(root.controller.slotStampCommand(), function (stampText) {
                const stamp = String(stampText).trim();
                if (stamp && stamp === root.slotUsageStamp) return;
                readText(root.controller.slotUsageFile(), function (text) {
                    root.slotUsageStamp = stamp;
                    root.controller.applySlotUsageText(text);
                    root.slotUsageLine = root.controller.slotUsageSummary();
                    root.slotBuckets = root.controller.slotBuckets();
                    // the instance labels also use the session -> bucket map
                    root.refreshView(root.controller.view());
                });
            });
        });
    }

    function setSlotModel(tier, slot, model) {
        if (!root.controller) return;
        io.run(root.controller.slotSetCommand(root.slotUsageScript(), tier, slot, model), function () {
            root.lastSlotUsageAt = 0;
            root.refreshSlotUsage();
        });
    }

    onExpandedChanged: {
        if (expanded) {
            root.lastSlotUsageAt = 0;
            root.refreshSlotUsage();
        }
    }

    function poll() {
        if (!root.controller) return;
        root.refreshTier();
        root.refreshSlotUsage();
        readText(root.paths.stateFile, function (text) {
            const out = root.controller.applyStateText(text);
            root.refreshView(out.view);
            if (out.changed) {
                const totals = root.controller.totalsTextIfChanged();
                if (totals !== null) writeText(root.paths.totalsFile, totals);
            }
            root.alertIfNeeded(out.view);
        });
    }

    // Notification / sound only on the transition to attention, as on GNOME.
    function alertIfNeeded(view) {
        const was = root.lastAlertState;
        root.lastAlertState = view.state;
        if (view.state !== "attention" || was === "attention") return;
        const text = Core.alertText(view.reason);
        if (root.balloon) {
            io.run("bash -c " + Tray.shellQuote(
                "if command -v kdialog >/dev/null; then kdialog --title " + Tray.shellQuote("opencode - attenzione") +
                " --passivepopup " + Tray.shellQuote(text) + " 5; " +
                "elif command -v notify-send >/dev/null; then notify-send " + Tray.shellQuote("opencode - attenzione") +
                " " + Tray.shellQuote(text) + "; fi"));
        }
        if (root.sound) {
            io.run("bash -c " + Tray.shellQuote(
                "if command -v canberra-gtk-play >/dev/null; then canberra-gtk-play -i dialog-warning; " +
                "elif [ -f /usr/share/sounds/freedesktop/stereo/dialog-warning.oga ]; then " +
                "paplay /usr/share/sounds/freedesktop/stereo/dialog-warning.oga; fi"));
        }
        // flash intentionally has no visual effect (fixed colour), as on GNOME.
    }

    function resetCosts() {
        if (!root.controller) return;
        const out = root.controller.resetCosts();
        writeText(root.paths.baseFile, out.basesText);
        writeText(root.paths.totalsFile, out.totalsText);
        refreshView(out.view);
        io.run(Tray.appendLogCommand(root.paths.logFile, "conteggio costi azzerato"));
    }

    function infoCosts() {
        if (!root.controller) return;
        writeText(root.paths.reportFile, root.controller.reportText());
        const window = Tray.fileUrlToPath(Qt.resolvedUrl("../scripts/cost-info-window.py"));
        io.run("bash -c " + Tray.shellQuote(
            "python3 " + Tray.shellQuote(window) + " " + Tray.shellQuote(root.paths.reportFile) +
            " >/dev/null 2>&1 &"));
    }

    function openFolder(which) {
        let folder = root.paths.opencodeConfigDir;
        if (which === "extension") folder = Tray.fileUrlToPath(Qt.resolvedUrl(".."));
        else if (which === "tray") folder = root.paths.configDir;
        Qt.openUrlExternally("file://" + folder);
    }

    function setOption(key, value) {
        if (!root.controller) return;
        const out = root.controller.setOption(key, value);
        writeText(root.paths.settingsFile, out.settingsText);
        root.syncSettings();
        if (out.autostart !== null) {
            if (out.autostart) {
                const listener = Tray.fileUrlToPath(Qt.resolvedUrl("../scripts/listener/opencode-tray-listener.py"));
                writeText(root.paths.autostartFile, Tray.autostartText(listener));
            } else {
                io.run(Tray.removeCommand(root.paths.autostartFile));
            }
        }
    }

    // Same meaning as "Exit" on GNOME: take the indicator away.
    function exitApplet() {
        root.expanded = false;
        try {
            const action = Plasmoid.internalAction("remove");
            if (action) action.trigger();
        } catch (e) {
            // nessuna azione di rimozione disponibile: il popup resta chiuso
        }
    }
}
