import { useState, useEffect, useRef, useMemo, useCallback } from "react";

/* ═══════════════════════════════════════════════════════════════════════════
   CSMS OPERATOR CONSOLE — Yelamanchili NH-16 site
   ───────────────────────────────────────────────────────────────────────────
   Front end for a self-hosted Charge Station Management System.
   Speaks OCPP 1.6J vocabulary throughout.

   ▶ BACKEND SEAM — this is the only place you need to touch to go live.
     Everything below consumes `useCsms()`. Swap the mock engine for a real
     WebSocket/REST client with the same return shape and the UI is done.
   ═══════════════════════════════════════════════════════════════════════════ */

const BACKEND = {
  mode: "live",                          // "live" = talk to csms-backend · "mock" = built-in fake data
  wsUrl: "ws://localhost:9000/ops",      // operator socket (not the charger socket)
  restBase: "http://localhost:9000/api",
};

/* ── Site + tariff defaults ──────────────────────────────────────────────── */

const SITE = { name: "Yelamanchili", road: "NH-16 · Vizag–Chennai", tz: "IST" };

// Launch pricing (Dec 2026). Rates are before GST: ₹16.95 + 18% GST = ₹20.00/kWh to the driver.
// Cost to us ≈ ₹8.55/kWh (APEPDCL EV tariff ₹6.70/kVAh incl. losses, payment and platform fees).
const DEFAULT_TARIFF = {
  energy: 16.95,       // ₹ per kWh, before GST
  idle: 5.0,           // ₹ per minute once charging has finished and the grace period is over
  idleGraceMin: 15,
  gstPct: 18,
  peak: { fromHr: 18, toHr: 22, energy: 16.95 }, // same as standard at launch; raise once evenings are busy
};

const SIM_SPEED = 60;  // 1 real second = 1 simulated minute

/* ── OCPP status → panel lamp semantics ──────────────────────────────────── */

const LAMP = {
  Available:     { c: "var(--lamp-off)",   glow: "none",             label: "Available" },
  Preparing:     { c: "var(--lamp-amber)", glow: "var(--g-amber)",   label: "Preparing" },
  Charging:      { c: "var(--lamp-green)", glow: "var(--g-green)",   label: "Charging", pulse: true },
  SuspendedEV:   { c: "var(--lamp-amber)", glow: "var(--g-amber)",   label: "Suspended · EV" },
  SuspendedEVSE: { c: "var(--lamp-amber)", glow: "var(--g-amber)",   label: "Suspended · EVSE" },
  Finishing:     { c: "var(--lamp-green)", glow: "none",             label: "Finishing" },
  Faulted:       { c: "var(--lamp-red)",   glow: "var(--g-red)",     label: "Faulted", pulse: true },
  Unavailable:   { c: "var(--lamp-dead)",  glow: "none",             label: "Unavailable" },
};

const FAULTS = ["GroundFailure", "OverCurrentFailure", "ConnectorLockFailure", "OverVoltage", "HighTemperature"];

const ID_TAGS = [
  { tag: "04A1F2C9", holder: "Praveen (owner)", status: "Accepted", expiry: "—" },
  { tag: "04B77E31", holder: "Site staff · Ramu", status: "Accepted", expiry: "2027-03-31" },
  { tag: "04C0913D", holder: "Fleet · Krishna Travels", status: "Accepted", expiry: "2026-12-31" },
  { tag: "04D5A188", holder: "Fleet · Krishna Travels", status: "Accepted", expiry: "2026-12-31" },
  { tag: "04E23B70", holder: "Blocked · chargeback", status: "Blocked", expiry: "—" },
];

/* ── helpers ─────────────────────────────────────────────────────────────── */

const pad = (n) => String(n).padStart(2, "0");
const clock = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const hhmm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const rupees = (n) => "₹" + n.toLocaleString("en-IN", { maximumFractionDigits: 0 });
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const uid = () => Math.random().toString(16).slice(2, 10);
const dur = (mins) => (mins >= 60 ? `${Math.floor(mins / 60)}h ${pad(mins % 60)}m` : `${mins}m`);

// DC fast-charge taper: full power to ~55% SoC, then falls away.
function taper(soc) {
  if (soc < 55) return 1;
  if (soc > 96) return 0.12;
  return 1 - ((soc - 55) / 41) * 0.85;
}

function rateAt(tariff, date) {
  const h = date.getHours();
  return h >= tariff.peak.fromHr && h < tariff.peak.toHr ? tariff.peak.energy : tariff.energy;
}

/* ═══════════════════════════════════════════════════════════════════════════
   MOCK OCPP ENGINE
   Simulates two DC charge points speaking OCPP 1.6J so the UI can be built
   and demoed before the real CSMS backend exists. Replace with a live client.
   ═══════════════════════════════════════════════════════════════════════════ */

function seedChargePoints() {
  const boot = new Date(Date.now() - 41 * 3600 * 1000);
  const mk = (id, label) => ({
    id,
    label,
    vendor: "Exicom",
    model: "HARMONY-DC-60",
    firmware: "3.4.11",
    serial: "EX" + Math.floor(1e7 + Math.random() * 8e7),
    ocpp: "1.6J",
    bootedAt: boot,
    lastHeartbeat: new Date(),
    connectors: [
      { id: 1, type: "CCS2", maxKw: 60, status: "Available", errorCode: "NoError", since: new Date(), txId: null },
      { id: 2, type: "CCS2", maxKw: 60, status: "Available", errorCode: "NoError", since: new Date(), txId: null },
    ],
  });
  return [mk("YLM-DC-01", "Bay A · roadside"), mk("YLM-DC-02", "Bay B · near food court")];
}

function seedHistory(simNow, tariff) {
  const out = [];
  const startHr = 6;
  const nowHr = simNow.getHours();
  let txId = 8100;
  for (let h = startHr; h < Math.max(startHr + 1, nowHr); h++) {
    const n = h >= 11 && h <= 14 ? 2 : Math.random() < 0.55 ? 1 : 0;
    for (let i = 0; i < n; i++) {
      const started = new Date(simNow);
      started.setHours(h, Math.floor(Math.random() * 55), 0, 0);
      const mins = 18 + Math.floor(Math.random() * 34);
      const ended = new Date(started.getTime() + mins * 60000);
      const kWh = +(mins * (0.45 + Math.random() * 0.35)).toFixed(2);
      const rate = rateAt(tariff, started);
      out.push({
        id: txId++,
        cpId: Math.random() < 0.5 ? "YLM-DC-01" : "YLM-DC-02",
        connectorId: 1 + Math.floor(Math.random() * 2),
        idTag: pick(ID_TAGS.filter((t) => t.status === "Accepted")).tag,
        startedAt: started,
        endedAt: ended,
        minutes: mins,
        kWh,
        soc: 55 + Math.floor(Math.random() * 40),
        kw: 0,
        rate,
        cost: +(kWh * rate).toFixed(2),
        reason: pick(["Local", "EVDisconnected", "Remote", "Local"]),
        live: false,
      });
    }
  }
  return out.sort((a, b) => b.startedAt - a.startedAt);
}

/* ═══════════════════════════════════════════════════════════════════════════
   LIVE CONNECTION — talks to csms-backend (server.js)
   Receives snapshots + OCPP frames over a WebSocket, sends commands over HTTP.
   ═══════════════════════════════════════════════════════════════════════════ */

function useLiveCsms() {
  const [state, setState] = useState({ cps: [], txs: [], tariff: DEFAULT_TARIFF, idTags: [] });
  const [log, setLog] = useState([]);
  const [connected, setConnected] = useState(false);
  const [running, setRunning] = useState(true);
  const [now, setNow] = useState(() => new Date());
  const runningRef = useRef(running);
  runningRef.current = running;

  useEffect(() => {
    const iv = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(iv);
  }, []);

  useEffect(() => {
    let ws;
    let retry;
    let closed = false;
    const connect = () => {
      ws = new WebSocket(BACKEND.wsUrl);
      ws.onopen = () => setConnected(true);
      ws.onclose = () => {
        setConnected(false);
        if (!closed) retry = setTimeout(connect, 2000);
      };
      ws.onmessage = (ev) => {
        if (!runningRef.current) return;
        const msg = JSON.parse(ev.data);
        if (msg.type === "snapshot") setState(msg.state);
        else if (msg.type === "log") setLog(msg.frames);
        else if (msg.type === "frame") setLog((l) => [msg.frame, ...l].slice(0, 400));
      };
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(retry);
      if (ws) ws.close();
    };
  }, []);

  const noteError = (cpId, action, message) =>
    setLog((l) => [
      { key: uid(), ts: new Date().toISOString(), dir: "out", cpId, type: 4, msgId: "console", action, payload: { errorCode: "ConsoleError", description: message } },
      ...l,
    ]);

  const send = useCallback(async (cpId, action, payload = {}) => {
    try {
      const res = await fetch(`${BACKEND.restBase}/cp/${encodeURIComponent(cpId)}/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, payload }),
      });
      if (!res.ok) noteError(cpId, action, (await res.json()).error || `HTTP ${res.status}`);
    } catch (e) {
      noteError(cpId, action, `Backend unreachable: ${e.message}`);
    }
  }, []);

  const setTariff = useCallback((t) => {
    setState((s) => ({ ...s, tariff: t }));
    fetch(`${BACKEND.restBase}/tariff`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(t),
    }).catch(() => {});
  }, []);

  return {
    cps: state.cps, txs: state.txs, log, tariff: state.tariff, setTariff,
    idTags: state.idTags, setIdTags: () => {}, simNow: now, running, setRunning, send, connected,
  };
}

/* ═══════════════════════════════════════════════════════════════════════════
   MOCK CONNECTION — fake data generated in the browser, no backend needed
   ═══════════════════════════════════════════════════════════════════════════ */

function useMockCsms() {
  const [tariff, setTariff] = useState(DEFAULT_TARIFF);
  const [idTags, setIdTags] = useState(ID_TAGS);
  const [running, setRunning] = useState(true);
  const [simNow, setSimNow] = useState(() => new Date());
  const [cps, setCps] = useState(seedChargePoints);
  const [txs, setTxs] = useState(() => seedHistory(new Date(), DEFAULT_TARIFF));
  const [log, setLog] = useState([]);

  // refs mirror state so the tick can compute a whole frame purely, then commit once
  const mount = useRef(new Date());
  const tick = useRef(0);
  const nextTx = useRef(8400);
  const cpsRef = useRef(cps); cpsRef.current = cps;
  const txsRef = useRef(txs); txsRef.current = txs;
  const tariffRef = useRef(tariff); tariffRef.current = tariff;
  const tagsRef = useRef(idTags); tagsRef.current = idTags;
  const simRef = useRef(simNow); simRef.current = simNow;

  const appendLog = useCallback((entries) => {
    if (!entries.length) return;
    setLog((l) => [...entries, ...l].slice(0, 400));
  }, []);

  const frame = (ts, dir, cpId, type, msgId, action, payload) => ({ key: uid(), ts, dir, cpId, type, msgId, action, payload });

  /* ---- outbound remote command (CS → CP) ---------------------------------
     In live mode this becomes a POST to `${BACKEND.restBase}/cp/:id/command`,
     and the CallResult arrives back over the operator WebSocket.            */
  const send = useCallback(
    (cpId, action, payload = {}) => {
      const msgId = uid();
      appendLog([frame(simRef.current, "out", cpId, 2, msgId, action, payload)]);

      setTimeout(() => {
        const at = simRef.current;
        appendLog([frame(at, "in", cpId, 3, msgId, action, { status: "Accepted" })]);

        setCps((prev) =>
          prev.map((cp) => {
            if (cp.id !== cpId) return cp;
            if (action === "Reset") {
              return {
                ...cp,
                bootedAt: at,
                connectors: cp.connectors.map((c) => ({ ...c, status: "Available", errorCode: "NoError", since: at, txId: null })),
              };
            }
            if (action === "ChangeAvailability") {
              const target = payload.type === "Inoperative" ? "Unavailable" : "Available";
              return {
                ...cp,
                connectors: cp.connectors.map((c) =>
                  payload.connectorId === 0 || c.id === payload.connectorId ? { ...c, status: target, errorCode: "NoError", since: at, txId: null } : c
                ),
              };
            }
            if (action === "RemoteStopTransaction") {
              return {
                ...cp,
                connectors: cp.connectors.map((c) => (c.txId === payload.transactionId ? { ...c, status: "Finishing", since: at, txId: null } : c)),
              };
            }
            if (action === "UnlockConnector") {
              return {
                ...cp,
                connectors: cp.connectors.map((c) =>
                  c.id === payload.connectorId && !c.txId ? { ...c, status: "Available", errorCode: "NoError", since: at } : c
                ),
              };
            }
            return cp;
          })
        );

        if (action === "RemoteStopTransaction") {
          setTxs((prev) => prev.map((t) => (t.id === payload.transactionId && t.live ? { ...t, live: false, endedAt: at, reason: "Remote", kw: 0 } : t)));
        }
        if (action === "Reset") {
          setTxs((prev) => prev.map((t) => (t.cpId === cpId && t.live ? { ...t, live: false, endedAt: at, reason: "Reboot", kw: 0 } : t)));
        }
      }, 550);
    },
    [appendLog]
  );

  /* ---- simulation loop: one pure frame per second ------------------------ */
  useEffect(() => {
    if (!running) return;
    const iv = setInterval(() => {
      tick.current += 1;
      const t = tick.current;
      const at = new Date(mount.current.getTime() + t * 60000); // 1 real sec = 1 sim min
      const T = tariffRef.current;
      const accepted = tagsRef.current.filter((x) => x.status === "Accepted");
      const events = [];

      /* 1 — advance connector state machines */
      let nextCps = cpsRef.current.map((cp) => {
        const connectors = cp.connectors.map((c) => {
          let n = { ...c };
          const r = Math.random();
          if (c.status === "Available" && r < 0.055) {
            n = { ...n, status: "Preparing", since: at };
            events.push({ kind: "status", cpId: cp.id, c: n });
          } else if (c.status === "Preparing" && r < 0.4 && accepted.length) {
            const tag = pick(accepted).tag;
            const id = nextTx.current++;
            n = { ...n, status: "Charging", since: at, txId: id };
            events.push({ kind: "start", cpId: cp.id, c: n, tag, txId: id, maxKw: c.maxKw });
          } else if (c.status === "Charging" && r < 0.03) {
            n = { ...n, status: "SuspendedEV", since: at };
            events.push({ kind: "status", cpId: cp.id, c: n });
          } else if (c.status === "SuspendedEV" && r < 0.45) {
            n = { ...n, status: "Charging", since: at };
            events.push({ kind: "status", cpId: cp.id, c: n });
          } else if (c.status === "Finishing" && r < 0.5) {
            n = { ...n, status: "Available", since: at, txId: null };
            events.push({ kind: "status", cpId: cp.id, c: n });
          } else if ((c.status === "Available" || c.status === "Preparing") && r > 0.996) {
            n = { ...n, status: "Faulted", errorCode: pick(FAULTS), since: at, txId: null };
            events.push({ kind: "status", cpId: cp.id, c: n });
          }
          return n;
        });
        const hb = t % 5 === 0;
        if (hb) events.push({ kind: "heartbeat", cpId: cp.id });
        return { ...cp, connectors, lastHeartbeat: hb ? at : cp.lastHeartbeat };
      });

      /* 2 — meter progress on live sessions */
      let nextTxs = txsRef.current.map((tx) => {
        if (!tx.live) return tx;
        const kw = +((tx.maxKw || 60) * taper(tx.soc)).toFixed(1);
        const add = kw / 60; // one sim-minute of energy
        const kWh = +(tx.kWh + add).toFixed(2);
        return {
          ...tx,
          kw,
          kWh,
          soc: Math.min(100, tx.soc + (add / 55) * 100),
          minutes: tx.minutes + 1,
          cost: +(kWh * tx.rate).toFixed(2),
        };
      });

      /* 3 — close sessions that reached target SoC or ran long */
      const closed = [];
      nextTxs = nextTxs.map((tx) => {
        if (tx.live && (tx.soc >= 82 || tx.minutes > 55)) {
          const done = { ...tx, live: false, endedAt: at, kw: 0, reason: "EVDisconnected" };
          closed.push(done);
          return done;
        }
        return tx;
      });
      if (closed.length) {
        const ids = closed.map((c) => c.id);
        nextCps = nextCps.map((cp) => ({
          ...cp,
          connectors: cp.connectors.map((c) => (ids.includes(c.txId) ? { ...c, status: "Finishing", since: at, txId: null } : c)),
        }));
        closed.forEach((tx) => events.push({ kind: "statusRaw", cpId: tx.cpId, connectorId: tx.connectorId, status: "Finishing" }));
      }

      /* 4 — open sessions started this frame */
      for (const e of events.filter((x) => x.kind === "start")) {
        nextTxs = [
          {
            id: e.txId,
            cpId: e.cpId,
            connectorId: e.c.id,
            idTag: e.tag,
            startedAt: at,
            endedAt: null,
            minutes: 0,
            kWh: 0,
            soc: 14 + Math.floor(Math.random() * 28),
            kw: e.maxKw,
            maxKw: e.maxKw,
            rate: rateAt(T, at),
            cost: 0,
            reason: null,
            live: true,
          },
          ...nextTxs,
        ];
      }

      /* 5 — build the wire frames this generated */
      const frames = [];
      for (const e of events) {
        if (e.kind === "heartbeat") frames.push(frame(at, "in", e.cpId, 2, uid(), "Heartbeat", {}));
        if (e.kind === "status")
          frames.push(frame(at, "in", e.cpId, 2, uid(), "StatusNotification", {
            connectorId: e.c.id, errorCode: e.c.errorCode, status: e.c.status, timestamp: at.toISOString(),
          }));
        if (e.kind === "statusRaw")
          frames.push(frame(at, "in", e.cpId, 2, uid(), "StatusNotification", {
            connectorId: e.connectorId, errorCode: "NoError", status: e.status, timestamp: at.toISOString(),
          }));
        if (e.kind === "start")
          frames.push(frame(at, "in", e.cpId, 2, uid(), "StartTransaction", {
            connectorId: e.c.id, idTag: e.tag, meterStart: 100000 + Math.floor(Math.random() * 9e5), timestamp: at.toISOString(),
          }));
      }
      for (const tx of closed) {
        frames.push(frame(at, "in", tx.cpId, 2, uid(), "StopTransaction", {
          transactionId: tx.id, idTag: tx.idTag, meterStop: Math.round(tx.kWh * 1000), reason: "EVDisconnected", timestamp: at.toISOString(),
        }));
      }
      if (t % 2 === 0) {
        for (const tx of nextTxs.filter((x) => x.live)) {
          frames.push(frame(at, "in", tx.cpId, 2, uid(), "MeterValues", {
            connectorId: tx.connectorId,
            transactionId: tx.id,
            meterValue: [{
              timestamp: at.toISOString(),
              sampledValue: [
                { measurand: "Energy.Active.Import.Register", value: Math.round(tx.kWh * 1000), unit: "Wh" },
                { measurand: "Power.Active.Import", value: tx.kw, unit: "kW" },
                { measurand: "SoC", value: Math.round(tx.soc), unit: "Percent" },
              ],
            }],
          }));
        }
      }

      /* 6 — commit the frame */
      setCps(nextCps);
      setTxs(nextTxs);
      setSimNow(at);
      appendLog(frames.reverse());
    }, 1000);
    return () => clearInterval(iv);
  }, [running, appendLog]);

  return { cps, txs, log, tariff, setTariff, idTags, setIdTags, simNow, running, setRunning, send, connected: true };
}

const useCsms = BACKEND.mode === "live" ? useLiveCsms : useMockCsms;

/* ═══════════════════════════════════════════════════════════════════════════
   UI PRIMITIVES
   ═══════════════════════════════════════════════════════════════════════════ */

function Lamp({ status, size = 15 }) {
  const s = LAMP[status] || LAMP.Unavailable;
  return (
    <span
      className={"lamp" + (s.pulse ? " lamp-pulse" : "")}
      style={{ width: size, height: size, "--lamp": s.c, "--glow": s.glow }}
      role="img"
      aria-label={s.label}
    />
  );
}

function Eyebrow({ children, style }) {
  return <div className="eyebrow" style={style}>{children}</div>;
}

function Panel({ title, meta, right, children, flush }) {
  return (
    <section className="panel">
      {(title || right) && (
        <header className="panel-hd">
          <div>
            <div className="panel-ti">{title}</div>
            {meta && <div className="panel-meta">{meta}</div>}
          </div>
          {right}
        </header>
      )}
      <div className={flush ? "" : "panel-bd"}>{children}</div>
    </section>
  );
}

function Btn({ children, onClick, tone = "plain", disabled, small }) {
  return (
    <button className={`btn btn-${tone}${small ? " btn-sm" : ""}`} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  );
}

function Metric({ label, value, unit, wide }) {
  return (
    <div className="metric" style={wide ? { gridColumn: "span 2" } : undefined}>
      <div className="metric-l">{label}</div>
      <div className="metric-v">
        {value}
        {unit && <span className="metric-u">{unit}</span>}
      </div>
    </div>
  );
}

function Empty({ children }) {
  return <div className="empty">{children}</div>;
}

/* ═══════════════════════════════════════════════════════════════════════════
   VIEWS
   ═══════════════════════════════════════════════════════════════════════════ */

function BayCard({ cp, txs, send, simNow }) {
  const hbAge = Math.round((simNow.getTime() - new Date(cp.lastHeartbeat).getTime()) / 1000);
  const online = cp.connected !== false && hbAge <= 600;
  return (
    <Panel
      title={cp.id}
      meta={`${cp.label} · ${cp.vendor} ${cp.model} · OCPP ${cp.ocpp}`}
      right={
        <div className="hb">
          <span className={"dot " + (online ? "dot-ok" : cp.connected === false ? "dot-bad" : "dot-warn")} />
          {cp.connected === false ? "offline" : online ? "heartbeat live" : "heartbeat stale"}
        </div>
      }
    >
      <div className="bay-grid">
        {cp.connectors.map((c) => {
          const tx = txs.find((t) => t.id === c.txId && t.live);
          const s = LAMP[c.status] || LAMP.Unavailable;
          return (
            <div key={c.id} className="conn">
              <div className="conn-hd">
                <Lamp status={c.status} size={17} />
                <div>
                  <div className="conn-id">Connector {c.id} · {c.type}</div>
                  <div className="conn-st">{s.label}{c.errorCode !== "NoError" ? ` — ${c.errorCode}` : ""}</div>
                </div>
              </div>

              {tx ? (
                <>
                  <div className="readout">
                    <Metric label="Power" value={tx.kw.toFixed(1)} unit="kW" />
                    <Metric label="Delivered" value={tx.kWh.toFixed(2)} unit="kWh" />
                    <Metric label="Battery" value={tx.soc == null ? "—" : Math.round(tx.soc)} unit={tx.soc == null ? "" : "%"} />
                    <Metric label="Elapsed" value={dur(tx.minutes)} />
                  </div>
                  <div className="soc-track" aria-hidden="true">
                    <div className="soc-fill" style={{ width: `${tx.soc || 0}%` }} />
                  </div>
                  <div className="conn-ft">
                    <span className="mono dim">tx {tx.id} · {tx.idTag} · {rupees(tx.cost)} @ ₹{tx.rate}/kWh</span>
                    <Btn small tone="danger" onClick={() => send(cp.id, "RemoteStopTransaction", { transactionId: tx.id })}>
                      Stop session
                    </Btn>
                  </div>
                </>
              ) : (
                <div className="conn-idle">
                  <span className="mono dim">
                    {c.status === "Faulted" ? "Cleared by reset or on-site check" : `Idle since ${hhmm(new Date(c.since))} · up to ${c.maxKw} kW`}
                  </span>
                  <div className="row-gap">
                    <Btn small onClick={() => send(cp.id, "UnlockConnector", { connectorId: c.id })}>Unlock</Btn>
                    <Btn small onClick={() => send(cp.id, "ChangeAvailability", { connectorId: c.id, type: c.status === "Unavailable" ? "Operative" : "Inoperative" })}>
                      {c.status === "Unavailable" ? "Bring online" : "Take offline"}
                    </Btn>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="bay-actions">
        <span className="mono dim">fw {cp.firmware} · sn {cp.serial} · booted {hhmm(new Date(cp.bootedAt))}</span>
        <div className="row-gap">
          <Btn small onClick={() => send(cp.id, "TriggerMessage", { requestedMessage: "StatusNotification" })}>Refresh status</Btn>
          <Btn small tone="warn" onClick={() => send(cp.id, "Reset", { type: "Soft" })}>Soft reset</Btn>
        </div>
      </div>
    </Panel>
  );
}

function SiteView({ cps, txs, tariff, send, simNow }) {
  const today = txs;
  const kWh = today.reduce((s, t) => s + t.kWh, 0);
  const net = today.reduce((s, t) => s + t.cost, 0);
  const gst = net * (tariff.gstPct / 100);
  const live = today.filter((t) => t.live).length;
  const plugged = cps.flatMap((c) => c.connectors).filter((c) => c.status !== "Available" && c.status !== "Unavailable").length;
  const total = cps.flatMap((c) => c.connectors).length;

  const byHour = useMemo(() => {
    const b = Array(24).fill(0);
    today.forEach((t) => { b[new Date(t.startedAt).getHours()] += t.kWh; });
    return b;
  }, [today]);
  const peak = Math.max(...byHour, 1);

  return (
    <>
      <div className="totals">
        <Metric label="Energy today" value={kWh.toFixed(1)} unit="kWh" />
        <Metric label="Net revenue" value={rupees(net)} />
        <Metric label="GST collected" value={rupees(gst)} />
        <Metric label="Sessions" value={today.length} />
        <Metric label="Charging now" value={`${live}`} unit={`/ ${total}`} />
        <Metric label="Bays in use" value={`${plugged}`} unit={`/ ${total}`} />
      </div>

      <Panel title="Energy delivered by hour" meta="kWh, session start time">
        <div className="hours">
          {byHour.map((v, i) => (
            <div key={i} className="hour" title={`${pad(i)}:00 — ${v.toFixed(1)} kWh`}>
              <div className="hour-bar" style={{ height: `${(v / peak) * 100}%` }} />
              {i % 6 === 0 && <div className="hour-t">{pad(i)}</div>}
            </div>
          ))}
        </div>
      </Panel>

      {cps.length === 0 && (
        <Panel title="No chargers yet">
          <Empty>
            No charge point has connected to this CSMS. Run <span className="mono">npm run sim</span> in the backend folder,
            or point a charger at <span className="mono">ws://&lt;server&gt;:9000/ocpp/&lt;charger-id&gt;</span>.
          </Empty>
        </Panel>
      )}

      <div className="bays">
        {cps.map((cp) => <BayCard key={cp.id} cp={cp} txs={txs} send={send} simNow={simNow} />)}
      </div>
    </>
  );
}

function PointsView({ cps, send }) {
  const [sel, setSel] = useState(null);
  const cp = cps.find((c) => c.id === sel);
  return (
    <>
      <Panel title="Charge points" meta="Registered to this CSMS" flush>
        <table className="tbl">
          <thead>
            <tr><th>ID</th><th>Location</th><th>Vendor / model</th><th>Firmware</th><th>OCPP</th><th>Connectors</th><th></th></tr>
          </thead>
          <tbody>
            {cps.map((c) => (
              <tr key={c.id}>
                <td className="mono strong">{c.id}</td>
                <td>{c.label}</td>
                <td>{c.vendor} {c.model}</td>
                <td className="mono">{c.firmware}</td>
                <td className="mono">{c.ocpp}</td>
                <td>
                  <div className="row-gap">
                    {c.connectors.map((k) => <Lamp key={k.id} status={k.status} size={12} />)}
                    <span className="mono dim">{c.connectors.length} × CCS2</span>
                  </div>
                </td>
                <td className="ta-r"><Btn small onClick={() => setSel(c.id === sel ? null : c.id)}>{c.id === sel ? "Close" : "Configure"}</Btn></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>

      {cp && (
        <Panel title={`Configure ${cp.id}`} meta="Commands are sent to the charge point immediately">
          <div className="cfg">
            <div>
              <Eyebrow>Diagnostics</Eyebrow>
              <div className="row-gap wrap">
                <Btn small onClick={() => send(cp.id, "GetConfiguration", { key: [] })}>Read configuration</Btn>
                <Btn small onClick={() => send(cp.id, "TriggerMessage", { requestedMessage: "BootNotification" })}>Trigger boot notification</Btn>
                <Btn small onClick={() => send(cp.id, "TriggerMessage", { requestedMessage: "MeterValues" })}>Trigger meter values</Btn>
                <Btn small onClick={() => send(cp.id, "GetDiagnostics", { location: BACKEND.restBase + "/diagnostics" })}>Upload diagnostics</Btn>
              </div>
            </div>
            <div>
              <Eyebrow>Common keys</Eyebrow>
              <div className="row-gap wrap">
                <Btn small onClick={() => send(cp.id, "ChangeConfiguration", { key: "HeartbeatInterval", value: "300" })}>HeartbeatInterval → 300</Btn>
                <Btn small onClick={() => send(cp.id, "ChangeConfiguration", { key: "MeterValueSampleInterval", value: "60" })}>MeterValueSampleInterval → 60</Btn>
                <Btn small onClick={() => send(cp.id, "ChangeConfiguration", { key: "AuthorizeRemoteTxRequests", value: "false" })}>AuthorizeRemoteTxRequests → false</Btn>
              </div>
            </div>
            <div>
              <Eyebrow>Availability</Eyebrow>
              <div className="row-gap wrap">
                <Btn small onClick={() => send(cp.id, "ChangeAvailability", { connectorId: 0, type: "Inoperative" })}>Take whole point offline</Btn>
                <Btn small onClick={() => send(cp.id, "ChangeAvailability", { connectorId: 0, type: "Operative" })}>Bring whole point online</Btn>
                <Btn small tone="warn" onClick={() => send(cp.id, "Reset", { type: "Soft" })}>Soft reset</Btn>
                <Btn small tone="danger" onClick={() => send(cp.id, "Reset", { type: "Hard" })}>Hard reset</Btn>
              </div>
            </div>
          </div>
          <p className="note">
            Before you buy hardware, confirm the OCPP endpoint URL is customer-writable and that pointing it at your own CSMS does not
            void the warranty. Every control on this screen depends on that.
          </p>
        </Panel>
      )}
    </>
  );
}

function SessionsView({ txs }) {
  const [filter, setFilter] = useState("all");
  const rows = txs.filter((t) => (filter === "live" ? t.live : filter === "done" ? !t.live : true));
  return (
    <Panel
      title="Sessions"
      meta={`${txs.filter((t) => t.live).length} live · ${txs.length} today`}
      right={
        <div className="seg">
          {["all", "live", "done"].map((f) => (
            <button key={f} className={"seg-b" + (filter === f ? " seg-on" : "")} onClick={() => setFilter(f)}>{f}</button>
          ))}
        </div>
      }
      flush
    >
      {rows.length === 0 ? (
        <Empty>No sessions match this filter yet. The bays are idle and waiting.</Empty>
      ) : (
        <table className="tbl">
          <thead>
            <tr><th>Tx</th><th>Point</th><th>Conn</th><th>RFID</th><th>Start</th><th>Duration</th><th className="ta-r">kWh</th><th className="ta-r">SoC</th><th className="ta-r">Amount</th><th>Stop reason</th></tr>
          </thead>
          <tbody>
            {rows.map((t) => (
              <tr key={t.id} className={t.live ? "row-live" : ""}>
                <td className="mono strong">{t.id}</td>
                <td className="mono">{t.cpId}</td>
                <td className="mono">{t.connectorId}</td>
                <td className="mono">{t.idTag}</td>
                <td className="mono">{hhmm(new Date(t.startedAt))}</td>
                <td className="mono">{dur(t.minutes)}</td>
                <td className="mono ta-r">{t.kWh.toFixed(2)}</td>
                <td className="mono ta-r">{t.soc == null ? "—" : `${Math.round(t.soc)}%`}</td>
                <td className="mono ta-r strong">{rupees(t.cost)}</td>
                <td>{t.live ? <span className="tag tag-live">charging</span> : <span className="mono dim">{t.reason}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
}

function Field({ label, hint, children }) {
  return (
    <label className="field">
      <span className="field-l">{label}</span>
      {children}
      {hint && <span className="field-h">{hint}</span>}
    </label>
  );
}

function TariffView({ tariff, setTariff }) {
  const set = (k, v) => setTariff({ ...tariff, [k]: v });
  const setPeak = (k, v) => setTariff({ ...tariff, peak: { ...tariff.peak, [k]: v } });
  return (
    <>
      <Panel title="Pricing" meta="Applies to both charge points">
        <div className="fields">
          <Field label="Energy rate" hint={`Before GST · driver pays ₹${(tariff.energy * (1 + tariff.gstPct / 100)).toFixed(2)}/kWh`}>
            <div className="inp-w"><span className="inp-p">₹</span>
              <input className="inp" type="number" step="0.5" value={tariff.energy} onChange={(e) => set("energy", +e.target.value)} />
              <span className="inp-s">/ kWh</span></div>
          </Field>
          <Field label="Peak rate" hint={`${pad(tariff.peak.fromHr)}:00–${pad(tariff.peak.toHr)}:00 · driver pays ₹${(tariff.peak.energy * (1 + tariff.gstPct / 100)).toFixed(2)}/kWh`}>
            <div className="inp-w"><span className="inp-p">₹</span>
              <input className="inp" type="number" step="0.5" value={tariff.peak.energy} onChange={(e) => setPeak("energy", +e.target.value)} />
              <span className="inp-s">/ kWh</span></div>
          </Field>
          <Field label="Peak window starts">
            <div className="inp-w"><input className="inp" type="number" min="0" max="23" value={tariff.peak.fromHr} onChange={(e) => setPeak("fromHr", +e.target.value)} /><span className="inp-s">:00</span></div>
          </Field>
          <Field label="Peak window ends">
            <div className="inp-w"><input className="inp" type="number" min="0" max="23" value={tariff.peak.toHr} onChange={(e) => setPeak("toHr", +e.target.value)} /><span className="inp-s">:00</span></div>
          </Field>
          <Field label="Idle fee" hint="Starts after the grace period once charging completes">
            <div className="inp-w"><span className="inp-p">₹</span>
              <input className="inp" type="number" step="0.5" value={tariff.idle} onChange={(e) => set("idle", +e.target.value)} />
              <span className="inp-s">/ min</span></div>
          </Field>
          <Field label="Idle grace period">
            <div className="inp-w"><input className="inp" type="number" value={tariff.idleGraceMin} onChange={(e) => set("idleGraceMin", +e.target.value)} /><span className="inp-s">min</span></div>
          </Field>
          <Field label="GST" hint="Added on top of the energy amount at checkout">
            <div className="inp-w"><input className="inp" type="number" value={tariff.gstPct} onChange={(e) => set("gstPct", +e.target.value)} /><span className="inp-s">%</span></div>
          </Field>
        </div>
      </Panel>

      <Panel title="What a driver pays" meta="Worked example at the current rates">
        <div className="example">
          {[
            ["30 kWh at the standard rate", 30 * tariff.energy],
            ["30 kWh in the peak window", 30 * tariff.peak.energy],
            ["20 min idle past the grace period", 20 * tariff.idle],
          ].map(([l, v]) => (
            <div key={l} className="ex-row"><span>{l}</span><span className="mono strong">{rupees(v)} <span className="dim">+ GST {rupees(v * tariff.gstPct / 100)}</span></span></div>
          ))}
        </div>
      </Panel>
    </>
  );
}

function AccessView({ idTags }) {
  return (
    <Panel title="Authorised RFID tags" meta="Local authorisation list pushed to both points" flush>
      <table className="tbl">
        <thead><tr><th>idTag</th><th>Holder</th><th>Status</th><th>Expires</th></tr></thead>
        <tbody>
          {idTags.map((t) => (
            <tr key={t.tag}>
              <td className="mono strong">{t.tag}</td>
              <td>{t.holder}</td>
              <td><span className={"tag " + (t.status === "Accepted" ? "tag-ok" : "tag-block")}>{t.status}</span></td>
              <td className="mono">{t.expiry}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Panel>
  );
}

function WireView({ log }) {
  const [dir, setDir] = useState("all");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(null);
  const rows = log
    .filter((e) => (dir === "all" ? true : e.dir === dir))
    .filter((e) => (q ? (e.action + e.cpId).toLowerCase().includes(q.toLowerCase()) : true))
    .slice(0, 140);

  return (
    <Panel
      title="OCPP wire log"
      meta="Raw OCPP-J frames between charge points and this CSMS"
      right={
        <div className="row-gap">
          <input className="inp inp-search" placeholder="Filter by action" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="seg">
            {[["all", "all"], ["in", "CP→CS"], ["out", "CS→CP"]].map(([k, l]) => (
              <button key={k} className={"seg-b" + (dir === k ? " seg-on" : "")} onClick={() => setDir(k)}>{l}</button>
            ))}
          </div>
        </div>
      }
      flush
    >
      {rows.length === 0 ? (
        <Empty>Nothing on the wire yet. Frames appear here as soon as a charge point connects.</Empty>
      ) : (
        <div className="wire">
          {rows.map((e) => (
            <div key={e.key}>
              <button className="wire-row" onClick={() => setOpen(open === e.key ? null : e.key)}>
                <span className="mono dim w-ts">{clock(new Date(e.ts))}</span>
                <span className={"w-dir " + (e.dir === "in" ? "w-in" : "w-out")}>{e.dir === "in" ? "CP→CS" : "CS→CP"}</span>
                <span className="mono w-cp">{e.cpId}</span>
                <span className="mono w-frame">[{e.type},"{e.msgId}",{e.type === 2 ? `"${e.action}"` : ""}{"{…}"}]</span>
                <span className="w-act">{e.action}</span>
              </button>
              {open === e.key && (
                <pre className="wire-json">{JSON.stringify(
                  e.type === 2 ? [2, e.msgId, e.action, e.payload]
                  : e.type === 4 ? [4, e.msgId, e.payload.errorCode, e.payload.description, {}]
                  : [3, e.msgId, e.payload], null, 2)}</pre>
              )}
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   SHELL
   ═══════════════════════════════════════════════════════════════════════════ */

const NAV = [
  ["site", "Site"],
  ["points", "Charge points"],
  ["sessions", "Sessions"],
  ["tariff", "Pricing"],
  ["access", "Access"],
  ["wire", "OCPP wire log"],
];

export default function CsmsConsole() {
  const csms = useCsms();
  const [view, setView] = useState("site");
  const faults = csms.cps.flatMap((c) => c.connectors).filter((c) => c.status === "Faulted").length;

  return (
    <div className="app">
      <style>{CSS}</style>

      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true" />
          <div>
            <div className="brand-n">{SITE.name}</div>
            <div className="brand-s">{SITE.road}</div>
          </div>
        </div>

        <div className="topright">
          {faults > 0 && <span className="alarm">{faults} connector{faults > 1 ? "s" : ""} faulted</span>}
          <span className="conn-pill">
            <span className={"dot " + (csms.connected ? "dot-ok" : "dot-bad")} />
            {BACKEND.mode === "mock" ? "simulator" : "csms"} · {csms.connected ? "connected" : "offline"}
          </span>
          <span className="simclock mono">
            {clock(csms.simNow)} {BACKEND.mode === "mock" ? SITE.tz : ""}
            {BACKEND.mode === "mock" && <span className="x60">×{SIM_SPEED}</span>}
          </span>
          <Btn small onClick={() => csms.setRunning(!csms.running)}>{csms.running ? "Pause feed" : "Resume feed"}</Btn>
          <a className="btn btn-sm" href="#/" style={{ textDecoration: "none" }}>Website</a>
        </div>
      </header>

      <div className="body">
        <nav className="nav" aria-label="Sections">
          {NAV.map(([k, l]) => (
            <button key={k} className={"nav-b" + (view === k ? " nav-on" : "")} onClick={() => setView(k)}>
              {l}
            </button>
          ))}
          <div className="nav-foot mono">
            {BACKEND.mode === "mock" ? "mock engine" : BACKEND.wsUrl}
          </div>
        </nav>

        <main className="main">
          {view === "site" && <SiteView {...csms} />}
          {view === "points" && <PointsView cps={csms.cps} send={csms.send} />}
          {view === "sessions" && <SessionsView txs={csms.txs} />}
          {view === "tariff" && <TariffView tariff={csms.tariff} setTariff={csms.setTariff} />}
          {view === "access" && <AccessView idTags={csms.idTags} />}
          {view === "wire" && <WireView log={csms.log} />}
        </main>
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   STYLE — switchgear panel: pebble-grey enamel, engraved labels, pilot lamps.
   Status colours (green / amber / red) are reserved for status only; indigo
   is the interface accent so nothing decorative ever reads as a lamp.
   ═══════════════════════════════════════════════════════════════════════════ */

const CSS = `
@import url('https://fonts.googleapis.com/css2?family=Barlow+Semi+Condensed:wght@500;600;700&family=IBM+Plex+Mono:wght@400;500;600&display=swap');

.app {
  --ink:#23282A; --ink-2:#5A6266; --ink-3:#868D8F;
  --panel:#CFCFC4; --face:#EDEDE6; --face-2:#E3E3DA; --rule:#B4B5A8; --rule-2:#C6C7BC;
  --indigo:#2F4C86; --indigo-l:#E1E6F0;
  --lamp-green:#1E8A54; --lamp-amber:#C98400; --lamp-red:#B93B18;
  --lamp-off:#9AA39C; --lamp-dead:#7C817C;
  --g-green:rgba(30,138,84,.55); --g-amber:rgba(201,132,0,.5); --g-red:rgba(185,59,24,.6);
  --sans:'Barlow Semi Condensed',ui-sans-serif,system-ui,'Segoe UI',sans-serif;
  --mono:'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;

  background:var(--panel); color:var(--ink); font-family:var(--sans);
  min-height:100vh; font-size:15px; -webkit-font-smoothing:antialiased;
}
.app *{box-sizing:border-box;}
.app button:focus-visible,.app input:focus-visible{outline:2px solid var(--indigo); outline-offset:1px;}
.mono{font-family:var(--mono); font-variant-numeric:tabular-nums; font-size:12.5px;}
.dim{color:var(--ink-3);} .strong{font-weight:600;} .ta-r{text-align:right;}
.row-gap{display:flex; align-items:center; gap:7px;} .wrap{flex-wrap:wrap;}

/* topbar */
.topbar{display:flex; align-items:center; justify-content:space-between; gap:14px; flex-wrap:wrap;
  padding:11px 18px; background:var(--ink); color:var(--face); border-bottom:3px solid #0F1213;}
.brand{display:flex; align-items:center; gap:11px;}
.brand-mark{width:5px; height:30px; background:var(--lamp-green); box-shadow:0 0 9px var(--g-green);}
.brand-n{font-size:17px; font-weight:700; letter-spacing:.14em; text-transform:uppercase;}
.brand-s{font-size:11.5px; letter-spacing:.1em; text-transform:uppercase; color:#9BA3A5;}
.topright{display:flex; align-items:center; gap:10px; flex-wrap:wrap;}
.alarm{font-size:11.5px; font-weight:700; letter-spacing:.1em; text-transform:uppercase;
  background:var(--lamp-red); color:#fff; padding:4px 9px;}
.conn-pill,.simclock{font-size:11.5px; letter-spacing:.09em; text-transform:uppercase; color:#B6BCBD;
  display:flex; align-items:center; gap:6px;}
.simclock{font-family:var(--mono); text-transform:none; letter-spacing:0;}
.x60{background:#3A4144; color:#C9CFD0; padding:1px 5px; font-size:10.5px;}
.dot{width:7px; height:7px; border-radius:50%;}
.dot-ok{background:var(--lamp-green);} .dot-warn{background:var(--lamp-amber);} .dot-bad{background:var(--lamp-red);}

/* layout */
.body{display:flex; align-items:flex-start;}
.nav{width:172px; flex:0 0 172px; padding:16px 0; border-right:1px solid var(--rule); position:sticky; top:0;}
.nav-b{display:block; width:100%; text-align:left; background:none; border:0; cursor:pointer;
  padding:8px 18px; font-family:var(--sans); font-size:13px; font-weight:600; letter-spacing:.1em;
  text-transform:uppercase; color:var(--ink-2); border-left:3px solid transparent;}
.nav-b:hover{color:var(--ink); background:var(--face-2);}
.nav-on{color:var(--indigo); border-left-color:var(--indigo); background:var(--indigo-l);}
.nav-foot{padding:14px 18px 0; color:var(--ink-3); font-size:11px; word-break:break-all;}
.main{flex:1; min-width:0; padding:18px; display:flex; flex-direction:column; gap:14px;}

/* panel */
.panel{background:var(--face); border:1px solid var(--rule); border-radius:2px;}
.panel-hd{display:flex; align-items:flex-start; justify-content:space-between; gap:12px; flex-wrap:wrap;
  padding:10px 14px; border-bottom:1px solid var(--rule-2); background:var(--face-2);}
.panel-ti{font-size:13px; font-weight:700; letter-spacing:.13em; text-transform:uppercase;}
.panel-meta{font-size:12px; color:var(--ink-2); margin-top:2px;}
.panel-bd{padding:14px;}
.eyebrow{font-size:10.5px; font-weight:700; letter-spacing:.16em; text-transform:uppercase; color:var(--ink-3); margin-bottom:7px;}
.note{margin:12px 0 0; padding-top:11px; border-top:1px solid var(--rule-2); font-size:13px; color:var(--ink-2); max-width:62ch;}
.empty{padding:34px 14px; text-align:center; font-size:13.5px; color:var(--ink-2);}

/* lamp — the signature element */
.lamp{display:inline-block; border-radius:50%; flex:0 0 auto;
  background:radial-gradient(circle at 33% 27%, rgba(255,255,255,.92), transparent 44%), var(--lamp);
  box-shadow:inset 0 -1px 3px rgba(0,0,0,.45), 0 0 0 1px rgba(0,0,0,.3), 0 0 9px var(--glow);}
@keyframes lampPulse{0%,100%{filter:brightness(1);}50%{filter:brightness(1.42);}}
.lamp-pulse{animation:lampPulse 1.7s ease-in-out infinite;}
@media (prefers-reduced-motion:reduce){.lamp-pulse{animation:none;}}

/* metrics */
.totals{display:grid; grid-template-columns:repeat(6,1fr); gap:1px; background:var(--rule); border:1px solid var(--rule);}
.totals .metric{background:var(--face); padding:11px 13px;}
.metric-l{font-size:10.5px; font-weight:700; letter-spacing:.14em; text-transform:uppercase; color:var(--ink-3);}
.metric-v{font-family:var(--mono); font-variant-numeric:tabular-nums; font-size:21px; font-weight:500; margin-top:3px; line-height:1.1;}
.metric-u{font-size:12px; color:var(--ink-3); margin-left:3px;}

/* hourly */
.hours{display:flex; align-items:flex-end; gap:3px; height:74px; margin-bottom:17px;}
.hour{flex:1; height:100%; display:flex; flex-direction:column; justify-content:flex-end; position:relative;}
.hour-bar{background:var(--indigo); min-height:1px;}
.hour-t{position:absolute; bottom:-15px; font-family:var(--mono); font-size:10px; color:var(--ink-3);}

/* bays */
.bays{display:grid; grid-template-columns:repeat(auto-fit,minmax(400px,1fr)); gap:14px;}
.hb{font-size:11px; letter-spacing:.1em; text-transform:uppercase; color:var(--ink-2); display:flex; align-items:center; gap:6px;}
.bay-grid{display:grid; gap:10px;}
.conn{border:1px solid var(--rule-2); background:var(--panel); padding:11px;}
.conn-hd{display:flex; align-items:center; gap:10px; margin-bottom:9px;}
.conn-id{font-size:12px; font-weight:700; letter-spacing:.1em; text-transform:uppercase;}
.conn-st{font-size:12.5px; color:var(--ink-2);}
.readout{display:grid; grid-template-columns:repeat(4,1fr); gap:8px;}
.readout .metric-v{font-size:17px;}
.soc-track{height:4px; background:var(--rule); margin:9px 0 8px;}
.soc-fill{height:100%; background:var(--lamp-green);}
.conn-ft,.conn-idle{display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap;}
.conn-idle{min-height:30px;}
.bay-actions{display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap;
  margin-top:12px; padding-top:11px; border-top:1px solid var(--rule-2);}

/* buttons */
.btn{font-family:var(--sans); font-size:12.5px; font-weight:600; letter-spacing:.07em; text-transform:uppercase;
  padding:6px 11px; border:1px solid var(--ink-2); background:var(--face); color:var(--ink); cursor:pointer; border-radius:2px;}
.btn:hover{background:var(--ink); color:var(--face); border-color:var(--ink);}
.btn:disabled{opacity:.4; cursor:not-allowed;}
.btn-sm{padding:4px 9px; font-size:11.5px;}
.btn-warn{border-color:var(--lamp-amber); color:#8A5C00;}
.btn-warn:hover{background:var(--lamp-amber); color:#fff; border-color:var(--lamp-amber);}
.btn-danger{border-color:var(--lamp-red); color:var(--lamp-red);}
.btn-danger:hover{background:var(--lamp-red); color:#fff; border-color:var(--lamp-red);}

/* segmented */
.seg{display:flex; border:1px solid var(--rule);}
.seg-b{font-family:var(--sans); font-size:11.5px; font-weight:600; letter-spacing:.08em; text-transform:uppercase;
  padding:4px 10px; background:var(--face); border:0; border-right:1px solid var(--rule); color:var(--ink-2); cursor:pointer;}
.seg-b:last-child{border-right:0;}
.seg-on{background:var(--indigo); color:#fff;}

/* tables */
.tbl{width:100%; border-collapse:collapse; font-size:13.5px;}
.tbl th{text-align:left; font-size:10.5px; font-weight:700; letter-spacing:.14em; text-transform:uppercase;
  color:var(--ink-3); padding:9px 13px; border-bottom:1px solid var(--rule); background:var(--face-2);}
.tbl td{padding:8px 13px; border-bottom:1px solid var(--rule-2); vertical-align:middle;}
.tbl tbody tr:hover{background:var(--face-2);}
.row-live{background:#E8F0E9;}
.row-live:hover{background:#DFEAE1;}
.tag{font-size:10.5px; font-weight:700; letter-spacing:.1em; text-transform:uppercase; padding:2px 7px; border:1px solid;}
.tag-ok{color:var(--lamp-green); border-color:var(--lamp-green);}
.tag-block{color:var(--lamp-red); border-color:var(--lamp-red);}
.tag-live{color:#fff; background:var(--lamp-green); border-color:var(--lamp-green);}

/* forms */
.fields{display:grid; grid-template-columns:repeat(auto-fit,minmax(230px,1fr)); gap:15px;}
.field{display:block;}
.field-l{display:block; font-size:10.5px; font-weight:700; letter-spacing:.14em; text-transform:uppercase; color:var(--ink-3); margin-bottom:5px;}
.field-h{display:block; font-size:12px; color:var(--ink-2); margin-top:5px; line-height:1.45;}
.inp-w{display:flex; align-items:center; gap:6px; border:1px solid var(--ink-2); background:#fff; padding:5px 9px;}
.inp{border:0; background:none; font-family:var(--mono); font-size:14px; width:100%; min-width:0; color:var(--ink);}
.inp-p,.inp-s{font-family:var(--mono); font-size:12px; color:var(--ink-3); flex:0 0 auto;}
.inp-search{border:1px solid var(--rule); padding:4px 8px; width:150px; background:#fff; font-size:12.5px;}
.example{display:grid; gap:1px; background:var(--rule-2);}
.ex-row{display:flex; justify-content:space-between; gap:12px; background:var(--face); padding:9px 2px; font-size:13.5px;}
.cfg{display:grid; gap:15px;}

/* wire log */
.wire{max-height:560px; overflow-y:auto;}
.wire-row{display:grid; grid-template-columns:74px 62px 92px 1fr auto; gap:10px; align-items:center; width:100%;
  padding:5px 13px; background:none; border:0; border-bottom:1px solid var(--rule-2); cursor:pointer; text-align:left; font-family:var(--sans);}
.wire-row:hover{background:var(--face-2);}
.w-dir{font-family:var(--mono); font-size:10.5px; font-weight:600; padding:1px 5px; text-align:center;}
.w-in{background:var(--indigo-l); color:var(--indigo);}
.w-out{background:#EFE4D8; color:#8A5C00;}
.w-cp,.w-frame{font-family:var(--mono); font-size:12px; color:var(--ink-2); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;}
.w-act{font-size:12px; font-weight:600; letter-spacing:.06em; text-transform:uppercase; color:var(--ink);}
.wire-json{margin:0; padding:11px 13px 13px 87px; background:var(--face-2); border-bottom:1px solid var(--rule-2);
  font-family:var(--mono); font-size:11.5px; line-height:1.55; overflow-x:auto; color:var(--ink-2);}

/* responsive */
@media (max-width:900px){
  .totals{grid-template-columns:repeat(3,1fr);}
  .bays{grid-template-columns:1fr;}
}
@media (max-width:760px){
  .body{flex-direction:column;}
  .nav{width:100%; flex:none; display:flex; overflow-x:auto; padding:0; border-right:0; border-bottom:1px solid var(--rule); position:static;}
  .nav-b{width:auto; white-space:nowrap; padding:10px 14px; border-left:0; border-bottom:3px solid transparent;}
  .nav-on{border-left:0; border-bottom-color:var(--indigo);}
  .nav-foot{display:none;}
  .main{padding:12px;}
  .totals{grid-template-columns:repeat(2,1fr);}
  .readout{grid-template-columns:repeat(2,1fr);}
  .wire-row{grid-template-columns:66px 58px 1fr; }
  .w-cp{display:none;} .w-frame{display:none;}
  .wire-json{padding-left:13px;}
}
`;
