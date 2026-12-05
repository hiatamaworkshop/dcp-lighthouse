/**
 * Dashboard client — consumes SSE from DashboardServer.
 * Renders: per-agent pass-rate bars, domain coverage bars,
 * Brain-facing snapshot tiles, decision log, $Q history.
 */

// The server that served this page, whatever its PORT: a fixed 3001 made a second server's page
// (PORT=3002 beside the resident ingest receiver) show the resident's stream instead of its own.
const API     = location.protocol === "file:" ? "http://localhost:3001" : location.origin;
const SSE_URL = `${API}/events/snapshot`;
const DEC_URL = `${API}/events/decisions`;

// ── SSE setup ──────────────────────────────────────────────────────────────

const badge = document.getElementById("status-badge");

// One pair of streams at a time. An EventSource left open retries on its own and fires onerror on
// every retry, so reconnecting without closing it doubled the streams every few seconds while the
// server was down, until the browser ran out of memory (seen when a PORT=3002 server was stopped).
function connect() {
  const es = new EventSource(SSE_URL);
  const esD = new EventSource(DEC_URL);
  let retrying = false;
  es.onopen = () => {
    badge.textContent = "live";
    badge.className = "running";
  };
  es.onerror = () => {
    if (retrying) return;
    retrying = true;
    es.close();
    esD.close();
    badge.textContent = "disconnected";
    badge.className = "";
    setTimeout(connect, 3000);
  };
  es.onmessage = (e) => {
    try { renderSnapshot(JSON.parse(e.data)); } catch (_) {}
  };

  esD.onmessage = (e) => {
    try {
      const data = JSON.parse(e.data);
      if (data.type === "replay_snapshot") {
        renderReplayTiles(data.replayPackage, data.allPassNull);
      } else {
        renderDecisions(data);
      }
    } catch (_) {}
  };
}

connect();

// ── Render snapshot ─────────────────────────────────────────────────────────

function renderSnapshot(data) {
  // A recorded stream (C23) or live build ingest (C30): the badge says where events come from.
  replayLabel = data.replay
    ? ` · replay ${new Date(data.replay.virtualNow).toISOString().substr(0, 16).replace("T", " ")}Z (${Math.round(100 * data.replay.progress)}%${data.replay.finished ? ", finished" : ""})`
    : data.ingest
      ? ` · ingest ${data.ingest.builds} builds (${data.ingest.failed} failed)`
      : "";
  renderAgents(data.agents ?? []);
  renderDomains(data.domains ?? []);
  const basis = data.relativeBurst ? data.relativeBurst.basis : "";
  if (basis !== relativeBasis) {
    relativeBasis = basis;
    // The last replay is sent on connect, before the first snapshot brings the basis: draw it again (C51).
    if (lastReplay) renderReplayTiles(lastReplay.pkg, lastReplay.allPassDesc);
  }
  renderTiles(data.snapshot);
  renderPersistence(data.persistence, data.persistenceHistory);
  renderQHistory(data.qHistory ?? []);
  renderActiveScenario(data.activeScenario ?? null);
  // The scenario and Stop buttons drive the mock generator. With a recorded stream or ingest as the
  // source the server refuses them (409) or they touch nothing, so they are not offered (C51).
  const generatorSource = data.replay === undefined && data.ingest === undefined;
  generatorBtns.hidden = !generatorSource;
  stopReminder.textContent = generatorSource
    ? "Stream stopped — no events are flowing (baseline included). Starting a scenario resumes it."
    : "Recorded stream finished — no more events will arrive.";
  // `=== false`, not falsy: a server that predates the field sends nothing,
  // and that must not read as "stopped".
  stopReminder.hidden = data.streamRunning !== false;
}

// ── Active scenario indicator ────────────────────────────────────────────────

let lastActiveScenario;
let replayLabel = "";

function renderActiveScenario(activeScenario) {
  // The Stop banner is driven by `streamRunning` in renderSnapshot, not here:
  // it answers "is the stream stopped", which a scenario change cannot tell.
  // The badge text is restated every tick because the SSE
  // open handler resets this text to a bare "live" on every reconnect, so a
  // label written only on CHANGE would lose the running scenario's name for
  // the rest of that scenario. Only the TEXT is ours — the `running` class is
  // the connection indicator, owned by the open/error handlers above.
  badge.textContent = (activeScenario ? `live · ${activeScenario} running` : "live") + replayLabel;

  // The button repaint below is a real diff: it walks the DOM, and nothing
  // else writes `active`, so restating it every tick would be pure cost.
  if (activeScenario === lastActiveScenario) return;
  lastActiveScenario = activeScenario;

  for (const btn of document.querySelectorAll("button[data-scenario]")) {
    btn.classList.toggle("active", btn.dataset.scenario === activeScenario);
  }
}

// ── Agent bars ──────────────────────────────────────────────────────────────

function renderAgents(agents) {
  const el = document.getElementById("agent-bars");
  el.innerHTML = "";
  const sorted = [...agents].sort((a, b) => a.agentId.localeCompare(b.agentId));
  for (const a of sorted) {
    const pct = (a.passRate * 100).toFixed(1);
    const cls = a.passRate >= 0.90 ? "ok" : a.passRate >= 0.75 ? "warn" : "fail";
    el.innerHTML += `
      <div class="agent-row">
        <span class="agent-id">${a.agentId}</span>
        <div class="bar-track">
          <div class="bar-fill ${cls}" style="width:${pct}%"></div>
        </div>
        <span class="rate-label">${pct}%</span>
      </div>`;
  }
}

// ── Domain bars ─────────────────────────────────────────────────────────────

const DOMAIN_WEIGHT = { auth: "critical", payment: "critical", ui: "normal", utils: "low" };

function renderDomains(domains) {
  const el = document.getElementById("domain-bars");
  el.innerHTML = "";
  for (const d of domains) {
    const pct = d.requiredBits > 0 ? Math.min(100, (d.coveredBits / d.requiredBits) * 100) : 0;
    const cls = d.gap > 0 ? "gap" : "";
    const wt = DOMAIN_WEIGHT[d.domain] ?? "low";
    el.innerHTML += `
      <div class="domain-row">
        <span class="domain-label ${wt}">${d.domain}</span>
        <div class="coverage-track">
          <div class="coverage-fill ${cls}" style="width:${pct.toFixed(1)}%"></div>
        </div>
        <span class="coverage-num">${d.coveredBits}/${d.requiredBits}</span>
      </div>`;
  }
}

// ── Snapshot tiles ──────────────────────────────────────────────────────────

function tileHtml(t) {
  const mag = t.magnitude != null ? `<span class="tile-mag">${t.magnitude.toFixed(1)}σ</span>` : "";
  return `<div class="tile ${t.shapeTag}">
    <div class="tile-label">${mag}${t.label}</div>
    <div class="tile-desc">${t.description}</div>
  </div>`;
}

// ── Reach (SnapshotPackage.sensitivity, ROADMAP_BRIEF.md 2026-11-02 (2)) ───
//
// How far one window's rate must move for the gate to catch it at the quoted
// power, per group — read beside an empty tile list: "no dip" from a lens
// that needs a 30-point drop says much less than from one that needs 3.

function reachText(pkg) {
  const s = pkg && pkg.sensitivity;
  if (!s || !s.units || s.units.length === 0) return "";
  const pt = (m) => (m === null ? "out of range" : `${(100 * m.median).toFixed(1)} pt`);
  const units = s.units.map((u) => `${u.group ?? "all"} ↓${pt(u.dip)} ↑${pt(u.spike)}`);
  return `reach at ${Math.round(100 * s.power)}% power, one window: ${units.join(" · ")}`;
}

// ── Volume channel (SnapshotPackage.volume, ROADMAP C3) ─────────────────────
//
// How many events a window held, judged apart from its rate: a dashed tile is
// the stream's MAKE-UP changing (a bot batch starting or stopping), not a rate
// finding. Shown beside the rate tiles so the two are never read as one.

function volumeTileHtml(t) {
  return `<div class="tile volume">
    <div class="tile-label"><span class="tile-mag">${Math.abs(t.z).toFixed(1)}σ</span>${t.label}</div>
    <div class="tile-desc">${t.description}</div>
  </div>`;
}

function renderVolume(noteId, gridId, pkg) {
  const note = document.getElementById(noteId);
  const grid = document.getElementById(gridId);
  const v = pkg && pkg.volume;
  if (!v) {
    note.textContent = "";
    grid.innerHTML = "";
    return;
  }
  const blind = v.units.length > 0 && v.units.every((u) => u.blind);
  note.textContent = blind
    ? "volume channel: no yardstick (the reference held too few windows) — blind, not quiet"
    : `volume channel (make-up of the stream, not a rate finding): ${v.scoredWindowCount} windows scored, ${v.tiles.length} flagged`;
  grid.innerHTML = v.tiles.map(volumeTileHtml).join("");
}

// ── Failure counts (SnapshotPackage.failures, ROADMAP C19 / C23) ─────────────
//
// How many tests failed in each observed window, and the windows where many failed at once ("bursts").
// A COUNT of tests, named for what it is — the cause is not named, so a reader must not take a burst
// for a regression or for infrastructure. Present only under the test-stream profile; a package without
// `failures` (the mock profile) leaves the area empty.

const utcClock = (ms) => new Date(ms).toISOString().substr(5, 11).replace("T", " ");

function failureTileHtml(w) {
  return `<div class="tile failures">
    <div class="tile-label"><span class="tile-mag">${w.failed}</span>tests failed at once</div>
    <div class="tile-desc">${utcClock(w.windowStart)}–${new Date(w.windowEnd).toISOString().substr(11, 5)} UTC · ${w.failed} of ${w.total} results</div>
  </div>`;
}

function renderFailures(noteId, gridId, pkg) {
  const note = document.getElementById(noteId);
  const grid = document.getElementById(gridId);
  const f = pkg && pkg.failures;
  if (!f) {
    note.textContent = "";
    grid.innerHTML = "";
    return;
  }
  const recent = f.windows.slice(-6).map((w) => `${utcClock(w.windowStart)} ×${w.failed}`).join(" · ");
  const unjudged = f.unjudgedWindows > 0 ? ` · ${f.unjudgedWindows} window(s) cannot be counted (weighted), not read as quiet` : "";
  note.textContent = `failures (tests failed per window; the cause is not named): ${f.windows.length} window(s) with a failure, ${f.bursts.length} with ${f.burstAt} or more${recent ? ` — ${recent}` : ""}${unjudged}${relativeNote(pkg.relativeFailures)}`;
  if (pkg.relativeFailures && !pkg.relativeFailures.blind) appendBasis(note, relativeBasis);
  // Relative bursts (C39) get their own dashed tiles; a window both channels name is drawn once, as fixed.
  const fixedStarts = new Set(f.bursts.map((b) => b.windowStart));
  const rel = pkg.relativeFailures && !pkg.relativeFailures.blind
    ? pkg.relativeFailures.bursts.filter((b) => !fixedStarts.has(b.windowStart))
    : [];
  grid.innerHTML = f.bursts.map(failureTileHtml).join("") + rel.map((b) => relativeTileHtml(b, pkg.relativeFailures)).join("");
}

// ── Relative failure bursts (SnapshotPackage.relativeFailures, ROADMAP C34 / C39) ──
//
// Only with LIGHTHOUSE_RELATIVE_BURST=1: a window whose failures exceed what the 30 reference windows
// usually held (trimmed mean + 3 × scale, at least 3). Dashed, so it is never read as the fixed 10's
// tile. A blind channel (too few reference windows) names no burst and says so — not quiet.
// `relativeBasis` is the payload's `relativeBurst.basis`: values fixed on Treeherder and Prow. The note
// carries one short clause; the full basis opens on a click, so the narrow column is not 10 lines of it (C51).

let relativeBasis = "";

function relativeNote(r) {
  if (!r) return "";
  if (r.blind) return ` · relative channel BLIND (${r.refWindows} of ${r.minRefWindows} reference windows) — not quiet`;
  return ` · relative: ${r.bursts.length} above ${r.threshold.toFixed(1)} (reference mean ${r.refMean.toFixed(2)} over ${r.refTrimmedWindows} windows)` +
    (relativeBasis ? " · line fixed by C34 " : "");
}

// A line's full basis (where it was fixed and confirmed, what it costs) opens on a click after the short
// clause. Notes are rebuilt on every message, so whether each one was opened is kept by element id.
const basisOpen = new Set();

function appendBasis(el, basis) {
  if (!basis) return;
  const details = document.createElement("details");
  details.open = basisOpen.has(el.id);
  details.addEventListener("toggle", () => {
    if (details.open) basisOpen.add(el.id); else basisOpen.delete(el.id);
  });
  const summary = document.createElement("summary");
  summary.textContent = "(basis)";
  const full = document.createElement("span");
  full.className = "basis-full";
  full.textContent = basis;
  details.append(summary, full);
  el.append(details);
}

function relativeTileHtml(w, r) {
  return `<div class="tile failures relative">
    <div class="tile-label"><span class="tile-mag">${w.failed}</span>failed — above this stream's usual (${r.threshold.toFixed(1)})</div>
    <div class="tile-desc">${utcClock(w.windowStart)}–${new Date(w.windowEnd).toISOString().substr(11, 5)} UTC · ${w.failed} of ${w.total} results · ${w.score.toFixed(1)} scales over the reference</div>
  </div>`;
}

// ── Per-test persistence (domain layer, ROADMAP C22) ─────────────────────────
//
// Separate from SnapshotPackage: this detector reads build boundaries and
// commits (prow-persist.ts). Absent under the mock profile, so the panel stays
// hidden there.
//
// With LIGHTHOUSE_PERSIST_HISTORY (ROADMAP C36) each announcement carries the
// test's recent failure history and the payload says how to read it (and that
// its values were not measured on this stream). Without it, nothing changes.

function historyTag(h, desc) {
  if (!h || h.runs < desc.runs) return "short";
  return h.fails / h.runs <= desc.quietMax ? "quiet" : "flaky";
}

function historyHtml(a, desc) {
  if (!desc || !a.history) return "";
  const tag = historyTag(a.history, desc);
  return `<div class="persist-meta persist-history persist-${tag}">${tag} · failed in ${a.history.fails} of the last ${a.history.runs} build(s) before this run${tag === "short" ? ` (fewer than ${desc.runs}: no history to read)` : ""}</div>`;
}

function renderPersistence(announcements, historyDesc) {
  const panel = document.getElementById("panel-persistence");
  const list = document.getElementById("persistence-list");
  if (!panel || !list) return;
  if (announcements === undefined) {
    panel.hidden = true;
    list.innerHTML = "";
    return;
  }
  panel.hidden = false;
  const basis = historyDesc
    ? `<div class="persist-basis">flaky history: quiet = the last ${historyDesc.runs} builds failed in ≤ ${Math.round(historyDesc.quietMax * 100)}% · ${esc(historyDesc.basis)}</div>`
    : "";
  if (announcements.length === 0) {
    list.innerHTML = basis + '<span style="color:var(--muted);font-size:11px">No persistent per-test failure announced yet.</span>';
    return;
  }
  list.innerHTML = basis + [...announcements].reverse().map((a) => `
    <div class="persist-row">
      <div class="persist-head">${esc(a.job)} · ${esc(a.testId)}</div>
      <div class="persist-meta">announced ${esc(utcClock(a.atMs))} UTC (build ${esc(a.buildId)}) · first failure ${esc(utcClock(a.firstMs))} UTC (build ${esc(a.firstBuildId)})</div>
      ${historyHtml(a, historyDesc)}
    </div>`).join("");
}

function renderTiles(pkg) {
  renderVolume("tiles-volume-note", "tiles-volume", pkg);
  renderFailures("tiles-failures-note", "tiles-failures", pkg);
  document.getElementById("tiles-reach").textContent = reachText(pkg);
  const el = document.getElementById("tiles");
  if (!pkg || !pkg.tiles || pkg.tiles.length === 0) {
    el.innerHTML = '<span style="color:var(--muted);font-size:11px">No characteristic moments yet.</span>';
    return;
  }
  el.innerHTML = pkg.tiles.map(tileHtml).join("");
}

// ── Replay tiles (fine-window re-observation, ROADMAP L2-3) ─────────────────

// `allPassNull` (C41) is the message's description, present only on #regroup replays scored on C18's
// all-pass null; the package's own `allPassNull` names the groups it read and the dips it held back.
function allPassText(pkg, desc) {
  const ap = pkg && pkg.allPassNull;
  if (!desc || !ap) return "";
  if (ap.units.length === 0) return " · all-pass null: no group needed it ";
  const groups = ap.units.map((u) => u.group ?? "(all)").join(", ");
  const held = ap.units.reduce((s, u) => s + u.suppressed.length, 0);
  return ` · all-pass null scored ${groups}` +
    (held > 0 ? ` (${held} window(s) under ${ap.minFailures} failures held back)` : "") +
    " — line fixed by C18 ";
}

let lastReplay;

function renderReplayTiles(pkg, allPassDesc) {
  lastReplay = { pkg, allPassDesc };
  renderVolume("replay-volume-note", "replay-volume", pkg);
  renderFailures("replay-failures-note", "replay-failures", pkg);
  const reach = document.getElementById("replay-reach");
  reach.textContent = reachText(pkg) + allPassText(pkg, allPassDesc);
  if (allPassDesc && pkg && pkg.allPassNull) appendBasis(reach, allPassDesc.basis);
  const el = document.getElementById("replay-tiles");
  if (!pkg || !pkg.tiles || pkg.tiles.length === 0) {
    el.innerHTML = '<span style="color:var(--muted);font-size:11px">Replay produced no tiles.</span>';
    return;
  }
  el.innerHTML = pkg.tiles.map(tileHtml).join("");
}

// ── Decision log ─────────────────────────────────────────────────────────────

const MAX_DECISIONS = 30;
const decisionLog = document.getElementById("decision-log");

function renderDecisions(data) {
  const decisions = data.decisions ?? [];
  for (const d of decisions) {
    const entry = document.createElement("div");
    entry.className = "decision-entry";
    const ts = new Date(data.ts).toISOString().substr(11, 8);
    entry.innerHTML = `<span class="dtype ${d.type}">${d.type}</span> <span style="color:var(--muted)">${ts}</span><br>${d.reason}`;
    decisionLog.prepend(entry);
  }
  while (decisionLog.children.length > MAX_DECISIONS) {
    decisionLog.removeChild(decisionLog.lastChild);
  }
}

// ── $Q history ───────────────────────────────────────────────────────────────

let lastQLen = 0;
const qFeed = document.getElementById("q-feed");

function renderQHistory(rows) {
  if (rows.length === lastQLen) return;
  lastQLen = rows.length;
  qFeed.innerHTML = [...rows].reverse().slice(0, 15).map((row) => {
    const params = JSON.stringify(row[2]);
    return `<div class="q-row"><span class="scope">${row[1]}</span> ${params}</div>`;
  }).join("");
}

// ── Forecast ($F, ROADMAP_BRIEF.md 2026-10-22 (8), 2026-10-24) ───────────────
//
// A forecast is virtual (2026-10-08): it is drawn dashed and hatched, under a
// "virtual" tag, so it cannot be read as a measurement. The one solid mark is
// the REALIZED window of an earlier forecast, green inside its interval and red
// outside. Polled, not pushed: the rows are made on request from window summaries.

const FORECAST_VIEWS = [
  { view: "coarse", el: "forecast-coarse", pollMs: 5000 },
  { view: "fine",   el: "forecast-fine",   pollMs: 2000 },
];
// Display hint only: the harness's ORDINARY_VOLUME (real-data-harness.ts). The calibration
// of a forecast holds for a window of ordinary volume; outside it the make-up changed.
const ORDINARY_VOLUME = [0.8, 1.25];

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const pctOf = (x) => `${(x * 100).toFixed(1)}%`;
const clock = (ms) => new Date(ms).toISOString().substr(11, 8);

// The values are pass rates, so [0, 1]; a normal interval around a rate near 1 (or a
// far extrapolation from a young history) spills past it. Drawn clipped, and said so.
const rate01 = (x) => Math.min(1, Math.max(0, x));
function clippedBand(r) {
  const lo = rate01(r.interval.lo);
  const hi = rate01(r.interval.hi);
  return { lo, hi, mean: rate01(r.mean), clipped: r.interval.lo < 0 || r.interval.hi > 1 || r.mean < 0 || r.mean > 1 };
}
const bandText = (b) => `${pctOf(b.mean)} [${(b.lo * 100).toFixed(1)}–${(b.hi * 100).toFixed(1)}]${b.clipped ? ' <span class="fc-flag">clipped to 0–100%</span>' : ""}`;

function forecastAxis(rows, scores) {
  let lo = Infinity;
  let hi = -Infinity;
  for (const r of rows) { const b = clippedBand(r); lo = Math.min(lo, b.lo); hi = Math.max(hi, b.hi); }
  for (const s of scores) {
    const b = clippedBand(s.forecast);
    lo = Math.min(lo, b.lo, s.realized.mean);
    hi = Math.max(hi, b.hi, s.realized.mean);
  }
  const pad = Math.max(0.01, (hi - lo) * 0.1);
  lo = Math.max(0, lo - pad);
  hi = Math.min(1, hi + pad);
  if (hi - lo < 0.02) { const mid = (lo + hi) / 2; lo = Math.max(0, mid - 0.01); hi = Math.min(1, mid + 0.01); }
  return { lo, hi, at: (x) => `${(100 * (Math.min(hi, Math.max(lo, x)) - lo) / (hi - lo)).toFixed(2)}%` };
}

function forecastFlags(row) {
  const flags = [];
  if (row.basis.fellBack) flags.push("persistence fallback");
  if (row.basis.extrapolatedFromLag !== undefined) flags.push("young history");
  return flags.length ? ` <span class="fc-flag">${flags.join(", ")}</span>` : "";
}

function forecastRowHtml(r, axis, label) {
  const b = clippedBand(r);
  return `<div class="fc-row">
    <span class="fc-h">${esc(label)}</span>
    <div class="fc-track">
      <div class="fc-int" style="left:${axis.at(b.lo)};width:calc(${axis.at(b.hi)} - ${axis.at(b.lo)})"></div>
      <div class="fc-mean" style="left:${axis.at(b.mean)}"></div>
    </div>
    <span class="fc-num">${bandText(b)}${forecastFlags(r)}</span>
  </div>`;
}

function forecastScoreHtml(s, axis) {
  const r = s.forecast;
  const off = s.volumeRatio < ORDINARY_VOLUME[0] || s.volumeRatio > ORDINARY_VOLUME[1];
  const label = `${r.group !== undefined ? `${r.group} ` : ""}+${r.horizon} · ${clock(r.targetStart)}`;
  const b = clippedBand(r);
  return `<div class="fc-row">
    <span class="fc-h">${esc(label)}</span>
    <div class="fc-track">
      <div class="fc-int" style="left:${axis.at(b.lo)};width:calc(${axis.at(b.hi)} - ${axis.at(b.lo)})"></div>
      <div class="fc-real ${s.insideInterval ? "" : "out"}" style="left:${axis.at(s.realized.mean)}"></div>
    </div>
    <span class="fc-num">forecast ${bandText(b)} → <b>${pctOf(s.realized.mean)}</b> · z ${s.z.toFixed(1)}${
      off ? ` <span class="fc-flag">volume ×${s.volumeRatio.toFixed(2)}</span>` : ""}</span>
  </div>`;
}

// Calibration (forecast-monitor.ts, ROADMAP C5): whether the realized windows landed where the
// intervals said, read on windows of ordinary volume. "blind" is not "healthy": too few windows yet.
function calibrationHtml(cal) {
  if (!cal || !cal.spans) return "";
  const span = (ms) => (ms >= 86400000 ? `${ms / 86400000} d` : `${ms / 3600000} h`);
  const parts = cal.spans.map((sp) => {
    // The reading behind the span's state: the first horizon in that state (blind: the one with most windows).
    const pool = sp.readings.filter((r) => r.state === sp.state);
    const r = pool.sort((a, b) => b.targets - a.targets)[0];
    const detail = r === undefined ? "" : sp.state === "blind"
      ? ` (${r.targets} ordinary windows so far)`
      : ` (var z ${r.varZ.toFixed(2)}, ${r.targets} windows, +${r.horizon})`;
    return `<span class="fc-cal ${esc(sp.state)}">${span(sp.span_ms)}: ${esc(sp.state)}${detail}</span>`;
  });
  return `<div class="fc-note">calibration — ${parts.join(" · ")}</div>`;
}

function renderForecast(elId, rows, scores, calibration) {
  const el = document.getElementById(elId);
  if (rows.length === 0 && scores.length === 0) {
    el.innerHTML = `<span style="color:var(--muted);font-size:11px">No forecast yet (history still filling).</span>${calibrationHtml(calibration)}`;
    return;
  }
  const axis = forecastAxis(rows, scores);
  const grouped = rows.some((r) => r.group !== undefined);
  const next = rows.map((r) => forecastRowHtml(r, axis,
    `${grouped && r.group !== undefined ? `${r.group} ` : ""}+${r.horizon} · ${clock(r.targetStart)}`)).join("");
  const back = scores.length === 0 ? "" :
    `<div class="fc-sub">earlier forecast vs realized</div>${scores.map((s) => forecastScoreHtml(s, axis)).join("")}`;
  el.innerHTML = `${next}${back}<div class="fc-note">axis ${pctOf(axis.lo)}–${pctOf(axis.hi)} · interval = ${Math.round((rows[0] ?? scores[0].forecast).interval.level * 100)}% · ${esc((rows[0] ?? scores[0].forecast).method)}</div>${calibrationHtml(calibration)}`;
}

async function pollForecast(v) {
  const el = document.getElementById(v.el);
  try {
    const head = await (await fetch(`${API}/forecast?view=${v.view}`)).json();
    if (head.error) {
      el.innerHTML = `<span style="color:var(--muted);font-size:11px">${esc(head.error)}</span>`;
      return;
    }
    // The realized side: a forecast made two windows ago has its next window whole by now.
    const w = (head.lens.window_ms ?? 1000) * (head.lens.downsample_factor ?? 1);
    const earlier = await (await fetch(`${API}/forecast?view=${v.view}&at=${Date.now() - 2 * w}`)).json();
    renderForecast(v.el, head.rows ?? [], earlier.scores ?? [], head.calibration);
  } catch (_) {
    el.innerHTML = '<span style="color:var(--muted);font-size:11px">forecast unavailable</span>';
  } finally {
    setTimeout(() => pollForecast(v), v.pollMs);
  }
}

for (const v of FORECAST_VIEWS) pollForecast(v);

// ── Scenario controls ────────────────────────────────────────────────────────

function runScenario(id) {
  fetch(`${API}/demo/start?scenario=${id}`)
    .then(async (res) => {
      // 409 = another scenario is still running. Say so: the click would
      // otherwise look like it did nothing.
      if (res.ok) return;
      const body = await res.json().catch(() => ({}));
      showNotice(body.error ?? `could not start ${id} (HTTP ${res.status})`);
    })
    .catch(console.error);
}

const notice = document.getElementById("notice");
let noticeTimer;

function showNotice(text) {
  notice.textContent = text;
  notice.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { notice.hidden = true; }, 4000);
}

const stopBtn = document.getElementById("stop-btn");
const stopReminder = document.getElementById("stop-reminder");
const generatorBtns = document.getElementById("generator-btns");

function stopGen() {
  // /demo/stop halts the whole stream (baseline included) and cancels any
  // running scenario. The banner goes up now for immediate feedback; the next
  // snapshot's `streamRunning` keeps it up, and a scenario start retracts it.
  stopBtn.disabled = true;
  stopBtn.textContent = "Stopping…";
  stopReminder.hidden = false;
  fetch(`${API}/demo/stop`)
    .catch(console.error)
    .finally(() => {
      stopBtn.disabled = false;
      stopBtn.textContent = "Stop";
    });
}

// ── $Q[schema] write surface (ROADMAP L2-1) ──────────────────────────────────

function setBaselineDelta() {
  const input = document.getElementById("baseline-delta-input");
  const value = input.value;
  fetch(`${API}/control/baseline-delta?value=${encodeURIComponent(value)}`).catch(console.error);
}
