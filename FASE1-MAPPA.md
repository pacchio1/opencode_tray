# Fase 1 — Mappa del progetto opencode-tray

> **Fase 1 — SOLA LETTURA.** Nessun file di codice modificato in questa fase
> (`git diff` vuoto; questo documento è l'unico file aggiunto, non tracciato).
> Fonte: lettura statica dei sorgenti, nessuna esecuzione dell'app.
> Data: 2026-12-09 · Repo: `C:\Users\consulente.it\Documents\intra\opencode_tray` · commit `412bd3d`.

---

## 0. Fase 0 — Salvataggio (verifica, senza azioni)

| Requisito | Stato | Evidenza |
| --- | --- | --- |
| Repo sotto git | ✅ già fatto | `git log` presente, ultima commit `412bd3d` (2026-12-09), working tree pulito (`git status` vuoto) |
| Commit/tag "stato attuale" | ⚠️ commit presente, **tag assente** | `git tag` restituisce vuoto → da creare `fase0-stato-attuale` (azione da approvare, non eseguita) |
| README minimale (avvio, env, porte) | ✅ già fatto → fase non applicabile | `readme.md` (17 KB) copre installazione Windows/Linux, `-Port 47110`, `OPENCODE_TRAY_PORT`, `settings.json`, state files, diagnosi, struttura |
| Backup database | ➖ N/A | **Non esiste database**: lo stato vive in file di testo/JSON (elenco §6). Nessun backup DB da verificare. Da decisione: i file di stato sono comunque dati preziosi da conservare prima di eventuali modifiche. |

**Dato critico mancante** (non stimato, da fornire): sintomi noti, errori/log testuali
esistenti, comando di avvio effettivo e ambiente (DEV/TEST/PROD) — vedi §10.

---

## 1. Stack reale (sostituisce il placeholder `[LINGUAGGIO / FRAMEWORK / DB]`)

| Componente | Linguaggio / Framework | Ruolo |
| --- | --- | --- |
| `plugin/opencode-tray.js` | JavaScript (ESM, Node embedded in opencode) | bridge: eventi opencode → stato |
| `src/OpencodeTray.cs` | C# · .NET Framework 4.x · WinForms · **zero dipendenze esterne** | tray Windows (icona + menu + server TCP) |
| `gnome-extension/extension.js` + `lib/core.js` | JavaScript · GNOME Shell 45+ (ESM) | indicatore pannello GNOME |
| `gnome-extension/listener/*.py`, `cost-info-window.py`, `tools/*.py` | Python 3 stdlib (+GTK4/zenity opzionali) | bridge Linux + finestra costi |
| Script | PowerShell, Bash, `.cmd` | build, install, uninstall |
| DB | **nessuno** | persistenza in file (§6) |

---

## 2. Entry point

### Windows
1. **`src/OpencodeTray.cs:1918` — `Program.Main`** (unico entry dell'eseguibile):
   mutex single-instance `Local\OpencodeTray.SingleInstance` → `Application.Run(new TrayApp(args))`.
2. **`TrayApp..ctor` (`OpencodeTray.cs:729`)**: carica settings/basi/totali → crea icone →
   `BuildMenu()` → avvia `StateServer` sulla porta (default 47110) → timer UI 1 s →
   gestisce i flag CLI `--test-attention|working|idle`, `--show-costs`, `--show-menu`.
3. **Build**: `build.ps1` (csc.exe .NET Framework, senza `/optimize+` per l'AV Sophos).
4. **Install**: `Install.cmd` → `install.ps1` (7 passaggi: stop, build, settings, scorciatoie,
   registro HKCU Uninstall, plugin, avvio) · `Uninstall.cmd` → `uninstall.ps1`.

### Plugin opencode (piattaforma-indipendente)
5. **`plugin/opencode-tray.js:1373` — `export default { id, setup(ctx) }`** (API v2):
   `ctx.event.subscribe()` (riga 1384), hook `tool.execute.before/after` (1392/1398),
   hook `permission.evaluate` (1404). `server()` (riga 1417) resta la compatibilità v1.
   Il lavoro vero parte da `OpencodeTrayPlugin()` (riga 1053): carica listino + stato,
   avvia l'heartbeat 4 s (riga 1073) e restituisce gli handler `event` (riga 1100).

### Linux / GNOME
6. **`install-linux.sh`** (7 passaggi: prerequisiti, copia estensione, settings, plugin,
   autostart `.desktop`, avvio listener, `gnome-extensions enable`).
7. **`linux-start.sh`**: avvia il listener e abilita l'estensione (riavvio manuale).
8. **`gnome-extension/listener/opencode-tray-listener.py:103` — `main()`**: `ThreadingTCPServer`
   su 127.0.0.1:47110.
9. **`gnome-extension/extension.js:455` — `enable()`** / `disable()`: crea/rimuove l'`Indicator`
   (costruttore riga 141) e lo posiziona nel pannello.
10. **`gnome-extension/cost-info-window.py:139` — `main()`**: finestra report costi.
11. **`gnome-extension/tools/send-test-state.py:24`**: payload finto (equivalente dei flag `--test-*`).

### Test
12. **`node --test "tests/**/*.test.mjs"`** — 5 suite (`core`, `extension`, `gnome-shell`,
    `listener`, `plugin`) + `tests/helpers/{harness,protocol,gnome-loader}.mjs` +
    `tests/mocks/gnome/*`. `bash tests/gnome/nested-session.sh` = shell reale (solo Linux).

---

## 3. Moduli principali e responsabilità

| Modulo | Responsabilità | Linee |
| --- | --- | --- |
| `plugin/opencode-tray.js` | Ascolta il bus eventi di opencode (v1/v2), macchina a stati per sessione (`idle/working/attention/quota`), conteggio token **e stima costi** (listino `~/.cache/opencode/models.json`, gemello a pagamento per i modelli free, alias, tiers), bucket orari 24h/7gg, timing thinking/comando/edit, persistenza `plugin-state.txt`, invio HTTP. | 1420 |
| `src/OpencodeTray.cs` → `StateServer` | Server TCP HTTP minimale su loopback (niente `HttpListener` → niente URL ACL/admin): legge `state`, `sessions`, `timing`. | 543-695 |
| `src/OpencodeTray.cs` → `TrayApp` | aggregazione istanze/sessioni, delta sui cumulativi, icone/menu/tooltip, popup+suono+flash, report costi, autostart, log. | 697-1862 |
| `src/OpencodeTray.cs` → `ModelStat` | record modello, `Delta()` (reset se il cumulativo scende), `EffectiveCost()` con tabella stime. | 41-129 |
| `src/OpencodeTray.cs` → `LogoFactory` / `Json` / `Settings` / `WshShortcut` / `TrayMessageWindow` | icone .ico generate a runtime, mini-parser JSON, impostazioni, scorciatoie COM, rilevamento restart di Explorer. | 380/318/248/1889/1864 |
| `gnome-extension/lib/core.js` | **port fedele** della logica C#: `TrayModel` (`applyUpdate`, `recompute`, `buildReport`, persistenza JSON), parsing protocollo, formattazione. Nessun import GNOME (testabile con Node). | 830 |
| `gnome-extension/extension.js` | solo shell GNOME: icona SVG, menu, notifiche, suono, autostart, posizione pannello, polling 2 s del file di stato. **Tutta l'aggregazione è delegata a `core.js`** (vincolo AGENTS.md). | 490 |
| `gnome-extension/listener/opencode-tray-listener.py` | valida il payload (come `StateServer`) e lo scrive atomicamente (`os.replace`) su `/tmp/opencode-tray-state.json`. Non interpreta i dati. | 113 |
| `gnome-extension/cost-info-window.py` | mostra il report: GTK4 → zenity → xmessage → stdout; con un `.json` produce un riepilogo (`state_summary`). | 152 |
| `install*.ps1/sh`, `build.ps1`, `uninstall.ps1`, `*.cmd` | distribuzione e rimozione (nessun diritti admin). | — |
| `AGENTS.md`, `readme.md`, `gnome-extension/README.md` | istruzioni operative e regole di sincronia tra le implementazioni. | — |

---

## 4. Flusso dei dati

```
opencode (server)
   │  eventi bus (session.*, message.*, tool, permission, form, question…)
   │  + hook tool.execute.before/after, permission.evaluate
   ▼
plugin/opencode-tray.js   [memoria: sessions, acc, buckets, sessionMeta, msgModel]
   │  POST JSON http://127.0.0.1:47110/state   ← heartbeat ogni 4 s + a ogni cambio
   │  (timeout 800 ms; se la tray non è in ascolto l'errore è ignorato)
   ├──────────────────────────────┬───────────────────────────────┐
   ▼ WINDOWS                      ▼ LINUX                         ▼ (sia i lati)
StateServer (TcpListener)     listener Python                    scrive su disco
   │  legge: state, sessions,   │  scrive atomicamente              plugin-state.txt
   │  timing (righe 650-652)    ▼  /tmp/opencode-tray-state.json    (token, costi,
   ▼                            extension.js: polling ogni 2 s        tempi, cesti)
OnStateReceived (1517)            │ freshness = ts/receivedAt ≤ heartbeatTimeoutSec
   │ ParseSessions/ParseModels    ▼
   │ ModelStat.Delta (cumulativo  TrayModel.applyUpdate (core.js:484)
   │  → delta, reset se scende)   │ deltaModel / accumulate
   ▼                              ▼
Instance.Totals + SessionStat     TrayModel.recompute (567) → stato peggiore
   │ Recompute (1602, timeout     │
   │  25 s) → stato peggiore      ├─ icona SVG + menu
   ▼                              └─ buildReport → cost-report.txt → cost-info-window.py
icona + menu + finestra Cost info
```

**Payload** (`plugin/opencode-tray.js:753-765`): `state, reason, cost, models, sessions,
timing, pid, project, cwd, ts` (+ `receivedAt` aggiunto dal listener).

**Consumatori reali dei campi** (verificato):

| Campo | Windows | Linux (extension) | Altro |
| --- | --- | --- | --- |
| `sessions` | ✅ | ✅ | — |
| `timing` | ✅ | ✅ | — |
| `state` | ✅ | ❌ (ricostruito da `recompute`) | — |
| `ts` | ❌ | ✅ | — |
| `reason`, `models`, `pid` | ❌ | ❌ | ❌ da nessuna parte |
| `cost`, `project`, `cwd` | ❌ | ❌ | solo percorso manuale di debug di `cost-info-window.py` (§7) |

**Formato `sessions`** (una riga per sessione, `|`):
`sid|project|cwd|state|reason|activity|costo24h|costo7d|primoStep|modelli`
**Formato record modello** (9 campi, separati da `,`):
`provider|model|pricedAs|input|output|reasoning|cacheRead|cacheWrite|cost`

---

## 5. Servizi esterni chiamati

**Nessun servizio su Internet**: tutto è in loopback o su file locali.

| Dove | Cosa | Quando |
| --- | --- | --- |
| plugin | `fetch POST 127.0.0.1:47110/state` (`ENDPOINT`, porta env `OPENCODE_TRAY_PORT`) | ogni 4 s + a ogni cambio di stato |
| plugin | **lettura** `~/.cache/opencode/models.json` (listino prezzi, ricaricato se l'mtime cambia) | all'avvio + heartbeat |
| plugin | scrittura `%APPDATA%\opencode-tray\` (o `~/.config/opencode-tray/`): `plugin-state.txt` (atomic .tmp+rename), `plugin-events.log`, `plugin-versions.log` | salvataggio ogni ≥20 s se sporco |
| tray Windows | `TcpListener 127.0.0.1:<port>` (default 47110) | costante |
| tray Windows | `%APPDATA%\opencode-tray\`: `settings.json`, `cost-totals.txt`, `cost-base.txt`, `tray.log` (rotazione a 256 KB) | lettura all'avvio, scrittura a ogni payload/comando |
| tray Windows | COM `WScript.Shell` → scorciatoie `.lnk` (Start Menu + Startup) | menu/autostart |
| tray Windows | `Process.Start` su cartelle (explorer), `SystemSounds.Exclamation`, `ShowBalloonTip` | menu/attenzione |
| tray Windows | registro `HKCU:\...\Uninstall\OpencodeTray` | solo `install.ps1`/`uninstall.ps1` |
| listener Linux | scrittura atomica `/tmp/opencode-tray-state.json` (`os.replace`) | ogni POST |
| extension GNOME | **lettura** stato, `settings.json`, `cost-totals.json`, `cost-base.json`; **scrittura** settings/totals/base/report in `~/.config/opencode-tray/` | polling 2 s / comandi menu |
| extension GNOME | `spawn python3 cost-info-window.py`, `canberra-gtk-play` → fallback `paplay`, `Main.notify`, `gnome-extensions`, scrittura `.desktop` autostart | menu/avviso |
| cost-info-window | GTK4 (PyGObject) → fallback `zenity` → `xmessage` → stdout | apertura report |
| install script | `gnome-extensions enable/disable`, `nohup python3 listener`, `pkill`, `ss`/`pgrep` | install/start/uninstall |

---

## 6. File di stato (sostituiscono il "database")

| File | Scrittore | Lettore | Contenuto |
| --- | --- | --- | --- |
| `%APPDATA%\opencode-tray\plugin-state.txt` | plugin | plugin | `S` metadati+tempi, `M` modelli/sessione, `B` cesti orari, `T` step visti (pruning 45/31/14 gg) |
| `cost-totals.txt` / `cost-base.txt` (Windows) | tray | tray | totali cumulativi + ultimi cumulativi (`T`/`C`) / baseline del "Reset cost count" |
| `cost-totals.json` / `cost-base.json` (GNOME) | extension | extension | stessa cosa in JSON (`TrayModel.toTotalsJSON/toBasesJSON`) |
| `/tmp/opencode-tray-state.json` | listener | extension | ultimo payload (cuore del lato Linux) |
| `settings.json` | install + menu | tray/extension/listener | porta, notifiche, timeout heartbeat, autostart, posizione |
| log | `tray.log`, `plugin-events.log`, `plugin-versions.log`, `cost-report.txt` | operatore | diagnosi |

---

## 7. Codice morto / non consumato

Evidenza: ricerca di riferimenti su tutto il repo (escluso `.bak`).

**File non referenziati (candidati a rimozione, da approvare)**
1. **`costi_modelli.json`** — **zero riferimenti** in sorgenti, script, test o documentazione: tabella prezzi ormai duplicata da `~/.cache/opencode/models.json` + tabelle in codice. *(sicuro: nessuno lo legge)*
2. **`plugin/opencode-tray.js.bak`** — backup storico, tenuto da AGENTS.md ("non cancellare senza verificarne l'origine"): **non rimuovere** senza conferma esplicita.

**Campi di protocollo inviati ma mai letti** (computation sprecata, protocollo da non rompere senza approvazione)
3. `models` → prodotto da `modelsLine()` (`opencode-tray.js:450`) e **mai consumato** da Windows né da Linux (i record modelli viaggiano dentro `sessions`).
4. `reason` → **mai consumato**: sia `TrayApp.Recompute` sia `TrayModel.recompute` ricalcolano il motivo dalle sessioni.
5. `pid`, `project`, `cwd` → mai consumati.
6. `cost` → mai consumato normalmente; usato solo se si lancia `cost-info-window.py` **a mano** sul JSON di stato (`state_summary`, riga 28).
7. Correlato: `totalCost()` e `project()` (`opencode-tray.js:428/781`) servono solo a riempire quei campi.

**Impostazioni/flag senza effetto**
8. Switch **`flash` su GNOME** (`extension.js:218`) — nessun effetto visivo (colore fisso): tenuto volutamente per parità di menu (documentato in AGENTS.md). Impostazione "morta" sul lato Linux.
9. `balloon`/`sound` su Windows sono di default `false` (stealth) ma funzionanti.

**Codice che sembra morto ma NON lo è** (non toccare)
10. `TrayApp._messageWindow` (`OpencodeTray.cs:724`) — assegnato e mai letto: serve a radicare l'handle e ricevere `TaskbarCreated`.
11. `server()` del plugin (`opencode-tray.js:1417`) — compatibilità API v1 di opencode.
12. `settings.flash`/`startWithWindows` su GNOME: accettati da `parseSettings` per compatibilità del file `settings.json` condiviso.

**Risorse senza pruning** (non codice morto, ma debito)
13. `msgModel` (`opencode-tray.js:83`) cresce per ogni messaggio assistant e **non viene mai potato** (a differenza di `seenSteps` 14 gg, `buckets` 31 gg, `sessionMeta` 45 gg). Idem `seenEvents`.

---

## 8. Duplicazioni

### 8a. Duplicazioni **intenzionali** (parità tra piattaforme — NON eliminarle senza piano)
AGENTS.md impone due implementazioni sincronizzate: ogni logica esiste in **C#, JS puro e
plugin JS**. Sono 1:1 ma scritte a mano → rischio di divergenza silenziosa.

| Logica | plugin | C# | core.js |
| --- | --- | --- | --- |
| filtro home/radice | `isRootOrHome` (843) | `IsRootOrHome` (1497) | `isRootOrHome` (270) |
| ultima cartella | `baseName` (834) | `BaseName` (1487) | `baseName` (262) |
| severità/stati | `severity` (787) | `TrayState` (23) | `SEVERITY`/`severity` (35/49) |
| label stato | (implicito) | `StateLabel/Short` (1375/1383) | `stateLabel/Short` (54/63) |
| parsing righe | `sessionsLine`/`clean` (467/510) | `ParseSessions`/`ParseModels` (1437/1407) | `parseSessions`/`parseModels` (220/169) |
| delta cumulativo | (somma diretta) | `ModelStat.Delta` (101) | `deltaModel` (123) |
| costo effettivo | `estimateCost`/`rateFor` (321/234) | `EffectiveCost` (70) | `effectiveCost` (153) |
| **tabella stime** | `ESTIMATED_RATES` (301) | `EstimateRates` (58) | `ESTIMATE_RATES` (21) |
| aggregazione/recompute | `recompute` (794) | `Recompute` (1602) | `TrayModel.recompute` (567) |
| report costi | — | `BuildCostReport` (1221) | `buildReport` (652) |
| formattazione | `round6` (345) | `Money/Pad/Tok/Line` (1365/1347/1360/1336) | `money/pad/tok/pct` (306/316/322/339) |
| timing percentuali | `timingLine` (927) | `TimingLabel`+`Pct` (902/893) | `timingLabel`+`pct` (346/339) |
| salvataggio | `saveState` (657) | `SaveBases/SaveCostTotals` (1039/1139) | `toTotalsJSON/toBasesJSON` (749/789) |
| creazione scorciatoie | — | `WshShortcut.Create` (1889) | `_syncAutostart` (292) |

Le tre tabelle di stima (`ESTIMATED_RATES` / `EstimateRates` / `ESTIMATE_RATES`) e le due
di alias/`PRICE_ALIASES` vanno **tenute allineate a mano**: è il punto di duplicazione più pericoloso.

### 8b. Duplicazioni **entro lo stesso file** (eliminabili in sicurezza, candidate Fase 4-P2)
1. `opencode-tray.js`: `clean()` (510, sostituisce `|;,CR/LF`) vs `safeField()` (546, sostituisce `|CR/LF`) — due sanitizzatori con regex diverse per lo stesso scopo.
2. `opencode-tray.js`: `categoryOf()` (895) usa **sia** i set `COMMAND_TOOLS`/`EDIT_TOOLS` (59-60) **sia** regex proprie (`/edit|write|patch/`, `/shell|bash|…/`) — doppia logica sovrapposta e potenzialmente in conflitto.
3. `OpencodeTray.cs`: la sottrazione della baseline è ripetuta in `Instance.DisplayCost()` (210), `instCostFor()` (1326) e `Instance.DisplayLong()` (223) — stessa regola tre volte.
4. `core.js`: `instCostFor()` (421) e `instanceDisplayCost()` (429) duplicano la stessa regola (porting fedele del punto 3).
5. `install-linux.sh` vs `linux-start.sh`: funzione `port_running()` identica (duplicata).
6. `install.ps1` `New-Shortcut` (53) vs `OpencodeTray.cs` `WshShortcut.Create` (1889): stessa logica di scorciatoia in due lingue (necessario per piattaforme diverse, ma i parametri — `WindowStyle 7`, icona — vanno allineati a mano).
7. `install.ps1` vs `install-linux.sh`: template JSON di `settings.json` duplicati (chiavi `startWithWindows`/`startWithSession` già riconciliate da `parseSettings`).

---

## 9. Ipotesi del blueprint — verifica sul codice reale

**Ipotesi 1 — i percorsi critici sono identificabili senza eseguire l'app: ✅ VERIFICATA.**
Non c'è DB e non c'è rete esterna: ogni flusso è tracciabile staticamente. Percorsi critici emersi:
1. **Ricezione e aggregazione dello stato** (plugin → POST → `OnStateReceived`/`applyUpdate`);
2. **Conteggio costi/delta** (`ModelStat.Delta`/`deltaModel` + baseline "Reset cost count") — il più delicato: un reset spurio o un doppio conteggio falsa i totali;
3. **Stato rosso `quota`** (hold 30 s, `setState` guard, watchdog) — logica di guardia sparsa in 4 punti;
4. **Persistenza/riavvio** (`plugin-state.txt`, `cost-totals.txt|json`) — "i totali non devono tornare indietro";
5. **Timeout heartbeat / rientro a idle** (25 s Windows, `heartbeatTimeoutSec` GNOME, watchdog 45 s nel plugin).

**Ipotesi 2 — logging e test si possono aggiungere senza cambiare comportamento: ⚠️ PARZIALMENTE.**
- *Falso lo starting point "zero test"*: esistono già **5 suite Node** (`node --test "tests/**/*.test.mjs"`) con 50+ test che coprono core, extension (con mock GNOME), listener HTTP reale e plugin end-to-end. Il test `nested-session.sh` copre la shell reale (solo Linux).
- *Vero il problema error handling*: le eccezioni sono **silenziate ovunque** — `catch {}` vuoti nel plugin (es. 1331, 1348, 1359…) e nella tray C# (`catch { }` in ~30 punti: `Dispatch`, `OnStateReceived`-interni, `Log`, `Settings.Load`, …) e nei file Python (`except Exception: pass`). Aggiungere log è fattibile **senza cambiarne il comportamento** solo se ogni `catch` vuoto riceve un log senza rilanciare l'eccezione: questo è il cuore della Fase 2.
- *Limite*: alcune parti non hanno copertura (nessun test sul C#, nessun test di rete reale della tray, nessun test degli script di install).

**Ipotesi 3 — ci sono moduli morti e duplicazioni eliminabili in sicurezza: ✅ VERIFICATA con riserva.**
- Morto e rimovibile: `costi_modelli.json` (0 riferimenti), campi payload `models/reason/pid/project/cwd` (nessun consumatore).
- Duplicato ma **non** eliminabile d'ufficio: tutta la parità C#/JS/plugin (§8a) è un vincolo di progetto documentato in AGENTS.md; eliminarla significherebbe riscrittura (vietata dai vincoli). Eliminabili in sicurezza sono solo le duplicazioni interne al file (§8b, 7 casi).

---

## 10. Informazioni mancanti (da fornire, non stimate)

1. **Sintomi noti** (placeholder `[ES. bug irripetibili…]` non compilato): cosa rompe, quando.
2. **Errori/log testuali esistenti** (placeholder da incollare): da quale file arrivano (`tray.log`? `plugin-events.log`?).
3. **Ambiente e comando di avvio** (`[DEV / TEST / PROD]`, `[COMANDO]`): la macchina dove gira la tray oggi è Windows, Linux/GNOME o entrambe?
4. **Approvazione azione Fase 0**: creare il tag git `fase0-stato-attuale` sull'attuale `412bd3d`.
5. **Conferma sul backup dei file di stato** (§6): vanno conservati prima di ogni fase successiva?

---

## 11. Prossima fase (in attesa del tuo OK — nessun codice scritto)

**Fase 2 — Osservabilità (piano preliminare, da approvare prima di toccare qualsiasi file):**
- **Dove**: 1) `plugin/opencode-tray.js` (handler `event`, hook, heartbeat), 2) `src/OpencodeTray.cs`
  (punto unico: `StateServer.Dispatch`/`HandleClient` + `OnStateReceived`), 3) lato GNOME:
  `extension.js` `_poll` + listener Python (i `catch` già loggano solo parzialmente).
- **Come, senza cambiare comportamento**: nessun `throw` aggiunto, nessuna firma modificata;
  ogni `catch { }` vuoto diventa `catch (e) { diag/log("…", e.stack) }` con escusa maiuscola
  e nessuna rilancio. Log strutturato `timestamp | livello | componente | messaggio | stack`
  sui file di log già esistenti (`plugin-events.log`, `tray.log`) con rotazione già presente.
- **Chiamate ai servizi esterni**: log all'invio e alla risposta del POST (solo esito + ms,
  **mai il payload completo**: contiene nomi di progetto/percorso), alla lettura del listino
  `models.json` (mtime + n° modelli) e alla scrittura dei file di stato (successo/fallimento).
- **Punto critico da decidere con te**: il plugin gira dentro il processo di opencode → il
  volume e la frequenza del log vanno limitati (una riga per transizione, non per heartbeat).
- **Verifica**: `node --test "tests/**/*.test.mjs"` verdi + `build.ps1` compila + diff limitato
  ai file dichiarati.

Nessuna modifica sarà scritta prima del tuo OK su questo piano.
