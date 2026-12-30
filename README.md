# MudCharge

Website, operator console and charge station management backend (OCPP 1.6J) for the MudCharge EV charging site at Yelamanchili, NH-16.

```
frontend/   public website (/) and operator console (/#/console) — React + Vite
backend/    CSMS server (OCPP 1.6J, port 9000) and a two-charger simulator — Node.js
```

## Run locally

Needs Node.js 18 or newer. Three terminals:

```bash
# 1 · backend
cd backend
npm install
node server.js             # CSMS on port 9000

# 2 · simulated chargers (until real hardware is connected)
cd backend
node simulate-chargers.js  # SPEED=60 for faster sessions

# 3 · website and console
cd frontend
npm install
npm run dev                # http://localhost:5173
```

On Windows PowerShell, if `npm` is blocked by the execution policy, use `npm.cmd`.

## Configuration

- Website copy, contact details and placeholders: `SITE` at the top of `frontend/src/MudChargeSite.jsx`. Anything in `[square brackets]` must be replaced before going public.
- Console backend address: `BACKEND` at the top of `frontend/src/csms-console.jsx`.
- Known chargers: `KNOWN_CPS` in `backend/server.js`.
- Real charger: set its OCPP backend URL to `ws://<server>:9000/ocpp/<charger-id>`.

Session data and RFID tags are saved to `backend/data/db.json`, which is excluded from git.

## Console sign-in, roles and logs

- First sign-in: `admin` / `admin`. Change it under Settings. While it is unchanged, it only works from the computer running the backend (override: `ALLOW_DEFAULT_PASSWORD_REMOTE=1`).
- Roles: **admin** (prices, users, RFID tags, commands), **operator** (charger commands, logs), **viewer** (read only).
- Logs are in `backend/data/logs/`, one file per day, deleted after 6 months: `audit-*.jsonl` (who did what, machine ID, IP and browser) and `ocpp-*.jsonl` (every charger message).
- Users are stored in `backend/data/db.json` with hashed passwords. Sessions last 8 hours and end when the backend restarts.

## Not production-ready yet

- No TLS: passwords and session tokens travel unencrypted over `http://`. Put the backend behind nginx with HTTPS before using it over a network.
- No charger authentication. Anyone who can reach port 9000 can pose as a charger. Use `wss://` and OCPP Security Profile 1 or 2.
- No payments (UPI), idle-fee billing or GST invoices yet.
