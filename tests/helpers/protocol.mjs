// Builders for the plugin -> tray protocol, shared by the model, extension and
// plugin tests so the fixtures cannot drift apart.

// provider|model|pricedAs|input|output|reasoning|cacheRead|cacheWrite|cost
export function modelRecord({
  provider = "opencode",
  model = "minimax-m3",
  pricedAs = model,
  input = 0,
  output = 0,
  reasoning = 0,
  cacheRead = 0,
  cacheWrite = 0,
  cost = 0,
} = {}) {
  return [provider, model, pricedAs, input, output, reasoning, cacheRead, cacheWrite, cost].join("|");
}

// sid|project|cwd|state|reason|activity|cost24h|cost7d|firstAt|models
export function sessionRecord({
  sid = "ses_1",
  project = "proj",
  cwd = "/home/user/proj",
  state = "working",
  reason = "",
  activity = "",
  cost24 = 0,
  cost7 = 0,
  firstAt = 0,
  models = [],
} = {}) {
  return [sid, project, cwd, state, reason, activity, cost24, cost7, firstAt, models.join(",")].join("|");
}

// Full payload as POSTed by the plugin.
export function trayPayload(lines, extra = {}) {
  return {
    state: "working",
    reason: "",
    timing: "",
    sessions: lines.join("\n"),
    ...extra,
  };
}
