// Sign-in, audit log and settings screens of the operator console.
import { useCallback, useEffect, useState } from "react";
import { BACKEND, Panel, Btn, Field, Empty } from "./csms-console.jsx";

const KEY = "mc-session";

async function call(token, method, path, body) {
  const res = await fetch(BACKEND.restBase + path, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => { throw new Error("Backend unreachable"); });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status });
  return data;
}

export function useAuth() {
  const [s, setS] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem(KEY)) || {}; } catch { return {}; }
  });
  const store = useCallback((next) => {
    setS(next);
    try { sessionStorage.setItem(KEY, JSON.stringify(next)); } catch { /* stays signed in until reload */ }
  }, []);
  const clear = useCallback(() => store({}), [store]);
  return {
    token: s.token,
    user: s.user,
    clear,
    setUser: (user) => store({ token: s.token, user }),
    login: async (username, password) => store(await call(null, "POST", "/login", { username, password })),
    logout: async () => { await call(s.token, "POST", "/logout").catch(() => {}); clear(); },
    api: async (method, path, body) => {
      try { return await call(s.token, method, path, body); }
      catch (e) { if (e.status === 401) clear(); throw e; }
    },
  };
}

const Text = ({ value, onChange, type = "text", ...rest }) => (
  <div className="inp-w"><input className="inp" type={type} value={value} onChange={(e) => onChange(e.target.value)} {...rest} /></div>
);

export function LoginScreen({ session }) {
  const [u, setU] = useState("");
  const [p, setP] = useState("");
  const [error, setError] = useState("");
  const submit = (e) => { e.preventDefault(); setError(""); session.login(u.trim(), p).catch((x) => setError(x.message)); };
  return (
    <form className="login" onSubmit={submit}>
      <Panel title="MudCharge console" meta="Sign in to continue">
        <div className="cfg">
          <Field label="Username"><Text value={u} onChange={setU} autoComplete="username" autoFocus /></Field>
          <Field label="Password"><Text value={p} onChange={setP} type="password" autoComplete="current-password" /></Field>
          {error && <div className="err" role="alert">{error}</div>}
          <button className="btn" type="submit">Sign in</button>
          <a href="#/">Back to website</a>
        </div>
      </Panel>
    </form>
  );
}

/* ── audit log ───────────────────────────────────────────────────────────── */

const today = () => new Date().toLocaleDateString("en-CA");
const COLS = ["ts", "type", "action", "machineId", "user", "role", "ip", "app", "outcome", "details"];
const csvCell = (v) => {
  let t = v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; // stop spreadsheets running a logged value as a formula
  return `"${t.replace(/"/g, '""')}"`;
};

export function AuditView({ session, machines }) {
  const [f, setF] = useState({ kind: "audit", from: today(), to: today(), machineId: "", q: "" });
  const [rows, setRows] = useState([]);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(null);
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));

  const load = () => {
    const { kind, ...q } = f;
    const params = new URLSearchParams(Object.entries(q).filter(([, v]) => v));
    params.set("limit", "2000");
    session.api("GET", `/logs/${kind}?${params}`)
      .then((d) => { setRows(d.entries); setOpen(null); setError(""); })
      .catch((e) => setError(e.message));
  };
  useEffect(load, [f.kind, f.from, f.to, f.machineId]); // eslint-disable-line react-hooks/exhaustive-deps

  const exportCsv = () => {
    const cols = f.kind === "audit" ? COLS : ["ts", "machineId", "dir", "type", "msgId", "action", "ip", "payload"];
    const text = [cols.join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(","))].join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
    a.download = `mudcharge-${f.kind}-${f.from}-to-${f.to}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <Panel title="Audit log" meta="Kept for 6 months. Times are shown in your local time."
      right={<div className="row-gap"><Btn small onClick={load}>Refresh</Btn><Btn small onClick={exportCsv} disabled={!rows.length}>Export CSV</Btn></div>}>
      <div className="fields">
        <Field label="Log">
          <select className="sel" value={f.kind} onChange={(e) => set("kind")(e.target.value)}>
            <option value="audit">Audit (who did what)</option>
            <option value="ocpp">Detailed (every OCPP frame)</option>
          </select>
        </Field>
        <Field label="Machine ID">
          <select className="sel" value={f.machineId} onChange={(e) => set("machineId")(e.target.value)}>
            <option value="">All</option>
            {machines.map((m) => <option key={m}>{m}</option>)}
          </select>
        </Field>
        <Field label="From"><Text type="date" value={f.from} onChange={set("from")} /></Field>
        <Field label="To"><Text type="date" value={f.to} onChange={set("to")} /></Field>
        <Field label="Search" hint="Press Enter"><Text value={f.q} onChange={set("q")} onKeyDown={(e) => e.key === "Enter" && load()} /></Field>
      </div>
      {error && <p className="err">{error}</p>}
      {rows.length === 0 ? <Empty>No entries for this filter.</Empty> : (
        <div className="scroll">
          <p className="dim">{rows.length} entries, newest first{rows.length === 2000 ? " (limit reached: narrow the dates)" : ""}. Click a row for details.</p>
          <table className="tbl">
            <thead><tr><th>Time</th><th>Action</th><th>Machine ID</th><th>User</th><th>App address</th><th>Outcome</th></tr></thead>
            <tbody>
              {rows.map((r, i) => [
                <tr key={i} onClick={() => setOpen(open === i ? null : i)} style={{ cursor: "pointer" }}>
                  <td className="mono">{new Date(r.ts).toLocaleString("en-GB")}</td>
                  <td>{r.action}</td>
                  <td className="mono">{r.machineId || "—"}</td>
                  <td>{r.user || (r.dir ? (r.dir === "in" ? "CP→CS" : "CS→CP") : "—")}</td>
                  <td className="mono">{r.ip || "—"}</td>
                  <td>{r.outcome || "—"}</td>
                </tr>,
                open === i && <tr key={`${i}-d`}><td colSpan={6}><pre className="wire-json">{JSON.stringify(r, null, 2)}</pre></td></tr>,
              ])}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

/* ── settings ────────────────────────────────────────────────────────────── */

function useSubmit() {
  const [msg, setMsg] = useState(null);
  const run = (promise, done) => promise.then(() => setMsg({ ok: done })).catch((e) => setMsg({ err: e.message }));
  const note = msg && <p className={msg.err ? "err" : "ok"} role="status">{msg.err || msg.ok}</p>;
  return [run, note];
}

const Num = ({ value, onChange, unit, ...rest }) => (
  <div className="inp-w"><input className="inp" type="number" min="0" value={value} onChange={(e) => onChange(e.target.value)} {...rest} />{unit && <span className="inp-s">{unit}</span>}</div>
);

function Pricing({ session, tariff }) {
  const admin = session.user?.role === "admin";
  const [draft, setDraft] = useState(null); // null = show what the backend has
  const [run, note] = useSubmit();
  const t = draft || tariff;
  const set = (k, v) => setDraft({ ...t, [k]: v });
  const setSlot = (i, k, v) => set("slots", t.slots.map((s, j) => (j === i ? { ...s, [k]: v } : s)));
  const num = (v) => (v === "" ? NaN : Number(v));
  const save = () => {
    const body = {
      energy: num(t.energy), idle: num(t.idle), idleGraceMin: num(t.idleGraceMin), gstPct: num(t.gstPct),
      slots: t.slots.map((s) => ({ fromHr: num(s.fromHr), toHr: num(s.toHr), energy: num(s.energy) })),
    };
    run(session.api("PUT", "/tariff", body).then(() => setDraft(null)), "Saved. New sessions use this price.");
  };
  const withGst = (v) => `Driver pays ₹${(v * (1 + t.gstPct / 100)).toFixed(2)}/kWh`;

  return (
    <Panel title="Dynamic pricing" meta={admin ? "Rates are before GST. A running session keeps the rate it started with." : "Only an admin can change prices."}
      right={admin && <div className="row-gap"><Btn small onClick={() => setDraft(null)} disabled={!draft}>Discard</Btn><Btn small onClick={save} disabled={!draft}>Apply price</Btn></div>}>
      <fieldset disabled={!admin} style={{ border: 0, padding: 0, margin: 0 }}>
        <div className="fields">
          <Field label="Standard rate" hint={withGst(t.energy)}><Num step="0.05" unit="₹/kWh" value={t.energy} onChange={(v) => set("energy", v)} /></Field>
          <Field label="Idle fee"><Num step="0.5" unit="₹/min" value={t.idle} onChange={(v) => set("idle", v)} /></Field>
          <Field label="Idle grace period"><Num unit="min" value={t.idleGraceMin} onChange={(v) => set("idleGraceMin", v)} /></Field>
          <Field label="GST"><Num unit="%" value={t.gstPct} onChange={(v) => set("gstPct", v)} /></Field>
        </div>
        <p className="eyebrow" style={{ marginTop: 16 }}>Time-of-day rates (site time)</p>
        {t.slots.map((s, i) => (
          <div key={i} className="fields" style={{ marginBottom: 10 }}>
            <Field label="From hour"><Num max="23" unit=":00" value={s.fromHr} onChange={(v) => setSlot(i, "fromHr", v)} /></Field>
            <Field label="To hour"><Num max="23" unit=":00" value={s.toHr} onChange={(v) => setSlot(i, "toHr", v)} /></Field>
            <Field label="Rate" hint={withGst(s.energy)}><Num step="0.05" unit="₹/kWh" value={s.energy} onChange={(v) => setSlot(i, "energy", v)} /></Field>
            {admin && <div><Btn small tone="danger" onClick={() => set("slots", t.slots.filter((_, j) => j !== i))}>Remove</Btn></div>}
          </div>
        ))}
        {admin && <Btn small onClick={() => set("slots", [...t.slots, { fromHr: 0, toHr: 6, energy: t.energy }])}>Add time slot</Btn>}
      </fieldset>
      {note}
    </Panel>
  );
}

function Password({ session }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [run, note] = useSubmit();
  const save = () => run(session.api("POST", "/password", { current, next }).then((u) => { session.setUser(u); setCurrent(""); setNext(""); }), "Password changed.");
  return (
    <Panel title="My password" meta="At least 8 characters">
      <div className="fields">
        <Field label="Current password"><Text type="password" value={current} onChange={setCurrent} autoComplete="current-password" /></Field>
        <Field label="New password"><Text type="password" value={next} onChange={setNext} autoComplete="new-password" /></Field>
        <div><Btn small onClick={save} disabled={!current || !next}>Change password</Btn></div>
      </div>
      {note}
    </Panel>
  );
}

function Users({ session }) {
  const [users, setUsers] = useState([]);
  const [form, setForm] = useState({ username: "", password: "", role: "operator" });
  const [run, note] = useSubmit();
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));
  useEffect(() => { run(session.api("GET", "/users").then(setUsers), ""); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const add = () => run(session.api("POST", "/users", form).then((u) => { setUsers(u); setForm({ username: "", password: "", role: "operator" }); }), "User added.");
  const remove = (name) => window.confirm(`Remove ${name}?`) && run(session.api("DELETE", `/users/${encodeURIComponent(name)}`).then(setUsers), "User removed.");
  return (
    <Panel title="Users and roles" meta="Admin: everything. Operator: charger commands and logs. Viewer: read only.">
      <table className="tbl">
        <thead><tr><th>Username</th><th>Role</th><th></th></tr></thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.username}>
              <td className="mono strong">{u.username}</td>
              <td>{u.role}</td>
              <td className="ta-r">{u.username !== session.user.username && <Btn small tone="danger" onClick={() => remove(u.username)}>Remove</Btn>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="fields" style={{ marginTop: 14 }}>
        <Field label="New username"><Text value={form.username} onChange={set("username")} autoComplete="off" /></Field>
        <Field label="Password"><Text type="password" value={form.password} onChange={set("password")} autoComplete="new-password" /></Field>
        <Field label="Role">
          <select className="sel" value={form.role} onChange={(e) => set("role")(e.target.value)}>
            <option value="operator">operator</option><option value="viewer">viewer</option><option value="admin">admin</option>
          </select>
        </Field>
        <div><Btn small onClick={add} disabled={!form.username || !form.password}>Add user</Btn></div>
      </div>
      {note}
    </Panel>
  );
}

export function SettingsView({ session, tariff }) {
  if (!session.user) return <Panel title="Settings">Settings need the live backend.</Panel>;
  return (
    <>
      <Pricing session={session} tariff={tariff} />
      {session.user.role === "admin" && <Users session={session} />}
      <Password session={session} />
    </>
  );
}
