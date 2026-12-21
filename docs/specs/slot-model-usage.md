# Spec: "Modelli per slot" — percentuali d'uso e scelta modello per tier

/goal Il tray (GNOME + KDE) mostra nel menu la sezione "Modelli per slot" con la
percentuale d'uso reale dei bucket **search/info**, **coding**, **code review**
(dallo storico locale di OpenCode) e, per ogni bucket, un sottomenu con i 2
modelli più usati per tier (free OpenCode / OpenRouter); il clic su un modello
scrive lo slot di routing del tier corrispondente e ricarica OpenCode.

## Fonte dati (schema VERIFICATO, non ipotizzato)

`~/.local/share/opencode/opencode.db` (SQLite, 78 MB, `session_message` 6059
righe, scansione completa dei 5292 messaggi assistant in 0.2 s):

- `session_message(id, session_id, type, seq, time_created, time_updated, data)`
- per `type='assistant'`, `data` è JSON con: `agent`, `model{providerID,id}`,
  `tokens{input,output,reasoning,cache{read,write}}`, `cost`.
- Agenti osservati: `build` (5055), `harness-auditor` (147), `general` (37),
  `agentic-coding-dogma` (18), `plan` (10), `review` (9), `explore` (4).
- Provider osservati: `opencode`, `opencode-go`, `openrouter`, `console-openrouter`.

Apertura **sola lettura** (`file:...?mode=ro`, `busy_timeout=2000`), mai scritture.

## Metrica

- Unità: **token** = `input + output + reasoning + cache.read + cache.write` di
  ogni messaggio assistant. Finestra: tutto lo storico presente nel DB.
- `tier` del messaggio: `opencode` se `providerID` è `opencode`/`opencode-go`
  (prefisso `opencode`), altrimenti `openrouter`.
- `modello` normalizzato: `<tier>/<model.id>` (es. `openrouter/xiaomi/mimo-v2.6-flash`),
  la stessa forma del contenuto dei file slot.
- Bucket: `search` = slot `search`; `coding` = `coding` + `coding-fast` +
  `coding-hard`; `review` = `review` + `review-final`.
- Percentuale bucket = token bucket / token attribuiti totali (interi, somma
  100 ± 1; quota > 0 arrotondata a 0 resa come `<1%` da `Core.pct`).
- Percentuale modello = token modello / token del bucket.
- Agenti non mappati: esclusi dai totali, elencati come diagnostica (`O|`).

## Mappatura agenti → slot (DERIVATA dalla config)

Lettura di `~/.config/opencode/opencode.jsonc`: per ogni agente si prende la
riga `"model": "{file:routing/active/<slot>}"` associata al blocco
`"<agente>": {`. Nessuna mappa hardcoded; se il file manca si usa la mappa di
fallback e lo si registra nel log (`agent-slot: config mancante`).

## Formato dell'helper

`gnome-extension/tools/slot-usage.py` (stdlib, nessuna dipendenza):

```
slot-usage.py report [--db PATH] [--config PATH] [--routing PATH] [--out PATH] [--top N]
slot-usage.py set <tier> <slot> <model> [--routing PATH] [--no-reload]
```

`report` stampa righe deterministiche (`|` separatore, ordine fisso):

```
# slot-usage v1
B|search|1200|60                       bucket, token, % del totale
U|search|search|1200|100               bucket, slot, token, % del bucket
T|search|opencode|900|75               bucket, tier, token, % del bucket
M|search|search|opencode|opencode/hy4-flash-free|500|42   top N per slot+tier
S|opencode|search|opencode/hy4-flash-free                 valore attivo dello slot
O|build|0                              agenti non mappati (diagnostica)
```

Con `--out PATH` scrive anche il JSON cache letto dalle UI (atomico,
`os.replace`): `{version, ts, status, total, buckets[{key,label,tokens,share,
slots[],tiers{opencode,openrouter}{tokens,share,models[]}}], active{tier:{slot:
model}}, other[]}`. DB assente/illeggibile → `status:"nodata"`, exit 0 (la UI
mostra `n/d`).

`set` valida `tier` (dir esistente), `slot` (file esistente nella dir del tier)
e `model` (`provider/model-id`, niente spazi/newline, < 200 char), scrive il
file in modo atomico e poi esegue `opencode reload` (come `oc-tier`); reload
saltato con `--no-reload`.

## UI

GNOME (`extension.js`): voce `Modelli per slot: 60% search/info · 35% coding ·
5% code review`; per bucket un sottomenu con: modello free attivo, modello
OpenRouter attivo, separatore, fino a 2 candidati per tier (✓ sull'attivo).
Il clic chiama `slot-usage.py set <tier> <slot-primario> <model>`; slot primario
= `search`, `coding`, `review` (coding-fast/hard restano fallback non toccati).

KDE (`contents/lib/tray.mjs` + `contents/ui/*.qml`): stesse voci e stesse
azioni; l'helper è copiato nel pacchetto da `plasma-applet/tools/stage.sh`.

Aggiornamento: la UI legge il JSON cache solo quando cambia la firma
**mtime+size** (`stat`, nessuna rilettura/parsing inutile) e rilancia `report`
in background ogni 60 s (GNOME, max uno spawn ogni 5 s) / 30 s (KDE) e
all'apertura del menu; i comandi sono avvolti da `timeout` (10 s report, 30 s
set) e il DB usa `busy_timeout=2000`; nessuna attesa bloccante, mai >200 ms di
blocco nel thread UI.

## Test

- `tests/tools/make-slot-usage-db.py`: DB SQLite sintetico + config + routing in
  tmp (60/35/5 sui bucket), nessun dato reale.
- `tests/slot-usage.test.mjs`: helper end-to-end (righe, JSON, `set`, nodata).
- `tests/core.test.mjs`: parser righe, normalizzazione JSON, summary, `<1%`.
- `tests/gnome-shell.test.mjs`: label del menu e click → comando `set`.
- `tests/plasma/tst_tray.qml`: comandi e `slotBuckets()` del controller.
- `scripts/verify.sh`: `git diff --check`, test Node, test Plasma, `qmllint`
  (se presente), `scripts/check-test-integrity.sh`; `tests.sha256` dopo il verde.

## Scope e limiti dichiarati

- Linux (GNOME + KDE). Parità Windows (`src/OpencodeTray.cs`) fuori scope: la
  build/verifica Windows non è eseguibile in questo ambiente.
- `plugin/opencode-tray.js` e il protocollo HTTP non cambiano.
- `qmllint`/`qmltestrunner` non sono installati qui: il passo QML è saltato con
  avviso (come già fa `tests/plasma/run-tests.sh`), quindi la verifica QML è
  limitata alla sintassi e ai test del controller in Node? No: `tst_tray.qml`
  resta non eseguito finché manca `qmltestrunner` — gap dichiarato.
- Il reload di OpenCode è eseguito solo dall'azione utente (come `oc-tier`),
  mai dai test (`--no-reload`).
