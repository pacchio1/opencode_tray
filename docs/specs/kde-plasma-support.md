# Spec: supporto KDE Plasma 6 (plasmoid nativo)

/goal Rendi opencode-tray utilizzabile su KDE Plasma 6 con un applet nativo
(plasmoid), riusando plugin opencode, listener Python e modello condiviso
`core.js`, senza regressioni su GNOME e Windows.

DONE WHEN (ogni voce è sì/no):
□ `bash install-linux.sh` su KDE installa il plasmoid con `kpackagetool6`, il
  plugin opencode, le impostazioni e l'autostart; su GNOME continua a installare
  l'estensione GNOME come prima.
□ Il plasmoid `org.opencode.tray` è installato nella sessione KDE attuale e
  aggiunto al pannello; legge `/tmp/opencode-tray-state.json` e mostra i 4 stati
  (idle/working/attention/quota) con l'icona colorata giusta.
□ Il popup mostra: stato + istanze, costo stimato, tempo thinking/comando/edit,
  elenco istanze, reset costi, info costi, switch popup/suono/autostart,
  apertura cartelle, esci.
□ `node --test "tests/**/*.test.mjs"` verde con i test esistenti **invariati**.
□ `bash tests/plasma/run-tests.sh` verde: `core.js` eseguito nel motore JS di
  QML + logica del controller con IO finto.
□ `readme.md` e `AGENTS.md` documentano il frontend KDE e i comandi.

INVARIANTS (violazione = revert):
- Non cambiare il protocollo HTTP né il formato del payload/state; non toccare
  `src/OpencodeTray.cs` né `plugin/opencode-tray.js` per questo lavoro.
- `gnome-extension/lib/core.js` resta l'unica implementazione del modello: il
  plasmoid la importa (copiata come `core.mjs` in fase di install), mai duplicata.
- `core.js` deve restare eseguibile sia in Node sia nel motore JS di QML:
  niente object spread, `catch {}` senza binding, `??=`/`||=`, `replaceAll`.
- I test esistenti sono congelati: nessuna modifica a `tests/*.test.mjs`,
  `tests/mocks/`, fixture o asserzioni.
- Nessuna nuova dipendenza runtime: solo Plasma 6, Python 3 e gli strumenti già
  richiesti.

ESCALATE WHEN:
- servirebbe toccare il protocollo o il codice Windows;
- un test esistente dovesse cambiare;
- il plasmoid non si carica e per verificarlo servisse riavviare la sessione.

CONTEXT (fatti verificati il 2026-12-15):
- Sessione corrente: CachyOS (Arch-based), KDE Plasma 6.8.3 su Wayland,
  runtime Qt 6.12.1; `plasmashell` attivo; `kpackagetool6`, `qdbus6` presenti.
- Il listener GNOME è già attivo su 127.0.0.1:47110 e lo state file esiste:
  il plasmoid può essere verificato subito.
- QML importa file ES module solo con estensione `.mjs` (verificato con
  qmltestrunner); `core.js` ha solo 6 costrutti non supportati (object spread,
  `catch {}`), correggibili senza cambiarne il comportamento.
- QML non può leggere file locali con XMLHttpRequest di default
  (`QML_XHR_ALLOW_FILE_READ` non impostabile per l'utente): si usa
  `Plasma5Support.DataSource` con engine `executable` per lettura/scrittura
  (verificato in qmltestrunner: `cat` e `bash -c '... > file'` funzionano).
- `kpackagetool6` non copia i symlink nel pacchetto (verificato): `core.mjs`,
  icone e script vanno copiati in uno staging prima dell'installazione.
- `PlasmoidItem` non è istanziabile fuori da plasmashell: la logica va in un
  modulo JS puro testabile, `main.qml` resta solo glue UI.

OUTPUT:
- `plasma-applet/`: package Plasma 6 (metadata.json, contents/ui/*.qml,
  contents/lib/tray.mjs, README).
- `tests/plasma/`: test qmltestrunner + `run-tests.sh` (staging + esecuzione).
- `install-linux.sh` e `linux-start.sh` aggiornati; `readme.md`, `AGENTS.md`,
  `gnome-extension/README.md` dove serve.
- Risposta finale: sintesi, file cambiati, verifiche eseguite, gap residui.

BUDGET: una sessione di lavoro; se la verifica dal vivo non è raggiungibile,
consegno il miglior stato + elenco esplicito dei gap.
