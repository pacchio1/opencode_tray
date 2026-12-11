# Fase 2 — Osservabilità

Obiettivo: nessuna eccezione silenziosa; log strutturati con timestamp, componente,
messaggio e **stack trace**; traccia sulle chiamate ai servizi esterni (loopback e file).

## Cosa è stato fatto (commit `e46b6dc`, `1a03d01`, `9dc51ed`, `74a5692`)

| Componente | Prima | Dopo |
| --- | --- | --- |
| `plugin/opencode-tray.js` | `catch {}` ovunque | `diagErr(scope, e)` → riga `ERRORE scope: Type: msg \| stack...` in `plugin-events.log`; helper `diag()` mai ricorsivo; esito del POST loggato **una volta per cambio di esito** (`POST http://127.0.0.1:47110/state -> ok (12 ms)` / `fallito (AbortError)`) |
| `src/OpencodeTray.cs` | `catch { }` in ~25 punti | handler globali `UnhandledException`, `Application.ThreadException`, `UnobservedTaskException`; `LogError(scope, ex)` con stack su `tray.log` e **deduplica delle ripetizioni consecutive**; tutti i `catch` con `Exception` ora loggano |
| `gnome-extension/extension.js` | `catch (_e) {}` | `logError(scope, e)` con stack su `tray.log` + deduplica |
| `gnome-extension/listener/opencode-tray-listener.py` | `except Exception: "{}"` | stderr con `traceback` per errori imprevisti (404 del file di stato = normale, non loggato) |
| `gnome-extension/cost-info-window.py` | fallback silenziosi | stack nel messaggio di errore e su stderr per l'ultimo fallback |

## Principio rispettato

Nessun `throw` aggiunto, nessuna firma cambiata, nessun comportamento modificato:
i `catch` continuano a non rilanciare, ora solo registrano. Verificato da 49 test Node verdi.

## Catch rimasti volutamente silenziosi (documentati)

- Cleanup/shutdown: `Dispose`, `client.Close`, `listener.Stop`, `ReleaseMutex`, `FinalReleaseComObject`.
- Fallback controllati: `mtime` facoltativo, canberra→paplay, zenity→xmessage, GTK→fallback.
- Control flow: porta occupata (`Start()` → `false`, già loggato dal chiamante), mutex singola istanza.
- Il logger stesso (eviterebbe ricorsione).

## Limiti di verifica

- La tray Windows è stata riavviata e verificata (PID nuovo, porta in ascolto, exe più recente del sorgente).
- **Lato GNOME non è riavviabile su questa macchina (Windows)**: modifiche verificate da test mockati
  (`tests/gnome-shell.test.mjs`) e dal test HTTP reale del listener. Su una sessione GNOME serve
  `gnome-extensions disable/enable opencode-tray@local` + riavvio del listener.
- **Plugin opencode**: la copia installata è aggiornata (`install.ps1`), quella in memoria no:
  richiede `opencode service restart` (riavvia il server di questa conversazione, quindi da eseguire
  solo alla fine o manualmente).
