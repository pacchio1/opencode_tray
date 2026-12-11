# Fase 4 — Bonifica prioritizzata

Regola: prima la causa, poi il fix, poi il test che lo copre. Fatti e ipotesi separati.

## P0 — `cost-totals.txt` / `cost-base.txt`: salvataggio perso per scrittura concorrente

**Fatto (evidenza dal log reale della tray, osservabilità della Fase 2):**
`tray.log` conteneva `ERRORE SaveCostTotals: IOException: Il processo non può accedere al
file '...\cost-totals.txt' perché è in uso da un altro processo.` con stack completo,
anche quando era attiva una sola istanza.

**Causa (verificata leggendo il codice):** `SaveCostTotals` costruiva il testo sotto
`lock(_instances)` ma eseguiva `File.WriteAllText` **fuori** dal lock. Viene chiamato dal
thread pool del server HTTP (un thread per connessione), dal thread UI ("Reset cost count")
e da eventuali istanze sovrapposte → due scritture aperte insieme sullo stesso file.
Riprodotto in modo deterministico tenendo il file aperto in esclusiva: la scrittura fallisce
con lo stesso messaggio.

**Ipotesi correlate (non necessarie al fix):** antivirus/indicizzatore che tiene il file
aperto per qualche centinaio di ms dopo ogni scrittura; istanza vecchia e nuova sovrapposte.

**Fix:** nuova `SafeFile.WriteAllText` (uso in `SaveCostTotals` e `SaveBases`):
- `lock` dedicato → una sola scrittura per processo;
- file temporaneo + `File.Replace`/`File.Move` → mai un file a metà;
- retry (40 × 50 ms) su `IOException`/`UnauthorizedAccessException` → copre lock transitori
  di altri processi.
- `LogError` ora riepiloga periodicamente gli errori ripetuti (la deduplica non li nasconde più).

**Test che lo copre:** `tests/csharp/UnitTests.cs` → `SafeFileTests` (8 scrittori concorrenti
senza errori, contenuto integro, nessun `.tmp` residuo, retry su lock transitorio).
**Verifica sulla app reale:** lock esterno di 2 s durante un POST → prima: errore e salvataggio
perso; dopo: il POST attende il lock (2293 ms), **0 errori**, i totali risultano scritti.

## P1 — Corpo della richiesta HTTP senza limite

**Fatto:** una richiesta con `Content-Length: 999999999` produceva
`ArgumentOutOfRangeException` in `NetworkStream.Read` (buffer 64 KB), nessuna risposta al
client, solo un errore nel log.

**Causa:** `Content-Length` non validato e lettura senza controllo dello spazio nel buffer.

**Fix:** limite `MaxBodyBytes` = 8 MB (identico al listener Python `MAX_BODY`); oltre il
limite o se il corpo non entra nel buffer si risponde **413 Payload Too Large**.
Le connessioni interrotte dal client (timeout 800 ms del plugin) non sono più loggate come
errore con stack: una riga semplice.

**Test che lo copre:** `tests/tools/oversized-request.mjs` + controllo nello smoke tray
(`STATUS: 413`, nessun `ERRORE` nel log) e il ripristino del log senza rumore.

## P2 — Duplicazione della regola "costo netto della baseline"

**Fatto:** la stessa sottrazione (totale − baseline, mai negativa) era scritta in
`Instance.DisplayCost`, `Instance.DisplayLong` e `TrayApp.instCostFor`.

**Fix:** `Instance.NetCost(key)` come regola unica; `DisplayCost` e `instCostFor` la usano.
`Instance.TotalOf` rimasta senza chiamanti → rimossa (codice morto creato dal refactor).

**Test che lo copre:** test esistenti su `DisplayCost` + nuovo test "NetCost mai negativo /
modello assente". Un solo modulo toccato; le duplicazioni di parità C#/JS/plugin restano
intenzionali (AGENTS.md).

## Stato dei test dopo la bonifica

- `node --test "tests/**/*.test.mjs"`: 49/49
- test C#: 37/37
- smoke tray: 11/11
- `SMOKE VERDE` con `powershell -ExecutionPolicy Bypass -File smoke.ps1`

## Priorità residue (P2/debito, non toccate)

1. `plugin/opencode-tray.js`: `clean()` vs `safeField()` (due sanitizzatori sovrapposti).
2. `plugin/opencode-tray.js`: `categoryOf()` usa sia i set sia regex equivalenti.
3. `msgModel` / `seenEvents` crescono senza pruning in una sessione lunga.
4. `costi_modelli.json` non è letto da nessuno (valutare rimozione con l'utente).
5. Campi di protocollo `models`, `reason`, `pid`, `project`, `cwd` inviati e mai consumati
   (rimozione = cambio di protocollo, da approvare).
6. Lo switch `flash` su GNOME non ha effetto visivo (tenuto per parità).
