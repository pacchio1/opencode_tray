// Shared test harness: temp config dirs, a mock tray listener (HTTP),
// fresh plugin instances and a controllable clock.
//
// The plugin keeps a lot of module-level state, so every test loads a fresh
// copy of plugin/opencode-tray.js (import with a cache-busting query string)
// and talks to a mock HTTP server instead of the real tray application.
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PLUGIN_PATH = path.join(ROOT, "plugin", "opencode-tray.js");

let instanceCounter = 0;

function tempDir(prefix = "opencode-tray-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// Fake home + appdata layout used by the plugin:
//   <home>/.cache/opencode/models.json   price registry
//   <appdata>/opencode-tray/             plugin-state.txt and logs
export function pluginEnv({ prices = null } = {}) {
  const base = tempDir();
  const home = path.join(base, "home");
  const appdata = path.join(base, "appdata");
  const modelsFile = path.join(home, ".cache", "opencode", "models.json");
  fs.mkdirSync(path.dirname(modelsFile), { recursive: true });
  fs.mkdirSync(appdata, { recursive: true });
  if (prices) fs.writeFileSync(modelsFile, JSON.stringify(prices, null, 2));
  return { base, home, appdata, modelsFile };
}

// Mock of the tray listener: records every JSON payload POSTed by the plugin.
export async function startMockTray() {
  const payloads = [];
  const waiters = [];
  const consumed = new Set();

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      let payload = null;
      try {
        payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        // ignore malformed bodies: the real listeners would answer 500
      }
      if (payload) {
        payloads.push(payload);
        for (const w of waiters.slice()) {
          if (w.pred(payload)) {
            waiters.splice(waiters.indexOf(w), 1);
            consumed.add(payloads.length - 1);
            w.resolve(payload);
          }
        }
      }
      res.writeHead(200, { "content-type": "application/json", connection: "close" });
      res.end('{"ok":true}');
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  return {
    port,
    payloads,

    // Resolves with the first not-yet-consumed payload matching pred.
    next(pred, timeoutMs = 3000) {
      for (let i = 0; i < payloads.length; i++) {
        if (!consumed.has(i) && pred(payloads[i])) {
          consumed.add(i);
          return Promise.resolve(payloads[i]);
        }
      }
      return new Promise((resolve, reject) => {
        const w = {
          pred,
          resolve: (p) => {
            clearTimeout(timer);
            resolve(p);
          },
        };
        const timer = setTimeout(() => {
          const at = waiters.indexOf(w);
          if (at >= 0) waiters.splice(at, 1);
          reject(
            new Error(
              "timeout: no tray payload matched; received states: " +
                JSON.stringify(payloads.map((p) => p.state))
            )
          );
        }, timeoutMs);
        waiters.push(w);
      });
    },

    // Fails if a matching payload arrives within ms (used to prove that an
    // event did NOT change the state).
    async expectNo(pred, ms = 150) {
      const start = payloads.length;
      await wait(ms);
      const hit = payloads.slice(start).find(pred);
      if (hit) throw new Error("unexpected tray payload: " + JSON.stringify(hit));
    },

    close() {
      if (typeof server.closeAllConnections === "function") server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

// Loads a fresh copy of the plugin with the given mock listener port and
// temp home/appdata. Uses a query string so Node does not reuse the module
// (and therefore its module-level state) from a previous test.
export async function loadPlugin({ port, appdata, home }) {
  process.env.OPENCODE_TRAY_PORT = String(port);
  if (process.platform === "win32") process.env.APPDATA = appdata;
  else delete process.env.APPDATA;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  const url = pathToFileURL(PLUGIN_PATH).href + "?instance=" + ++instanceCounter;
  return import(url);
}

// Starts the plugin. With captureHeartbeat the 4s interval is captured
// instead of scheduled, so tests can trigger the heartbeat deterministically
// (watchdog, periodic save) through handler.__heartbeat().
export async function startPlugin(mod, { captureHeartbeat = false } = {}) {
  if (!captureHeartbeat) return mod.OpencodeTrayPlugin();
  const realSetInterval = globalThis.setInterval;
  let callback = null;
  globalThis.setInterval = (fn) => {
    callback = fn;
    return { unref() {} };
  };
  try {
    const handlers = await mod.OpencodeTrayPlugin();
    handlers.__heartbeat = () => callback();
    return handlers;
  } finally {
    globalThis.setInterval = realSetInterval;
  }
}

// v2 event shape: { type, data } (v1 uses { type, properties }; the plugin
// accepts both).
export function event(type, data = {}) {
  return { event: { type, data } };
}

// Deterministic clock: patches Date.now until restore().
export function fakeClock(start = 1_700_000_000_000) {
  const realNow = Date.now;
  let now = start;
  Date.now = () => now;
  return {
    now: () => now,
    set(v) {
      now = v;
    },
    advance(ms) {
      now += ms;
    },
    restore() {
      Date.now = realNow;
    },
  };
}

function wait(ms = 30) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
