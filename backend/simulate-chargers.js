/* ═══════════════════════════════════════════════════════════════════════════
   Charger simulator — pretends to be two Exicom DC chargers
   ───────────────────────────────────────────────────────────────────────────
   Connects to the CSMS exactly the way a real charger would (OCPP 1.6J over
   WebSocket), so the backend can't tell the difference. Cars arrive at random,
   tap an RFID card, charge, and leave. It also obeys the console's commands
   (Stop session, Reset, Take offline, Unlock, Refresh status, …).

   Time runs faster than real life so you don't wait 40 minutes per session:
   SPEED=20 means each real second delivers 20 seconds' worth of energy.

     node simulate-chargers.js
     SPEED=60 CSMS_URL=ws://localhost:9000/ocpp node simulate-chargers.js
   ═══════════════════════════════════════════════════════════════════════════ */

import WebSocket from "ws";
import crypto from "node:crypto";

const BASE = process.env.CSMS_URL || "ws://localhost:9000/ocpp";
const SPEED = Number(process.env.SPEED || 20);
const IDS = (process.env.CP_IDS || "YLM-DC-01,YLM-DC-02").split(",").map((s) => s.trim());

const GOOD_TAGS = ["04A1F2C9", "04B77E31", "04C0913D", "04D5A188"];
const BLOCKED_TAG = "04E23B70";
const UNKNOWN_TAG = "04FFFF00";
const FAULTS = ["GroundFailure", "OverCurrentFailure", "ConnectorLockFailure", "HighTemperature"];
const BATTERY_KWH = 55;
const MAX_KW = 60;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const now = () => new Date().toISOString();
// DC fast charging: full power until ~55 % battery, then tapers off.
const taper = (soc) => (soc < 55 ? 1 : soc > 96 ? 0.12 : 1 - ((soc - 55) / 41) * 0.85);

class Charger {
  constructor(id) {
    this.id = id;
    this.pending = new Map();
    this.online = false;
    this.config = {
      HeartbeatInterval: "300",
      MeterValueSampleInterval: "60",
      AuthorizeRemoteTxRequests: "true",
      NumberOfConnectors: "2",
    };
    this.connectors = [1, 2].map((n) => ({
      id: n, status: "Available", tx: null, busy: false,
      meterWh: 1_000_000 + Math.floor(Math.random() * 500_000), // lifetime energy register
    }));
    this.connect();
  }

  say(msg) { console.log(`${new Date().toLocaleTimeString()}  [${this.id}] ${msg}`); }

  connect() {
    this.ws = new WebSocket(`${BASE}/${this.id}`, "ocpp1.6");
    this.ws.on("open", () => { this.say("connected"); this.boot().catch((e) => this.say(e.message)); });
    this.ws.on("message", (d) => this.onMessage(d));
    this.ws.on("error", (e) => this.say(`connection error: ${e.message}`));
    this.ws.on("close", () => {
      this.online = false;
      clearInterval(this.hb);
      this.say("disconnected, retrying in 3 s");
      setTimeout(() => this.connect(), 3000);
    });
  }

  call(action, payload) {
    if (this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error(`${action}: offline`));
    const id = crypto.randomUUID();
    this.ws.send(JSON.stringify([2, id, action, payload]));
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.pending.delete(id); reject(new Error(`${action}: no answer`)); }, 10000);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(t); resolve(v); },
        reject: (e) => { clearTimeout(t); reject(e); },
      });
    });
  }

  async boot() {
    const r = await this.call("BootNotification", {
      chargePointVendor: "Exicom",
      chargePointModel: "HARMONY-DC-60 (sim)",
      firmwareVersion: "3.4.11",
      chargePointSerialNumber: `SIM-${this.id}`,
    });
    if (r.status !== "Accepted") {
      this.say(`boot ${r.status}, retrying`);
      setTimeout(() => this.boot().catch(() => {}), (r.interval || 30) * 1000);
      return;
    }
    this.online = true;
    clearInterval(this.hb);
    this.hb = setInterval(() => this.call("Heartbeat", {}).catch(() => {}), Math.max(5000, (r.interval * 1000) / SPEED));
    await this.status(0, "Available");
    for (const c of this.connectors) await this.status(c.id, c.status);
    if (!this.loop) this.loop = setInterval(() => this.tick(), 1000);
  }

  async status(connectorId, status, errorCode = "NoError") {
    const c = this.connectors.find((x) => x.id === connectorId);
    if (c) c.status = status;
    await this.call("StatusNotification", { connectorId, errorCode, status, timestamp: now() });
  }

  run(c, fn) {
    c.busy = true;
    return Promise.resolve()
      .then(fn)
      .catch((e) => this.say(e.message))
      .finally(() => { c.busy = false; });
  }

  later(fn) {
    setTimeout(() => Promise.resolve().then(fn).catch((e) => this.say(e.message)), 300);
  }

  /* one second of life at the site */
  tick() {
    if (!this.online) return;
    for (const c of this.connectors) {
      if (c.busy) continue;
      if (c.status === "Charging" && c.tx) this.charge(c);
      else if (c.status === "Available" && Math.random() < 0.03) this.run(c, () => this.plugIn(c));
      else if (c.status === "Available" && Math.random() < 0.0015) this.run(c, () => this.status(c.id, "Faulted", pick(FAULTS)));
      else if (c.status === "Faulted" && Math.random() < 0.04) this.run(c, () => this.status(c.id, "Available"));
    }
  }

  async plugIn(c) {
    await this.status(c.id, "Preparing");
    this.say(`car plugged into connector ${c.id}`);
    await sleep(2000);
    const r = Math.random();
    const tag = r < 0.05 ? BLOCKED_TAG : r < 0.08 ? UNKNOWN_TAG : pick(GOOD_TAGS);
    const auth = await this.call("Authorize", { idTag: tag });
    if (auth.idTagInfo?.status !== "Accepted") {
      this.say(`card ${tag} refused (${auth.idTagInfo?.status}), driver leaves`);
      await sleep(3000);
      await this.status(c.id, "Available");
      return;
    }
    await this.start(c, tag);
  }

  async start(c, tag) {
    const r = await this.call("StartTransaction", {
      connectorId: c.id, idTag: tag, meterStart: Math.round(c.meterWh), timestamp: now(),
    });
    if (r.idTagInfo?.status !== "Accepted") {
      await this.status(c.id, "Available");
      return;
    }
    c.tx = { id: r.transactionId, idTag: tag, soc: 12 + Math.random() * 30, target: 80 + Math.random() * 12, kw: MAX_KW, sinceMeter: 0 };
    await this.status(c.id, "Charging");
    this.say(`session ${c.tx.id} started on connector ${c.id} with card ${tag}`);
  }

  charge(c) {
    const tx = c.tx;
    tx.kw = MAX_KW * taper(tx.soc);
    const kWh = (tx.kw * SPEED) / 3600;
    c.meterWh += kWh * 1000;
    tx.soc = Math.min(100, tx.soc + (kWh / BATTERY_KWH) * 100);
    if (tx.soc >= tx.target) {
      this.run(c, () => this.stop(c, "EVDisconnected"));
      return;
    }
    if (++tx.sinceMeter >= 3) {
      tx.sinceMeter = 0;
      this.meter(c);
    }
  }

  meter(c) {
    if (!c.tx) return;
    this.call("MeterValues", {
      connectorId: c.id,
      transactionId: c.tx.id,
      meterValue: [{
        timestamp: now(),
        sampledValue: [
          { measurand: "Energy.Active.Import.Register", value: String(Math.round(c.meterWh)), unit: "Wh" },
          { measurand: "Power.Active.Import", value: c.tx.kw.toFixed(1), unit: "kW" },
          { measurand: "SoC", value: String(Math.round(c.tx.soc)), unit: "Percent", location: "EV" },
        ],
      }],
    }).catch(() => {});
  }

  async stop(c, reason) {
    const tx = c.tx;
    if (!tx) return;
    c.tx = null;
    await this.call("StopTransaction", {
      transactionId: tx.id, idTag: tx.idTag, meterStop: Math.round(c.meterWh), timestamp: now(), reason,
    });
    this.say(`session ${tx.id} ended (${reason}) at ${Math.round(tx.soc)} %`);
    await this.status(c.id, "Finishing");
    await sleep(3000);
    if (c.status === "Finishing") await this.status(c.id, "Available");
  }

  async reset(type) {
    for (const c of this.connectors) {
      if (!c.tx) continue;
      const tx = c.tx;
      c.tx = null;
      await this.call("StopTransaction", {
        transactionId: tx.id, idTag: tx.idTag, meterStop: Math.round(c.meterWh), timestamp: now(),
        reason: type === "Hard" ? "HardReset" : "SoftReset",
      }).catch(() => {});
    }
    for (const c of this.connectors) c.status = "Available";
    this.say(`${type.toLowerCase()} reset, rebooting`);
    this.online = false;
    this.ws.close(); // the close handler reconnects and sends a fresh BootNotification
  }

  /* commands from the CSMS */
  onMessage(data) {
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    const [type, id] = msg;

    if (type === 3 || type === 4) {
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      if (type === 3) p.resolve(msg[2]);
      else p.reject(new Error(`${msg[2]}: ${msg[3] || ""}`));
      return;
    }
    if (type !== 2) return;

    const action = msg[2];
    const p = msg[3] || {};
    const respond = (payload) => this.ws.send(JSON.stringify([3, id, payload]));
    const fail = (code, desc) => this.ws.send(JSON.stringify([4, id, code, desc, {}]));
    const byId = (n) => this.connectors.find((x) => x.id === n);
    this.say(`command received: ${action}`);

    switch (action) {
      case "RemoteStopTransaction": {
        const c = this.connectors.find((x) => x.tx?.id === p.transactionId);
        respond({ status: c ? "Accepted" : "Rejected" });
        if (c) this.later(() => this.run(c, () => this.stop(c, "Remote")));
        break;
      }
      case "RemoteStartTransaction": {
        const c = this.connectors.find(
          (x) => (!p.connectorId || x.id === p.connectorId) && !x.busy && (x.status === "Available" || x.status === "Preparing")
        );
        respond({ status: c ? "Accepted" : "Rejected" });
        if (c) {
          this.later(() => this.run(c, async () => {
            if (c.status !== "Preparing") await this.status(c.id, "Preparing");
            await this.start(c, p.idTag);
          }));
        }
        break;
      }
      case "Reset":
        respond({ status: "Accepted" });
        this.later(() => this.reset(p.type || "Soft"));
        break;
      case "ChangeAvailability": {
        const targets = p.connectorId ? [byId(p.connectorId)].filter(Boolean) : this.connectors;
        if (targets.some((c) => c.tx)) { respond({ status: "Scheduled" }); break; }
        respond({ status: "Accepted" });
        const next = p.type === "Inoperative" ? "Unavailable" : "Available";
        this.later(async () => {
          if (!p.connectorId) await this.status(0, next);
          for (const c of targets) await this.status(c.id, next);
        });
        break;
      }
      case "UnlockConnector": {
        const c = byId(p.connectorId);
        if (!c) { respond({ status: "NotSupported" }); break; }
        respond({ status: "Unlocked" });
        if (c.tx) this.later(() => this.run(c, () => this.stop(c, "UnlockCommand")));
        else if (c.status === "Finishing" || c.status === "Faulted") this.later(() => this.status(c.id, "Available"));
        break;
      }
      case "TriggerMessage": {
        const m = p.requestedMessage;
        const supported = ["BootNotification", "Heartbeat", "StatusNotification", "MeterValues"];
        if (!supported.includes(m)) { respond({ status: "NotImplemented" }); break; }
        respond({ status: "Accepted" });
        this.later(async () => {
          if (m === "BootNotification") return this.boot();
          if (m === "Heartbeat") return this.call("Heartbeat", {});
          const cs = p.connectorId ? [byId(p.connectorId)].filter(Boolean) : this.connectors;
          for (const c of cs) {
            if (m === "StatusNotification") await this.status(c.id, c.status);
            if (m === "MeterValues") this.meter(c);
          }
        });
        break;
      }
      case "GetConfiguration": {
        const keys = p.key?.length ? p.key : Object.keys(this.config);
        respond({
          configurationKey: keys.filter((k) => k in this.config).map((k) => ({ key: k, readonly: false, value: this.config[k] })),
          unknownKey: keys.filter((k) => !(k in this.config)),
        });
        break;
      }
      case "ChangeConfiguration":
        if (p.key in this.config) { this.config[p.key] = String(p.value); respond({ status: "Accepted" }); }
        else respond({ status: "NotSupported" });
        break;
      case "GetDiagnostics":
        respond({ fileName: `${this.id}-diagnostics.log` });
        break;
      case "ClearCache":
        respond({ status: "Accepted" });
        break;
      default:
        fail("NotImplemented", `${action} is not simulated`);
    }
  }
}

console.log(`Simulating ${IDS.join(", ")} → ${BASE}  (speed ×${SPEED})`);
IDS.forEach((id) => new Charger(id));
