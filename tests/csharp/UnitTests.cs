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

        private static object PrivateOn(object target, string method, params object[] args)
        {
            MethodInfo mi = target.GetType().GetMethod(method, BindingFlags.NonPublic | BindingFlags.Public | BindingFlags.Instance);
            if (mi == null) throw new InvalidOperationException("metodo non trovato: " + target.GetType().Name + "." + method);
            return mi.Invoke(target, args);
        }

        private static int Main()
        {
            DeltaTests();
            InstanceTests();
            ParsingTests();
            PathTests();
            FormatTests();
            SafeFileTests();
            IconTests();
            CostReportTests();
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

            // P2: NetCost e' la regola unica usata da DisplayCost (menu) e dal
            // report: il costo netto non e' mai negativo, anche con baseline > totale.
            inst.Base["opencode/m1"] = new ModelStat { Provider = "opencode", Model = "m1", Cost = 999 };
            Check("instance: NetCost mai negativo", inst.NetCost("opencode/m1") == 0.0 && inst.DisplayCost() == 0.0);
            Check("instance: NetCost di un modello assente", inst.NetCost("assente/x") == 0.0);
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
        private static void FormatTests()        {
            Eq("format: pct <1%", "<1%", Private(typeof(TrayApp), "Pct", 1L, 1000L));
            Eq("format: pct 0%", "0%", Private(typeof(TrayApp), "Pct", 0L, 1000L));
            Eq("format: pct arrotondato", "50%", Private(typeof(TrayApp), "Pct", 1L, 2L));
            Eq("format: timing label", "tempo: thinking 50% - comando 25% - edit 25%",
                Private(typeof(TrayApp), "TimingLabel", "2000|1000|1000"));
            Eq("format: money piccolo", "0.0030 $", Private(typeof(TrayApp), "Money", 0.003));
            Eq("format: money zero", "0.00 $", Private(typeof(TrayApp), "Money", 0.0));
            Eq("format: token", "1,200", Private(typeof(TrayApp), "Tok", 1200L));
        }

        // SafeFile (P0): scrittura serializzata e con retry quando il file e'
        // tenuto aperto da qualcun altro (antivirus, altra istanza, thread).
        private static void SafeFileTests()
        {
            string dir = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "opencode-tray-tests");
            System.IO.Directory.CreateDirectory(dir);
            string path = System.IO.Path.Combine(dir, "safe-" + Guid.NewGuid().ToString("N") + ".txt");

            // 1. scrittori concorrenti: nessuna eccezione e contenuto integro
            Exception failure = null;
            System.Threading.Thread[] threads = new System.Threading.Thread[8];
            for (int t = 0; t < threads.Length; t++)
            {
                int id = t;
                threads[t] = new System.Threading.Thread(delegate()
                {
                    try
                    {
                        for (int i = 0; i < 25; i++)
                            SafeFile.WriteAllText(path, "scrittore " + id + " giro " + i + "\n");
                    }
                    catch (Exception ex) { failure = ex; }
                });
                threads[t].Start();
            }
            foreach (System.Threading.Thread th in threads) th.Join();
            Check("safefile: scritture concorrenti senza errori", failure == null, failure == null ? "" : failure.GetType().Name + " " + failure.Message);
            string final = System.IO.File.ReadAllText(path);
            Check("safefile: contenuto integro (un solo scrittore)", final.StartsWith("scrittore ") && final.EndsWith("\n") && final.Split('\n').Length == 2, final.Trim());
            Check("safefile: nessun file temporaneo residuo", System.IO.Directory.GetFiles(dir, "*.tmp").Length == 0);

            // 2. lock transitorio di un altro handle: il retry scrive comunque
            string locked = System.IO.Path.Combine(dir, "locked-" + Guid.NewGuid().ToString("N") + ".txt");
            System.IO.File.WriteAllText(locked, "vecchio");
            System.IO.FileStream hold = System.IO.File.Open(locked, System.IO.FileMode.Open, System.IO.FileAccess.ReadWrite, System.IO.FileShare.None);
            System.Threading.Thread releaser = new System.Threading.Thread(delegate()
            {
                System.Threading.Thread.Sleep(300);
                hold.Close();
            });
            releaser.Start();
            bool ok = false;
            string err = "";
            try { SafeFile.WriteAllText(locked, "nuovo"); ok = true; }
            catch (Exception ex) { err = ex.GetType().Name; }
            releaser.Join();
            Check("safefile: retry su lock transitorio", ok, err);
            Eq("safefile: contenuto dopo il retry", "nuovo", System.IO.File.ReadAllText(locked));
        }

        // Icone: ogni stato ha un colore distinto e il disegno lo usa davvero.
        private static void IconTests()
        {
            var colors = new Dictionary<string, System.Drawing.Color>
            {
                { "idle", LogoFactory.IdleColor },
                { "working", LogoFactory.WorkingColor },
                { "shell", LogoFactory.ShellColor },
                { "attention", LogoFactory.AttentionColor },
                { "quota", LogoFactory.QuotaColor },
            };
            var seen = new HashSet<int>();
            foreach (KeyValuePair<string, System.Drawing.Color> kv in colors)
            {
                using (System.Drawing.Bitmap bmp = LogoFactory.Render(kv.Value, 32))
                {
                    bool found = false;
                    for (int y = 0; y < bmp.Height && !found; y++)
                        for (int x = 0; x < bmp.Width && !found; x++)
                            if (bmp.GetPixel(x, y).ToArgb() == kv.Value.ToArgb()) found = true;
                    Check("icona " + kv.Key + " disegnata col suo colore", found);
                }
                seen.Add(kv.Value.ToArgb());
            }
            Eq("icona: 5 colori di stato distinti", 5, seen.Count);
        }

        // Report della finestra "Cost info": stessa funzione usata dal menu,
        // chiamata su un'istanza TrayApp NON inizializzata (nessuna UI, nessuna
        // porta) con le sole strutture dati impostate via reflection.
        private static void CostReportTests()
        {
            Instance inst = new Instance { Name = "proj", Live = true, State = TrayState.Working };
            inst.Accumulate("opencode/m1", new ModelStat
            {
                Provider = "opencode", Model = "m1", PricedAs = "m1",
                Input = 1000, Output = 100, Cost = 0.004,
            });
            SessionStat sess = new SessionStat { Live = true, FirstAt = 1000, Cost24h = 0.1, Cost7d = 0.3 };
            inst.Sessions["ses1"] = sess;

            TrayApp app = (TrayApp)System.Runtime.Serialization.FormatterServices.GetUninitializedObject(typeof(TrayApp));
            Dictionary<string, Instance> instances = new Dictionary<string, Instance>();
            instances["c:\\proj"] = inst;
            typeof(TrayApp).GetField("_instances", BindingFlags.NonPublic | BindingFlags.Instance)
                .SetValue(app, instances);

            string report = (string)PrivateOn(app, "BuildCostReport");
            Check("report: intestazione", report.Contains("STIMA COSTI OPENCODE"));
            Check("report: progetto e stato", report.Contains("== proj  [sta lavorando]"), report.Split('\n')[5]);
            Check("report: modello con prezzo", report.Contains("opencode/m1"));
            Check("report: token input", report.Contains("1,000 tok"));
            Check("report: subtotale in dollari", report.Contains("subtotale") && report.Contains("0.0040 $"));
            Check("report: totale progetto", report.Contains("totale progetto"));
            Check("report: tre totali", report.Contains("TOTALE STIMATO") && report.Contains("ultimi 24 ore") && report.Contains("ultimi 7 giorni"));
        }
    }
}
