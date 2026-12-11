# Fase 3 — Rete di sicurezza

## Comando unico

```powershell
powershell -ExecutionPolicy Bypass -File smoke.ps1
# esito atteso: SMOKE VERDE
# (--SkipTray su una macchina senza tray installata)
```

1. **Test Node** `node --test "tests/**/*.test.mjs"` (49 test) — modello condiviso, estensione
   GNOME con mock della shell, listener HTTP reale, plugin end-to-end.
2. **Test C#** `tests/csharp/run-tests.ps1` (25 test, nuovi) — compila `src/OpencodeTray.cs` +
   `src/AssemblyInfo.cs` + `tests/csharp/UnitTests.cs` con `csc /main:OpencodeTray.Tests.Program`:
   stesso assembly, entry point di test, **nessuna modifica al codice di produzione**.
3. **Smoke tray** `tests/smoke-tray.ps1` (9 controlli) sulla app Windows reale.

## Flussi critici coperti (emersi dalla mappa)

| Flusso critico (mappa §9) | Copertura |
| --- | --- |
| Ricezione e aggregazione dello stato | smoke tray (POST reali) + `core.test` + `plugin.test` |
| Conteggio costi / delta / baseline | `ModelStat.Delta`, `Instance` baseline (C#), `core.test` (JS) |
| Stato `quota` con hold | `plugin.test` ("quota state is held…") + smoke tray (stato Quota ricevuto) |
| Persistenza / riavvio | smoke tray ("totali sopravvivono al riavvio") + `core.test` |
| Timeout heartbeat → idle | `core.test` ("heartbeat timeout turns sessions dead…") |

## Test di caratterizzazione del modulo più sospetto

Il modulo più sospetto era la tray C# (zero test, calcoli di denaro, parsing del protocollo).
`tests/csharp/UnitTests.cs` descrive il comportamento **attuale** di:

- `ModelStat.Delta`: primo valore, differenza, reset assoluto quando il cumulativo scende;
- `Instance`: accumulo, baseline "Reset cost count", costo mai negativo, valore assoluto che sostituisce;
- `ParseSessions` / `ParseModels` / `ParseState`: record malformati scartati, stato sconosciuto → idle;
- `IsRootOrHome` / `BaseName`: la home non è un progetto, le sottocartelle sì;
- `Pct` / `TimingLabel` / `Money` / `Tok`: formattazione identica a quella testata lato JS.

## Note

- Lo smoke tray salva e ripristina `cost-totals.txt` / `cost-base.txt` e riavvia la tray: i dati
  dell'utente restano invariati a fine test.
- Lo stato `idle` end-to-end non è forzabile mentre la sessione opencode reale è attiva (la tray mostra
  il peggiore tra le istanze): è coperto dai test unitari di `ParseState`/severità/`recompute` e dalle
  righe `stato -> Idle` che la tray reale scrive a fine turno.
- L'icona non è verificabile a video in modo affidabile (icona nell'area nascosta): la catena
  stato → icona è verificata da test (stati) e dal codice `UpdateIcon` (4 stati distinti).
