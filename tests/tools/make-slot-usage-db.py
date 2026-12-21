#!/usr/bin/env python3
"""make-slot-usage-db.py - fixture DB for the slot-usage tests.

Creates a throwaway OpenCode-like SQLite database, an opencode.jsonc with the
agent -> slot references and a routing/ layout with every routing tier, so the
tests never touch the real ~/.local/share/opencode data.

    python3 tests/tools/make-slot-usage-db.py <dest-dir>

Dataset (token per assistant message, totals 2000):
  coding  700  -> 35%
  search 1200  -> 60%
  review  100  ->  5%
"""

import json
import os
import sqlite3
import sys

# (agent, providerID, modelID, tokens)
MESSAGES = (
    ("build", "opencode", "hy4-flash-free", 420),
    ("build", "opencode", "mimo-v2.6-flash-free", 280),
    ("plan", "opencode", "hy4-flash-free", 300),
    ("explore", "opencode", "hy4-flash-free", 300),
    ("general", "opencode", "minimax-m3.1-flash-free", 300),
    ("harness-auditor", "openrouter", "tencent/hy4-flash", 200),
    ("agentic-coding-dogma", "openrouter", "z-ai/glm-5.3-flash", 100),
    ("review", "openrouter", "deepseek/deepseek-v4.1-flash-1214", 100),
    ("unknown-agent", "opencode", "hy4-flash-free", 999),  # fuori bucket
)

SLOTS = ("coding", "coding-fast", "coding-hard", "review", "review-final", "search")
ACTIVE = {
    "opencode": {
        "coding": "opencode/hy4-flash-free",
        "coding-fast": "opencode/muse-ember-1.1-free",
        "coding-hard": "opencode/deepseek-v4.1-flash-free",
        "review": "opencode/deepseek-v4.1-flash-free",
        "review-final": "opencode/hy4-flash-free",
        "search": "opencode/hy4-flash-free",
    },
    "openrouter": {
        "coding": "openrouter/xiaomi/mimo-v2.6-flash",
        "coding-fast": "openrouter/tencent/hy4-flash",
        "coding-hard": "openrouter/meta/muse-ember-1.1",
        "review": "openrouter/moonshotai/kimi-k3.1-pro",
        "review-final": "openrouter/deepseek/deepseek-v4.1-flash-1214",
        "search": "openrouter/tencent/hy4-flash",
    },
    "free": {
        "coding": "opencode/subq-savant-1.4-free",
        "coding-fast": "opencode/nemotron-3.5-lightning-free",
        "coding-hard": "openrouter/z-ai/glm-5.3:free",
        "review": "openrouter/z-ai/glm-5.3:free",
        "review-final": "opencode/deepseek-v4.1-flash-free",
        "search": "opencode/nemotron-3.5-lightning-free",
    },
}

CONFIG = """{
  "model": "{file:routing/active/coding}",
  "agents": {
    "build": {
      "model": "{file:routing/active/coding}"
    },
    "plan": {
      "model": "{file:routing/active/search}"
    },
    "explore": {
      "model": "{file:routing/active/search}"
    },
    "general": {
      "model": "{file:routing/active/search}"
    },
    "coding-fast": {
      "mode": "all",
      "model": "{file:routing/active/coding-fast}"
    },
    "coding-hard": {
      "mode": "all",
      "model": "{file:routing/active/coding-hard}"
    },
    "review": {
      "mode": "subagent",
      "model": "{file:routing/active/review}",
      "permissions": [
        { "action": "edit", "resource": "*", "effect": "deny" }
      ]
    },
    "review-final": {
      "mode": "subagent",
      "model": "{file:routing/active/review-final}"
    },
    "agentic-coding-dogma": {
      "model": "{file:routing/active/search}"
    },
    "harness-auditor": {
      "model": "{file:routing/active/search}"
    }
  }
}
"""


def main(dest):
    os.makedirs(dest, exist_ok=True)
    db = os.path.join(dest, "opencode.db")
    if os.path.exists(db):
        os.unlink(db)
    con = sqlite3.connect(db)
    con.execute(
        "CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER,"
        " time_created INTEGER, time_updated INTEGER, data TEXT)")
    con.execute("CREATE TABLE session_v2 (id TEXT, agent TEXT, model TEXT)")
    for sid, agent, model in (
        ("ses-1", "build", {"providerID": "opencode", "id": "hy4-flash-free"}),
        ("ses-2", "review", {"providerID": "openrouter", "id": "deepseek/deepseek-v4.1-flash-1214"}),
        ("ses-3", "plan", {"providerID": "opencode", "id": "hy4-flash-free"}),
        ("ses-4", "unknown-agent", {"providerID": "opencode", "id": "hy4-flash-free"}),
    ):
        con.execute("INSERT INTO session_v2 VALUES (?,?,?)",
                    (sid, agent, json.dumps(model)))
    for index, (agent, provider, model, tokens) in enumerate(MESSAGES):
        payload = {
            "agent": agent,
            "model": {"providerID": provider, "id": model},
            "tokens": {"input": tokens, "output": 0, "reasoning": 0,
                       "cache": {"read": 0, "write": 0}},
            "cost": 0,
        }
        con.execute(
            "INSERT INTO session_message VALUES (?,?,?,?,?,?,?)",
            ("msg-%02d" % index, "ses-1", "assistant", index, 0, 0, json.dumps(payload)))
    con.commit()
    con.close()

    with open(os.path.join(dest, "opencode.jsonc"), "w", encoding="utf-8") as fh:
        fh.write(CONFIG)

    routing = os.path.join(dest, "routing")
    for tier, slots in ACTIVE.items():
        tier_dir = os.path.join(routing, tier)
        os.makedirs(tier_dir, exist_ok=True)
        for slot in SLOTS:
            with open(os.path.join(tier_dir, slot), "w", encoding="utf-8") as fh:
                fh.write(slots[slot] + "\n")
    link = os.path.join(routing, "active")
    if os.path.islink(link) or os.path.exists(link):
        os.unlink(link)
    os.symlink("opencode", link)

    print(dest)
    return 0


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.stderr.write("usage: make-slot-usage-db.py <dest-dir>\n")
        sys.exit(2)
    sys.exit(main(sys.argv[1]))
