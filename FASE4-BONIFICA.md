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

## P0 (secondo ciclo) — le sessioni non arrivavano più alla tray con opencode 2.x

**Fatto (segnalato dall'utente: icona mai verde, istanze sbagliate):** la tray restava
`idle` mentre si lavorava. Catturando i payload reali (`tests/tools/capture-payloads.mjs`):
`sessions` vuoto e `cwd` = home.

**Causa (verificata con lo spec OpenAPI del server v2.4.3 e `GET /api/session`):**
in opencode 2.x la cartella di una sessione è `location.directory` (`data.location` negli
eventi), mentre `sessionDirectoryOf` cercava solo `directory` / `info.directory` /
`info.path`. Le sessioni restavano senza progetto e `sessionsLine()` le scartava
(regola anti-istanza-fantasma). Conseguenza: tray sempre idle e istanze solo quelle vecchie
persistite.

**Fix:**
- `sessionDirectoryOf` accetta anche `location.directory` (in cima, in `info` e in `session`);
- `message.updated` legge `info.location.directory` oltre a `info.path.cwd`;
- per le sessioni già aperte all'avvio (nessun `session.created`) il plugin chiede la
  cartella al server una sola volta per sessione (`ctx.session.get`), via
  `OpencodeTrayPlugin({ resolveDirectory })` dal `setup(ctx)` v2. In v1 non cambia nulla.

**Test che lo copre:** `tests/plugin.test.mjs` → "v2: the session directory comes from
data.location.directory" e "v2: an existing session resolves its directory through the
server" (entrambi rossi prima del fix, verdi dopo; 51/51 test Node).

## Pulizia dei dati di test

I totali contenevano istanze finte create dagli smoke test (`c:\stress`, `c:\lock`,
`c:\lock2`, `c:\race`, `c:\race2`, `?` e i loro ultimi cumulativi): erano le "istanze non
corrette" nel menu. Rimosse con la tray ferma (backup in `%TEMP%\cost-totals.backup.txt`).
Gli smoke test salvano/ripristinano già i dati utente; questa pulizia ha eliminato le copie
scritte dopo l'ultimo ripristino.

## P2 (terzo ciclo) — l'elenco istanze non diceva QUALE istanza chiedeva

**Fatto (segnalato dall'utente):** con un'istanza in attesa il menu mostrava
`RegistroPrototipi - in attesa (modello)`: l'attività in corso copriva il motivo.

**Fix:** per `attention`/`quota` la riga mostra il motivo
(`opencode asks you for a response`), altrimenti l'attività. Stessa regola in
`InstanceLabel` (C#) e `TrayModel.instanceLabel` (core.js).
**Test:** `tests/core.test.mjs` → "an attention instance shows the request reason, not the running activity"
(52/52 Node verdi). Lato C# verificato dalla compilazione (il test runner C# non è più eseguibile
su questa macchina, vedi sotto).

## Antivirus: tests/csharp/run-tests.ps1

Su questa macchina Cynet segnala `tests/csharp/run-tests.ps1` (invocazione di `csc.exe` da
PowerShell, categoria "Malicious Script Command", Alert Only). Il file resta nel repo ma
**non viene più eseguito**: rimosso dal hook `pre-commit` e saltato da `smoke.ps1`
(opt-in con `-WithCsharp` quando le esclusioni dell'antivirus sono attive).

## Priorità residue (P2/debito, non toccate)
1. `plugin/opencode-tray.js`: `clean()` vs `safeField()` (due sanitizzatori sovrapposti).
2. `plugin/opencode-tray.js`: `categoryOf()` usa sia i set sia regex equivalenti.
3. `msgModel` / `seenEvents` crescono senza pruning in una sessione lunga.
4. `costi_modelli.json` non è letto da nessuno (valutare rimozione con l'utente).
5. Campi di protocollo `models`, `reason`, `pid`, `project`, `cwd` inviati e mai consumati
   (rimozione = cambio di protocollo, da approvare).
6. Lo switch `flash` su GNOME non ha effetto visivo (tenuto per parità).
