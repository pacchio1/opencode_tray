// Minimal GLib: env/home helpers, a controllable timeout registry and
// recorded process spawns.
const timeouts = new Map();
let nextId = 1;

export function getenv(name) {
  return process.env[name] ?? null;
}

export function get_home_dir() {
  return process.env.HOME || process.env.USERPROFILE || "";
}

export function timeout_add_seconds(_priority, _seconds, callback) {
  const id = nextId++;
  timeouts.set(id, callback);
  return id;
}

export function source_remove(id) {
  timeouts.delete(id);
}

export const spawned = [];

export function spawn_command_line_async(command) {
  spawned.push(String(command));
  return true;
}

export function clearSpawned() {
  spawned.length = 0;
}

// Runs every registered timeout once, like a shell main loop iteration.
export function runTimeouts() {
  for (const [id, callback] of [...timeouts]) {
    if (callback() === false) timeouts.delete(id);
  }
}

export function clearTimeouts() {
  timeouts.clear();
}

export const PRIORITY_DEFAULT = 0;
export const SOURCE_CONTINUE = true;

export default {
  getenv,
  get_home_dir,
  timeout_add_seconds,
  source_remove,
  spawn_command_line_async,
  spawned,
  clearSpawned,
  runTimeouts,
  clearTimeouts,
  PRIORITY_DEFAULT,
  SOURCE_CONTINUE,
};
