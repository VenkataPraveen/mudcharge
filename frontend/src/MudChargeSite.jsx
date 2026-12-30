import { useEffect, useState } from "react";

/* ═══════════════════════════════════════════════════════════════════════════
   MUDCHARGE — public website
   ───────────────────────────────────────────────────────────────────────────
   Everything a visitor reads lives in SITE below. Items in [square brackets]
   are placeholders: replace them before the site goes public.

   Prices and live bay availability come from the CSMS backend when it is
   running, so the website always shows the same price the chargers bill.
   ═══════════════════════════════════════════════════════════════════════════ */

const SITE = {
  name: "MudCharge",
  place: "Yelamanchili · NH-16",
  phone: "[+91 00000 00000]",
  email: "[hello@mudcharge.in]",
  address: "[Survey no. / landmark], NH-16, Yelamanchili, Anakapalli district, Andhra Pradesh [PIN]",
  mapsUrl: "https://www.google.com/maps/search/?api=1&query=Yelamanchili+NH16", // replace with the exact pin
  hours: "[Open 24 hours]",
  hoursShort: "[24 h]", // short form for the highlights row
  distances: [
    { from: "Visakhapatnam", value: "[00 km]" },
    { from: "Anakapalli", value: "[00 km]" },
    { from: "Tuni", value: "[00 km]" },
  ],
  chargers: { count: 2, kw: 60, connectors: 4, plug: "CCS2" },
  bayNames: ["A1", "A2", "B1", "B2"],
  // Shown only when the backend can't be reached. Keep in step with the CSMS Pricing screen.
  fallbackTariff: { energy: 16.95, gstPct: 18, idle: 5, idleGraceMin: 15 },
  consoleHref: "#/console",
  apiBase: "http://localhost:9000/api", // the CSMS backend; on the server this becomes https://<your-domain>/api
};

const ACTIVITIES = [
  { title: "Mud track", text: "Off-road loops for 4×4s and dirt bikes, graded for first-timers and regulars.", tag: "[Status]", art: "track" },
  { title: "Mountain biking", text: "Marked trails through the hills behind the site, with bikes to hire.", tag: "[Status]", art: "hills" },
  { title: "Zipline", text: "A line over the valley, with harnesses and a trained crew on every run.", tag: "[Status]", art: "sky" },
  { title: "Trail running", text: "Measured routes from a short loop to a long climb, starting at the food park.", tag: "[Status]", art: "dusk" },
];

const FONT_HREF = "https://fonts.googleapis.com/css2?family=Geist:wght@400..700&display=swap";

/* ── live data from the CSMS ─────────────────────────────────────────────── */

function useLiveSite() {
  const [state, setState] = useState({ status: "loading", tariff: null, bays: null });

  useEffect(() => {
    let stop = false;
    const load = async () => {
      try {
        const res = await fetch(`${SITE.apiBase}/state`, { cache: "no-store" });
        if (!res.ok) throw new Error(String(res.status));
        const s = await res.json();
        const bays = s.cps
          .filter((cp) => cp.connected !== false)
          .flatMap((cp) => cp.connectors.map((c) => c.status));
        if (!stop) setState({ status: "live", tariff: s.tariff, bays });
      } catch {
        if (!stop) setState((p) => ({ ...p, status: "offline" }));
      }
    };
    load();
    const iv = setInterval(load, 15000);
    return () => { stop = true; clearInterval(iv); };
  }, []);

  return state;
}

// Loads the typeface once, from <head>.
function useFont() {
  useEffect(() => {
    if (document.getElementById("mc-font")) return;
    const pre = document.createElement("link");
    pre.rel = "preconnect";
    pre.href = "https://fonts.gstatic.com";
    pre.crossOrigin = "";
    const link = document.createElement("link");
    link.id = "mc-font";
    link.rel = "stylesheet";
    link.href = FONT_HREF;
    document.head.append(pre, link);
  }, []);
}

const inclGst = (t) => Math.round(t.energy * (1 + t.gstPct / 100) * 100) / 100;
const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(2));

const BAY_LABEL = {
  Available: "Free", Preparing: "In use", Charging: "Charging", SuspendedEV: "In use",
  SuspendedEVSE: "In use", Finishing: "Finishing", Faulted: "Out of order", Unavailable: "Closed",
};

/* ── small pieces ────────────────────────────────────────────────────────── */

function Logo() {
  return (
    <a href="#top" className="logo" aria-label="MudCharge home">
      <svg width="26" height="26" viewBox="0 0 28 28" aria-hidden="true">
        <rect width="28" height="28" rx="8" fill="#2B2018" />
        <path d="M15.6 5 8.5 15.4h5l-1.3 7.6 7.3-10.6h-5.1L15.6 5Z" fill="#C6F432" />
      </svg>
      <span>MudCharge</span>
    </a>
  );
}

function Btn({ href, children, kind = "primary", external }) {
  return (
    <a className={`btn btn-${kind}`} href={href} {...(external ? { target: "_blank", rel: "noreferrer" } : {})}>
      {children}
    </a>
  );
}

function LivePanel({ live }) {
  const t = live.tariff || SITE.fallbackTariff;
  const online = live.status === "live" && live.bays && live.bays.length > 0;
  const bays = online ? live.bays : Array(SITE.chargers.connectors).fill(null);
  const free = online ? bays.filter((b) => b === "Available").length : null;

  return (
    <div className="panel" aria-live="polite">
      <div className="panel-left">
        <div className="panel-top">
          <span className="panel-place">{SITE.place}</span>
          <span className={"chip " + (online ? "chip-live" : "chip-off")}>
            <span className="chip-dot" />
            {online ? "Live" : live.status === "loading" ? "Checking…" : "Status unavailable"}
          </span>
        </div>
        <div className="panel-big">
          {online ? free : "–"}<span> of {bays.length} bays free</span>
        </div>
      </div>

      <div className="bays" role="list" aria-label="Charging bays">
        {bays.map((b, i) => {
          const isFree = b === "Available";
          const label = b ? BAY_LABEL[b] || "In use" : "—";
          return (
            <div key={i} role="listitem" className={"bay" + (b == null ? "" : isFree ? " bay-free" : b === "Faulted" || b === "Unavailable" ? " bay-off" : " bay-busy")}>
              <span className="bay-name">{SITE.bayNames[i] || `#${i + 1}`}</span>
              <span className="bay-state">{label}</span>
            </div>
          );
        })}
      </div>

      <div className="panel-stats">
        <div><span className="stat-l">Price</span><span className="stat-v">₹{fmt(inclGst(t))}<small>/kWh</small></span></div>
        <div><span className="stat-l">Power</span><span className="stat-v">{SITE.chargers.kw}<small> kW</small></span></div>
        <div><span className="stat-l">Plug</span><span className="stat-v">{SITE.chargers.plug}</span></div>
      </div>
    </div>
  );
}

/* ── page ────────────────────────────────────────────────────────────────── */

export default function MudChargeSite() {
  useFont();
  const live = useLiveSite();
  const t = live.tariff || SITE.fallbackTariff;
  const [menu, setMenu] = useState(false);

  const nav = [
    ["#charging", "Charging"],
    ["#adventure", "Adventure"],
    ["#pricing", "Pricing"],
    ["#visit", "Visit"],
  ];

  return (
    <div className="mc" id="top">
      <style>{CSS}</style>

      <header className="nav">
        <div className="wrap nav-in">
          <Logo />
          <nav className={"nav-links" + (menu ? " open" : "")} aria-label="Main">
            {nav.map(([h, l]) => <a key={h} href={h} onClick={() => setMenu(false)}>{l}</a>)}
            <a className="btn btn-primary btn-sm" href={SITE.consoleHref}>Operator console</a>
          </nav>
          <button className="nav-burger" aria-label="Menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>
            <span /><span />
          </button>
        </div>
      </header>

      <main>
        {/* HERO */}
        <section className="hero">
          <div className="wrap hero-in">
            <span className="kicker"><span className="kicker-dot" />EV fast charging on NH-16</span>
            <h1>Charge up.<br /><span className="mud">Get muddy.</span></h1>
            <p className="hero-sub">
              {SITE.chargers.kw} kW DC charging between Vizag and Chennai, with a food park and outdoor
              adventures to fill the time while your car charges.
            </p>
            <div className="cta-row">
              <Btn href={SITE.mapsUrl} external>Get directions</Btn>
              <Btn href="#pricing" kind="secondary">See pricing</Btn>
            </div>
            <LivePanel live={live} />
          </div>
        </section>

        {/* HIGHLIGHTS */}
        <section className="highlights">
          <div className="wrap hl-grid">
            {[
              [`${SITE.chargers.kw} kW`, "DC power per charger"],
              [`${SITE.chargers.connectors}`, `${SITE.chargers.plug} connectors`],
              [`₹${fmt(inclGst(t))}`, "per kWh, GST included"],
              [SITE.hoursShort, "open every day"],
            ].map(([v, l]) => (
              <div key={l} className="hl">
                <div className="hl-v">{v}</div>
                <div className="hl-l">{l}</div>
              </div>
            ))}
          </div>
        </section>

        {/* CHARGING */}
        <section className="sec sec-dark" id="charging">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow eyebrow-volt">Charging</p>
              <h2>Plug in. Tap. Done.</h2>
              <p className="sec-sub">
                Two DC fast chargers with four CCS2 connectors, built for highway stops. Most cars add
                well over 100 km of range in the time it takes to eat.
              </p>
            </div>
            <div className="steps">
              {[
                ["1", "Plug in", "Park at any free bay and connect the CCS2 cable to your car."],
                ["2", "Start", "Tap your MudCharge RFID card on the charger. UPI payment is coming soon."],
                ["3", "Unplug and go", "Charging stops when you’re done. You pay only for the energy used."],
              ].map(([n, h, p]) => (
                <div key={n} className="step">
                  <span className="step-n">{n}</span>
                  <h3>{h}</h3>
                  <p>{p}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* ADVENTURE */}
        <section className="sec" id="adventure">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">While you charge</p>
              <h2>A stop worth making.</h2>
              <p className="sec-sub">A food park, trails and tracks, right next to the chargers. Stay twenty minutes or the whole day.</p>
            </div>
            <div className="tiles">
              <article className="tile tile-wide">
                <div className="tile-art art-food" aria-hidden="true" />
                <div className="tile-body">
                  <span className="tag">[Status]</span>
                  <h3>Food park</h3>
                  <p>Andhra meals, snacks and coffee, a short walk from every bay.</p>
                </div>
              </article>
              {ACTIVITIES.map((a) => (
                <article key={a.title} className="tile">
                  <div className={"tile-art art-" + a.art} aria-hidden="true" />
                  <div className="tile-body">
                    <span className="tag">{a.tag}</span>
                    <h3>{a.title}</h3>
                    <p>{a.text}</p>
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* PRICING */}
        <section className="sec sec-gray" id="pricing">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">Pricing</p>
              <h2>One simple price.</h2>
              <p className="sec-sub">No membership, no session fee. You pay for the energy your car takes.</p>
            </div>
            <div className="prices">
              <div className="price price-hero">
                <span className="price-l">DC fast charging</span>
                <span className="price-v">₹{fmt(inclGst(t))}<small>/kWh</small></span>
                <span className="price-n">Includes {t.gstPct}% GST · ₹{fmt(t.energy)} before tax</span>
              </div>
              <div className="price">
                <span className="price-l">Idle fee</span>
                <span className="price-v price-v-sm">₹{fmt(t.idle)}<small>/min</small></span>
                <span className="price-n">From {t.idleGraceMin} minutes after charging ends, so the next driver can plug in.</span>
              </div>
              <div className="price">
                <span className="price-l">Typical top-up</span>
                <span className="price-v price-v-sm">₹{Math.round(inclGst(t) * 35)}</span>
                <span className="price-n">For 35 kWh, about 200 km for a mid-size EV.</span>
              </div>
            </div>
            {live.status === "live" && <p className="fine">Prices shown live from our charging system.</p>}
          </div>
        </section>

        {/* VISIT */}
        <section className="sec" id="visit">
          <div className="wrap visit">
            <div>
              <p className="eyebrow">Visit</p>
              <h2>Right on the highway.</h2>
              <p className="sec-sub sec-sub-left">{SITE.address}</p>
              <div className="cta-row cta-left">
                <Btn href={SITE.mapsUrl} external>Open in Maps</Btn>
                <Btn href={`tel:${SITE.phone.replace(/[^\d+]/g, "")}`} kind="secondary">Call us</Btn>
              </div>
            </div>
            <div className="info">
              {SITE.distances.map((d) => (
                <div key={d.from} className="info-row"><span>From {d.from}</span><b>{d.value}</b></div>
              ))}
              <div className="info-row"><span>Hours</span><b>{SITE.hours}</b></div>
              <div className="info-row"><span>Phone</span><b>{SITE.phone}</b></div>
            </div>
          </div>
        </section>
      </main>

      <footer className="foot">
        <div className="wrap">
          <div className="foot-top">
            <Logo />
            <div className="foot-links">
              {nav.map(([h, l]) => <a key={h} href={h}>{l}</a>)}
              <a href={`mailto:${SITE.email.replace(/^\[|\]$/g, "")}`}>Contact</a>
              <a href={SITE.consoleHref}>Operator console</a>
            </div>
          </div>
          <p className="foot-copy">© {new Date().getFullYear()} MudCharge · {SITE.place}</p>
        </div>
      </footer>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   STYLE — Apple-style: white page, light-grey panels, pill buttons, generous
   space. MudCharge colours carry the brand: mud brown, deep brown, logo green,
   and volt used only as a small accent.
   ═══════════════════════════════════════════════════════════════════════════ */

const CSS = `
.mc {
  --bg: #FFFFFF;
  --gray: #F5F5F7;
  --gray-2: #E8E8ED;
  --ink: #1D1D1F;
  --ink-2: #6E6E73;
  --ink-3: #86868B;
  --line: #D2D2D7;
  --mud: #8B5E3C;
  --deep: #2B2018;
  --green: #1F7A43;
  --green-hover: #186636;
  --green-soft: #E7F4EC;
  --volt: #C6F432;
  --font: "Geist", -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, Helvetica, Arial, sans-serif;

  font-family: var(--font);
  color: var(--ink);
  background: var(--bg);
  font-size: 17px;
  line-height: 1.47;
  letter-spacing: -0.011em;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
}
.mc *, .mc *::before, .mc *::after { box-sizing: border-box; }
.mc a { color: inherit; text-decoration: none; }
.mc a:focus-visible, .mc button:focus-visible { outline: 3px solid rgba(31,122,67,.45); outline-offset: 3px; border-radius: 980px; }
.wrap { max-width: 1080px; margin: 0 auto; padding: 0 24px; }

.mc h1, .mc h2, .mc h3 { margin: 0; font-weight: 600; color: var(--ink); }
.mc h1 { font-size: clamp(52px, 8.4vw, 96px); line-height: 1.02; letter-spacing: -0.045em; }
.mc h2 { font-size: clamp(40px, 5.6vw, 64px); line-height: 1.05; letter-spacing: -0.04em; }
.mc h3 { font-size: 22px; line-height: 1.2; letter-spacing: -0.022em; }
.mud { color: var(--mud); }
.eyebrow { font-size: 17px; font-weight: 600; color: var(--mud); margin: 0 0 10px; letter-spacing: -0.01em; }
.eyebrow-volt { color: var(--volt); }
.fine { font-size: 12px; color: var(--ink-3); margin: 24px 0 0; text-align: center; }

/* buttons: soft pills */
.mc .btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  min-height: 48px; padding: 0 26px; border-radius: 980px;
  font-size: 17px; font-weight: 500; letter-spacing: -0.01em; white-space: nowrap;
  transition: background-color .2s ease, transform .15s ease, box-shadow .2s ease;
}
.mc .btn:active { transform: scale(.97); }
.mc .btn-primary { background: var(--green); color: #fff; box-shadow: 0 1px 2px rgba(31,122,67,.25), 0 6px 16px rgba(31,122,67,.18); }
.mc .btn-primary:hover { background: var(--green-hover); }
.mc .btn-secondary { background: var(--gray-2); color: var(--ink); }
.mc .btn-secondary:hover { background: #DCDCE1; }
.mc .btn-sm { min-height: 32px; padding: 0 16px; font-size: 14px; box-shadow: none; }
.cta-row { display: flex; flex-wrap: wrap; gap: 14px; justify-content: center; margin-top: 36px; }
.cta-left { justify-content: flex-start; }

/* nav */
.nav { position: sticky; top: 0; z-index: 20; background: rgba(255,255,255,.8);
  backdrop-filter: saturate(180%) blur(20px); -webkit-backdrop-filter: saturate(180%) blur(20px);
  border-bottom: 1px solid rgba(0,0,0,.08); }
.nav-in { height: 56px; display: flex; align-items: center; justify-content: space-between; }
.logo { display: inline-flex; align-items: center; gap: 9px; font-weight: 600; font-size: 19px; letter-spacing: -0.03em; }
.nav-links { display: flex; align-items: center; gap: 30px; font-size: 14px; }
.nav-links > a:not(.btn) { color: rgba(29,29,31,.8); transition: color .2s; }
.nav-links > a:not(.btn):hover { color: var(--ink); }
.nav-burger { display: none; background: none; border: 0; width: 40px; height: 40px; cursor: pointer; padding: 0; border-radius: 12px; }
.nav-burger span { display: block; width: 18px; height: 1.5px; background: var(--ink); margin: 5px auto; border-radius: 2px; }

/* hero */
.hero { padding: 104px 0 72px; text-align: center;
  background: radial-gradient(900px 420px at 50% -60px, rgba(198,244,50,.18), transparent 70%), var(--bg); }
.hero-in { display: flex; flex-direction: column; align-items: center; }
.kicker { display: inline-flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 500; color: var(--ink);
  background: var(--gray); padding: 7px 14px; border-radius: 980px; margin-bottom: 28px; }
.kicker-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--green); }
.hero-sub { font-size: clamp(19px, 2.2vw, 24px); line-height: 1.4; letter-spacing: -0.02em; color: var(--ink-2);
  max-width: 640px; margin: 28px auto 0; }

/* live panel */
.panel { width: 100%; margin-top: 72px; text-align: left;
  display: grid; grid-template-columns: 1.1fr 1.3fr 1fr; gap: 32px; align-items: center;
  background: var(--gray); border-radius: 32px; padding: 32px 36px; }
.panel-top { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.panel-place { font-size: 14px; font-weight: 500; color: var(--ink-2); }
.chip { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 500; padding: 4px 10px; border-radius: 980px; }
.chip-live { background: var(--green-soft); color: var(--green); }
.chip-off { background: var(--gray-2); color: var(--ink-2); }
.chip-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.chip-live .chip-dot { animation: pulse 2s ease-in-out infinite; }
@keyframes pulse { 50% { opacity: .3; } }
@media (prefers-reduced-motion: reduce) { .chip-live .chip-dot { animation: none; } }
.panel-big { font-size: 56px; font-weight: 600; letter-spacing: -0.05em; line-height: 1; margin-top: 18px; }
.panel-big span { font-size: 17px; font-weight: 500; letter-spacing: -0.01em; color: var(--ink-2); margin-left: 8px; }
.bays { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; }
.bay { background: #fff; border-radius: 18px; padding: 14px 14px 15px; display: flex; flex-direction: column; gap: 6px;
  box-shadow: 0 1px 2px rgba(0,0,0,.04), 0 4px 14px rgba(0,0,0,.04); --dot: var(--line); }
.bay-free { --dot: var(--green); }
.bay-busy { --dot: var(--mud); }
.bay-off { --dot: #B23A1E; }
.bay-name { display: flex; align-items: center; gap: 7px; }
.bay-name::before { content: ""; width: 8px; height: 8px; border-radius: 50%; background: var(--dot); flex: none; }
.bay-state { white-space: nowrap; }
.bay-name { font-size: 13px; color: var(--ink-3); font-weight: 500; }
.bay-state { font-size: 15px; font-weight: 600; letter-spacing: -0.015em; }
.bay-free .bay-state { color: var(--green); }
.panel-stats { display: grid; grid-template-columns: repeat(3, auto); justify-content: end; gap: 28px; }
.stat-l { display: block; font-size: 13px; color: var(--ink-3); margin-bottom: 2px; }
.stat-v { font-size: 22px; font-weight: 600; letter-spacing: -0.03em; white-space: nowrap; }
.stat-v small { font-size: 14px; color: var(--ink-3); font-weight: 500; letter-spacing: -0.01em; }

/* highlights */
.highlights { padding: 8px 0 104px; }
.hl-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; }
.hl { background: var(--bg); border: 1px solid var(--gray-2); border-radius: 24px; padding: 28px 24px; text-align: center; }
.hl-v { font-size: 36px; font-weight: 600; letter-spacing: -0.045em; line-height: 1.1; }
.hl-l { font-size: 14px; color: var(--ink-2); margin-top: 6px; }

/* sections */
.sec { padding: 120px 0; }
.sec-gray { background: var(--gray); }
.sec-dark { background: var(--deep); }
.sec-dark h2, .sec-dark h3 { color: #F5F1EA; }
.sec-head { text-align: center; max-width: 720px; margin: 0 auto 64px; }
.sec-sub { font-size: clamp(19px, 2vw, 21px); line-height: 1.42; letter-spacing: -0.02em; color: var(--ink-2); margin: 18px 0 0; }
.sec-dark .sec-sub { color: #BEB3A6; }
.sec-sub-left { max-width: 520px; }

/* steps */
.steps { display: grid; grid-template-columns: repeat(3, 1fr); gap: 20px; }
.step { background: rgba(255,255,255,.06); border-radius: 28px; padding: 34px 30px 36px; }
.step-n { display: inline-grid; place-items: center; width: 40px; height: 40px; border-radius: 50%; background: var(--volt);
  color: var(--deep); font-weight: 600; font-size: 17px; margin-bottom: 26px; }
.step p { color: #BEB3A6; margin: 10px 0 0; font-size: 17px; }

/* tiles */
.tiles { display: grid; grid-template-columns: repeat(2, 1fr); gap: 20px; }
.tile { background: var(--gray); border-radius: 28px; overflow: hidden; transition: transform .35s cubic-bezier(.2,.8,.2,1); }
.tile:hover { transform: scale(1.012); }
.tile-wide { grid-column: span 2; display: grid; grid-template-columns: 1.25fr 1fr; align-items: stretch; }
.tile-art { height: 220px; }
.tile-wide .tile-art { height: 100%; min-height: 300px; }
.tile-body { padding: 28px 30px 34px; display: flex; flex-direction: column; justify-content: center; }
.tile-body p { color: var(--ink-2); margin: 10px 0 0; }
.tag { align-self: flex-start; font-size: 12px; font-weight: 600; color: var(--mud); background: #F1E8E0; padding: 4px 10px; border-radius: 980px; margin-bottom: 14px; }
.art-food { background: radial-gradient(60% 80% at 28% 35%, rgba(240,178,120,.65), transparent 70%),
  radial-gradient(45% 55% at 80% 78%, rgba(198,244,50,.22), transparent 70%), linear-gradient(140deg, #9A6A45, #4E3321); }
.art-track { background: radial-gradient(120% 80% at 50% 120%, #5A3B24 0 40%, transparent 41%), repeating-linear-gradient(-18deg, #8B5E3C 0 26px, #7A5133 26px 52px); }
.art-hills { background: radial-gradient(130% 90% at 65% 135%, #1F7A43 0 52%, transparent 53%),
  radial-gradient(90% 75% at 10% 125%, #2E9354 0 45%, transparent 46%), linear-gradient(#E3EFE3, #F5F8F0); }
.art-sky { background: linear-gradient(168deg, transparent 49%, #2B2018 49.4% 50.2%, transparent 50.6%), linear-gradient(#C8DFEA, #F2F6F7); }
.art-dusk { background: radial-gradient(120% 70% at 50% 120%, #2B2018 0 45%, transparent 46%),
  radial-gradient(80% 60% at 75% 20%, rgba(198,244,50,.28), transparent 70%), linear-gradient(170deg, #6B4A33, #3A2A1F); }

/* pricing */
.prices { display: grid; grid-template-columns: 1.35fr 1fr 1fr; gap: 20px; }
.price { background: #fff; border-radius: 28px; padding: 34px; display: flex; flex-direction: column; gap: 14px; }
.price-hero { background: var(--deep); }
.price-l { font-size: 15px; font-weight: 600; color: var(--ink-2); }
.price-hero .price-l { color: var(--volt); }
.price-v { font-size: 76px; font-weight: 600; letter-spacing: -0.055em; line-height: 1; color: var(--ink); }
.price-hero .price-v { color: #F5F1EA; }
.price-v small { font-size: 21px; font-weight: 500; letter-spacing: -0.02em; margin-left: 4px; opacity: .65; }
.price-v-sm { font-size: 52px; }
.price-n { font-size: 15px; color: var(--ink-2); line-height: 1.45; }
.price-hero .price-n { color: #BEB3A6; }

/* visit */
.visit { display: grid; grid-template-columns: 1.1fr .9fr; gap: 64px; align-items: center; }
.info { background: var(--gray); border-radius: 28px; padding: 8px 30px; }
.info-row { display: flex; justify-content: space-between; gap: 16px; padding: 19px 0; font-size: 16px; color: var(--ink-2); }
.info-row + .info-row { border-top: 1px solid var(--gray-2); }
.info-row b { color: var(--ink); font-weight: 500; text-align: right; }

/* footer */
.foot { background: var(--gray); padding: 40px 0 36px; font-size: 13px; color: var(--ink-2); }
.foot-top { display: flex; justify-content: space-between; align-items: center; gap: 24px; flex-wrap: wrap;
  padding-bottom: 22px; border-bottom: 1px solid var(--line); }
.foot-links { display: flex; flex-wrap: wrap; gap: 8px 24px; }
.foot-links a:hover { color: var(--ink); text-decoration: underline; }
.foot-copy { margin: 18px 0 0; font-size: 12px; color: var(--ink-3); }

/* responsive */
@media (max-width: 960px) {
  .panel { grid-template-columns: 1fr; gap: 24px; padding: 28px; }
  .panel-stats { justify-content: start; }
  .hl-grid { grid-template-columns: repeat(2, 1fr); }
  .steps, .prices { grid-template-columns: 1fr; }
  .visit { grid-template-columns: 1fr; gap: 40px; }
  .sec { padding: 88px 0; }
}
@media (max-width: 720px) {
  .hero { padding: 72px 0 56px; }
  .nav-burger { display: block; }
  .nav-links { display: none; position: absolute; top: 56px; left: 0; right: 0; flex-direction: column; align-items: stretch;
    gap: 0; padding: 8px 24px 24px; background: rgba(255,255,255,.97); border-bottom: 1px solid rgba(0,0,0,.08); font-size: 17px; }
  .nav-links.open { display: flex; }
  .nav-links > a:not(.btn) { padding: 13px 0; border-bottom: 1px solid var(--gray-2); }
  .nav-links .btn { margin-top: 16px; min-height: 44px; font-size: 16px; }
  .bays { grid-template-columns: repeat(2, 1fr); }
  .tiles { grid-template-columns: 1fr; }
  .tile-wide { grid-column: auto; grid-template-columns: 1fr; }
  .tile-wide .tile-art { min-height: 220px; }
  .panel-big { font-size: 48px; }
  .price-v { font-size: 64px; }
  .cta-row .btn { flex: 1 1 auto; }
}
`;
