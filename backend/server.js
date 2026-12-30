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
import * as auth from "./auth.js";
import { createLogs, RETENTION_MONTHS } from "./audit.js";

const PORT = Number(process.env.PORT || 9000);
const SITE_TZ = process.env.SITE_TZ || "Asia/Kolkata"; // peak hours and "today" use site time
const HEARTBEAT_S = 300;
const DIR = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.DATA_DIR || path.join(DIR, "data");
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
  tariff: { energy: 16.95, idle: 5, idleGraceMin: 15, gstPct: 18, slots: [{ fromHr: 18, toHr: 22, energy: 16.95 }] },
  idTags: [
    { tag: "04A1F2C9", holder: "Praveen (owner)", status: "Accepted", expiry: "—" },
    { tag: "04B77E31", holder: "Site staff · Ramu", status: "Accepted", expiry: "2027-03-31" },
    { tag: "04C0913D", holder: "Fleet · Krishna Travels", status: "Accepted", expiry: "2026-12-31" },
    { tag: "04D5A188", holder: "Fleet · Krishna Travels", status: "Accepted", expiry: "2026-12-31" },
    { tag: "04E23B70", holder: "Blocked · chargeback", status: "Blocked", expiry: "—" },
  ],
  users: [],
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
if (db.tariff.peak) { // older data had a single peak window
  const { peak, ...rest } = db.tariff;
  db.tariff = { ...rest, slots: [peak] };
}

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

const inSlot = (h, s) => (s.fromHr < s.toHr ? h >= s.fromHr && h < s.toHr : h >= s.fromHr || h < s.toHr); // may cross midnight
function rateAt(d) {
  const h = siteHour(d);
  return db.tariff.slots.find((x) => inSlot(h, x))?.energy ?? db.tariff.energy;
}

const logs = createLogs(path.join(DATA_DIR, "logs"), siteDay);
const audit = (type, action, fields = {}) => logs.write("audit", { type, action, ...fields });

if (!db.users.length) {
  db.users.push(auth.makeUser("admin", "admin", "admin", true));
  writeDb();
  audit("system", "DefaultAdminCreated", { user: "admin" });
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
    currentRate: rateAt(new Date()),
    idTags: db.idTags,
    serverTime: nowIso(),
  };
}

const ops = new Set();
const log = []; // most recent OCPP frames, newest first

function opsSend(msg) {
  const s = JSON.stringify(msg);
  for (const ws of ops) {
    if (!auth.sessionUser(ws.token, db.users)) ws.close(4001, "Signed out");
    else if (ws.readyState === 1) ws.send(s);
  }
}

let broadcastTimer = null;
function changed() {
  save();
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(() => { broadcastTimer = null; opsSend({ type: "snapshot", state: snapshot() }); }, 250);
}
setInterval(() => ops.size && opsSend({ type: "snapshot", state: snapshot() }), 15000); // keeps durations ticking

function record(frame) {
  // Don't write charger passwords into the logs.
  if (frame.payload?.key === "AuthorizationKey") frame = { ...frame, payload: { ...frame.payload, value: "***" } };
  const { cpId, ...rest } = frame;
  logs.write("ocpp", { machineId: cpId, ...rest });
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
    record({ dir: "in", cpId, type: 2, msgId, action, payload, ip: ws.ip });
    let res;
    try { res = handleCall(cp, action, payload); } catch (e) {
      console.error(e);
      res = undefined;
      audit("system", "Error", { machineId: cpId, ip: ws.ip, outcome: "error", details: { action, message: e.message, stack: e.stack } });
    }
    if (!["Heartbeat", "MeterValues"].includes(action)) { // those are in the detailed OCPP log
      audit("charger", action, { machineId: cpId, ip: ws.ip, outcome: res?.idTagInfo?.status || res?.status || (res ? "ok" : "error"), details: payload });
    }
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
  ws.ip = clientIp(req);
  audit("charger", "Connected", { machineId: cpId, ip: ws.ip, outcome: "ok" });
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
    audit("charger", "Disconnected", { machineId: cpId, ip: ws.ip });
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

// The console sends its session token as a second WebSocket sub-protocol, which keeps it out of URLs.
const opsWss = new WebSocketServer({ noServer: true, handleProtocols: () => "mc-auth" });
const socketToken = (req) => String(req.headers["sec-websocket-protocol"] || "").split(",").map((x) => x.trim())[1];
opsWss.on("connection", (ws, req) => {
  ws.token = socketToken(req);
  if (!auth.sessionUser(ws.token, db.users)) return ws.close(4001, "Sign in first");
  ops.add(ws);
  ws.send(JSON.stringify({ type: "snapshot", state: snapshot() }));
  ws.send(JSON.stringify({ type: "log", frames: log }));
  ws.on("close", () => ops.delete(ws));
});

/* ── HTTP API ────────────────────────────────────────────────────────────── */

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type,Authorization",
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
  const isRate = (n) => typeof n === "number" && Number.isFinite(n) && n >= 0;
  const isHour = (h) => Number.isInteger(h) && h >= 0 && h <= 23;
  if (![t?.energy, t?.idle, t?.idleGraceMin, t?.gstPct].every(isRate)) return "Rates must be numbers of 0 or more";
  if (!Array.isArray(t.slots) || t.slots.length > 12) return "Send up to 12 time slots";
  const used = new Set();
  for (const s of t.slots) {
    if (!isRate(s?.energy) || !isHour(s.fromHr) || !isHour(s.toHr) || s.fromHr === s.toHr) {
      return "Each time slot needs a rate and two different hours from 0 to 23";
    }
    for (let h = 0; h < 24; h++) {
      if (!inSlot(h, s)) continue;
      if (used.has(h)) return "Time slots must not overlap";
      used.add(h);
    }
  }
  return null;
}

// Behind a reverse proxy on the same machine, the real address is in X-Forwarded-For.
function clientIp(req) {
  const direct = req.socket.remoteAddress || "";
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",").pop().trim();
  return isLoopback(direct) && forwarded ? forwarded : direct;
}
const isLoopback = (ip) => ip === "::1" || ip.startsWith("127.") || ip.startsWith("::ffff:127.");
const publicUser = (u) => ({ username: u.username, role: u.role, defaultPassword: !!u.defaultPassword });
const fail = (http, message) => Object.assign(new Error(message), { http });

async function route(req, res, url, who) {
  const at = `${req.method} ${url.pathname}`;
  const { ip } = who;

  // The only open endpoints: what the public website shows, and sign-in.
  if (at === "GET /api/public") {
    const { cps, tariff, currentRate } = snapshot();
    return reply(res, 200, {
      tariff, currentRate,
      cps: cps.map((c) => ({ connected: c.connected, connectors: c.connectors.map((k) => ({ status: k.status })) })),
    });
  }
  if (at === "GET /") return reply(res, 200, { ok: true });

  if (at === "POST /api/login") {
    const { username = "", password = "" } = await readJson(req);
    const name = String(username).slice(0, 40);
    const key = `${ip}|${name}`;
    if (auth.locked(key)) throw fail(429, "Too many wrong passwords. Wait a minute.");
    const user = db.users.find((u) => u.username === name);
    if (!auth.checkPassword(user, password)) {
      auth.failed(key);
      audit("auth", "LoginFailed", { ...who, user: name, outcome: "denied" });
      throw fail(401, "Wrong username or password");
    }
    // A default password only works on the machine that runs the backend.
    if (user.defaultPassword && !isLoopback(ip) && process.env.ALLOW_DEFAULT_PASSWORD_REMOTE !== "1") {
      audit("auth", "DefaultPasswordBlocked", { ...who, user: name, outcome: "denied" });
      throw fail(403, "Change the default password on the server computer before signing in from another device");
    }
    auth.succeeded(key);
    audit("auth", "Login", { ...who, user: name, role: user.role, outcome: "ok" });
    return reply(res, 200, { token: auth.openSession(user.username), user: publicUser(user) });
  }

  const token = String(req.headers.authorization || "").replace(/^Bearer /, "");
  const user = auth.sessionUser(token, db.users);
  if (!user) throw fail(401, "Sign in first");
  Object.assign(who, { user: user.username, role: user.role });
  const need = (...roles) => {
    if (roles.includes(user.role)) return;
    audit("auth", "AccessDenied", { ...who, outcome: "denied", details: { request: at } });
    throw fail(403, `Your role (${user.role}) is not allowed to do this`);
  };

  if (at === "GET /api/state") return reply(res, 200, snapshot());
  if (at === "GET /api/me") return reply(res, 200, publicUser(user));
  if (at === "POST /api/logout") {
    auth.closeSession(token);
    audit("auth", "Logout", { ...who });
    return reply(res, 200, {});
  }

  if (at === "POST /api/password") {
    const { current, next } = await readJson(req);
    if (!auth.checkPassword(user, current)) throw fail(400, "Current password is wrong");
    if (typeof next !== "string" || next.length < auth.MIN_PASSWORD) throw fail(400, `Use at least ${auth.MIN_PASSWORD} characters`);
    Object.assign(user, auth.makeUser(user.username, next, user.role));
    auth.closeUserSessions(user.username, token);
    writeDb();
    audit("config", "PasswordChanged", { ...who });
    return reply(res, 200, publicUser(user));
  }

  const cmd = url.pathname.match(/^\/api\/cp\/([^/]+)\/command$/);
  if (req.method === "POST" && cmd) {
    need("admin", "operator");
    const machineId = decodeURIComponent(cmd[1]);
    const { action, payload = {} } = await readJson(req);
    if (!CS_ACTIONS.has(action)) throw fail(400, `Unknown command: ${action}`);
    const details = payload.key === "AuthorizationKey" ? { ...payload, value: "***" } : payload;
    const entry = { ...who, machineId, details };
    try {
      const result = await callCp(machineId, action, payload);
      audit("operator", action, { ...entry, outcome: result?.status || "ok", result });
      return reply(res, 200, { result });
    } catch (e) {
      audit("operator", action, { ...entry, outcome: "error", error: e.message });
      return reply(res, e.http || 502, { error: e.message });
    }
  }

  if (at === "PUT /api/tariff") {
    need("admin");
    const t = await readJson(req);
    const err = validateTariff(t);
    if (err) throw fail(400, err);
    const before = db.tariff;
    db.tariff = {
      energy: t.energy, idle: t.idle, idleGraceMin: t.idleGraceMin, gstPct: t.gstPct,
      slots: t.slots.map(({ fromHr, toHr, energy }) => ({ fromHr, toHr, energy })),
    };
    changed();
    audit("config", "PriceChanged", { ...who, outcome: "ok", details: { before, after: db.tariff } });
    return reply(res, 200, db.tariff);
  }

  if (at === "PUT /api/tags") {
    need("admin");
    const tags = await readJson(req);
    if (!Array.isArray(tags) || tags.some((t) => typeof t?.tag !== "string" || !t.tag)) {
      throw fail(400, "Send a list of tags, each with a tag ID");
    }
    const before = db.idTags;
    db.idTags = tags.map((t) => ({ tag: t.tag, holder: t.holder || "", status: t.status || "Accepted", expiry: t.expiry || "—" }));
    changed();
    audit("config", "RfidTagsChanged", { ...who, details: { before, after: db.idTags } });
    return reply(res, 200, db.idTags);
  }

  if (at === "GET /api/users") { need("admin"); return reply(res, 200, db.users.map(publicUser)); }
  if (at === "POST /api/users") {
    need("admin");
    const { username, password, role } = await readJson(req);
    if (!/^[a-z0-9._-]{3,40}$/.test(username || "")) throw fail(400, "Username: 3 to 40 of a-z, 0-9, dot, dash, underscore");
    if (db.users.some((u) => u.username === username)) throw fail(400, "That username is taken");
    if (!auth.ROLES.includes(role)) throw fail(400, "Choose a role");
    if (typeof password !== "string" || password.length < auth.MIN_PASSWORD) throw fail(400, `Password needs at least ${auth.MIN_PASSWORD} characters`);
    db.users.push(auth.makeUser(username, password, role));
    writeDb();
    audit("config", "UserAdded", { ...who, details: { username, role } });
    return reply(res, 200, db.users.map(publicUser));
  }
  const one = url.pathname.match(/^\/api\/users\/([^/]+)$/);
  if (req.method === "DELETE" && one) {
    need("admin");
    const username = decodeURIComponent(one[1]);
    if (username === user.username) throw fail(400, "You can't remove your own account");
    if (!db.users.some((u) => u.username === username)) throw fail(404, "No such user");
    db.users = db.users.filter((u) => u.username !== username);
    auth.closeUserSessions(username);
    writeDb();
    audit("config", "UserRemoved", { ...who, details: { username } });
    return reply(res, 200, db.users.map(publicUser));
  }

  // audit = who did what; ocpp = every frame, for postmortems
  if (at === "GET /api/logs/audit" || at === "GET /api/logs/ocpp") {
    need("admin", "operator");
    const q = Object.fromEntries(url.searchParams);
    const limit = Math.min(Math.max(Number(q.limit) || 500, 1), 5000);
    return reply(res, 200, { retentionMonths: RETENTION_MONTHS, entries: logs.read(url.pathname.split("/").pop(), { ...q, limit }) });
  }

  throw fail(404, "Not found");
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const who = { ip: clientIp(req), app: String(req.headers["user-agent"] || "").slice(0, 200) };
  try {
    if (req.method === "OPTIONS") { res.writeHead(204, CORS); return res.end(); }
    await route(req, res, url, who);
  } catch (e) {
    if (!e.http) audit("system", "Error", { ...who, outcome: "error", details: { path: url.pathname, message: e.message } });
    reply(res, e.http || 400, { error: e.message });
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
  audit("system", "ServerStarted", { details: { port: PORT } });
  if (db.users.some((u) => u.defaultPassword)) console.log("  ⚠ admin still uses the default password: change it under Settings");
  console.log(`CSMS backend on port ${PORT}`);
  console.log(`  chargers → ws://localhost:${PORT}/ocpp/<chargePointId>`);
  console.log(`  console  → ws://localhost:${PORT}/ops  and  http://localhost:${PORT}/api`);
  console.log(`  data     → ${DB_FILE}`);
});

process.on("uncaughtExceptionMonitor", (e) => audit("system", "Crash", { outcome: "error", details: { message: e.message, stack: e.stack } }));

function shutdown() {
  audit("system", "ServerStopped");
  clearTimeout(saveTimer);
  writeDb();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
