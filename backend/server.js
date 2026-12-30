/* ═══════════════════════════════════════════════════════════════════════════
   CSMS backend — minimal OCPP 1.6J server + operator API
   ───────────────────────────────────────────────────────────────────────────
   One Node process, one port (default 9000), three doors:

     ws://HOST:9000/ocpp/<chargePointId>   chargers connect here (OCPP 1.6J)
     ws://HOST:9000/ops                    the operator console listens here
     http://HOST:9000/api/...              the console sends commands here

   Data is kept in memory and saved to data/db.json, so sessions survive a
   restart. Good enough for testing and a two-charger site; move to Postgres
   when you need reporting or multiple sites.
   ═══════════════════════════════════════════════════════════════════════════ */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";

const PORT = Number(process.env.PORT || 9000);
const SITE_TZ = process.env.SITE_TZ || "Asia/Kolkata"; // peak hours and "today" use site time
const HEARTBEAT_S = 300;
const DIR = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(DIR, "data");
const DB_FILE = path.join(DATA_DIR, "db.json");

// Charge points you expect. Any other ID can still connect but shows as "Unregistered".
const KNOWN_CPS = {
  "YLM-DC-01": "Bay A · roadside",
  "YLM-DC-02": "Bay B · near food court",
};

// Operator commands the console is allowed to send to a charger.
const CS_ACTIONS = new Set([
  "RemoteStartTransaction", "RemoteStopTransaction", "Reset", "ChangeAvailability",
  "UnlockConnector", "TriggerMessage", "GetConfiguration", "ChangeConfiguration",
  "GetDiagnostics", "ClearCache", "DataTransfer",
]);

const DEFAULT_DB = {
  tariff: { energy: 16.95, idle: 5, idleGraceMin: 15, gstPct: 18, peak: { fromHr: 18, toHr: 22, energy: 16.95 } },
  idTags: [
    { tag: "04A1F2C9", holder: "Praveen (owner)", status: "Accepted", expiry: "—" },
    { tag: "04B77E31", holder: "Site staff · Ramu", status: "Accepted", expiry: "2027-03-31" },
    { tag: "04C0913D", holder: "Fleet · Krishna Travels", status: "Accepted", expiry: "2026-12-31" },
    { tag: "04D5A188", holder: "Fleet · Krishna Travels", status: "Accepted", expiry: "2026-12-31" },
    { tag: "04E23B70", holder: "Blocked · chargeback", status: "Blocked", expiry: "—" },
  ],
  cps: {},
  txs: [],
  nextTxId: 1001,
};

/* ── storage ─────────────────────────────────────────────────────────────── */

function loadDb() {
  try {
    return { ...structuredClone(DEFAULT_DB), ...JSON.parse(fs.readFileSync(DB_FILE, "utf8")) };
  } catch {
    return structuredClone(DEFAULT_DB);
  }
}

const db = loadDb();
for (const cp of Object.values(db.cps)) cp.connected = false; // nobody is connected at startup

let saveTimer = null;
function writeDb() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DB_FILE + ".tmp", JSON.stringify(db, null, 1));
  fs.renameSync(DB_FILE + ".tmp", DB_FILE);
}
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; writeDb(); }, 1000);
}

/* ── helpers ─────────────────────────────────────────────────────────────── */

const nowIso = () => new Date().toISOString();
const uid = () => crypto.randomUUID();
const hourFmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: SITE_TZ });
const dayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: SITE_TZ }); // YYYY-MM-DD
const siteHour = (d) => Number(hourFmt.format(d));
const siteDay = (d) => dayFmt.format(d);

function rateAt(d) {
  const t = db.tariff;
  const h = siteHour(d);
  return h >= t.peak.fromHr && h < t.peak.toHr ? t.peak.energy : t.energy;
}

function getCp(id) {
  if (!db.cps[id]) {
    db.cps[id] = {
      id, label: KNOWN_CPS[id] || "Unregistered", vendor: "", model: "", firmware: "", serial: "",
      ocpp: "1.6J", bootedAt: null, lastHeartbeat: null, status: "Unknown", connected: false, connectors: [],
    };
  }
  return db.cps[id];
}

function getConnector(cp, id) {
  let c = cp.connectors.find((x) => x.id === id);
  if (!c) {
    c = { id, type: "CCS2", maxKw: 60, status: "Unavailable", errorCode: "NoError", since: nowIso(), txId: null };
    cp.connectors.push(c);
    cp.connectors.sort((a, b) => a.id - b.id);
  }
  return c;
}

function idTagInfo(tag) {
  const t = db.idTags.find((x) => x.tag === tag);
  if (!t) return { status: "Invalid" };
  if (t.status !== "Accepted") return { status: t.status };
  if (/^\d{4}-\d{2}-\d{2}$/.test(t.expiry) && t.expiry < siteDay(new Date())) return { status: "Expired" };
  return { status: "Accepted" };
}

function readSamples(meterValue) {
  const out = {};
  for (const mv of meterValue || []) {
    for (const s of mv.sampledValue || []) {
      const m = s.measurand || "Energy.Active.Import.Register";
      const v = parseFloat(s.value);
      if (Number.isNaN(v) || s.phase) continue;
      if (m === "Energy.Active.Import.Register") out.wh = s.unit === "kWh" ? v * 1000 : v;
      else if (m === "Power.Active.Import") out.kw = s.unit === "kW" ? v : v / 1000; // OCPP default unit is W
      else if (m === "SoC") out.soc = v;
    }
  }
  return out;
}

/* ── OCPP: messages the charger sends us ─────────────────────────────────── */

function handleCall(cp, action, p) {
  const now = nowIso();
  switch (action) {
    case "BootNotification":
      Object.assign(cp, {
        vendor: p.chargePointVendor || "",
        model: p.chargePointModel || "",
        firmware: p.firmwareVersion || "",
        serial: p.chargePointSerialNumber || p.chargeBoxSerialNumber || "",
        bootedAt: now,
        lastHeartbeat: now,
      });
      return { status: "Accepted", currentTime: now, interval: HEARTBEAT_S };

    case "Heartbeat":
      cp.lastHeartbeat = now;
      return { currentTime: now };

    case "StatusNotification": {
      if (!p.connectorId) { cp.status = p.status; return {}; }
      const c = getConnector(cp, p.connectorId);
      Object.assign(c, { status: p.status, errorCode: p.errorCode || "NoError", since: p.timestamp || now });
      return {};
    }

    case "Authorize":
      return { idTagInfo: idTagInfo(p.idTag) };

    case "StartTransaction": {
      const info = idTagInfo(p.idTag);
      const id = db.nextTxId++;
      const startedAt = p.timestamp || now;
      const live = info.status === "Accepted";
      db.txs.unshift({
        id, cpId: cp.id, connectorId: p.connectorId, idTag: p.idTag, meterStart: p.meterStart ?? 0,
        startedAt, endedAt: live ? null : now, kWh: 0, soc: null, kw: 0,
        rate: rateAt(new Date(startedAt)), reason: live ? null : "DeAuthorized", live,
      });
      if (live) getConnector(cp, p.connectorId).txId = id;
      return { transactionId: id, idTagInfo: info };
    }

    case "MeterValues": {
      const tx = db.txs.find((t) => t.id === p.transactionId);
      if (tx) {
        const s = readSamples(p.meterValue);
        if (s.wh != null) tx.kWh = Math.max(0, (s.wh - tx.meterStart) / 1000);
        if (s.kw != null) tx.kw = s.kw;
        if (s.soc != null) tx.soc = s.soc;
      }
      return {};
    }

    case "StopTransaction": {
      const tx = db.txs.find((t) => t.id === p.transactionId);
      if (tx) {
        Object.assign(tx, {
          kWh: Math.max(0, (p.meterStop - tx.meterStart) / 1000),
          endedAt: p.timestamp || now, reason: p.reason || "Local", live: false, kw: 0,
        });
        const c = cp.connectors.find((x) => x.txId === tx.id);
        if (c) c.txId = null;
      }
      return p.idTag ? { idTagInfo: idTagInfo(p.idTag) } : {};
    }

    case "DataTransfer":
      return { status: "UnknownVendorId" };

    case "FirmwareStatusNotification":
    case "DiagnosticsStatusNotification":
      return {};

    default:
      return null; // answered with a NotImplemented CallError
  }
}

/* ── live view for the console ───────────────────────────────────────────── */

function txView(t) {
  const end = t.endedAt ? new Date(t.endedAt) : new Date();
  const minutes = Math.max(0, Math.round((end - new Date(t.startedAt)) / 60000));
  const kWh = +t.kWh.toFixed(3);
  return { ...t, kWh, minutes, cost: +(kWh * t.rate).toFixed(2) };
}

function snapshot() {
  const today = siteDay(new Date());
  return {
    cps: Object.values(db.cps).sort((a, b) => a.id.localeCompare(b.id)),
    txs: db.txs.filter((t) => t.live || siteDay(new Date(t.startedAt)) === today).slice(0, 500).map(txView),
    tariff: db.tariff,
    idTags: db.idTags,
    serverTime: nowIso(),
  };
}

const ops = new Set();
const log = []; // most recent OCPP frames, newest first

function opsSend(msg) {
  const s = JSON.stringify(msg);
  for (const ws of ops) if (ws.readyState === 1) ws.send(s);
}

let broadcastTimer = null;
function changed() {
  save();
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(() => { broadcastTimer = null; opsSend({ type: "snapshot", state: snapshot() }); }, 250);
}
setInterval(() => ops.size && opsSend({ type: "snapshot", state: snapshot() }), 15000); // keeps durations ticking

function record(frame) {
  const f = { key: uid(), ts: nowIso(), ...frame };
  log.unshift(f);
  if (log.length > 400) log.length = 400;
  opsSend({ type: "frame", frame: f });
}

/* ── OCPP connections ────────────────────────────────────────────────────── */

const cpSockets = new Map(); // cpId → ws
const pending = new Map();   // msgId → { resolve, reject, timer, action }

function onOcppMessage(cpId, ws, data) {
  let msg;
  try { msg = JSON.parse(data.toString()); } catch { return; }
  if (!Array.isArray(msg)) return;
  const [type, msgId] = msg;
  const cp = getCp(cpId);

  if (type === 2) {
    const action = msg[2];
    const payload = msg[3] || {};
    record({ dir: "in", cpId, type: 2, msgId, action, payload });
    let res;
    try { res = handleCall(cp, action, payload); } catch (e) { console.error(e); res = undefined; }
    if (res == null) {
      const [code, desc] = res === null ? ["NotImplemented", `${action} is not supported`] : ["InternalError", "Server error"];
      ws.send(JSON.stringify([4, msgId, code, desc, {}]));
      record({ dir: "out", cpId, type: 4, msgId, action, payload: { errorCode: code, description: desc } });
    } else {
      ws.send(JSON.stringify([3, msgId, res]));
      record({ dir: "out", cpId, type: 3, msgId, action, payload: res });
    }
    changed();
    return;
  }

  if (type === 3 || type === 4) {
    const p = pending.get(msgId);
    if (!p) return;
    pending.delete(msgId);
    clearTimeout(p.timer);
    const payload = type === 3 ? msg[2] : { errorCode: msg[2], description: msg[3] };
    record({ dir: "in", cpId, type, msgId, action: p.action, payload });
    if (type === 3) p.resolve(payload);
    else p.reject(Object.assign(new Error(`${msg[2]}: ${msg[3] || ""}`), { http: 502 }));
    changed();
  }
}

function callCp(cpId, action, payload = {}) {
  const ws = cpSockets.get(cpId);
  if (!ws || ws.readyState !== 1) {
    return Promise.reject(Object.assign(new Error(`${cpId} is not connected`), { http: 409 }));
  }
  const msgId = uid();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(msgId);
      reject(Object.assign(new Error(`${cpId} did not answer ${action} within 15 s`), { http: 504 }));
    }, 15000);
    pending.set(msgId, { resolve, reject, timer, action });
    ws.send(JSON.stringify([2, msgId, action, payload]));
    record({ dir: "out", cpId, type: 2, msgId, action, payload });
  });
}

const ocppWss = new WebSocketServer({
  noServer: true,
  handleProtocols: (protocols) => (protocols.has("ocpp1.6") ? "ocpp1.6" : false),
});

ocppWss.on("connection", (ws, req, cpId) => {
  const prev = cpSockets.get(cpId);
  if (prev) prev.terminate(); // a charger reconnecting replaces its old socket
  cpSockets.set(cpId, ws);
  const cp = getCp(cpId);
  cp.connected = true;
  changed();
  console.log(`${new Date().toLocaleTimeString()}  ⇢ ${cpId} connected from ${req.socket.remoteAddress}`);

  ws.isAlive = true;
  ws.on("pong", () => { ws.isAlive = true; });
  ws.on("message", (data) => onOcppMessage(cpId, ws, data));
  ws.on("error", (e) => console.log(`${cpId} socket error: ${e.message}`));
  ws.on("close", () => {
    if (cpSockets.get(cpId) !== ws) return;
    cpSockets.delete(cpId);
    cp.connected = false;
    changed();
    console.log(`${new Date().toLocaleTimeString()}  ⇠ ${cpId} disconnected`);
  });
});

setInterval(() => {
  for (const ws of cpSockets.values()) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000);

const opsWss = new WebSocketServer({ noServer: true });
opsWss.on("connection", (ws) => {
  ops.add(ws);
  ws.send(JSON.stringify({ type: "snapshot", state: snapshot() }));
  ws.send(JSON.stringify({ type: "log", frames: log }));
  ws.on("close", () => ops.delete(ws));
});

/* ── HTTP API ────────────────────────────────────────────────────────────── */

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,PUT,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function reply(res, code, body) {
  res.writeHead(code, { "Content-Type": "application/json", ...CORS });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 1e6) throw new Error("Request body too large");
  }
  return body ? JSON.parse(body) : {};
}

function validateTariff(t) {
  const nums = [t?.energy, t?.idle, t?.idleGraceMin, t?.gstPct, t?.peak?.energy];
  if (nums.some((n) => typeof n !== "number" || !Number.isFinite(n) || n < 0)) return "Rates must be numbers of 0 or more";
  const hrs = [t.peak.fromHr, t.peak.toHr];
  if (hrs.some((h) => !Number.isInteger(h) || h < 0 || h > 23)) return "Peak hours must be whole hours from 0 to 23";
  return null;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  try {
    if (req.method === "OPTIONS") { res.writeHead(204, CORS); return res.end(); }

    if (req.method === "GET" && url.pathname === "/api/state") return reply(res, 200, snapshot());

    const cmd = url.pathname.match(/^\/api\/cp\/([^/]+)\/command$/);
    if (req.method === "POST" && cmd) {
      const cpId = decodeURIComponent(cmd[1]);
      const { action, payload = {} } = await readJson(req);
      if (!CS_ACTIONS.has(action)) return reply(res, 400, { error: `Unknown command: ${action}` });
      try {
        return reply(res, 200, { result: await callCp(cpId, action, payload) });
      } catch (e) {
        return reply(res, e.http || 502, { error: e.message });
      }
    }

    if (req.method === "PUT" && url.pathname === "/api/tariff") {
      const t = await readJson(req);
      const err = validateTariff(t);
      if (err) return reply(res, 400, { error: err });
      db.tariff = { energy: t.energy, idle: t.idle, idleGraceMin: t.idleGraceMin, gstPct: t.gstPct, peak: { ...t.peak } };
      changed();
      return reply(res, 200, db.tariff);
    }

    if (req.method === "PUT" && url.pathname === "/api/tags") {
      const tags = await readJson(req);
      if (!Array.isArray(tags) || tags.some((t) => typeof t?.tag !== "string" || !t.tag)) {
        return reply(res, 400, { error: "Send a list of tags, each with a tag ID" });
      }
      db.idTags = tags.map((t) => ({ tag: t.tag, holder: t.holder || "", status: t.status || "Accepted", expiry: t.expiry || "—" }));
      changed();
      return reply(res, 200, db.idTags);
    }

    if (req.method === "GET" && url.pathname === "/") {
      return reply(res, 200, { ok: true, chargers: [...cpSockets.keys()], consoles: ops.size });
    }

    reply(res, 404, { error: "Not found" });
  } catch (e) {
    reply(res, 400, { error: e.message });
  }
});

server.on("upgrade", (req, socket, head) => {
  const { pathname } = new URL(req.url, "http://localhost");
  if (pathname === "/ops") {
    return opsWss.handleUpgrade(req, socket, head, (ws) => opsWss.emit("connection", ws, req));
  }
  const m = pathname.match(/^\/ocpp\/([^/]+)\/?$/);
  if (m) {
    const cpId = decodeURIComponent(m[1]);
    return ocppWss.handleUpgrade(req, socket, head, (ws) => ocppWss.emit("connection", ws, req, cpId));
  }
  socket.destroy();
});

server.listen(PORT, () => {
  console.log(`CSMS backend on port ${PORT}`);
  console.log(`  chargers → ws://localhost:${PORT}/ocpp/<chargePointId>`);
  console.log(`  console  → ws://localhost:${PORT}/ops  and  http://localhost:${PORT}/api`);
  console.log(`  data     → ${DB_FILE}`);
});

function shutdown() {
  clearTimeout(saveTimer);
  writeDb();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
