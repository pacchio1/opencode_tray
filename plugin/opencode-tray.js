/**
 * opencode-tray - plugin bridge
 *
 * Sends opencode session state to the tray (Windows notification area or
 * GNOME Shell panel):
 *
 *   idle      -> black icon    (finished / waiting for you to write)
 *   working   -> green icon    (working: model or tool running)
 *   attention -> yellow icon   (really needs your response: question,
 *                               permission, error, unstable connection)
 *   quota     -> red icon      (opencode credits exhausted)
 *
 * Yellow stays on until the request is satisfied, so it does NOT turn on
 * at every end of turn: if opencode has simply finished writing and is waiting
 * for the next message, the icon stays black.
 *
 * Each session is followed separately: the tray groups by project
 * (work folder), so you can see which project is going and which is
 * blocked waiting for a response.
 *
 * Cost estimation is "how much would I pay if the model were not free":
 * free models (e.g. "-free") are evaluated with the price list of the
 * closest paid twin (e.g. minimax-m3.1-flash-free -> minimax-m3).
 * Only opencode provider tokens enter the estimate ("opencode",
 * "opencode-go"): those passed by openrouter have a different list
 * and are excluded.
 *
 * The tray app listens on 127.0.0.1:47110 (variable OPENCODE_TRAY_PORT to change).
 * If the tray app is not running the request fails and is ignored.
 */

const PORT = Number(process.env.OPENCODE_TRAY_PORT || 47110)
const ENDPOINT = "http://127.0.0.1:" + PORT + "/state"
const HEARTBEAT_MS = 4000
const TIMEOUT_MS = 800

const INSTANCE = String(process.pid || "0")

// plugin version: tray does not use it, only to verify which
// version was loaded in memory by each opencode process
const PLUGIN_V = 26

const REASON_QUESTION = "opencode asks you for a response"
const REASON_PERMISSION = "opencode asks for a permission"
const REASON_ERROR = "error during execution"
const REASON_RETRY = "unstable connection: retrying"
const REASON_QUOTA = "opencode free limit reached (credits exhausted)"

// opencode segnala il esaurimento crediti con errori tipo:
//   "AI.Error.QuotaExceeded: Free usage limit reached... subscribe to OpenCode Go"
// Cercato nel payload dell'evento, qualunque sia la forma del campo errore.
const QUOTA_RE = /quotaexceeded|free usage limit reached|usage limit reached|insufficient (?:credit|balance|funds)|out of credits?|no credits?|payment required|subscribe to opencode go|(?:status|code)["':\s]*429/i
let quotaDiagDone = false

const QUESTION_TOOLS = ["question", "ask_user", "askuser", "ask", "ask_user_question"]

// strumenti usati per dividere il tempo mostrato nel menu:
// comando = esecuzione shell, edit = scrittura file, tutto il resto = thinking
const COMMAND_TOOLS = new Set(["shell", "bash", "terminal", "cmd", "powershell", "pwsh", "execute", "run"])
const EDIT_TOOLS = new Set(["edit", "write", "patch", "apply_patch", "multiedit", "edit_file", "write_file"])
// tool che lanciano un subagent: mentre girano, il lavoro continua "in
// background" rispetto al turno principale -> stato viola ("shell")
const SUBAGENT_TOOLS = new Set(["subagent", "task"])

// names of already seen tools (diagnostics: which tool asks the user)
const seenTools = new Set()

// sessionID -> entry
//   state    : idle | working | attention | quota (internal shown state;
//              "shell" is derived at output time, see effectiveState)
//   child    : true for subagent child sessions (payload carries parentID)
//   reason   : shown status text
//   pending  : open request waiting for user; if set forces
//              "attention" even at end of turn, until satisfied
//   cwd      : session work folder (from message)
//   project  : work folder name
//   activity : what it is doing now (running tool, "response", "model")
//   lastModel: last model/provider seen in this session
const sessions = new Map()

let sent = { state: "idle", reason: "" }
let inFlight = false
let pending = null
let lastEventAt = Date.now()

// messageID -> { providerID, modelID, cwd }
// The model is in the assistant message.
const msgModel = new Map()

// Cumulative totals per session and model: sessionID -> Map("provider\0model" -> stats)
// They are the source of truth for the total: never pruned, so cost
// does not "go backward" when the time window expires.
const acc = new Map()

// Cost per hour ("yyyy-MM-dd HH"): for 24-hour / 7-day windows and
// weekly projection. Pruned to 31 days.
const buckets = new Map()

// Step gia' contati (partID -> { sid, at }): evita di contare due volte lo
// stesso step e viene potato a 14 giorni.
const seenSteps = new Map()

// Session metadata (sid -> { project, cwd, firstAt, timing }): saved to disk
// so total and working time do not restart from zero when opencode restarts.
const sessionMeta = new Map()

const BUCKET_KEEP_MS = 31 * 24 * 3600 * 1000
const SEEN_KEEP_MS = 14 * 24 * 3600 * 1000
const SESSION_KEEP_MS = 45 * 24 * 3600 * 1000
const SAVE_EVERY_MS = 20000

// diagnostics: already seen event types (to understand what arrives from bus)
const seenEvents = new Set()
let lastDiagTotal = -1

// Price list ($ per million tokens) taken from opencode local registry
// (~/.cache/opencode/models.json): serve a stimare il costo anche per i modelli
// "gratis" (o serviti via abbonamento) per cui opencode riporta cost = 0.
let priceTable = null
let priceTableStamp = -1

async function loadPrices(force) {
  if (priceTable !== null && !force) return priceTable
  const table = {}
  let stamp = -1
  try {
    const fs = await import("node:fs")
    const os = await import("node:os")
    const path = await import("node:path")
    const file = path.join(os.homedir(), ".cache", "opencode", "models.json")
    try {
      stamp = Math.floor(fs.statSync(file).mtimeMs)
    } catch {}
    const reg = JSON.parse(fs.readFileSync(file, "utf8"))
    for (const pid of Object.keys(reg)) {
      const models = reg[pid] && reg[pid].models
      if (!models) continue
      for (const mid of Object.keys(models)) {
        if (models[mid] && models[mid].cost) table[pid + "\u0000" + mid] = models[mid].cost
      }
    }
  } catch (e) {
    await diagErr("listino models.json", e)
  }
  priceTable = table
  priceTableStamp = stamp
  return priceTable
}

// opencode aggiorna models.json nel tempo: se il file e' cambiato si rilegge
// il listino, altrimenti la stima resta ferma a prezzi vecchi.
async function reloadPricesIfChanged() {
  try {
    const fs = await import("node:fs")
    const os = await import("node:os")
    const path = await import("node:path")
    const file = path.join(os.homedir(), ".cache", "opencode", "models.json")
    let stamp = -1
    try {
      stamp = Math.floor(fs.statSync(file).mtimeMs)
    } catch {}
    if (stamp < 0 || stamp === priceTableStamp) return
    await loadPrices(true)
    await diag("listino ricaricato: " + Object.keys(priceTable || {}).length + " modelli")
  } catch (e) {
    await diagErr("ricarica listino", e)
  }
}

// Modelli senza listino proprio (gratis): la stima usa il prezzo di un altro
// modello come riferimento. big-pickle (gratis) -> prezzi di minimax-m3.
const PRICE_ALIASES = {
  "big-pickle": { providerID: "opencode", modelID: "minimax-m3" },
  "big-pickle-free": { providerID: "opencode", modelID: "minimax-m3" },
  "muse-spark-1.3-contributor-free": { providerID: "opencode", modelID: "muse-spark-1.3" },
  "space-bunny-free": { providerID: "opencode-go", modelID: "space-bunny" },
  "beam-free": { providerID: "openrouter", modelID: "reflection/beam-1.0-501b-a23b" },
  "hy4-flash-free": { providerID: "openrouter", modelID: "tencent/hy4-flash" },
}

// Solo i provider di opencode entrano nella stima: openrouter (e gli altri
// aggregatori) hanno un listino proprio e non vanno mescolati.
function isOpencodeProvider(providerID) {
  if (!providerID) return false
  const p = String(providerID).toLowerCase()
  return p === "opencode" || p.indexOf("opencode-") === 0
}

function hasRate(c) {
  if (!c) return false
  return (
    (c.input || 0) > 0 ||
    (c.output || 0) > 0 ||
    (c.cache_read || 0) > 0 ||
    (c.cache_write || 0) > 0
  )
}

// "gemello a pagamento" di un modello gratis: stesso provider (o altro provider
// opencode quando il modello e' di opencode), nome piu' vicino possibile
// (es. minimax-m3.1-flash-free -> minimax-m3).
// Vince il modello con il prefisso comune piu' lungo col nome del modello gratis.
function paidTwin(providerID, modelID) {
  const t = priceTable || {}
  const base = String(modelID).replace(/-(contributor-)?free$/i, "")
  if (!base) return null
  const providers = [providerID]
  if (isOpencodeProvider(providerID)) {
    if (providerID !== "opencode") providers.push("opencode")
    if (providerID !== "opencode-go") providers.push("opencode-go")
  }
  let best = null
  for (const pid of providers) {
    const prefix = pid + "\u0000"
    for (const k of Object.keys(t)) {
      if (k.indexOf(prefix) !== 0) continue
      const cost = t[k]
      if (!hasRate(cost)) continue
      const mid = k.slice(pid.length + 1)
      if (pid === providerID && mid === modelID) continue
      let common = 0
      const max = Math.min(mid.length, base.length)
      while (common < max && mid[common] === base[common]) common++
      // il nome deve essere un "parente", non un modello completamente diverso
      if (common < 4) continue
      if (mid.indexOf(base) !== 0 && base.indexOf(mid) !== 0) continue
      if (
        !best ||
        common > best.common ||
        (common === best.common && pid === providerID && best.pid !== providerID) ||
        (common === best.common &&
          (pid === providerID) === (best.pid === providerID) &&
          mid.length < best.modelID.length)
      )
        best = { price: cost, modelID: mid, common: common, pid }
    }
  }
  return best ? { price: best.price, modelID: best.modelID } : null
}

// Prezzo da usare per (provider, modello): { price, as } dove "as" e' il
// modello con cui e' stato valutato (per l'etichetta).
function rateFor(providerID, modelID) {
  const t = priceTable || {}
  if (!providerID || !modelID) return null
  const direct = t[providerID + "\u0000" + modelID]
  if (direct && hasRate(direct)) return { price: direct, as: modelID }
  const alias = PRICE_ALIASES[modelID]
  if (alias) {
    const ac = t[alias.providerID + "\u0000" + alias.modelID]
    if (ac && hasRate(ac)) return { price: ac, as: alias.modelID }
  }
  const twin = paidTwin(providerID, modelID)
  if (twin) return { price: twin.price, as: twin.modelID }
  // fallback: stesso modelID sotto un altro provider
  const suffix = "\u0000" + modelID
  for (const k of Object.keys(t))
    if (k.endsWith(suffix) && hasRate(t[k])) return { price: t[k], as: modelID }
  return null
}

// Alcuni modelli hanno prezzi diversi quando il contesto supera la soglia
// (es. "context_over_200k" o la lista "tiers"): qui si sceglie la fascia giusta.
function ratesFor(price, inputTokens) {
  let p = price
  if (!p) return p
  // le "tiers" esplicite hanno precedenza: fascia di prezzo quando il
  // contesto supera la soglia indicata (es. size=512000 per contesti >512k).
  if (Array.isArray(p.tiers) && p.tiers.length > 0) {
    let best = null
    for (const t of p.tiers) {
      if (!t || !hasRate(t)) continue
      const size = tierSize(t.tier)
      if (!size || inputTokens <= size) continue
      if (!best || size > best.size) best = { size: size, rates: t }
    }
    if (best) return best.rates
    return p
  }
  // fallback legacy: senza "tiers", soglia fissa a 200k contesto
  if (p.context_over_200k && inputTokens > 200000) return p.context_over_200k
  return p
}

function tierSize(tier) {
  if (!tier) return 0
  if (typeof tier === "string") {
    const m = /size=(\d+)/.exec(tier)
    return m ? parseInt(m[1], 10) : 0
  }
  if (typeof tier === "object") {
    // opencode: { type: "context", size: N }
    if (tier.type && tier.type !== "context") return 0
    if (tier.size == null) return 0
    const n = parseInt(tier.size, 10)
    return isNaN(n) ? 0 : n
  }
  return 0
}

// Stima il costo di uno step dai token per milione, secondo il listino.
// I token di "reasoning" si pagano come l'output; il "cache_write", dove il
// listino non lo espone, si assume al prezzo dell'input.
// Se il modello non e' nel listino si usa il costo dichiarato dal provider
// (part.cost), che e' gia' il costo dello step (NON quello del messaggio:
// quello moltiplicato per gli step gonfierebbe la stima).
// Modelli senza gemello a pagamento nel listino opencode (e senza alias):
// prezzi STIMATI ($/1M token) per i modelli "free". La stima resta segnata
// come "costo stimato": serve comunque a non lasciare i costi a zero.
const ESTIMATED_RATES = {
  // nessun modello iceman a pagamento nel registry: classe flash, allineato
  // a minimax-m3.1-flash (cache_write, se presente, va al prezzo di input).
  "iceman-free": { input: 0.15, output: 0.6, cache_read: 0.015 },
}

function costForPrice(price, u) {
  const inRate = price.input || 0
  const outRate = price.output || 0
  const crRate = price.cache_read != null ? price.cache_read : inRate
  const cwRate = price.cache_write != null ? price.cache_write : inRate
  const output = (u.output || 0) + (u.reasoning || 0)
  const cost =
    (u.input || 0) * inRate +
    output * outRate +
    (u.cacheRead || 0) * crRate +
    (u.cacheWrite || 0) * cwRate
  return cost / 1e6
}

function estimateCost(u) {
  const r = rateFor(u.providerID, u.modelID)
  if (r) {
    // la scelta della fascia di prezzo dipende dal contesto TOTALE del
    // prompt (input + cache letta + cache scritta), non solo dall'input
    // non cached.
    const totalInput = (u.input || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0)
    return costForPrice(ratesFor(r.price, totalInput), u)
  }
  // Nessun listino (neanche gemello a pagamento): prezzo stimato se noto,
  // altrimenti costo dichiarato dal provider (part.cost), di norma 0 per i
  // modelli gratis. part.cost e' gia' il costo dello step, NON del messaggio.
  const est = ESTIMATED_RATES[u.modelID || ""]
  if (est) return costForPrice(est, u)
  return u.providerCost || 0
}

// Restituisce l'ID del modello il cui prezzo viene applicato (uguale al modello,
// o l'alias se il modello e' gratis senza listino). Serve da etichetta.
function pricedAsFor(providerID, modelID) {
  const r = rateFor(providerID, modelID)
  return r ? r.as : modelID
}

function round6(v) {
  return Math.round((v || 0) * 1000000) / 1000000
}

// Modello (provider + id) da usare per uno step: quello del messaggio
// assistant; se non e' ancora noto si usa l'ultimo visto nella sessione.
function modelOf(messageID, sid) {
  const m = msgModel.get(messageID)
  if (m && m.modelID) return { providerID: m.providerID || "", modelID: m.modelID }
  const e = sessions.get(sid)
  if (e && e.lastModel && e.lastModel.modelID) return e.lastModel
  return null
}

// Aggiunge uno step ai totali cumulativi della sessione.
function addStep(sid, model, tk, cache, providerCost) {
  const key = model.providerID + "\u0000" + model.modelID
  let per = acc.get(sid)
  if (!per) {
    per = new Map()
    acc.set(sid, per)
  }
  let a = per.get(key)
  if (!a) {
    a = {
      providerID: model.providerID,
      modelID: model.modelID,
      pricedAs: pricedAsFor(model.providerID, model.modelID),
      input: 0,
      output: 0,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
    }
    per.set(key, a)
  }
  const cost = estimateCost({
    providerID: model.providerID,
    modelID: model.modelID,
    input: tk.input || 0,
    output: tk.output || 0,
    reasoning: tk.reasoning || 0,
    cacheRead: cache.read || 0,
    cacheWrite: cache.write || 0,
    providerCost: providerCost || 0,
  })
  a.input += tk.input || 0
  a.output += tk.output || 0
  a.reasoning += tk.reasoning || 0
  a.cacheRead += cache.read || 0
  a.cacheWrite += cache.write || 0
  a.cost += cost

  const meta = metaOf(sid)
  if (!meta.firstAt) meta.firstAt = Date.now()

  // costo orario: base delle finestre 24h / 7gg
  const bucket = bucketKey(Date.now())
  let perBucket = buckets.get(sid)
  if (!perBucket) {
    perBucket = new Map()
    buckets.set(sid, perBucket)
  }
  perBucket.set(bucket, (perBucket.get(bucket) || 0) + cost)
  return cost
}

function metaOf(sid) {
  let m = sessionMeta.get(sid)
  if (!m) {
    m = { project: "", cwd: "", firstAt: 0, timing: { thinking: 0, command: 0, edit: 0 } }
    sessionMeta.set(sid, m)
  }
  return m
}

function bucketKey(ts) {
  const d = new Date(ts)
  const p = (v, n) => String(v).padStart(n || 2, "0")
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours())
}

function totalCost() {
  let total = 0
  for (const per of acc.values()) for (const a of per.values()) total += a.cost
  return round6(total)
}

// Costo degli ultimi N ms (finestra temporale), per sessione: letta dai
// cesti orari, quindi sopravvive al riavvio di opencode.
function windowCost(sid, ms) {
  const limit = Date.now() - ms
  const limitKey = bucketKey(limit)
  const per = buckets.get(sid)
  if (!per) return 0
  let sum = 0
  for (const [k, v] of per) {
    if (k >= limitKey) sum += v
  }
  return round6(sum)
}

// Riga compatta "un modello per record" (il parser C# e' minimale):
// provider|model|pricedAs|input|output|reasoning|cacheRead|cacheWrite|cost
function modelsLine() {
  const parts = []
  for (const per of acc.values()) {
    for (const a of per.values()) {
      parts.push([
        a.providerID, a.modelID, a.pricedAs,
        a.input, a.output, a.reasoning, a.cacheRead, a.cacheWrite,
        round6(a.cost),
      ].join("|"))
    }
  }
  return parts.join(",")
}

// Riga per sessione (un record per sessione, righe separate da "\n"):
//   sid|project|cwd|state|reason|activity|costo24h|costo7d|primoStep|modelli
// I record dei modelli sono separati da "," (ogni record ha 9 campi "|").
// L'ultimo modello assistant (QUALUNQUE sia il provider) viaggia come
// pseudo-record "@last|provider/model" in testa al blob: ha 2 campi, quindi i
// tray vecchi lo scartano come record malformato senza perdere gli altri.
// I token openrouter restano esclusi dai costi, ma il modello in uso deve
// essere visibile anche nel tier a pagamento.
function sessionsLine() {
  const lines = []
  // solo le sessioni vive: quelle ripristinate dal file ma non piu' aperte
  // non devono comparire nel tray (il costo resta pero' li' accumulato)
  const ids = new Set()
  for (const sid of sessions.keys()) ids.add(sid)
  for (const sid of ids) {
    const e = sessions.get(sid) || { state: "idle", reason: "", project: "", cwd: "", activity: "" }
    const meta = metaOf(sid)
    const per = acc.get(sid)
    // sessioni senza cartella di progetto nota: non inviarle (il tray
    // attribuirebbe i loro dati a istanze fantasma come home / "?").
    // I loro costi restano accumulati e verranno inviati appena si sa dove
    // la sessione lavora.
    const cwd = e.cwd || meta.cwd || ""
    const proj = e.project || meta.project || ""
    if (!cwd && !proj) continue
    // never report the home folder as a project (see isRootOrHome)
    if (cwd && isRootOrHome(cwd)) continue
    const recs = []
    if (per) {
      for (const a of per.values()) {
        recs.push([
          a.providerID, a.modelID, a.pricedAs,
          a.input, a.output, a.reasoning, a.cacheRead, a.cacheWrite,
          round6(a.cost),
        ].join("|"))
      }
    }
    const last = e.lastModel && e.lastModel.modelID
      ? (e.lastModel.providerID ? e.lastModel.providerID + "/" : "") + e.lastModel.modelID
      : ""
    if (last) recs.unshift("@last|" + clean(last))
    lines.push([
      clean(sid), clean(proj), clean(cwd),
      effectiveState(e), clean(e.reason || ""), clean(e.activity || ""),
      windowCost(sid, 24 * 3600 * 1000),
      windowCost(sid, 7 * 24 * 3600 * 1000),
      meta.firstAt || 0,
      recs.join(","),
    ].join("|"))
  }
  return lines.join("\n")
}

// I campi del protocollo sono separati da "|": i caratteri di separazione
// vengono sostituiti per non rompere la parsing lato tray.
function clean(s) {
  return String(s == null ? "" : s).replace(/[|;,\r\n]/g, " ").trim()
}

// Toglie gli step piu' vecchi (non servono piu' per il controllo dei duplicati).
function pruneSeenSteps() {
  const limit = Date.now() - SEEN_KEEP_MS
  for (const [id, s] of seenSteps) {
    if (s.at && s.at < limit) seenSteps.delete(id)
  }
}

// ------------------------------------------------------------- stato su disco
// Lo stato delle sessioni (token, costi, cesti orari) viene salvato su file:
// se opencode viene riavviato il totale NON riparte da zero.
const STATE_FILE = "plugin-state.txt"
let stateDirty = false
let lastSaveAt = 0

// cartella di stato/log: su Windows %APPDATA%\opencode-tray, su Linux
// ~/.config/opencode-tray (stessa cartella usata dall'estensione GNOME)
function configDir() {
  const appdata = process.env.APPDATA || ""
  if (appdata) return appdata + "\\opencode-tray"
  const home = process.env.HOME || ""
  if (!home) return null
  return home + "/.config/opencode-tray"
}

function statePath() {
  const dir = configDir()
  if (!dir) return null
  const sep = dir.indexOf("\\") >= 0 ? "\\" : "/"
  return dir + sep + STATE_FILE
}

function safeField(s) {
  return String(s == null ? "" : s).replace(/[|\r\n]/g, " ")
}

// Carica lo stato salvato in precedenza (alla partenza di opencode).
async function loadState() {
  const file = statePath()
  if (!file) return
  try {
    const fs = await import("node:fs")
    let text = ""
    try {
      text = fs.readFileSync(file, "utf8")
    } catch {
      return
    }
    let restored = 0
    // Prima passata: carica tutto (servono i totali M per sessione per scalare i bucket).
    const pendingM = []
    for (const line of text.split("\n")) {
      if (!line) continue
      const f = line.split("|")
      if (f[0] === "S" && f.length >= 5) {
        const sid = f[1]
        const m = metaOf(sid)
        m.project = f[2]
        m.cwd = f[3]
        m.firstAt = parseInt(f[4], 10) || 0
        if (f.length >= 8) {
          m.timing = {
            thinking: parseInt(f[5], 10) || 0,
            command: parseInt(f[6], 10) || 0,
            edit: parseInt(f[7], 10) || 0,
          }
        }
        restored++
      } else if (f[0] === "M" && f.length >= 11) {
        pendingM.push(f)
      } else if (f[0] === "B" && f.length >= 4) {
        const sid = f[1]
        let per = buckets.get(sid)
        if (!per) {
          per = new Map()
          buckets.set(sid, per)
        }
        per.set(f[2], parseFloat(f[3]) || 0)
      } else if (f[0] === "T" && f.length >= 4) {
        seenSteps.set(f[2], { sid: f[1], at: parseInt(f[3], 10) || 0 })
      }
    }
    // Ricalcola i costi M con il listino/alias corrente (corregge totali storici
    // quando vengono aggiunti gemelli a pagamento). NOTA: i bucket orari B NON
    // vengono riscalati: i valori B non hanno la granularita' per modello per
    // ora; un riscalamento di sessione spalmerebbe la differenza di un modello
    // sugli altri. Le variazioni valgono per i bucket scritti da ora in poi.
    let repriced = 0
    for (const f of pendingM) {
      const sid = f[1]
      let per = acc.get(sid)
      if (!per) {
        per = new Map()
        acc.set(sid, per)
      }
      const a = {
        providerID: f[2],
        modelID: f[3],
        pricedAs: f[4],
        input: parseInt(f[5], 10) || 0,
        output: parseInt(f[6], 10) || 0,
        reasoning: parseInt(f[7], 10) || 0,
        cacheRead: parseInt(f[8], 10) || 0,
        cacheWrite: parseInt(f[9], 10) || 0,
        cost: parseFloat(f[10]) || 0,
      }
      const computed = estimateCost({
        providerID: a.providerID,
        modelID: a.modelID,
        input: a.input,
        output: a.output,
        reasoning: a.reasoning,
        cacheRead: a.cacheRead,
        cacheWrite: a.cacheWrite,
        providerCost: 0,
      })
      const as = pricedAsFor(a.providerID, a.modelID)
      // i valori salvati sono arrotondati a 1e-6 (round6): una differenza
      // sotto 1e-4 e' solo rumore di arrotondamento, non una variazione di
      // listino; non forzare la rivalutazione e il riscalamento dei bucket.
      if (Math.abs(computed - a.cost) > 1e-4 || as !== a.pricedAs) {
        a.cost = computed
        a.pricedAs = as
        repriced++
      }
      per.set(a.providerID + "\u0000" + a.modelID, a)
    }
    if (repriced > 0) stateDirty = true
    await diag(
      "stato ripristinato: " +
        restored +
        " sessioni, " +
        acc.size +
        " con token" +
        (repriced > 0 ? ", " + repriced + " rivalutati" : "")
    )
  } catch (e) {
    await diagErr("stato non ripristinato", e)
  }
}

// Salva lo stato su file (scrittura atomica: .tmp + rename) e pota le voci
// vecchie: sessioni oltre 45 giorni, cesti oltre 31 giorni, step oltre 14.
async function saveState() {
  const file = statePath()
  if (!file) return
  try {
    const fs = await import("node:fs")
    const path = await import("node:path")
    const now = Date.now()
    const lines = []

    for (const [sid, meta] of sessionMeta) {
      if (meta.firstAt && now - meta.firstAt > SESSION_KEEP_MS) {
        sessionMeta.delete(sid)
        acc.delete(sid)
        buckets.delete(sid)
        continue
      }
      const tm = meta.timing || {}
      lines.push("S|" + safeField(sid) + "|" + safeField(meta.project) + "|" + safeField(meta.cwd) + "|" + (meta.firstAt || 0) +
        "|" + (tm.thinking || 0) + "|" + (tm.command || 0) + "|" + (tm.edit || 0))
    }

    for (const [sid, per] of acc) {
      for (const a of per.values()) {
        lines.push([
          "M", safeField(sid), safeField(a.providerID), safeField(a.modelID), safeField(a.pricedAs),
          a.input, a.output, a.reasoning, a.cacheRead, a.cacheWrite, round6(a.cost),
        ].join("|"))
      }
    }

    const limitBucket = bucketKey(now - BUCKET_KEEP_MS)
    for (const [sid, per] of buckets) {
      for (const [k, v] of per) {
        if (k < limitBucket) {
          per.delete(k)
          continue
        }
        lines.push("B|" + safeField(sid) + "|" + k + "|" + round6(v))
      }
      if (per.size === 0) buckets.delete(sid)
    }

    const limitStep = now - SEEN_KEEP_MS
    for (const [id, s] of seenSteps) {
      if (s.at && s.at < limitStep) {
        seenSteps.delete(id)
        continue
      }
      lines.push("T|" + safeField(s.sid) + "|" + safeField(id) + "|" + (s.at || 0))
    }

    fs.mkdirSync(path.dirname(file), { recursive: true })
    // suffisso per-istanza: piu' processi opencode non si pestano lo stesso .tmp
    const tmp = file + "." + INSTANCE + ".tmp"
    fs.writeFileSync(tmp, lines.join("\n") + "\n", "utf8")
    try {
      fs.renameSync(tmp, file)
    } catch {
      fs.copyFileSync(tmp, file)
      try { fs.unlinkSync(tmp) } catch {}
    }
    stateDirty = false
    lastSaveAt = now
  } catch (e) {
    await diagErr("salvataggio stato", e)
  }
}

// diagnostica: scrive una riga in plugin-events.log (solo prime occorrenze/riepiloghi)
async function diag(line) {
  try {
    const fs = await import("node:fs")
    const path = await import("node:path")
    const dir = configDir()
    if (dir) {
      try {
        fs.mkdirSync(dir, { recursive: true })
      } catch {}
      // rotazione semplice: il log diagnostico non deve crescere all'infinito
      const logFile = path.join(dir, "plugin-events.log")
      try {
        if (fs.statSync(logFile).size > 1024 * 1024)
          fs.renameSync(logFile, logFile + ".old")
      } catch {}
      fs.appendFileSync(
        logFile,
        new Date().toISOString() + "  pid" + INSTANCE + "  " + line + "\n"
      )
    }
  } catch (e) {
    // il logger non può scrivere: almeno qualcosa resta visibile in console
    try { console.error("[opencode-tray] log non disponibile: " + line) } catch {}
  }
}

// Diagnostica di un'eccezione: messaggio + stack trace completo, compressi su
// una riga (il log è line-based). Timestamp e pid li aggiunge diag().
async function diagErr(scope, e) {
  const stack = e && e.stack ? e.stack : String(e)
  await diag("ERRORE " + scope + ": " + String(stack).replace(/\s*\n\s*/g, " | "))
}

// ----------------------------------------------------------------- trasporto
function flush() {
  if (inFlight || !pending) return
  const payload = pending
  pending = null
  inFlight = true
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  const started = Date.now()
  fetch(ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      state: payload.state,
      reason: payload.reason,
      cost: totalCost(),
      models: modelsLine(),
      sessions: sessionsLine(),
      // millisecondi cumulativi: thinking|command|edit (riga tempo nel menu)
      timing: timingLine(),
      pid: INSTANCE,
      project: project(),
      cwd: process.cwd(),
      ts: Date.now(),
    }),
    signal: ctrl.signal,
  })
    .then(
      (res) =>
        notePost(res && res.ok ? "ok" : "http " + (res && res.status), Date.now() - started),
      (e) => notePost("fallito (" + ((e && e.name) || e) + ")", Date.now() - started)
    )
    .catch(() => {})
    .then(() => {
      clearTimeout(timer)
      inFlight = false
      flush()
    })
}

// Esito del POST al tray: UNA riga solo quando l'esito CAMBIA. Con la tray
// chiusa il POST fallisce ogni 4 s e loggherebbe inutilmente ogni volta.
let lastPostOutcome = null
function notePost(outcome, ms) {
  if (outcome === lastPostOutcome) return
  lastPostOutcome = outcome
  diag("POST " + ENDPOINT + " -> " + outcome + " (" + ms + " ms)")
}

function post(payload) {
  pending = payload
  flush()
}

function project() {
  const dir = process.cwd() || ""
  return dir.length > 0 ? dir.split(/[\\/]/).filter(Boolean).pop() : "opencode"
}

// ----------------------------------------------------------------- stato
function severity(state) {
  if (state === "quota") return 4
  if (state === "attention") return 3
  if (state === "working") return 2
  if (state === "shell") return 1
  return 0
}

// Stato mostrato verso i tray. Viola ("shell") quando una sessione sta
// lavorando ma non e' il modello del turno principale a girare: un tool
// shell in esecuzione, un tool subagent in esecuzione nella sessione padre,
// oppure una sessione figlia (subagent) ancora attiva. Lo stato interno
// resta "working": le guardie pending/quota e il watchdog non cambiano.
function effectiveState(entry) {
  if (!entry) return "idle"
  if (entry.state === "attention" || entry.state === "quota") return entry.state
  // shell in background ancora viva: viola anche a turno finito (idle)
  if (entry.sid && bgShellCount(entry.sid) > 0) return "shell"
  if (entry.state !== "working") return entry.state
  const a = entry.activity || ""
  if (entry.child) return "shell"
  if (SUBAGENT_TOOLS.has(a)) return "shell"
  if (categoryOf(a) === "command") return "shell"
  return "working"
}

function recompute() {
  let state = "idle"
  let reason = ""
  for (const entry of sessions.values()) {
    const eff = effectiveState(entry)
    if (severity(eff) > severity(state)) {
      state = eff
      reason = entry.reason || ((eff === "working" || eff === "shell") ? entry.activity : "")
    } else if (eff === state && state !== "idle" && reason === "") {
      reason = entry.reason || ((eff === "working" || eff === "shell") ? entry.activity : "")
    }
  }
  if (state === sent.state && reason === sent.reason) return
  sent = { state, reason }
  post(sent)
}

function entryOf(sid) {
  let entry = sessions.get(sid)
  if (!entry) {
    // cartella di progetto sconosciuta finche' l'evento non la dice:
    // NON inventare process.cwd()/home: creerebbe istanze fantasma
    // (es. "consulente.it", "?"). Si inviano sessioni solo quando si sa
    // dove stanno (vedi sessionsLine).
    const meta = sessionMeta.get(sid)
    entry = {
      state: "idle",
      reason: "",
      pending: "",
      cwd: (meta && meta.cwd) || "",
      project: (meta && meta.project) || "",
      activity: "",
      timer: null,
      quotaUntil: 0,
      lastModel: null,
      child: false,
      sid: sid,
    }
    sessions.set(sid, entry)
  }
  return entry
}

function baseName(dir) {
  const s = String(dir || "").trim()
  if (!s) return ""
  return s.split(/[\\/]/).filter(Boolean).pop() || s
}

// Home (or root) is where opencode was launched, not a project: a session
// there must not become an instance named after the user. Sub-folders of
// home are real projects and are kept.
function isRootOrHome(dir) {
  const s = String(dir || "").trim().replace(/[\\/]+$/, "")
  if (!s) return true
  if (s === "/" || /^[A-Za-z]:$/.test(s)) return true
  const home = String(process.env.HOME || process.env.USERPROFILE || "")
    .trim().replace(/[\\/]+$/, "")
  if (!home) return false
  if (process.platform === "win32") return s.toLowerCase() === home.toLowerCase()
  return s === home
}

// Cartella di lavoro di una sessione dal payload evento. opencode 2.x mette il
// percorso in info.location.directory (Session.Info); le forme v1 restano
// accettate (`directory`, `info.path`, ...).
function sessionDirectoryOf(p) {
  if (!p) return ""
  const candidates = [
    p.directory,
    p.info && p.info.directory,
    p.session && p.session.directory,
    p.info && p.info.path,
    p.location && p.location.directory,
    p.info && p.info.location && p.info.location.directory,
    p.session && p.session.location && p.session.location.directory,
  ]
  for (const c of candidates) if (typeof c === "string" && c) return c
  return ""
}

// ID della sessione padre se il payload lo porta (Session.Info.parentID
// delle sessioni figlia create dai subagent; forme v1/v2 accettate).
function parentIdOf(p) {
  if (!p) return ""
  const candidates = [
    p.parentID,
    p.parentId,
    p.info && p.info.parentID,
    p.info && p.info.parentId,
    p.session && p.session.parentID,
    p.session && p.session.parentId,
  ]
  for (const c of candidates) if (typeof c === "string" && c) return c
  return ""
}

// Una sessione figlia (subagent) che lavora da' lo stato viola anche se la
// sessione padre e' ferma: il padre in attesa e' gia' coperto dall'attivita'
// "subagent", questo copre i subagent staccati/background.
function markChild(sid, p) {
  const pid = parentIdOf(p)
  if (pid && pid !== sid) entryOf(sid).child = true
}

// --- shell in background ---------------------------------------------------
// Una shell lanciata con background:true torna subito al modello (la part
// del tool risulta "completed") ma continua a girare finche' non esce:
// opencode la segnala con gli eventi shell.created/exited e con la part
// stessa (input.background, metadata.status "running" -> "completed").
// Finche' ce n'e' una viva lo stato mostrato e' viola anche a turno finito.
// Chiavi separate per i due segnali: "part:<id>" e "shell:<id>".
function bgShellKey(kind, id) {
  return kind + ":" + (id || "__noid__")
}

function shellSessionOf(p) {
  const sid = sessionIDOf(p)
  if (sid) return sid
  const c = [
    p.shell && p.shell.sessionID,
    p.session && p.session.sessionID,
    // shell.created reale: info.metadata.sessionID
    p.info && p.info.metadata && p.info.metadata.sessionID,
    p.metadata && p.metadata.sessionID,
  ]
  for (const x of c) if (typeof x === "string" && x) return x
  return ""
}

function shellIdOf(p) {
  const c = [
    p.info && p.info.id,
    p.shellID,
    p.shellId,
    p.shell && p.shell.id,
    p.id,
  ]
  for (const x of c) if (typeof x === "string" && x) return x
  return ""
}

// Tracking delle shell in background CONDIVISO tra le istanze del plugin:
// opencode carica piu' istanze nello stesso processo (una per client/
// workspace) e ognuna ha la sua mappa sessioni. Un'istanza nata dopo un
// shell.created non lo saprebbe e posterebbe una vista "idle" della
// sessione, sovrascrivendo il viola delle altre (sfarfallio/colore perso).
// Lo stato vive su globalThis, namespaced per configDir: le istanze dello
// stesso utente lo condividono; i test (home temporanee diverse) restano
// isolati. shellOwner: shellID -> sessionID imparato da shell.created,
// perche' shell.exited/deleted portano solo {"id": ...} (osservati dal vivo).
function bgState() {
  let s = globalThis.__opencodeTrayBgState__
  if (!s) {
    s = { bySession: new Map(), owner: new Map() }
    globalThis.__opencodeTrayBgState__ = s
  }
  return s
}

function bgNamespace() {
  return configDir() || ""
}

function bgMeta(sid) {
  const raw = bgState().bySession.get(bgNamespace() + "|" + sid)
  if (!raw) return null
  // tollera i Set scritti dalle versioni precedenti alla v23
  if (raw instanceof Set) return { keys: raw, cwd: "" }
  return raw
}

function bgShellCount(sid) {
  const meta = bgMeta(sid)
  return meta ? meta.keys.size : 0
}

function setBgShell(sid, key, on, cwd) {
  const st = bgState()
  const nsid = bgNamespace() + "|" + sid
  let meta = bgMeta(sid)
  if (!meta) {
    meta = { keys: new Set(), cwd: "" }
    st.bySession.set(nsid, meta)
  }
  if (cwd) meta.cwd = cwd
  const had = meta.keys.has(key)
  if (on) meta.keys.add(key)
  else meta.keys.delete(key)
  if (had !== on) recompute()
}

// Al reload del plugin le istanze ripartono con la mappa sessioni vuota e
// una sessione ferma (in attesa della sua shell in background) non produce
// eventi: senza seed sparirebbe dai payload. Le shell vive registrate nello
// stato condiviso (con la cwd vista al shell.created) ricreano la entry:
// il cuore del viola sopravvive ai reload finche' la shell non esce.
function seedBgSessions() {
  const prefix = bgNamespace() + "|"
  for (const [nsid, raw] of bgState().bySession) {
    if (nsid.indexOf(prefix) !== 0) continue
    const meta = raw instanceof Set ? { keys: raw, cwd: "" } : raw
    if (!meta.keys.size || !meta.cwd) continue
    setSessionDirectory(nsid.slice(prefix.length), meta.cwd)
  }
}

function shellCwdOf(p) {
  const c = [
    p.info && p.info.cwd,
    p.cwd,
    p.info && p.info.directory,
  ]
  for (const x of c) if (typeof x === "string" && x) return x
  return ""
}

function rememberShellOwner(id, sid) {
  if (id && sid) bgState().owner.set(bgNamespace() + "|" + id, sid)
}

function shellOwnerOf(id) {
  if (!id) return ""
  return bgState().owner.get(bgNamespace() + "|" + id) || ""
}

function forgetShellOwner(id) {
  if (id) bgState().owner.delete(bgNamespace() + "|" + id)
}

function forgetBgSession(sid) {
  const st = bgState()
  const prefix = bgNamespace() + "|"
  st.bySession.delete(prefix + sid)
  for (const [key, owner] of st.owner) {
    if (owner === sid && key.indexOf(prefix) === 0) st.owner.delete(key)
  }
}

// Imposta cartella progetto della sessione quando l'evento la fornisce.
function setSessionDirectory(sid, dir) {
  if (!dir || isRootOrHome(dir)) return
  const e = entryOf(sid)
  e.cwd = dir
  e.project = baseName(dir) || e.project
  const meta = metaOf(sid)
  meta.cwd = dir
  meta.project = e.project
  stateDirty = true
}

// Sessione gia' aperta quando il plugin parte: l'evento puo' non portare la
// cartella. Si chiede una volta sola al server (ctx.session.get in v2) e si
// ricorda l'esito. Senza resolver (v1) non cambia nulla.
const dirAsked = new Set()
let resolveDirectory = null
async function ensureDirectory(sid) {
  if (!resolveDirectory || !sid || dirAsked.has(sid)) return
  const e = entryOf(sid)
  const meta = metaOf(sid)
  if (e.cwd || meta.cwd) { dirAsked.add(sid); return }
  dirAsked.add(sid)
  try {
    const dir = await resolveDirectory(sid)
    if (dir) setSessionDirectory(sid, dir)
  } catch (e2) {
    await diagErr("cartella sessione " + sid, e2)
  }
}

function setState(sid, state, reason) {
  const entry = entryOf(sid)
  const text = reason || ""
  if (entry.state === state && entry.reason === text) return
  // una richiesta aperta verso l'utente ha precedenza: finche' non viene
  // soddisfatta (permission.replied, question completata, nuovo messaggio),
  // nessun segnale di "lavoro" puo' spegnere il giallo
  if (state !== "attention" && state !== "quota" && entry.pending) return
  // rosso "crediti esauriti": niente puo' spegnerlo durante il tempo di attesa
  if (state !== "quota" && entry.quotaUntil > Date.now()) return
  entry.state = state
  entry.reason = text
  if (state === "idle") entry.activity = ""
  recompute()
}

// ------------------------------------------------------------- tempi (thinking / comando / edit)
// Categorie del tempo cumulativo mostrato nella riga del menu. "thinking" e'
// il modello (o un tool di lettura), "command" la shell, "edit" la scrittura file.
function categoryOf(activity) {
  const a = String(activity || "").toLowerCase()
  if (EDIT_TOOLS.has(a) || /edit|write|patch/.test(a)) return "edit"
  if (COMMAND_TOOLS.has(a) || /shell|bash|terminal|command/.test(a)) return "command"
  return "thinking"
}

// Chiude l'intervallo aperto e lo somma al totale persistente della sessione.
function closeTimer(sid) {
  const e = sessions.get(sid)
  if (!e || !e.timer) return
  const cat = e.timer.cat
  const ms = Date.now() - e.timer.at
  e.timer = null
  if (ms > 0) {
    const meta = metaOf(sid)
    if (!meta.timing) meta.timing = { thinking: 0, command: 0, edit: 0 }
    meta.timing[cat] += ms
    stateDirty = true
  }
}

// Apre un nuovo intervallo quando cambia la categoria di attivita'.
function startTimer(sid, activity) {
  const e = entryOf(sid)
  const cat = categoryOf(activity)
  if (e.timer && e.timer.cat === cat) return
  closeTimer(sid)
  e.timer = { cat: cat, at: Date.now() }
}

// Totali cumulativi (ms) di tutte le sessioni, per la riga del menu.
function timingLine() {
  let t = 0, c = 0, e = 0
  for (const meta of sessionMeta.values()) {
    const m = meta.timing || {}
    t += m.thinking || 0
    c += m.command || 0
    e += m.edit || 0
  }
  return Math.round(t) + "|" + Math.round(c) + "|" + Math.round(e)
}

// cosa sta facendo la sessione (tool in corso, scrittura della risposta...)
function setActivity(sid, activity) {
  const entry = entryOf(sid)
  if (entry.activity === activity) return
  startTimer(sid, activity)
  entry.activity = activity
  if (entry.state === "working") recompute()
}

// richiesta che aspetta l'utente: giallo, e resta giallo anche a fine turno.
// Solo domande e permissione sono "sticky": se l'utente non risponde, il giallo
// deve restare acceso anche quando il turno e' finito.
function setPending(sid, reason) {
  const entry = entryOf(sid)
  entry.pending = reason
  // il tempo mentre aspetta l'utente non e' tempo del modello
  closeTimer(sid)
  setState(sid, "attention", reason)
}

// attenzione momentanea (errore, retry): si spegne a fine turno come tutto il resto
function setTransient(sid, reason) {
  setState(sid, "attention", reason)
}

// richiesta soddisfatta (l'utente ha risposto): si torna al lavoro
function clearPending(sid) {
  entryOf(sid).pending = ""
}

// riconosce l'errore "crediti finiti / free usage limit reached" in un evento
function quotaReason(p) {
  let text = ""
  try { text = JSON.stringify(p) } catch (e) { diagErr("payload non serializzabile", e); return "" }
  if (!QUOTA_RE.test(text)) return ""
  if (!quotaDiagDone) {
    quotaDiagDone = true
    diag("QUOTA rilevata: " + text.slice(0, 300))
  }
  return REASON_QUOTA
}

// crediti esauriti: rosso, bloccato per QUOTA_HOLD_MS anche se arrivano
// eventi di ripresa (retry, step.started) subito dopo l'errore.
const QUOTA_HOLD_MS = 30000
function setQuota(sid) {
  const entry = entryOf(sid)
  entry.quotaUntil = Date.now() + QUOTA_HOLD_MS
  closeTimer(sid)
  setState(sid, "quota", REASON_QUOTA)
}

// nuovo messaggio utente: si puo' tornare al lavoro
function clearQuota(sid) {
  const e = sessions.get(sid)
  if (e) e.quotaUntil = 0
}

// fine turno: nero, a meno che ci sia una richiesta ancora aperta.
// All'avvio di opencode arriva un idle "a freddo": nero, come deve essere.
function endOfTurn(sid) {
  const entry = entryOf(sid)
  closeTimer(sid)
  if (entry.pending) setState(sid, "attention", entry.pending)
  else setState(sid, "idle", "")
}

// rete di sicurezza: nessun evento per STALE_MS mentre non siamo in working e non
// c'e' una richiesta aperta. Serve a non lasciare mai l'icona gialla per sempre se
// un evento si perde (turno interrotto, sessione abbandonata, plugin ricaricato).
const STALE_MS = 45000

function watchdog() {
  if (Date.now() - lastEventAt < STALE_MS) return
  let changed = false
  for (const [sid, entry] of sessions) {
    if (entry.pending || entry.quotaUntil > Date.now()) continue
    if (entry.state === "attention" || entry.state === "working") {
      closeTimer(sid)
      entry.state = "idle"
      entry.reason = ""
      entry.activity = ""
      changed = true
    }
  }
  if (changed) recompute()
}

function isQuestion(tool) {
  return QUESTION_TOOLS.indexOf(tool) >= 0
}

// Il payload degli eventi non ha la stessa forma in tutte le versioni di
// opencode: la v2 usa event.data, la v1 event.properties.
function eventData(event) {
  return (event && (event.data || event.properties)) || {}
}

// La sessione puo' stare in punti diversi del payload: in cima (session.*),
// dentro info (message.updated v1) o dentro form (form.created/form.*).
function sessionIDOf(p) {
  if (!p) return ""
  if (typeof p.sessionID === "string" && p.sessionID.length > 0) return p.sessionID
  if (p.info && typeof p.info.sessionID === "string" && p.info.sessionID.length > 0)
    return p.info.sessionID
  if (p.form && typeof p.form.sessionID === "string" && p.form.sessionID.length > 0)
    return p.form.sessionID
  return ""
}

function sessionOf(properties) {
  return sessionIDOf(properties) || "main"
}

// ----------------------------------------------------------------- plugin
export const OpencodeTrayPlugin = async (options = {}) => {
  resolveDirectory = options.resolveDirectory || null
  await loadPrices()
  // stato precedente (se opencode era stato chiuso): i token non si perdono
  await loadState()
  // shell in background sopravvissute a un reload: ricrea le loro sessioni
  seedBgSessions()
  recompute()

  try {
    const fs = await import("node:fs")
    const path = await import("node:path")
    const dir = configDir()
    if (dir) {
      try {
        fs.mkdirSync(dir, { recursive: true })
      } catch {}
      fs.appendFileSync(
        path.join(dir, "plugin-versions.log"),
        new Date().toISOString() + "  plugin v" + PLUGIN_V + " caricato (pid " + INSTANCE + ") - listino " + Object.keys(priceTable || {}).length + " modelli\n"
      )
    }
  } catch (e) {
    // non usare diag(): stessa cartella, potrebbe fallire anche quella
    try { console.error("[opencode-tray] plugin-versions.log: " + e) } catch {}
  }

  const heartbeat = setInterval(() => {
    try {
      watchdog()
    } catch (e) {
      diagErr("watchdog", e)
    }
    try {
      reloadPricesIfChanged().catch((e) => diagErr("ricarica listino", e))
    } catch (e) {
      diagErr("ricarica listino", e)
    }
    try {
      pruneSeenSteps()
    } catch (e) {
      diagErr("pruneSeenSteps", e)
    }
    try {
      const c = totalCost()
      if (c !== lastDiagTotal) {
        lastDiagTotal = c
        diag("HB costo=" + c + " step=" + seenSteps.size + " sessioni=" + sessions.size)
      }
    } catch (e) {
      diagErr("diagnostica heartbeat", e)
    }
    // lo stato viene salvato su file ogni 20 secondi: cosi' il totale non
    // riparte da zero quando opencode viene riavviato
    try {
      if (stateDirty || Date.now() - lastSaveAt > SAVE_EVERY_MS * 3)
        saveState().catch((e) => diagErr("salvataggio stato", e))
    } catch (e) {
      diagErr("salvataggio stato", e)
    }
    post(sent)
  }, HEARTBEAT_MS)
  if (heartbeat && typeof heartbeat.unref === "function") heartbeat.unref()

  const handlers = {
    event: async ({ event }) => {
      try {
        lastEventAt = Date.now()
        const p = eventData(event)
        if (!seenEvents.has(event.type)) {
          seenEvents.add(event.type)
          await diag("EVT " + event.type)
        }
        if (event.type.indexOf("shell.") === 0) {
          // solo metadati: il payload contiene il comando shell, che non
          // deve finire in chiaro nel log diagnostico
          try {
            const info = (p && p.info) || {}
            await diag(
              "SHELL-EVENT " + event.type +
              " id=" + (shellIdOf(p) || "?") +
              " sid=" + (shellSessionOf(p) || "?") +
              " status=" + (info.status || p?.status || "?")
            )
          } catch (e) {}
        }
        // sessione gia' aperta: se l'evento non porta la cartella, chiedila una volta
        await ensureDirectory(sessionOf(p))
        markChild(sessionOf(p), p)
        switch (event.type) {
          case "session.created": {
            const sid = sessionOf(p)
            setSessionDirectory(sid, sessionDirectoryOf(p))
            setState(sid, "idle", "")
            break
          }

          case "session.moved":
          case "session.updated": {
            const sid = sessionOf(p)
            setSessionDirectory(sid, sessionDirectoryOf(p))
            break
          }

          case "session.deleted":
            closeTimer(sessionOf(p))
            forgetBgSession(sessionOf(p))
            sessions.delete(sessionOf(p))
            recompute()
            break

          // shell in background (eventi dedicati di opencode): viola
          // finche' la shell non esce, anche a turno principale finito
          case "shell.created": {
            const sid = shellSessionOf(p)
            const id = shellIdOf(p)
            rememberShellOwner(id, sid)
            if (sid) setBgShell(sid, bgShellKey("shell", id), true, shellCwdOf(p))
            break
          }

          case "shell.exited":
          case "shell.deleted": {
            const id = shellIdOf(p)
            const sid = shellSessionOf(p) || shellOwnerOf(id)
            if (sid) setBgShell(sid, bgShellKey("shell", id), false)
            forgetShellOwner(id)
            break
          }

          // opencode v2: il turno inizia con execution.started e finisce con
          // execution.succeeded/interrupted/failed. Questi eventi sono la
          // fonte affidabile per accendere e spegnere l'icona: senza di loro
          // l'icona restava verde dopo la fine della risposta.
          case "session.execution.started":
          case "session.inbox.enqueued":
          case "session.inbox.delivered":
            clearPending(sessionOf(p))
            // NON azzerare qui il rosso: eventi di ripresa arrivano subito
            // dopo l'errore e lo farebbero sparire in pochi millisecondi
            setState(sessionOf(p), "working", "")
            break

          case "session.execution.succeeded":
          case "session.execution.interrupted":
            endOfTurn(sessionOf(p))
            break

          case "session.execution.failed":
            if (quotaReason(p)) setQuota(sessionOf(p))
            else setTransient(sessionOf(p), REASON_ERROR)
            break

          case "session.retry.scheduled":
            if (quotaReason(p)) setQuota(sessionOf(p))
            else setTransient(sessionOf(p), REASON_RETRY)
            break

          case "session.step.started":
          case "session.step.ended":
            setActivity(sessionOf(p), "modello")
            setState(sessionOf(p), "working", "")
            break

          case "session.step.failed":
            if (quotaReason(p)) setQuota(sessionOf(p))
            else setTransient(sessionOf(p), REASON_ERROR)
            break

          case "session.text.started":
            setActivity(sessionOf(p), "risposta")
            setState(sessionOf(p), "working", "")
            break

          case "session.reasoning.started":
            setActivity(sessionOf(p), "modello")
            setState(sessionOf(p), "working", "")
            break

          case "session.tool.called":
            setState(sessionOf(p), "working", "")
            break
          case "session.tool.success":
            // finito il tool si torna a tempo di "thinking"
            setActivity(sessionOf(p), "modello")
            setState(sessionOf(p), "working", "")
            break

          case "session.tool.failed":
            if (quotaReason(p)) setQuota(sessionOf(p))
            else setTransient(sessionOf(p), REASON_ERROR)
            break

          case "session.status": {
            const sid = sessionOf(p)
            const type = p.status && p.status.type
            if (type === "busy") setState(sid, "working", "")
            else if (type === "idle") endOfTurn(sid)
            else if (type === "retry") {
              if (quotaReason(p)) setQuota(sid)
              else setTransient(sid, REASON_RETRY)
            }
            break
          }

          case "session.idle":
            endOfTurn(sessionOf(p))
            break

          case "session.error":
            if (quotaReason(p)) setQuota(sessionOf(p))
            else setTransient(sessionOf(p), REASON_ERROR)
            break

          case "message.updated": {
            const info = p.info
            if (!info) break
            if (info.role === "assistant" && typeof info.id === "string") {
              const sid = typeof info.sessionID === "string" ? info.sessionID : sessionOf(p)
              const cwd = (info.path && info.path.cwd) ||
                (info.location && info.location.directory) || ""
              msgModel.set(info.id, {
                providerID: info.providerID || "",
                modelID: info.modelID || "",
                cwd: cwd,
                providerCost: typeof info.cost === "number" ? info.cost : 0,
              })
              const entry = entryOf(sid)
              const meta = metaOf(sid)
              if (cwd) {
                entry.cwd = cwd
                entry.project = cwd.split(/[\\/]/).filter(Boolean).pop() || entry.project
                meta.cwd = cwd
                meta.project = entry.project
                stateDirty = true
              }
              if (info.providerID || info.modelID) {
                entry.lastModel = { providerID: info.providerID || "", modelID: info.modelID || "" }
              }
            }
            if (info.role === "user") {
              clearPending(sessionOf(info))
              // solo un messaggio utente puo' interrompere il rosso
              clearQuota(sessionOf(info))
              setState(sessionOf(info), "working", "")
            } else if (info.error) {
              if (quotaReason(info)) setQuota(sessionOf(info))
              else setTransient(sessionOf(info), REASON_ERROR)
            }
            break
          }

          case "message.part.updated": {
            const part = p.part
            if (!part) break
            const sid = typeof part.sessionID === "string" && part.sessionID.length > 0
              ? part.sessionID
              : sessionOf(p)
            if (part.type === "step-finish" && typeof part.id === "string") {
              if (!seenSteps.has(part.id)) {
                const tk = part.tokens || {}
                const cache = tk.cache || {}
                const model = modelOf(part.messageID || "", sid)
                // rete di sicurezza: se la sessione non sa ancora la cartella,
                // prendila dal messaggio assistant
                const msgInfo = msgModel.get(part.messageID || "")
                if (msgInfo && msgInfo.cwd) setSessionDirectory(sid, msgInfo.cwd)
                // solo token opencode: openrouter e gli altri provider restano fuori
                if (model && isOpencodeProvider(model.providerID)) {
                  addStep(sid, model, tk, cache, typeof part.cost === "number" ? part.cost : 0)
                  seenSteps.set(part.id, { sid: sid, at: Date.now() })
                  stateDirty = true
                }
              }
              setActivity(sid, "modello")
            } else if (part.type === "tool") {
              const toolName = part.tool || part.name || ""
              const st = part.state || {}
              // shell in background: la part torna "completed" subito ma
              // metadata resta "running" finche' la shell non esce
              if (categoryOf(toolName) === "command") {
                const input = st.input || {}
                const meta = st.metadata || {}
                const bgRunning = input.background === true ||
                  (st.status === "completed" && meta.status === "running")
                const bgDone = meta.status === "completed" ||
                  (meta.exit !== undefined && meta.status !== "running")
                const key = bgShellKey("part", part.id || part.callID || part.callId || "")
                // done prima di running: la part finale ha ancora
                // input.background === true ma metadata gia' completata
                if (bgDone) setBgShell(sid, key, false)
                else if (bgRunning) setBgShell(sid, key, true)
              }
              const status = st.status
              if (status === "running" || status === "pending") {
                if (isQuestion(toolName)) setPending(sid, REASON_QUESTION)
                else {
                  setActivity(sid, toolName || "tool")
                  setState(sid, "working", "")
                }
              } else if (status === "error") {
                if (isQuestion(toolName)) clearPending(sid)
                setTransient(sid, REASON_ERROR)
              } else if (status === "completed") {
                if (isQuestion(toolName)) {
                  clearPending(sid)
                  setState(sid, "working", "")
                } else {
                  // tool terminato: da qui ricomincia il tempo del modello
                  // (se era una shell in background lo stato resta viola
                  // finche' la shell non esce: vedi bgShells)
                  setActivity(sid, "modello")
                }
              }
            } else if (part.type === "retry") {
              if (quotaReason(part)) setQuota(sid)
              else setTransient(sid, REASON_RETRY)
            } else if (part.type === "text" && part.time && part.time.start && !part.time.end) {
              setActivity(sid, "risposta")
              setState(sid, "working", "")
            }
            break
          }

          // opencode 1.18 usa il namespace v2: permission.asked (permission.updated
          // e' tenuto per compatibilita' con altre versioni)
          case "permission.asked":
          case "permission.updated":
            setPending(sessionOf(p), REASON_PERMISSION)
            break

          case "permission.replied":
            clearPending(sessionOf(p))
            setState(sessionOf(p), "working", "")
            break

          // domande all'utente (tool question): eventi dedicati del namespace v2
          case "question.asked":
          // opencode v2: il tool question apre un form e resta in attesa
          // finche' l'utente non risponde (form.replied) o annulla.
          case "form.created":
            setPending(sessionOf(p), REASON_QUESTION)
            break

          case "question.replied":
          case "question.rejected":
          case "form.replied":
          case "form.cancelled":
            clearPending(sessionOf(p))
            setState(sessionOf(p), "working", "")
            break
        }
      } catch (e) {
        await diagErr("evento " + (event && event.type), e)
      }
    },

    "tool.execute.before": async (input) => {
      try {
        lastEventAt = Date.now()
        const sid = sessionOf(input)
        const tool = (input && input.tool) || ""
        if (!seenTools.has(tool)) {
          seenTools.add(tool)
          await diag("TOOL " + tool)
        }
        if (isQuestion(tool)) setPending(sid, REASON_QUESTION)
        else {
          setActivity(sid, (input && input.tool) || "tool")
          setState(sid, "working", "")
        }
      } catch (e) {
        await diagErr("hook tool.execute.before", e)
      }
    },

    "tool.execute.after": async (input) => {
      try {
        lastEventAt = Date.now()
        const sid = sessionOf(input)
        if (isQuestion(input && input.tool)) clearPending(sid)
        // il tool e' finito: il tempo successivo e' di nuovo del modello
        setActivity(sid, "modello")
        setState(sid, "working", "")
      } catch (e) {
        await diagErr("hook tool.execute.after", e)
      }
    },

    "permission.ask": async (input) => {
      try {
        lastEventAt = Date.now()
        setPending(sessionOf(input), REASON_PERMISSION)
      } catch (e) {
        await diagErr("hook permission.ask", e)
      }
    },
  }
  Object.defineProperty(handlers, "dispose", { value: () => clearInterval(heartbeat) })
  return handlers
}

export default {
  id: "opencode-tray",

  // OpenCode v2 plugin API. The legacy handlers are adapted to v2's event
  // stream and hook registration instead of being returned as a v1 plugin.
  async setup(ctx) {
    // v2: la cartella di una sessione si puo' chiedere al server (serve per le
    // sessioni gia' aperte, che non ricevono un session.created).
    const resolveDirectory = async (sid) => {
      try {
        const info = await ctx.session.get({ sessionID: sid })
        return (info && info.location && info.location.directory) || ""
      } catch (e) {
        return ""
      }
    }
    const handlers = await OpencodeTrayPlugin({ resolveDirectory })
    const controller = new AbortController()

    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
          await handlers.event({ event })
        }
      } catch (error) {
        if (!controller.signal.aborted) console.error("opencode-tray event stream failed", error)
      }
    })()

    await ctx.tool.hook("execute.before", async (event) => {
      await handlers["tool.execute.before"]({
        tool: event.tool,
        sessionID: event.sessionID,
      })
    })
    await ctx.tool.hook("execute.after", async (event) => {
      await handlers["tool.execute.after"]({
        tool: event.tool,
        sessionID: event.sessionID,
      })
    })
    await ctx.permission.hook("evaluate", async (event) => {
      if (event.effect === "ask") {
        await handlers["permission.ask"]({ sessionID: event.sessionID })
      }
    })

    return () => {
      controller.abort()
      handlers.dispose()
    }
  },

  // Keep support for OpenCode v1 installations using the legacy plugin API.
  async server() {
    return OpencodeTrayPlugin()
  },
}
