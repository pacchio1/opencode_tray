// Controller logic of the KDE plasmoid (tray.mjs) plus the shell commands it
// generates, executed for real through the same Plasma5Support DataSource the
// applet uses. Runs on the staged package, i.e. what gets installed.
import QtQuick
import QtTest
import org.kde.plasma.plasma5support as P5Support
import "../artifacts/plasmoid/contents/lib/tray.mjs" as Tray

TestCase {
    name: "TrayController"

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

    SignalSpy { id: ioSpy; target: io; signalName: "newData" }

    function payload(fields) {
        const f = fields || {};
        const session = [
            f.sid || "ses_1", f.project || "proj", f.cwd || "/home/user/proj",
            f.state || "working", f.reason || "", f.activity || "modello",
            f.cost24 || 0, f.cost7 || 0, f.firstAt || 0,
            (f.models || []).join(","),
        ].join("|");
        return JSON.stringify({
            state: f.state || "working", sessions: session, timing: "10|5|1", ts: f.ts || 0,
        });
    }

    function test_paths_and_helpers() {
        const p = Tray.trayPaths("/home/user", {});
        compare(p.stateFile, "/tmp/opencode-tray-state.json");
        compare(p.settingsFile, "/home/user/.config/opencode-tray/settings.json");
        compare(p.autostartFile, "/home/user/.config/autostart/opencode-tray.desktop");

        const q = Tray.trayPaths("/home/user", {
            OPENCODE_TRAY_STATE_FILE: "/tmp/s.json",
            OPENCODE_TRAY_CONFIG_DIR: "/tmp/conf",
        });
        compare(q.stateFile, "/tmp/s.json");
        compare(q.totalsFile, "/tmp/conf/cost-totals.json");

        compare(Tray.fileUrlToPath("file:///home/user/a%20b"), "/home/user/a b");
        compare(Tray.shellQuote("a'b"), "'a'\\''b'");
    }

    function test_autostart_text() {
        const text = Tray.autostartText("/opt/my dir/opencode-tray-listener.py");
        verify(text.indexOf("[Desktop Entry]") === 0);
        verify(text.indexOf("python3 '/opt/my dir/opencode-tray-listener.py'") !== -1);
        verify(text.indexOf("Exec=bash -c") !== -1);
    }

    function test_file_commands_roundtrip() {
        const file = "/tmp/opencode-tray-qml-test.txt";
        const content = "riga 1\nit's \"quoted\" àèì\n{ \"a\": 1 }";
        io.run(Tray.writeCommand(file, content));
        ioSpy.wait(3000);

        let readBack = null;
        io.run(Tray.readCommand(file), function (text) { readBack = text; });
        tryVerify(function () { return readBack !== null; }, 3000);
        compare(readBack, content);

        io.run(Tray.removeCommand(file));
        ioSpy.wait(3000);
        let gone = null;
        io.run(Tray.readCommand(file), function (text) { gone = text; });
        tryVerify(function () { return gone !== null; }, 3000);
        compare(gone, "");
    }

    function test_view_and_freshness() {
        let now = 1000000;
        const controller = new Tray.TrayController({
            homeDir: "/home/user",
            now: function () { return now; },
        });
        controller.loadSettingsText(JSON.stringify({ heartbeatTimeoutSec: 25 }));

        const models = ["opencode|minimax-m3|minimax-m3|1000|200|0|0|0|1"];
        const out = controller.applyStateText(payload({ ts: now - 1000, models: models }));
        compare(out.view.state, "working");
        compare(out.view.icon, "icon-working");
        compare(out.view.statusLine, "stato: verde, sta lavorando - 1 istanze opencode");
        compare(out.view.costLine, "opencode: ca. 1.00 $");
        compare(out.view.timeLine, "tempo: thinking 62% - comando 31% - edit 6%");
        compare(out.view.instances.length, 1);
        compare(out.view.instances[0], "proj - sta lavorando (modello)");
        verify(out.changed);

        // opencode closed: the file is still there but its timestamp is old
        now += 26000;
        const stale = controller.applyStateText(payload({ ts: now - 26000, models: models }));
        compare(stale.view.state, "idle");
        compare(stale.view.icon, "icon-idle");
    }

    function test_working_beats_shell_and_purple_alone_shows() {
        let now = 4000000;
        const controller = new Tray.TrayController({
            homeDir: "/home/user",
            now: function () { return now; },
        });
        const working = "s1|proj|/home/user/proj|working||modello|0|0|0|";
        const idle = "s1|proj|/home/user/proj|idle|||0|0|0|";
        const shell = "s2|other|/home/user/other|shell||shell|0|0|0|";
        // green beats purple when a model is working anywhere
        const text = JSON.stringify({
            state: "working", sessions: working + "\n" + shell, timing: "100|0|0", ts: now,
        });
        const out = controller.applyStateText(text);
        compare(out.view.state, "working");
        compare(out.view.icon, "icon-working");
        compare(out.view.statusLine, "stato: verde, sta lavorando - 2 istanze opencode");
        verify(out.view.instances.join("\n").indexOf("shell/subagent in esecuzione") !== -1);
        compare(Tray.iconForState("shell"), "icon-shell");

        // purple alone (no model working) still shows
        const text2 = JSON.stringify({
            state: "shell", sessions: idle + "\n" + shell, timing: "100|0|0", ts: now,
        });
        const out2 = controller.applyStateText(text2);
        compare(out2.view.state, "shell");
        compare(out2.view.icon, "icon-shell");
        compare(out2.view.statusLine, "stato: viola, shell/subagent in esecuzione - 2 istanze opencode");
    }

    function test_repeated_payload_not_double_counted() {
        let now = 2000000;
        const controller = new Tray.TrayController({
            homeDir: "/home/user",
            now: function () { return now; },
        });
        const models = ["opencode|minimax-m3|minimax-m3|100|0|0|0|0|1"];
        controller.applyStateText(payload({ ts: now, models: models }));
        compare(controller.view().costLine, "opencode: ca. 1.00 $");
        controller.applyStateText(payload({ ts: now, models: models }));
        compare(controller.view().costLine, "opencode: ca. 1.00 $");

        const bigger = ["opencode|minimax-m3|minimax-m3|150|0|0|0|0|1.5"];
        controller.applyStateText(payload({ ts: now, models: bigger }));
        compare(controller.view().costLine, "opencode: ca. 1.50 $");
    }

    function test_reset_and_persistence() {
        let now = 3000000;
        const controller = new Tray.TrayController({
            homeDir: "/home/user",
            now: function () { return now; },
        });
        const models = ["opencode|minimax-m3|minimax-m3|150|0|0|0|0|1.5"];
        controller.applyStateText(payload({ ts: now, models: models }));

        const totals = controller.totalsTextIfChanged();
        verify(totals !== null);
        compare(controller.totalsTextIfChanged(), null); // nothing new

        const reset = controller.resetCosts();
        compare(reset.view.costLine, "opencode: ca. 0.00 $");
        verify(reset.basesText.indexOf("resetAt") !== -1);

        const bigger = ["opencode|minimax-m3|minimax-m3|200|0|0|0|0|2.0"];
        controller.applyStateText(payload({ ts: now, models: bigger }));
        compare(controller.view().costLine, "opencode: ca. 0.500 $");
    }

    function test_settings_option() {
        const controller = new Tray.TrayController({ homeDir: "/home/user" });
        controller.loadSettingsText(JSON.stringify({ port: 47111, balloon: false }));
        compare(controller.settings.port, 47111);

        const out = controller.setOption("balloon", true);
        const saved = JSON.parse(out.settingsText);
        compare(saved.balloon, true);
        compare(saved.port, 47111); // other keys preserved
        compare(out.autostart, null);

        const auto = controller.setOption("startWithSession", true);
        compare(auto.autostart, true);
        compare(controller.settings.startWithSession, true);
    }

    function test_tier_helpers_and_commands() {
        const p = Tray.trayPaths("/home/user", {});
        compare(p.routingDir, "/home/user/.config/opencode/routing");
        compare(p.activeTierLink, "/home/user/.config/opencode/routing/active");
        compare(p.ocTierScript, "/home/user/.local/bin/oc-tier");

        const controller = new Tray.TrayController({ homeDir: "/home/user", paths: p });
        compare(controller.tier, "");
        compare(controller.tierConfigured(), false);
        compare(controller.tierLabel(), "non configurato");
        compare(controller.tierOptions().length, 3);
        compare(controller.tierOptions()[2].tier, "free");
        compare(controller.tierOptions()[2].label, "complete free");
        compare(controller.tierSetCommand("bogus"), "true");

        controller.applyTierText("/home/user/.config/opencode/routing/opencode\n");
        compare(controller.tier, "opencode");
        compare(controller.tierConfigured(), true);
        compare(controller.tierLabel(), "free OpenCode");
        let cmd = controller.tierSetCommand("openrouter");
        verify(cmd.indexOf("/home/user/.local/bin/oc-tier") !== -1);
        verify(cmd.indexOf("'openrouter'") !== -1);
        verify(cmd.indexOf("ln -sfn") !== -1);
        verify(cmd.indexOf("opencode reload") !== -1);
        verify(cmd.indexOf(".opencode/bin") !== -1);
        verify(cmd.indexOf("export PATH=") !== -1);

        controller.applyTierText("free");
        compare(controller.tier, "free");
        compare(controller.tierLabel(), "complete free");
        cmd = controller.tierSetCommand("opencode");
        verify(cmd.indexOf("'opencode'") !== -1);
    }

    function test_tier_set_executes_oc_tier_and_flips_symlink() {
        const home = "/tmp/opencode-tray-tier-test";
        const setup = "rm -rf " + home + " && mkdir -p " +
            home + "/.config/opencode/routing/opencode " +
            home + "/.config/opencode/routing/openrouter " +
            home + "/.config/opencode/routing/free " +
            home + "/.local/bin && ln -s opencode " +
            home + "/.config/opencode/routing/active";
        let ready = false;
        io.run(setup, function () { ready = true; });
        tryVerify(function () { return ready; }, 3000);

        const script = "#!/bin/sh\nprintf '%s' \"$1\" > " + home + "/called\n" +
            "ln -sfn \"$1\" " + home + "/.config/opencode/routing/active\n";
        let written = false;
        io.run(Tray.writeCommand(home + "/.local/bin/oc-tier", script), function () { written = true; });
        tryVerify(function () { return written; }, 3000);
        let executable = false;
        io.run("chmod +x " + home + "/.local/bin/oc-tier", function () { executable = true; });
        tryVerify(function () { return executable; }, 3000);

        const controller = new Tray.TrayController({
            homeDir: home,
            paths: Tray.trayPaths(home, {}),
        });
        let link = null;
        io.run(controller.tierReadCommand(), function (text) { link = text; });
        tryVerify(function () { return link !== null; }, 3000);
        controller.applyTierText(link);
        compare(controller.tier, "opencode");
        compare(controller.tierLabel(), "free OpenCode");

        let switched = false;
        io.run(controller.tierSetCommand("openrouter"), function () { switched = true; });
        tryVerify(function () { return switched; }, 3000);
        let called = null;
        io.run(Tray.readCommand(home + "/called"), function (text) { called = text; });
        tryVerify(function () { return called !== null; }, 3000);
        compare(called, "openrouter");

        let target = null;
        io.run(controller.tierReadCommand(), function (text) { target = text; });
        tryVerify(function () { return target !== null; }, 3000);
        controller.applyTierText(target);
        compare(controller.tier, "openrouter");
        compare(controller.tierLabel(), "OpenRouter");

        let switchedFree = false;
        io.run(controller.tierSetCommand("free"), function () { switchedFree = true; });
        tryVerify(function () { return switchedFree; }, 3000);
        let calledFree = null;
        io.run(Tray.readCommand(home + "/called"), function (text) { calledFree = text; });
        tryVerify(function () { return calledFree !== null; }, 3000);
        compare(calledFree, "free");

        io.run("rm -rf " + home);
    }

    function test_slot_usage_controller_and_commands() {
        const p = Tray.trayPaths("/home/user", { OPENCODE_TRAY_CONFIG_DIR: "/tmp/conf" });
        const controller = new Tray.TrayController({ homeDir: "/home/user", paths: p });
        compare(controller.slotUsageSummary(), "n/d");
        compare(controller.slotUsageFile(), "/tmp/conf/slot-usage.json");

        const refresh = controller.slotRefreshCommand("/opt/app/slot-usage.py");
        verify(refresh.indexOf("slot-usage.py") !== -1);
        verify(refresh.indexOf("timeout 10s") !== -1);
        verify(refresh.indexOf("report --out") !== -1);
        verify(refresh.indexOf("/tmp/conf/slot-usage.json") !== -1);

        const set = controller.slotSetCommand("/opt/app/slot-usage.py", "opencode", "search", "opencode/hy4-flash-free");
        verify(set.indexOf("timeout 30s") !== -1);
        verify(set.indexOf("set 'opencode' 'search' 'opencode/hy4-flash-free'") !== -1);

        const stamp = controller.slotStampCommand();
        verify(stamp.indexOf("stat -c") !== -1);
        verify(stamp.indexOf("/tmp/conf/slot-usage.json") !== -1);

        const doc = {
            status: "ok", total: 2000,
            buckets: [
                { key: "search", tokens: 1200, slots: [{ slot: "search", tokens: 1200 }],
                  tiers: {
                    opencode: { tokens: 900, slots: [{ slot: "search", models: [
                        { model: "opencode/hy4-flash-free", tokens: 600 },
                        { model: "opencode/minimax-m3.1-flash-free", tokens: 300 },
                    ] }] },
                    openrouter: { tokens: 300, slots: [{ slot: "search", models: [
                        { model: "openrouter/tencent/hy4-flash", tokens: 200 },
                    ] }] },
                  } },
                { key: "coding", tokens: 700, tiers: {} },
                { key: "review", tokens: 100, tiers: {} },
            ],
            active: { opencode: { search: "opencode/hy4-flash-free" },
                      openrouter: { search: "openrouter/tencent/hy4-flash" } },
            sessions: { ses_1: { agent: "build", slot: "coding", bucket: "coding" } },
        };
        controller.applyStateText(payload({ ts: Date.now() - 500, sid: "ses_1", activity: "modello" }));
        controller.applySlotUsageText(JSON.stringify(doc));
        compare(controller.slotUsageSummary(), "60% search · 35% coding · 5% code review");
        compare(controller.view().instances[0], "proj - sta lavorando (coding · modello)");
        const buckets = controller.slotBuckets();
        compare(buckets.length, 3);
        compare(buckets[0].key, "search");
        compare(buckets[0].share, "60%");
        compare(buckets[0].activeLines[0], "free OpenCode: hy4-flash-free");
        compare(buckets[0].activeLines.length, 3);
        compare(buckets[0].activeLines[2], "complete free: non impostato");
        compare(buckets[0].choices.length, 1);
        compare(buckets[0].choices[0].label, "free OpenCode: minimax-m3.1-flash-free (25%)");
        compare(buckets[0].choices[0].tier, "opencode");
        compare(buckets[0].choices[0].slot, "search");

        controller.applySlotUsageText("{broken");
        compare(controller.slotUsageSummary(), "n/d");
    }

    function test_staged_slot_usage_helper_runs() {
        const script = Tray.fileUrlToPath(Qt.resolvedUrl("../artifacts/plasmoid/contents/scripts/slot-usage.py"));
        let out = null;
        const cmd = "bash -c " + Tray.shellQuote(
            "python3 " + Tray.shellQuote(script) +
            " report --db /tmp/opencode-tray-missing.db --routing /tmp/opencode-tray-missing");
        io.run(cmd, function (text) { out = text; });
        tryVerify(function () { return out !== null; }, 3000);
        compare(String(out).trim(), "# nodata");
    }
}
