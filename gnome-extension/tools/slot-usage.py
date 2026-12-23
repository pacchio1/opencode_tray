#!/usr/bin/env python3
"""slot-usage.py - uso dei modelli per slot di routing OpenCode.

Legge lo storico locale di OpenCode (~/.local/share/opencode/opencode.db, in
SOLA lettura) e attribuisce ogni messaggio assistant a uno slot di routing: se
il modello realmente usato e' configurato in un solo bucket della routing
vince il modello; altrimenti (modello storico/ambiguo) si usa l'agente che lo
ha prodotto, ricavato da ~/.config/opencode/opencode.jsonc (righe
`"model": "{file:routing/active/<slot>}"`). Gli slot sono raggruppati in tre
bucket: search, coding, review.

    slot-usage.py report [--db PATH] [--config PATH] [--routing PATH]
                         [--out PATH] [--top N]
    slot-usage.py set <tier> <slot> <model> [--routing PATH] [--no-reload]

`report` stampa righe deterministiche (`|`) e, con --out, il JSON letto dalle UI.
`set` scrive routing/<tier>/<slot> in modo atomico e poi esegue `opencode
reload` (stesso comportamento di oc-tier).

Nessuna dipendenza oltre la stdlib; il DB non viene mai modificato.
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import sqlite3

FORMAT_VERSION = 1
TOP_DEFAULT = 2

# bucket -> slot che vi contribuiscono (ordine di visualizzazione).
BUCKETS = (
    ("search", "search", ("search",)),
    ("coding", "coding", ("coding", "coding-fast", "coding-hard")),
    ("review", "code review", ("review", "review-final")),
)
SLOT_BUCKET = {}
for _key, _label, _slots in BUCKETS:
    for _slot in _slots:
        SLOT_BUCKET[_slot] = _key

# Tier di routing: cartelle sotto routing/ e target ammessi per il symlink
# active. "free" è il profilo complete free (modelli free di OpenCode + OpenRouter
# :free): non è un provider, i suoi modelli arrivano da opencode o openrouter.
ROUTING_TIERS = ("opencode", "openrouter", "free")
# Origine del provider usata per attribuire i token dello storico.
PROVIDER_TIERS = ("opencode", "openrouter")

# "build": {  ->  agente corrente; la riga model che segue decide lo slot.
AGENT_RE = re.compile(r'^\s*"([A-Za-z0-9_.@-]+)"\s*:\s*\{')
MODEL_REF_RE = re.compile(r'"model"\s*:\s*"\{file:routing/active/([A-Za-z0-9_-]+)\}"')
MODEL_VALUE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$")

# Mappa di fallback: usata solo se opencode.jsonc non è leggibile.
FALLBACK_AGENT_SLOTS = {
    "build": "coding",
    "plan": "search",
    "explore": "search",
    "general": "search",
    "agentic-coding-dogma": "search",
    "harness-auditor": "search",
    "security-auditor": "search",
    "vibe-phase-reviewer": "search",
    "vibecode-rescue": "search",
    "coding-fast": "coding-fast",
    "coding-hard": "coding-hard",
    "review": "review",
    "review-final": "review-final",
}


def home_dir():
    return os.path.expanduser("~")


def default_db():
    return os.environ.get(
        "OPENCODE_TRAY_DB",
        os.path.join(os.environ.get("XDG_DATA_HOME", os.path.join(home_dir(), ".local", "share")),
                     "opencode", "opencode.db"),
    )


def default_config():
    return os.environ.get(
        "OPENCODE_TRAY_OPENCODE_CONFIG",
        os.path.join(os.environ.get("XDG_CONFIG_HOME", os.path.join(home_dir(), ".config")),
                     "opencode", "opencode.jsonc"),
    )


def default_routing():
    return os.environ.get(
        "OPENCODE_TRAY_ROUTING",
        os.path.join(os.environ.get("XDG_CONFIG_HOME", os.path.join(home_dir(), ".config")),
                     "opencode", "routing"),
    )


def warn(message):
    sys.stderr.write("slot-usage: %s\n" % message)


# --------------------------------------------------------------- percentuali

def round_half_even(value):
    floor = int(value // 1)
    diff = value - floor
    if diff > 0.5:
        return floor + 1
    if diff < 0.5:
        return floor
    return floor if floor % 2 == 0 else floor + 1


def pct(part, total):
    """Percentuale intera, stessa regola di Core.pct (0 quando il totale è 0)."""
    if total <= 0 or part <= 0:
        return 0
    return round_half_even((100.0 * part) / total)


# ------------------------------------------------------------------- config

def parse_agent_slots(text):
    """agente -> slot, dalle righe `"model": "{file:routing/active/<slot>}"`."""
    slots = {}
    current = None
    for line in str(text or "").splitlines():
        stripped = line.strip()
        if stripped.startswith("//"):
            continue
        m = AGENT_RE.match(line)
        if m:
            current = m.group(1)
        m2 = MODEL_REF_RE.search(line)
        if m2 and current:
            slots[current] = m2.group(1)
    return slots


def load_agent_slots(path):
    try:
        with open(path, "r", encoding="utf-8") as fh:
            text = fh.read()
    except OSError:
        warn("agent-slot: config mancante (%s), uso la mappa di fallback" % path)
        return dict(FALLBACK_AGENT_SLOTS)
    slots = parse_agent_slots(text)
    if not slots:
        warn("agent-slot: nessun riferimento a routing/active in %s, uso il fallback" % path)
        return dict(FALLBACK_AGENT_SLOTS)
    return slots


# ---------------------------------------------------------------------- DB

def tier_of(provider):
    return "opencode" if str(provider or "").lower().startswith("opencode") else "openrouter"


def to_int(value):
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0


def tokens_of(entry):
    t = entry.get("tokens") if isinstance(entry, dict) else None
    if not isinstance(t, dict):
        return 0
    cache = t.get("cache") if isinstance(t.get("cache"), dict) else {}
    return (to_int(t.get("input")) + to_int(t.get("output")) + to_int(t.get("reasoning")) +
            to_int(cache.get("read")) + to_int(cache.get("write")))


def model_slot_map(active):
    """modello normalizzato -> set di slot configurati che lo usano."""
    index = {}
    if not isinstance(active, dict):
        return index
    for tier in PROVIDER_TIERS:
        slots = active.get(tier) if isinstance(active.get(tier), dict) else {}
        for slot, model in slots.items():
            if slot not in SLOT_BUCKET:
                continue
            name = str(model or "").strip()
            if name:
                index.setdefault(name, set()).add(slot)
    return index


def normalize_model_ref(provider, model_id):
    if not model_id:
        return ""
    return "%s/%s" % (tier_of(provider), str(model_id))


def parse_model_json(raw):
    if isinstance(raw, dict):
        return raw
    if not raw:
        return None
    try:
        parsed = json.loads(raw)
    except (TypeError, ValueError):
        return None
    return parsed if isinstance(parsed, dict) else None


def resolve_slot(agent_slot, model_name, model_slots):
    """Slot effettivo: vince il modello se mappa su un solo bucket, altrimenti
    si ricade sullo slot dell'agente (mappa agent -> slot da opencode.jsonc)."""
    if not agent_slot or agent_slot not in SLOT_BUCKET:
        return agent_slot
    agent_bucket = SLOT_BUCKET[agent_slot]
    candidates = (model_slots or {}).get(model_name)
    if not candidates:
        return agent_slot
    by_bucket = {}
    for slot in candidates:
        bucket = SLOT_BUCKET.get(slot)
        if bucket:
            by_bucket.setdefault(bucket, []).append(slot)
    if len(by_bucket) != 1:
        return agent_slot
    bucket, slots = next(iter(by_bucket.items()))
    if bucket == agent_bucket:
        return agent_slot
    if bucket in slots:
        return bucket
    return sorted(slots)[0]


def read_sessions(con, agent_slots, model_slots=None):
    """session_v2(id, agent, model) -> {sid: {agent, slot, bucket}}."""
    sessions = {}
    try:
        rows = con.execute(
            "SELECT id, agent, model FROM session_v2 ORDER BY id").fetchall()
    except sqlite3.Error:
        try:
            rows = [(sid, agent, "") for sid, agent in con.execute(
                "SELECT id, agent FROM session_v2 ORDER BY id").fetchall()]
        except sqlite3.Error:
            return sessions
    for sid, agent, raw_model in rows:
        sid = str(sid or "").strip()
        if not sid:
            continue
        agent = str(agent or "").strip()
        agent_slot = agent_slots.get(agent, "")
        model = parse_model_json(raw_model)
        model_name = ""
        if model:
            model_name = normalize_model_ref(
                model.get("providerID"), model.get("id"))
        slot = resolve_slot(agent_slot, model_name, model_slots)
        bucket = SLOT_BUCKET.get(slot, "")
        sessions[sid] = {"agent": agent, "slot": slot, "bucket": bucket}
    return sessions


def read_db(path, agent_slots, active=None):
    """Aggrega i token per (bucket, slot, tier, modello) e per agente ignoto."""
    usage = {}
    other = {}
    if not os.path.exists(path):
        return None
    model_slots = model_slot_map(active)
    uri = "file:%s?mode=ro" % path
    try:
        con = sqlite3.connect(uri, uri=True, timeout=2.0)
        con.execute("PRAGMA busy_timeout=2000")
        rows = con.execute(
            "SELECT data FROM session_message WHERE type='assistant'").fetchall()
        sessions = read_sessions(con, agent_slots, model_slots)
        con.close()
    except sqlite3.Error as exc:
        warn("DB illeggibile (%s): %s" % (path, exc))
        return None
    for (raw,) in rows:
        try:
            entry = json.loads(raw)
        except (TypeError, ValueError):
            continue
        if not isinstance(entry, dict):
            continue
        tokens = tokens_of(entry)
        if tokens <= 0:
            continue
        agent = str(entry.get("agent") or "")
        agent_slot = agent_slots.get(agent)
        if not agent_slot or agent_slot not in SLOT_BUCKET:
            other[agent or "?"] = other.get(agent or "?", 0) + tokens
            continue
        model = entry.get("model") if isinstance(entry.get("model"), dict) else {}
        tier = tier_of(model.get("providerID"))
        name = "%s/%s" % (tier, str(model.get("id") or "?"))
        slot = resolve_slot(agent_slot, name, model_slots)
        key = (SLOT_BUCKET[slot], slot, tier, name)
        usage[key] = usage.get(key, 0) + tokens
    return {"usage": usage, "other": other, "sessions": sessions}


def read_active(routing):
    active = {}
    for tier in ROUTING_TIERS:
        slots = {}
        tier_dir = os.path.join(routing, tier)
        try:
            names = sorted(os.listdir(tier_dir))
        except OSError:
            names = []
        for name in names:
            try:
                with open(os.path.join(tier_dir, name), "r", encoding="utf-8") as fh:
                    slots[name] = fh.read().strip()
            except OSError:
                continue
        active[tier] = slots
    return active


def read_current_tier(routing):
    link = os.path.join(routing, "active")
    try:
        target = os.readlink(link)
    except OSError:
        return ""
    target = target.rstrip("/")
    name = target.rsplit("/", 1)[-1]
    return name if name in ROUTING_TIERS else ""


def build_report(usage, other, active, top, sessions=None):
    """Struttura ordinata (bucket, slot, tier, modelli) + righe di output."""
    total = sum(usage.values())
    buckets = []
    for key, label, slots in BUCKETS:
        bucket_tokens = 0
        slot_tokens = {}
        tier_tokens = {}
        models = {}
        for (bkey, slot, tier, model), tokens in usage.items():
            if bkey != key:
                continue
            bucket_tokens += tokens
            slot_tokens[slot] = slot_tokens.get(slot, 0) + tokens
            tier_tokens[tier] = tier_tokens.get(tier, 0) + tokens
            models.setdefault((slot, tier), {})
            models[(slot, tier)][model] = models[(slot, tier)].get(model, 0) + tokens
        bucket = {
            "key": key,
            "label": label,
            "tokens": bucket_tokens,
            "share": pct(bucket_tokens, total),
            "slots": [
                {"slot": s, "tokens": n, "share": pct(n, bucket_tokens)}
                for s, n in sorted(slot_tokens.items(), key=lambda kv: (-kv[1], kv[0]))
            ],
            "tiers": {},
            "models": [],
        }
        for tier in PROVIDER_TIERS:
            tier_total = tier_tokens.get(tier, 0)
            per_slot = []
            for slot in slots:
                found = models.get((slot, tier), {})
                ranked = sorted(found.items(), key=lambda kv: (-kv[1], kv[0]))[:top]
                per_slot.append({
                    "slot": slot,
                    "models": [
                        {"model": m, "tokens": n, "share": pct(n, bucket_tokens)}
                        for m, n in ranked
                    ],
                })
                for m, n in ranked:
                    bucket["models"].append({
                        "slot": slot, "tier": tier, "model": m,
                        "tokens": n, "share": pct(n, bucket_tokens),
                    })
            bucket["tiers"][tier] = {
                "tokens": tier_total,
                "share": pct(tier_total, bucket_tokens),
                "slots": per_slot,
            }
        buckets.append(bucket)
    return {
        "total": total,
        "buckets": buckets,
        "other": other,
        "active": active,
        "sessions": sessions if isinstance(sessions, dict) else {},
    }


def pipe_safe(value):
    return str(value or "").replace("|", " ").replace("\r", " ").replace("\n", " ").strip()


def report_lines(report):
    out = ["# slot-usage v%d" % FORMAT_VERSION]
    for bucket in report["buckets"]:
        out.append("B|%s|%d|%d" % (bucket["key"], bucket["tokens"], bucket["share"]))
        for s in bucket["slots"]:
            out.append("U|%s|%s|%d|%d" % (bucket["key"], s["slot"], s["tokens"], s["share"]))
        for tier in PROVIDER_TIERS:
            t = bucket["tiers"][tier]
            out.append("T|%s|%s|%d|%d" % (bucket["key"], tier, t["tokens"], t["share"]))
        for m in bucket["models"]:
            out.append("M|%s|%s|%s|%s|%d|%d" % (
                bucket["key"], m["slot"], m["tier"], m["model"], m["tokens"], m["share"]))
    for tier in ROUTING_TIERS:
        for slot, model in sorted(report["active"].get(tier, {}).items()):
            if model:
                out.append("S|%s|%s|%s" % (tier, slot, model))
    for sid, info in sorted((report.get("sessions") or {}).items()):
        out.append("A|%s|%s|%s|%s" % (
            pipe_safe(sid), pipe_safe(info.get("agent")),
            pipe_safe(info.get("slot")), pipe_safe(info.get("bucket"))))
    for agent, tokens in sorted(report["other"].items(), key=lambda kv: (-kv[1], kv[0])):
        out.append("O|%s|%d" % (agent, tokens))
    return out


def report_json(report, db_path, status):
    doc = {
        "version": FORMAT_VERSION,
        "ts": int(time.time() * 1000),
        "status": status,
        "db": db_path,
        "total": report["total"] if report else 0,
        "buckets": report["buckets"] if report else [],
        "active": report["active"] if report else {},
        "sessions": report["sessions"] if report else {},
        "other": [{"agent": a, "tokens": n} for a, n in sorted(
            (report["other"] if report else {}).items(), key=lambda kv: (-kv[1], kv[0]))],
    }
    return doc


def write_json(path, doc):
    directory = os.path.dirname(os.path.abspath(path)) or "."
    os.makedirs(directory, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=directory, prefix=".slot-usage-", suffix=".json")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(doc, fh, ensure_ascii=False, indent=1)
            fh.write("\n")
        os.replace(tmp, path)
    except OSError:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


# --------------------------------------------------------------------- set

def write_slot(routing, tier, slot, model):
    if tier not in ROUTING_TIERS:
        warn("tier sconosciuto: %s" % tier)
        return False
    if not MODEL_VALUE_RE.match(model or "") or " " in model or "\n" in model:
        warn("modello non valido: %r" % model)
        return False
    tier_dir = os.path.join(routing, tier)
    target = os.path.join(tier_dir, slot)
    if not os.path.isdir(tier_dir):
        warn("manca la cartella del tier: %s" % tier_dir)
        return False
    if not os.path.isfile(target):
        warn("manca lo slot: %s" % target)
        return False
    fd, tmp = tempfile.mkstemp(dir=tier_dir, prefix=".slot-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(model + "\n")
        os.replace(tmp, target)
    except OSError as exc:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        warn("scrittura fallita (%s): %s" % (target, exc))
        return False
    return True


def reload_opencode():
    exe = shutil.which("opencode")
    if not exe:
        warn("opencode non nel PATH: ricarica a mano (/reload)")
        return
    try:
        subprocess.run([exe, "reload"], check=False, timeout=20)
    except (OSError, subprocess.SubprocessError) as exc:
        warn("opencode reload fallito: %s" % exc)


# --------------------------------------------------------------------- main

def main(argv):
    parser = argparse.ArgumentParser(
        prog="slot-usage.py", description="Uso dei modelli per slot di routing OpenCode")
    sub = parser.add_subparsers(dest="mode")

    rep = sub.add_parser("report", help="percentuali d'uso per bucket/slot/tier")
    rep.add_argument("--db", default=default_db())
    rep.add_argument("--config", default=default_config())
    rep.add_argument("--routing", default=default_routing())
    rep.add_argument("--out", default="")
    rep.add_argument("--top", type=int, default=TOP_DEFAULT)

    st = sub.add_parser("set", help="scrive routing/<tier>/<slot>")
    st.add_argument("tier")
    st.add_argument("slot")
    st.add_argument("model")
    st.add_argument("--routing", default=default_routing())
    st.add_argument("--no-reload", action="store_true")

    args = parser.parse_args(argv)
    if args.mode == "set":
        if not write_slot(args.routing, args.tier, args.slot, args.model):
            return 2
        if not args.no_reload:
            reload_opencode()
        return 0

    if args.mode != "report":
        parser.print_usage(sys.stderr)
        return 2

    top = max(1, min(10, args.top))
    agent_slots = load_agent_slots(args.config)
    active = read_active(args.routing)
    db = read_db(args.db, agent_slots, active)
    status = "ok" if db else "nodata"
    report = build_report(db["usage"], db["other"], active, top, db.get("sessions")) if db else None

    for line in report_lines(report) if report else ["# nodata"]:
        print(line)
    if args.out:
        try:
            write_json(args.out, report_json(report, args.db, status))
        except OSError as exc:
            warn("cache non scritta (%s): %s" % (args.out, exc))
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
