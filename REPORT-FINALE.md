# Fase 5 + Report finale

## Guardrail (Fase 5)

| Guardrail | Stato | Come |
| --- | --- | --- |
| `.gitignore` | ✅ | `tests/csharp/bin/`, `__pycache__/`, `*.pyc`, `*.tmp` |
| Controllo sintassi JS | ✅ | `node --check` su plugin, `core.js`, `extension.js` (senza dipendenze) |
| Controllo sintassi Python | ✅ | `python -m py_compile` sui 3 script |
| Linting JS | ➖ non applicabile senza nuove dipendenze | nessun linter installato nel progetto; aggiungerne uno (eslint) richiede approvazione esplicita (vincolo "niente dipendenze senza motivazione") |
| Tipi | ➖ non applicabile | JS puro + C# 4.x: nessun type checker installabile senza dipendenze; il contratto del protocollo è documentato in testa a `core.js` e nei test |
| pre-commit hook | ✅ | `hooks/pre-commit` (versionato) + `git config core.hooksPath hooks`: sintassi, `node --test`, test C#. Lo smoke tray completo NON è nel hook (riavvia la tray) |
| Un solo comando per tutto | ✅ | `powershell -ExecutionPolicy Bypass -File smoke.ps1` |

## Stato delle fasi

| Fase | Stato | Evidenza |
| --- | --- | --- |
| 0 Salvataggio | ✅ (con nota) | repo git, commit `412bd3d`; tag "stato attuale" non creato (manca approvazione); README già completo; **nessun database** |
| 1 Mappa | ✅ | `FASE1-MAPPA.md`; `git diff` vuoto in fase |
| 2 Osservabilità | ✅ | `FASE2-OSSERVABILITA.md`; handler globali, log con stack, deduplica |
| 3 Rete di sicurezza | ✅ | `FASE3-TEST.md`; `smoke.ps1` verde: 49 Node + 37 C# + 11 smoke tray |
| 4 Bonifica | ✅ | `FASE4-BONIFICA.md`; P0, P1, P2 chiusi con test |
| 5 Guardrail | ✅ | questo documento |

## Comportamento dell'app verificato
| Verifica | Esito | Evidenza |
| --- | --- | --- |
| Sessione registrata per progetto | ✅ | smoke tray: `smoke-proj` nei totali |
| Prezzo del modello registrato | ✅ | smoke tray: `smoke-model` con `0.004000` |
| Stato **working** | ✅ | `stato -> Working` nel log della tray reale |
| Stato **attention** | ✅ | `stato -> Attention` |
| Stato **quota** | ✅ | `stato -> Quota` |
| Stato **idle** | ✅ | transizioni reali `stato -> Idle` nel log + test `ParseState`/`recompute` |
| Icona colorata per stato | ✅ | test C#: i 4 stati hanno colori distinti e il disegno li usa (idle nero, working verde, attention giallo, quota rosso) |
| La home non è un progetto | ✅ | smoke tray + test C# + test JS |
| Totali sopravvivono al riavvio | ✅ | smoke tray (stop/start della tray) |
| Costo mostrato = somma dei totali | ✅ | menu reale `opencode: ca. 6.44 $` vs `cost-totals.txt` = 6.438633 $ |
| Stato **idle** end-to-end | ✅ | `--test-idle` sulla tray reale → `stato -> Idle` in `tray.log` |
| Finestra Cost info | ✅ (codice) / ⚠️ (finestra) | report generato e testato (`CostReportTests`); la finestra non è catturabile in questa sessione non interattiva |

### Secondo ciclo (segnalazione utente: "status non verde, istanze sbagliate")

| Verifica | Esito |
| --- | --- |
| Causa trovata | ✅ i payload reali avevano `sessions` vuoto: opencode 2.x usa `location.directory`, il plugin non lo leggeva |
| Fix | ✅ plugin: location + risoluzione via `ctx.session.get` per le sessioni già aperte |
| Test | ✅ 2 nuovi test plugin (rossi prima, verdi dopo) |
| Istanze finte nei totali | ✅ rimosse (backup salvato) |
| Attivazione | ⏳ richiede `opencode service restart` (riavvia il server di questa conversazione: da eseguire quando decidi tu) |

### Screenshot come evidenza (richiesto)

`tests/tools/screenshot.ps1` (Windows: striscia inferiore) e `tests/tools/screenshot.sh`
(Linux: striscia superiore) catturano l'area tray/panel, la salvano in `tests/artifacts/`
e contano i pixel dei 4 colori di stato (`-Expect working` fa fallire se assente).
È invocato come passo 4/4 di `smoke.ps1`.

## Cosa è rimasto (priorità residue, non toccate)

Vedi `FASE4-BONIFICA.md` §"Priorità residue": duplicazioni interne al plugin, pruning di
`msgModel`/`seenEvents`, `costi_modelli.json` inutilizzato, campi di protocollo non consumati,
switch `flash` su GNOME senza effetto.

## Nota sulle fasi non verificate su questa macchina

- **GNOME**: non presente su Windows. Le modifiche a `extension.js`/listener sono verificate
  dai test mockati e dal test HTTP reale del listener; il riavvio dell'estensione va fatto su
  una sessione GNOME (`gnome-extensions disable/enable opencode-tray@local`).
- **Plugin opencode in memoria**: la copia installata è aggiornata, ma opencode carica i
  plugin all'avvio: serve `opencode service restart`, che riavvia il server di questa
  conversazione e quindi **non è stato eseguito automaticamente** (interromperebbe la sessione).
  Le modifiche del plugin sono solo di logging e sono coperte dai test end-to-end del plugin.
- **Tray Windows**: riavviata dopo ogni modifica (processo in esecuzione, porta 47110 in ascolto,
  exe più recente del sorgente).
