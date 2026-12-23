# Spec: "Modelli per slot" — percentuali d'uso e scelta modello per tier

/goal Il tray (GNOME + KDE) mostra nel menu la sezione "Modelli per slot" con la
percentuale d'uso reale dei bucket **search**, **coding**, **code review**
(dallo storico locale di OpenCode) e, per ogni bucket, un sottomenu con il
modello attivo dei tre tier di routing (solo OpenCode / OpenRouter / complete
free) e i 2 modelli più usati per i due tier provider; il clic su un modello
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
- Attribuzione: si guarda prima il **modello realmente usato** (`tier` +
  `model.id`) confrontato con i modelli configurati negli slot dei due tier in
  `routing/`; se il modello compare solo in slot di un solo bucket vince quel
  bucket (es. `opencode/hy4-flash-free` -> `search`, anche se l'agente è
  `build`). Se il modello non è configurato (storico) o compare in più bucket
  (es. `deepseek-v4.1-flash-free` in `coding-hard` e `review`) si ricade
  sullo slot dell'agente. Gli agenti non mappati restano esclusi.
- Percentuale bucket = token bucket / token attribuiti totali (interi, somma
  100 ± 1; quota > 0 arrotondata a 0 resa come `<1%` da `Core.pct`).
- Percentuale modello = token modello / token del bucket.
- Agenti non mappati: esclusi dai totali, elencati come diagnostica (`O|`).

## Mappatura agenti → slot (DERIVATA dalla config)

Lettura di `~/.config/opencode/opencode.jsonc`: per ogni agente si prende la
riga `"model": "{file:routing/active/<slot>}"` associata al blocco
`"<agente>": {`. Nessuna mappa hardcoded; se il file manca si usa la mappa di
fallback e lo si registra nel log (`agent-slot: config mancante`). Questa
mappa decide solo quando il modello realmente usato non identifica un bucket
unico (vedi sopra).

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
A|ses_1|build|coding|coding            sessione -> agente, slot, bucket (da session_v2)
O|build|0                              agenti non mappati (diagnostica)
```

Con `--out PATH` scrive anche il JSON cache letto dalle UI (atomico,
`os.replace`): `{version, ts, status, total, buckets[{key,label,tokens,share,
slots[],tiers{opencode,openrouter}{tokens,share,models[]}}], active{tier:{slot:
model}} (tier: opencode, openrouter, free), sessions{sid:{agent,slot,bucket}}, other[]}`. DB assente/illeggibile
→ `status:"nodata"`, exit 0 (la UI mostra `n/d`).

`set` valida `tier` (dir esistente), `slot` (file esistente nella dir del tier)
e `model` (`provider/model-id`, niente spazi/newline, < 200 char), scrive il
file in modo atomico e poi esegue `opencode reload` (come `oc-tier`); reload
saltato con `--no-reload`.

## Bucket corrente nelle Istanze opencode

Per sapere cosa sta facendo ogni istanza, lo stesso `report` legge (sola
lettura, stessa connessione) anche `session_v2`: per ogni sessione usa la
stessa regola modello -> slot/bucket (dal campo `model`, se presente; le
tabelle senza colonna `model` ricadono sull'agente), altrimenti l'agente
mappato con la mappa derivata da `opencode.jsonc`. La tabella mancante o
illeggibile non è un errore: `sessions` resta vuoto. La mappa finisce nel JSON
cache (`A|sid|agent|slot|bucket` nelle righe di `report`).

Nelle UI (GNOME e KDE) ogni riga di `Istanze opencode` mostra i bucket distinti
delle sessioni **vive e non idle** dell'istanza, in ordine di bucket, prima
dell'attività: `proj - sta lavorando (coding · modello)`, con più bucket
`proj - sta lavorando (coding, code review · modello)`. Senza sessione nota o
senza bucket la riga resta com'era (`proj - sta lavorando (modello)`). Il
plugin e il protocollo HTTP non cambiano: il dato arriva dalla cache del
helper già refreshato in background, quindi nessuna attesa bloccante. Mentre il
menu è aperto le righe delle istanze possono aggiornarsi, mentre i sottomenu
dei bucket restano rinviati alla chiusura.

## Modello in uso nelle Istanze opencode (estensione della specifica)

Le righe di `Istanze opencode` mostrano anche **quale modello sta usando** ogni
istanza viva e non idle. Il dato arriva dal plugin: il modello assistant più
recente della sessione (`message.updated`, `providerID/modelID`) è codificato
come **pseudo-record** `@last|provider/model` in testa al blob `modelli` della
riga `sessions`. Il pseudo-record ha 2 campi `|` invece di 9: i tray vecchi lo
scartano come record malformato e leggono tutti gli altri record senza
perdere token/costi. Le righe a 10 campi restano valide e le etichette non
cambiano quando `@last` manca.

Il plugin segnala `lastModel` per **ogni provider**, compresi quelli OpenRouter
(`console-openrouter/...`): il filtro che esclude OpenRouter dai token resta
invariato per il costo, ma non si applica al modello in uso. Le controparti
Linux (`core.js`, usato da GNOME e KDE) e Windows (`SessionStat.LastModel` in
`src/OpencodeTray.cs`) leggono il campo opzionale.

Regola di visualizzazione (`instanceLabel` / `InstanceLabel`):
- se l'attività è `modello`, il testo diventa `modello: <modello>` al suo posto;
- altrimenti `modello: <modello>` è aggiunto dopo attività/motivo;
- più sessioni live con modelli diversi: nomi distinti separati da `, `;
- il nome è shorter (`providerID/modelID` -> `modelID`), con normalizzazione
  del tier OpenRouter (vedi sotto). Senza `lastModel` la riga è identica a
  quella storica.

Esempio: `proj - sta lavorando (coding · modello: tencent/hy4-flash)`.

## Normalizzazione provider OpenRouter

I file di routing della macchina reale contengono valori come
`console-openrouter/tencent/hy4-flash`, mentre le righe `M|` del DB usano
`openrouter/tencent/hy4-flash`. Senza normalizzazione la riga attiva OpenRouter
mostra il prefisso grezzo e non coincide con il modello attivo del DB.

`core.js` normalizza i riferimenti al momento della lettura: un prefisso
`opencode*` diventa `opencode/`, un prefisso che finisce con `-openrouter`
(es. `console-openrouter`) o è `openrouter` diventa `openrouter/`. La
normalizzazione vale per `activeModel`, per il confronto con i candidati e per
`shortModel`; i file di routing e i comandi `set` non cambiano.

## UI

GNOME (`extension.js`): riga non interattiva `Modelli per slot: 60%
search · 35% coding · 5% code review`, subito sotto la riga `tempo: ...`
e prima di `Istanze opencode`, seguita da **tre sottomenu di primo livello**
direttamente nel menu del tray: `search 60%`, `coding 35%`,
`code review 5%`. Niente sottomenu annidati: GNOME Shell tiene
un solo sottomenu aperto per menu top-level (`PopupMenu._setOpenedSubMenu`
chiude il padre quando se ne apre uno interno). Ogni sottomenu contiene:
modello solo OpenCode attivo, modello OpenRouter attivo e modello complete
free attivo (righe non interattive, senza spunta) e, dopo un separatore, fino
a 2 candidati alternativi per i tier provider: il modello attivo non è mai
ripetuto come candidato. Il clic chiama
`slot-usage.py set <tier> <slot-primario> <model>`; slot primario = `search`,
`coding`, `review` (coding-fast/hard restano fallback non toccati).

KDE (`contents/lib/tray.mjs` + `contents/ui/*.qml`): stesse voci e stesse
azioni; l'helper è copiato nel pacchetto da `plasma-applet/tools/stage.sh`.

Aggiornamento: la UI legge il JSON cache solo quando cambia la firma
**mtime+size** (`stat`, nessuna rilettura/parsing inutile) e rilancia `report`
in background ogni 60 s (GNOME, max uno spawn ogni 5 s) / 30 s (KDE) e
all'apertura del menu; i comandi sono avvolti da `timeout` (10 s report, 30 s
set) e il DB usa `busy_timeout=2000`; nessuna attesa bloccante, mai >200 ms di
blocco nel thread UI. I rebuild del menu ignorano il campo `ts` del cache e,
mentre il menu è aperto, gli aggiornamenti dei dati restano in attesa e
vengono applicati alla chiusura, così i sottomenu non vengono distrutti
sotto il puntatore.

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
