// Test di caratterizzazione della tray Windows (Fase 3).
//
// Non esisteva alcun test sul codice C#: questo file viene compilato
// INSIEME a src/OpencodeTray.cs (stesso assembly, entry point di test) cosi'
// da accedere ai tipi interni senza toccare il codice di produzione.
//
// Descrive il comportamento ATTUALE (non quello desiderato): se un test qui
// cambia esito, il comportamento e' cambiato e va giustificato.
//
// Compilazione/esecuzione: powershell -ExecutionPolicy Bypass -File tests/csharp/run-tests.ps1
using System;
using System.Collections.Generic;
using System.Reflection;

namespace OpencodeTray.Tests
{
    internal static class Program
    {
        private static int _fail, _pass;

        private static void Check(string name, bool ok, string detail = "")
        {
            if (ok) { _pass++; return; }
            _fail++;
            Console.WriteLine("FAIL " + name + (detail.Length > 0 ? ": " + detail : ""));
        }

        private static void Eq(string name, object expected, object actual)
        {
            Check(name, Equals(expected, actual), "atteso <" + expected + "> ottenuto <" + actual + ">");
        }

        private static object Private(Type type, string method, params object[] args)
        {
            MethodInfo mi = type.GetMethod(method, BindingFlags.NonPublic | BindingFlags.Public | BindingFlags.Static);
            if (mi == null) throw new InvalidOperationException("metodo non trovato: " + type.Name + "." + method);
            return mi.Invoke(null, args);
        }

        private static int Main()
        {
            DeltaTests();
            InstanceTests();
            ParsingTests();
            PathTests();
            FormatTests();
            Console.WriteLine((_fail == 0 ? "OK" : "FALLITI") + ": " + _pass + " passati, " + _fail + " falliti");
            return _fail == 0 ? 0 : 1;
        }

        // ModelStat.Delta: primo valore, differenza, reset quando il cumulativo scende.
        private static void DeltaTests()
        {
            ModelStat cur = new ModelStat { Provider = "opencode", Model = "m1", Input = 100, Output = 10, Cost = 0.5 };
            ModelStat first = ModelStat.Delta(cur, null);
            Check("delta: primo valore completo", first.Input == 100 && first.Output == 10 && Math.Abs(first.Cost - 0.5) < 1e-9 && !first.Absolute);

            ModelStat next = new ModelStat { Provider = "opencode", Model = "m1", Input = 150, Output = 15, Cost = 0.7 };
            ModelStat d = ModelStat.Delta(next, cur);
            Check("delta: differenza", d.Input == 50 && d.Output == 5 && Math.Abs(d.Cost - 0.2) < 1e-9 && !d.Absolute);

            ModelStat restarted = new ModelStat { Provider = "opencode", Model = "m1", Input = 30, Output = 3, Cost = 0.1 };
            ModelStat r = ModelStat.Delta(restarted, next);
            Check("delta: reset dopo riavvio plugin (absolute)", r.Absolute && r.Input == 30 && Math.Abs(r.Cost - 0.1) < 1e-9);
        }

        // Instance: accumulo, baseline del "Reset cost count", costo mai negativo.
        private static void InstanceTests()
        {
            Instance inst = new Instance();
            inst.Accumulate("opencode/m1", new ModelStat { Provider = "opencode", Model = "m1", Input = 10, Cost = 0.2 });
            inst.Accumulate("opencode/m1", new ModelStat { Provider = "opencode", Model = "m1", Input = 20, Cost = 0.3 });
            Check("instance: accumulo", inst.Totals["opencode/m1"].Input == 30 && Math.Abs(inst.DisplayCost() - 0.5) < 1e-9);

            inst.Base["opencode/m1"] = inst.Totals["opencode/m1"].Clone();
            Check("instance: baseline azzera il mostrato", Math.Abs(inst.DisplayCost()) < 1e-9 && inst.DisplayLong("opencode/m1", "input") == 0);

            inst.Accumulate("opencode/m1", new ModelStat { Provider = "opencode", Model = "m1", Input = 5, Cost = 0.1 });
            Check("instance: dopo la baseline mostra solo il nuovo", Math.Abs(inst.DisplayCost() - 0.1) < 1e-9 && inst.DisplayLong("opencode/m1", "input") == 5);

            // Un valore assoluto (reset del plugin) SOSTITUISCE il totale.
            inst.Accumulate("opencode/m1", new ModelStat { Provider = "opencode", Model = "m1", Input = 7, Cost = 0.05, Absolute = true });
            Check("instance: valore assoluto sostituisce", inst.Totals["opencode/m1"].Input == 7 && Math.Abs(inst.DisplayCost()) < 1e-9);
        }

        // ParseSessions / ParseModels: il formato del protocollo plugin -> tray.
        private static void ParsingTests()
        {
            string models = "opencode|minimax-m3|minimax-m3|1200|150|0|10|5|0.0030,bad|record";
            string blob = "ses1|proj|C:\\work\\proj|working|lavoro|modello|0.1|0.3|1000|" + models + "\n" +
                          "ses2|proj2|C:\\work\\proj2|quota|crediti|''|0|0|0|";
            List<SessionUpdate> list = (List<SessionUpdate>)Private(typeof(TrayApp), "ParseSessions", blob);
            Eq("parse: righe valide", 2, list.Count);
            Eq("parse: sid", "ses1", list[0].Sid);
            Eq("parse: stato", "working", list[0].State);
            Check("parse: modelli (record malformato scartato)", list[0].Models.Count == 1 && list[0].Models["opencode/minimax-m3"].Input == 1200);
            Check("parse: costo 24h", Math.Abs(list[0].Cost24h - 0.1) < 1e-9);

            Eq("parse: stato quota", TrayState.Quota, Private(typeof(TrayApp), "ParseState", "quota"));
            Eq("parse: stato sconosciuto -> idle", TrayState.Idle, Private(typeof(TrayApp), "ParseState", "boh"));
        }

        // Home/radice non sono progetti.
        private static void PathTests()
        {
            string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            Check("path: home non e' progetto", (bool)Private(typeof(TrayApp), "IsRootOrHome", home));
            Check("path: sottocartella della home e' progetto", !(bool)Private(typeof(TrayApp), "IsRootOrHome", home + "\\proj"));
            Check("path: radice non e' progetto", (bool)Private(typeof(TrayApp), "IsRootOrHome", "C:\\"));
            Eq("path: nome breve", "proj", Private(typeof(TrayApp), "BaseName", "C:\\a\\proj"));
        }

        // Formattazione identica a quella testata lato JS (core.test.mjs).
        private static void FormatTests()
        {
            Eq("format: pct <1%", "<1%", Private(typeof(TrayApp), "Pct", 1L, 1000L));
            Eq("format: pct 0%", "0%", Private(typeof(TrayApp), "Pct", 0L, 1000L));
            Eq("format: pct arrotondato", "50%", Private(typeof(TrayApp), "Pct", 1L, 2L));
            Eq("format: timing label", "tempo: thinking 50% - comando 25% - edit 25%",
                Private(typeof(TrayApp), "TimingLabel", "2000|1000|1000"));
            Eq("format: money piccolo", "0.0030 $", Private(typeof(TrayApp), "Money", 0.003));
            Eq("format: money zero", "0.00 $", Private(typeof(TrayApp), "Money", 0.0));
            Eq("format: token", "1,200", Private(typeof(TrayApp), "Tok", 1200L));
        }
    }
}
