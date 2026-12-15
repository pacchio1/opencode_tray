// The shared model (core.js from the GNOME port, staged as core.mjs) must run
// unchanged in the QML JavaScript engine: same aggregation, same report, same
// persistence as the Node tests prove on the other side.
import QtQuick
import QtTest
import "../artifacts/plasmoid/contents/lib/core.mjs" as Core

TestCase {
    name: "CoreInQmlEngine"

    function modelRecord(fields) {
        const f = fields || {};
        return [
            f.provider || "opencode",
            f.model || "minimax-m3",
            f.pricedAs || f.model || "minimax-m3",
            f.input || 0, f.output || 0, f.reasoning || 0,
            f.cacheRead || 0, f.cacheWrite || 0, f.cost || 0,
        ].join("|");
    }

    function sessionRecord(fields) {
        const f = fields || {};
        return [
            f.sid || "ses_1", f.project || "proj", f.cwd || "/home/user/proj",
            f.state || "working", f.reason || "", f.activity || "",
            f.cost24 || 0, f.cost7 || 0, f.firstAt || 0,
            (f.models || []).join(","),
        ].join("|");
    }

    function test_aggregation_and_report() {
        const model = new Core.TrayModel({ homeDir: "/home/user" });
        const sessions = sessionRecord({
            activity: "modello",
            cost24: 0.1, cost7: 0.3,
            models: [modelRecord({ input: 1000, output: 200, cost: 1 })],
        });
        const payload = Core.readStatePayload({
            state: "working", sessions: sessions, timing: "10|5|1", ts: 1000,
        });
        model.applyUpdate(payload, Date.now());
        const agg = model.recompute(Date.now(), 25);

        compare(agg.state, "working");
        compare(model.displayCost().toFixed(2), "1.00");
        compare(model.instanceList().length, 1);
        compare(model.instanceLabel(model.instanceList()[0]), "proj - sta lavorando (modello)");
        compare(Core.timingLabel("10|5|1"), "tempo: thinking 62% - comando 31% - edit 6%");
        verify(model.buildReport(Date.now()).indexOf("STIMA COSTI OPENCODE") === 0);
    }

    function test_totals_roundtrip() {
        const model = new Core.TrayModel({ homeDir: "/home/user" });
        const sessions = sessionRecord({ models: [modelRecord({ input: 100, cost: 1 })] });
        model.applyUpdate(Core.readStatePayload({ state: "working", sessions: sessions }), Date.now());
        const totals = model.toTotalsJSON();
        const bases = model.toBasesJSON();

        const reloaded = new Core.TrayModel({ homeDir: "/home/user" });
        reloaded.loadBasesJSON(bases);
        reloaded.loadTotalsJSON(totals);
        compare(reloaded.displayCost().toFixed(2), "1.00");
    }

    function test_home_is_not_a_project() {
        const model = new Core.TrayModel({ homeDir: "/home/user" });
        const sessions = sessionRecord({ sid: "s1", project: "user", cwd: "/home/user" });
        model.applyUpdate(Core.readStatePayload({ state: "working", sessions: sessions }), Date.now());
        compare(model.instanceList().length, 0);
    }
}
