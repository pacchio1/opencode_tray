# Spec: stato viola "shell" (shell/subagent in esecuzione)

/goal Quando una shell o un subagent sta ancora lavorando (tool shell in
esecuzione, tool subagent in esecuzione, oppure sessione figlia/subagent al
lavoro con la principale ferma), l'icona del tray è **viola** su tutti i
frontend (Windows, GNOME, KDE), sotto il verde ma sopra il nero; giallo e
rosso restano sopra a entrambi. (Decisione invertita il 2026-12-15: prima
il viola vinceva sul verde, ora il verde vince sul viola.)

DONE WHEN:
□ Payload del plugin: una sessione `working` con attività shell/subagent (o
  sessione figlia con parentID) risulta nello stato protocollo `shell`; al
  termine del tool torna `working`.
□ Shell in background: resta viola anche a turno finito (sessione idle) finché
  la shell non esce, via eventi `shell.created/exited` (mappa owner per gli
  id) e part del tool (`input.background`, `metadata.status`).
□ `node --test "tests/**/*.test.mjs"` verde (nuovi casi: shell, subagent,
  figlio con parentID, working batte shell, attention/quota battono entrambi).
□ `bash tests/plasma/run-tests.sh` verde; `qmllint` pulito.
□ KDE live: plasmoid reinstallato e plasmashell riavviato; payload di prova
  `shell` → icona viola visibile nel pannello.
□ `readme.md`/`AGENTS.md` documentano il quinto colore.

INVARIANTS:
- Il protocollo HTTP non cambia forma: nuovo valore dello stato `shell` nei
  campi già esistenti (`state` e campo stato delle righe sessione).
- Dentro il plugin lo stato interno resta `working`: `shell` è derivato a
  livello di output (`effectiveState`), così guardie pending/quota e watchdog
  non cambiano comportamento.
- Giallo (attention) e rosso (quota) restano sopra a verde e viola; il verde
  resta sopra il viola. Ordinamento severità: idle 0, shell 1, working 2,
  attention 3, quota 4.
- Nessun test esistente indebolito: si aggiungono casi, si correggono solo
  asserzioni che descrivono il vecchio comportamento del tool shell.

CONTEXT:
- L'utente ha scelto: trigger = shell/subagent/tool-subagent in esecuzione o
  sessione figlia attiva; priorità viola > verde, attention/quota sopra.
- Strumenti visti nel log reale: `shell`, `subagent` (oltre a read/edit/...).
  Le categorie attività esistono già (`categoryOf`: command = shell).
- Le sessioni figlie (subagent) sono sessioni separate: il loro payload può
  portare `parentID` (Session.Info); il caso sincrono è coperto dall'attività
  `subagent` della sessione padre.
- C# usa l'ordine numerico dell'enum `TrayState` come severità: inserire
  `Shell = 2` e rinumerare Attention/Quota.

OUTPUT:
- Plugin v17 con stato derivato `shell`.
- `core.js`, estensione GNOME (`icon-shell.svg` viola), plasmoid KDE (icona
  staged), tray Windows (colore `#A855F7`), `send-test-state.py` con `shell`.
- Test nuovi/aggiornati e documentazione.

NOTA RI AVVIO: il plugin è caricato una volta sola da opencode; la copia live
si attiva solo riavviando opencode (interrompe questa sessione e curve), per
questo il riavvio opencode resta a carico dell'utente. Plasmoid/KDE vengono
invece reinstallati e plasmashell riavviato subito.
