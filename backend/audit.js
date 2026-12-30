// Audit trail and detailed OCPP logs: one JSON line per event, one file per day.
//   data/logs/audit-YYYY-MM-DD.jsonl   logins, operator actions, setting changes, charger events
//   data/logs/ocpp-YYYY-MM-DD.jsonl    every OCPP frame with its full payload (for postmortems)
import fs from "node:fs";
import path from "node:path";

export const RETENTION_MONTHS = 6;

export function createLogs(dir, dayOf) {
  fs.mkdirSync(dir, { recursive: true });

  const write = (kind, entry) => {
    const now = new Date();
    try {
      fs.appendFileSync(path.join(dir, `${kind}-${dayOf(now)}.jsonl`), JSON.stringify({ ts: now.toISOString(), ...entry }) + "\n");
    } catch (e) {
      console.error(`Could not write ${kind} log: ${e.message}`);
    }
  };

  const prune = () => {
    const cutoff = new Date();
    cutoff.setMonth(cutoff.getMonth() - RETENTION_MONTHS);
    const oldest = dayOf(cutoff);
    for (const name of fs.readdirSync(dir)) {
      const m = name.match(/^(audit|ocpp)-(\d{4}-\d{2}-\d{2})\.jsonl$/);
      if (m && m[2] < oldest) fs.unlinkSync(path.join(dir, name));
    }
  };

  // Newest first, between two days (inclusive).
  const read = (kind, { from, to, machineId, type, q, limit = 500 }) => {
    const days = fs.readdirSync(dir)
      .map((n) => n.match(new RegExp(`^${kind}-(\\d{4}-\\d{2}-\\d{2})\\.jsonl$`))?.[1])
      .filter((d) => d && (!from || d >= from) && (!to || d <= to))
      .sort().reverse();
    const out = [];
    for (const day of days) {
      const lines = fs.readFileSync(path.join(dir, `${kind}-${day}.jsonl`), "utf8").split("\n");
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i]) continue;
        let e;
        try { e = JSON.parse(lines[i]); } catch { continue; }
        if (machineId && e.machineId !== machineId) continue;
        if (type && e.type !== type) continue;
        if (q && !lines[i].toLowerCase().includes(q.toLowerCase())) continue;
        out.push(e);
        if (out.length >= limit) return out;
      }
    }
    return out;
  };

  prune();
  setInterval(prune, 6 * 3600 * 1000).unref();
  return { write, read };
}
