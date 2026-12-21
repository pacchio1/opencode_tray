#!/usr/bin/env python3
"""model-routing-log.py - log dell'uso reale dei modelli per slot OpenCode.

Legge in sola lettura lo storico locale di OpenCode
(~/.local/share/opencode/opencode.db, messaggi `assistant`) e, per ogni
messaggio, confronta il modello realmente usato con quello atteso dallo slot
dell'agente:

  opencode.jsonc  ->  agente -> slot (es. build -> coding)
  routing/active  ->  tier attivo (opencode / openrouter / free)
  routing/<tier>/<slot>  ->  modello atteso

Uscita (una riga per messaggio, ordine cronologico):

  2026-12-21 13:53:58  ses_...  agent=build  slot=coding  bucket=coding  used=opencode/deepseek-v4.1-flash-free  expected=opencode/mimo-v2.6-flash-free  tokens=4310  DIVERSO

Stati: OK (modello atteso == usato), DIVERSO (mismatch), N/D (tier o slot
non configurato). I riferimenti `console-openrouter/...` e `opencode-...`
vengono normalizzati nello stesso modo di Core.normalizeSlotModel. Prima
delle righe viene stampato l'header `# model-routing log  tier=<tier>  db=<path>`
(e un nuovo header a ogni cambio tier con --follow).

    model-routing-log.py [--limit N] [--follow] [--interval SEC]
                         [--db PATH] [--config PATH] [--routing PATH]
    model-routing-log.py --all

Nessuna dipendenza oltre la stdlib; il database non viene mai modificato.
"""

import argparse
import json
import os
import re
import sqlite3
import sys
import time
import urllib.parse

BUCKETS = {
    "search": "search",
    "coding": "coding",
    "coding-fast": "coding",
    "coding-hard": "coding",
    "review": "review",
    "review-final": "review",
}
ROUTING_TIERS = ("opencode", "openrouter", "free")

# Stessa mappa di slot-usage.py, usata se opencode.jsonc non e' leggibile.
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

AGENT_RE = re.compile(r'^\s*"([A-Za-z0-9_.@-]+)"\s*:\s*\{')
MODEL_REF_RE = re.compile(
    r'"model"\s*:\s*"\{file:routing/active/([A-Za-z0-9_-]+)\}"')


def default_db():
    return os.environ.get(
        "OPENCODE_TRAY_DB",
        os.path.join(os.environ.get("XDG_DATA_HOME",
                                    os.path.join(os.path.expanduser("~"), ".local", "share")),
                     "opencode", "opencode.db"),
    )


def default_config():
    return os.environ.get(
        "OPENCODE_TRAY_OPENCODE_CONFIG",
        os.path.join(os.environ.get("XDG_CONFIG_HOME",
                                    os.path.join(os.path.expanduser("~"), ".config")),
                     "opencode", "opencode.jsonc"),
    )


def default_routing():
    return os.environ.get(
        "OPENCODE_TRAY_ROUTING",
        os.path.join(os.environ.get("XDG_CONFIG_HOME",
                                    os.path.join(os.path.expanduser("~"), ".config")),
                     "opencode", "routing"),
    )


def warn(message):
    sys.stderr.write("model-routing-log: %s\n" % message)


def read_agent_slots(path, quiet=False):
    """agente -> slot, dalle righe `"model": "{file:routing/active/<slot>}"`."""
    slots = {}
    current = None
    try:
        with open(path, "r", encoding="utf-8") as fh:
            lines = fh.readlines()
    except OSError as exc:
        if not quiet:
            warn("config non leggibile (%s): %s (uso il fallback)" % (path, exc))
        return dict(FALLBACK_AGENT_SLOTS)
    for line in lines:
        stripped = line.strip()
        if stripped.startswith("//"):
            continue
        match = AGENT_RE.match(line)
        if match:
            current = match.group(1)
        match = MODEL_REF_RE.search(line)
        if match and current:
            slots[current] = match.group(1)
    if not slots:
        if not quiet:
            warn("nessun riferimento a routing/active in %s (uso il fallback)" % path)
        return dict(FALLBACK_AGENT_SLOTS)
    return slots


def read_current_tier(routing):
    link = os.path.join(routing, "active")
    try:
        target = os.readlink(link)
    except OSError:
        return ""
    target = target.rstrip("/")
    name = target.rsplit("/", 1)[-1]
    return name if name in ROUTING_TIERS else ""


def normalize_ref(value):
    """Stessa normalizzazione di Core.normalizeSlotModel.

    console-openrouter/... -> openrouter/..., opencode-... -> opencode/...
    ollama/... e unsloth-studio/... restano invariati.
    """
    s = str(value or "").strip()
    head, sep, tail = s.partition("/")
    if not sep or not head:
        return s
    if head == "opencode" or head.startswith("opencode-"):
        return "opencode/" + tail
    if head == "openrouter" or head.endswith("-openrouter"):
        return "openrouter/" + tail
    return s


def model_ref(model):
    model_id = str(model.get("id") or "").strip()
    if not model_id:
        return ""
    provider = str(model.get("providerID") or "").strip()
    raw = "%s/%s" % (provider, model_id) if provider else model_id
    return normalize_ref(raw)


def read_expected_models(routing, tier):
    """{slot: modello normalizzato} per il tier attivo (vuoto se non configurato)."""
    models = {}
    if not tier:
        return models
    tier_dir = os.path.join(routing, tier)
    try:
        names = sorted(os.listdir(tier_dir))
    except OSError:
        return models
    for name in names:
        try:
            with open(os.path.join(tier_dir, name), "r", encoding="utf-8") as fh:
                value = fh.read().strip()
        except OSError:
            continue
        if value:
            models[name] = normalize_ref(value)
    return models


def tokens_of(entry):
    tokens = entry.get("tokens") if isinstance(entry, dict) else None
    if not isinstance(tokens, dict):
        return 0
    cache = tokens.get("cache") if isinstance(tokens.get("cache"), dict) else {}

    def num(value):
        try:
            return int(value)
        except (TypeError, ValueError, OverflowError):
            return 0

    return (num(tokens.get("input")) + num(tokens.get("output")) +
            num(tokens.get("reasoning")) + num(cache.get("read")) +
            num(cache.get("write")))


def format_stamp(created):
    if isinstance(created, bool) or not isinstance(created, (int, float)):
        return "?"
    try:
        return time.strftime("%Y-%m-%d %H:%M:%S",
                             time.localtime(created / 1000.0))
    except (OverflowError, OSError, ValueError):
        return "?"


def format_row(row, agent_slots, expected_models, tier):
    _, session_id, created, raw = row
    try:
        entry = json.loads(raw)
    except (TypeError, ValueError):
        return None
    if not isinstance(entry, dict):
        return None
    agent = str(entry.get("agent") or "?")
    slot = agent_slots.get(agent, "?")
    bucket = BUCKETS.get(slot, "?")
    model = entry.get("model") if isinstance(entry.get("model"), dict) else {}
    used = model_ref(model) or "?"
    if not tier:
        expected = "non configurato"
        status = "N/D"
    else:
        expected = expected_models.get(slot, "n/d")
        if expected == "n/d":
            status = "N/D"
        elif used == expected:
            status = "OK"
        else:
            status = "DIVERSO"
    return ("%s  %s  agent=%s  slot=%s  bucket=%s  used=%s  expected=%s  tokens=%d  %s"
            % (format_stamp(created), session_id, agent, slot, bucket, used,
               expected, tokens_of(entry), status))


def open_db(path):
    if not os.path.exists(path):
        warn("database non trovato: %s" % path)
        return None
    try:
        uri = "file:%s?mode=ro" % urllib.parse.quote(os.fspath(path))
        con = sqlite3.connect(uri, uri=True, timeout=2.0)
        con.execute("PRAGMA busy_timeout=2000")
        return con
    except sqlite3.Error as exc:
        warn("database illeggibile (%s): %s" % (path, exc))
        return None


def emit_rows(rows, agent_slots, expected_models, tier):
    for row in rows:
        line = format_row(row, agent_slots, expected_models, tier)
        if line is not None:
            print(line, flush=True)


def load_context(args):
    agent_slots = read_agent_slots(args.config)
    tier = read_current_tier(args.routing)
    expected_models = read_expected_models(args.routing, tier)
    print("# model-routing log  tier=%s  db=%s" % (tier or "NON CONFIGURATO", args.db),
          flush=True)
    return agent_slots, tier, expected_models


def main(argv):
    parser = argparse.ArgumentParser(
        prog="model-routing-log.py",
        description="Log dell'uso reale dei modelli OpenCode per slot (search/coding/review)",
    )
    parser.add_argument("--db", default=default_db())
    parser.add_argument("--config", default=default_config())
    parser.add_argument("--routing", default=default_routing())
    parser.add_argument("--limit", type=int, default=30,
                        help="numero di messaggi recenti da stampare (default 30)")
    parser.add_argument("--all", action="store_true",
                        help="stampa tutto lo storico (ignora --limit)")
    parser.add_argument("--follow", action="store_true",
                        help="resta in ascolto e stampa i nuovi messaggi")
    parser.add_argument("--interval", type=float, default=1.0,
                        help="intervallo di polling in secondi con --follow (default 1)")
    args = parser.parse_args(argv)

    con = open_db(args.db)
    if con is None:
        return 1
    try:
        agent_slots, tier, expected_models = load_context(args)
        select = ("SELECT rowid, session_id, time_created, data "
                  "FROM session_message WHERE type='assistant'")
        try:
            con.execute("BEGIN")
            if args.all:
                rows = con.execute(
                    select + " ORDER BY time_created ASC, rowid ASC").fetchall()
            else:
                rows = con.execute(
                    "SELECT * FROM (%s ORDER BY time_created DESC, rowid DESC LIMIT ?) "
                    "ORDER BY time_created ASC, rowid ASC" % select,
                    (max(0, args.limit),)).fetchall()
            found = con.execute(
                "SELECT MAX(rowid) FROM session_message WHERE type='assistant'").fetchone()
            con.execute("COMMIT")
        except sqlite3.Error as exc:
            try:
                con.execute("ROLLBACK")
            except sqlite3.Error:
                pass
            warn("query fallita: %s" % exc)
            return 1
        emit_rows(rows, agent_slots, expected_models, tier)
        if not args.follow:
            return 0
        try:
            last_rowid = int(found[0]) if found and found[0] is not None else 0
        except (TypeError, ValueError):
            last_rowid = 0
        interval = max(0.1, args.interval)
        try:
            while True:
                time.sleep(interval)
                new_slots = read_agent_slots(args.config, quiet=True)
                new_tier = read_current_tier(args.routing)
                new_expected = read_expected_models(args.routing, new_tier)
                if new_tier != tier:
                    print("# model-routing log  tier=%s" %
                          (new_tier or "NON CONFIGURATO"), flush=True)
                agent_slots, tier, expected_models = new_slots, new_tier, new_expected
                try:
                    fresh = con.execute(
                        select + " AND rowid > ? ORDER BY rowid ASC",
                        (last_rowid,)).fetchall()
                    max_row = con.execute(
                        "SELECT MAX(rowid) FROM session_message WHERE type='assistant'"
                    ).fetchone()
                except sqlite3.Error as exc:
                    warn("query fallita: %s" % exc)
                    continue
                max_now = int(max_row[0]) if max_row and max_row[0] is not None else 0
                if max_now < last_rowid:
                    # rowid azzerati (DB ricreato o storico ripulito): riallinea.
                    try:
                        fresh = con.execute(
                            select + " ORDER BY time_created ASC, rowid ASC").fetchall()
                    except sqlite3.Error as exc:
                        warn("query fallita: %s" % exc)
                        continue
                    last_rowid = max_now
                elif not fresh:
                    continue
                if fresh:
                    last_rowid = max(last_rowid, fresh[-1][0])
                    emit_rows(fresh, agent_slots, expected_models, tier)
        except KeyboardInterrupt:
            return 0
    finally:
        con.close()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
