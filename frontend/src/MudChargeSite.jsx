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
  phone: "+91 99864 32345",
  email: "venkatapraveen248@gmail.com",
  address: "Yelamanchili, Anakapalli district, Andhra Pradesh 531055",
  mapsUrl: "https://www.google.com/maps/search/?api=1&query=Yelamanchili+NH16", // replace with the exact pin
  hours: "Open 24 hours",
  hoursShort: "24 h", // short form for the highlights row
  locationLine: "500 m off NH-16 · 2 km from Yelamanchili town centre",
  distances: [
    { from: "NH-16", value: "500 m" },
    { from: "Yelamanchili town centre", value: "2 km" },
  ],
  // Pictures live in frontend/public/images. They are concept images: replace with real photos once built.
  images: {
    entrance: "/images/entrance.jpg",
    mudpark: "/images/mud-park.jpg",
    food: "/images/food-park.jpg",
    wash: "/images/wash-area.jpg",
    kids: "/images/kids-play.jpg",
    trail: "/images/trail-running.jpg",
    temple: "/images/shiva-temple.jpg",
  },
  // SAMPLE prices for the mud park: confirm before launch.
  mudPrices: [
    { item: "Entry, adult", price: 199, note: "Includes the food park and trails" },
    { item: "Entry, child (3–12)", price: 99, note: "Under 3 free" },
    { item: "Mud obstacle course", price: 399, note: "Per person, safety briefing included" },
    { item: "Kids’ mud play", price: 149, note: "Ages 3–12, with a parent nearby" },
    { item: "Wash and dry pass", price: 149, note: "Free with the mud obstacle course" },
  ],
  chargeDiscount: "20% off entry when you charge with us",
  chargers: { count: 2, kw: 60, connectors: 4, plug: "CCS2" },
  bayNames: ["A1", "A2", "B1", "B2"],
  // Shown only when the backend can't be reached. Keep in step with the CSMS Pricing screen.
  fallbackTariff: { energy: 16.95, gstPct: 18, idle: 5, idleGraceMin: 15 },
  consoleHref: "#/console",
  // The CSMS backend. A public build has none until VITE_API_BASE is set (e.g. https://api.mudcharge.com/api),
  // and then the live bay card is hidden.
  apiBase: import.meta.env.VITE_API_BASE || (import.meta.env.DEV ? "http://localhost:9000/api" : ""),
};

const MUD_ZONES = [
  ["Rope climbs", "Haul yourself up the red-earth slopes, one grip at a time."],
  ["Splash pits", "Wade and run through muddy water for the big moment."],
  ["Log hurdles", "Step, balance and duck your way along the course."],
  ["Shaded hut", "A place for the rest of the group to sit and cheer."],
];

const WASH_FEATURES = [
  ["Mud-rinse station", "Hose down feet, shoes and gear before you go in."],
  ["Private hot showers", "Individual rain-shower cubicles, cleaned after every use."],
  ["Changing rooms and lockers", "Lockable storage for your phone, keys and clean clothes."],
  ["Fresh towels and dryers", "Towels handed out at the door, hair dryers to finish."],
];

const FACILITIES = [
  { key: "kids", title: "Kids’ play area", text: "Sand and mud play, a water channel, a slide and splash pools, within sight of shaded seating." },
  { key: "trail", title: "Trail running", text: "Measured routes from a short loop to a long climb through the hills, starting at the food park." },
];

const FONT_HREF = "https://fonts.googleapis.com/css2?family=Geist:wght@400..700&display=swap";

/* ── live data from the CSMS ─────────────────────────────────────────────── */

function useLiveSite() {
  const [state, setState] = useState({ status: "loading", tariff: null, bays: null });

  useEffect(() => {
    if (!SITE.apiBase) return;
    let stop = false;
    const load = async () => {
      try {
        const res = await fetch(`${SITE.apiBase}/public`, { cache: "no-store" });
        if (!res.ok) throw new Error(String(res.status));
        const s = await res.json();
        const bays = s.cps
          .filter((cp) => cp.connected !== false)
          .flatMap((cp) => cp.connectors.map((c) => c.status));
        if (!stop) setState({ status: "live", tariff: { ...s.tariff, energy: s.currentRate }, bays });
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

function Photo({ src, alt, className = "" }) {
  return <img className={`photo ${className}`} src={src} alt={alt} loading="lazy" />;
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
    ["#mudpark", "Mud park"],
    ["#facilities", "Facilities"],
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
            {import.meta.env.DEV && <a className="btn btn-primary btn-sm" href={SITE.consoleHref}>Operator console</a>}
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
              {SITE.chargers.kw} kW DC charging just off NH-16, with a mud park, a food park and a proper
              place to wash up, all while your car charges.
            </p>
            <div className="cta-row">
              <Btn href={SITE.mapsUrl} external>Get directions</Btn>
              <Btn href="#pricing" kind="secondary">See pricing</Btn>
            </div>
            <figure className="hero-photo">
              <img src={SITE.images.entrance} alt="Concept view of the entrance: two EV chargers, the mud park gate and a small Shiva temple" />
              <figcaption>Artist’s impression</figcaption>
            </figure>
            {SITE.apiBase && <LivePanel live={live} />}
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

        {/* MUD PARK */}
        <section className="sec" id="mudpark">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">Mud park</p>
              <h2>Get properly muddy.</h2>
              <p className="sec-sub">An on-foot obstacle course in the red earth, beside the chargers. Run it, climb it, splash through it, then wash it all off.</p>
            </div>
            <figure className="feature">
              <Photo src={SITE.images.mudpark} alt="Adults running a mud obstacle course with rope climbs, splash pits and log hurdles" />
            </figure>
            <div className="zones">
              {MUD_ZONES.map(([h, p]) => (
                <div key={h} className="zone"><h3>{h}</h3><p>{p}</p></div>
              ))}
            </div>
            <div className="wash">
              <div className="wash-photo">
                <Photo src={SITE.images.wash} alt="Wash pavilion with a rinse station, private showers, towels and benches" />
              </div>
              <div className="wash-body">
                <span className="tag">Wash area</span>
                <h3 className="wash-title">From mud to clean in twenty minutes.</h3>
                <p className="wash-sub">A high-end wash pavilion next to the course, so you leave as clean as you arrived.</p>
                <ul className="checks">
                  {WASH_FEATURES.map(([h, p]) => (
                    <li key={h}><span className="check" aria-hidden="true" /><div><b>{h}</b><span>{p}</span></div></li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </section>

        {/* FACILITIES */}
        <section className="sec sec-gray" id="facilities">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">While you charge</p>
              <h2>Something for everyone.</h2>
              <p className="sec-sub">Good food, a place for the kids and trails for the restless. Stay twenty minutes or the whole day.</p>
            </div>
            <div className="tiles">
              <article className="tile tile-wide">
                <Photo src={SITE.images.food} alt="Open-air food park with timber kiosks and shaded seating" className="tile-art" />
                <div className="tile-body">
                  <h3>Food park</h3>
                  <p>Andhra meals, snacks and coffee from a row of food kiosks, with shaded seating a short walk from every bay.</p>
                </div>
              </article>
              {FACILITIES.map((f) => (
                <article key={f.key} className="tile">
                  <Photo src={SITE.images[f.key]} alt={f.title} className="tile-art" />
                  <div className="tile-body"><h3>{f.title}</h3><p>{f.text}</p></div>
                </article>
              ))}
            </div>
            <div className="temple">
              <div className="temple-photo"><Photo src={SITE.images.temple} alt="Small Shiva temple with Nandi at the entrance" /></div>
              <div>
                <h3>A small Shiva temple at the entrance</h3>
                <p>A quiet shrine to stop at on the way in, for a moment of prayer before the road ahead.</p>
              </div>
            </div>
          </div>
        </section>

        {/* PRICING */}
        <section className="sec" id="pricing">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">Pricing</p>
              <h2>Simple, honest prices.</h2>
              <p className="sec-sub">No membership and no session fee for charging. You pay for the energy your car takes.</p>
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
            {live.status === "live" && <p className="fine">Charging prices shown live from our charging system.</p>}
            <div className="mudprice">
              <div className="mudprice-head">
                <div>
                  <span className="price-l">Mud park</span>
                  <h3 className="mudprice-title">Entry and activities</h3>
                </div>
                <span className="chip chip-volt">{SITE.chargeDiscount}</span>
              </div>
              <div className="mudprice-rows">
                {SITE.mudPrices.map((r) => (
                  <div key={r.item} className="mudprice-row">
                    <div><b>{r.item}</b><span>{r.note}</span></div>
                    <span className="mudprice-v">₹{r.price}</span>
                  </div>
                ))}
              </div>
              <p className="fine fine-left">Sample prices, subject to change. GST included.</p>
            </div>
          </div>
        </section>

        {/* VISIT */}
        <section className="sec" id="visit">
          <div className="wrap visit">
            <div>
              <p className="eyebrow">Visit</p>
              <h2>Just off the highway.</h2>
              <p className="sec-sub sec-sub-left"><b className="loc-line">{SITE.locationLine}</b><br />{SITE.address}</p>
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
              {import.meta.env.DEV && <a href={SITE.consoleHref}>Operator console</a>}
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
/* pictures */
.photo { display: block; width: 100%; height: 100%; object-fit: cover; }
.hero-photo { margin: 56px 0 0; width: 100%; }
.hero-photo img { display: block; width: 100%; height: auto; border-radius: 32px; }
.hero-photo figcaption { font-size: 12px; color: var(--ink-3); margin-top: 8px; text-align: right; }
.feature { margin: 0; border-radius: 32px; overflow: hidden; aspect-ratio: 16 / 9; }
.zones { display: grid; grid-template-columns: repeat(4, 1fr); gap: 32px; margin-top: 40px; }
.zone { border-top: 1px solid var(--line); padding-top: 20px; }
.zone h3 { font-size: 19px; }
.zone p { color: var(--ink-2); margin: 8px 0 0; font-size: 16px; }
.wash { display: grid; grid-template-columns: 1.1fr 1fr; margin-top: 96px; background: var(--gray); border-radius: 32px; overflow: hidden; }
.wash-photo { position: relative; min-height: 460px; }
.wash-photo .photo { position: absolute; inset: 0; object-position: 15% center; }
.wash-body { padding: 48px 48px 52px; display: flex; flex-direction: column; justify-content: center; }
.wash-title { font-size: clamp(28px, 3vw, 36px); line-height: 1.12; letter-spacing: -0.035em; }
.wash-sub { color: var(--ink-2); margin: 12px 0 28px; }
.checks { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 18px; }
.checks li { display: flex; gap: 14px; align-items: flex-start; }
.checks b { display: block; font-weight: 600; font-size: 16px; }
.checks span { color: var(--ink-2); font-size: 15px; }
.check { flex: none; width: 24px; height: 24px; border-radius: 50%; background: var(--green); position: relative; margin-top: 1px; }
.check::after { content: ""; position: absolute; left: 8px; top: 5px; width: 6px; height: 11px; border: solid #fff; border-width: 0 2px 2px 0; transform: rotate(45deg); }
.sec-gray .tile { background: #fff; }
.tile .tile-art { height: 260px; }
.tile-wide .tile-art { height: 100%; min-height: 340px; }
.temple { display: grid; grid-template-columns: 260px 1fr; gap: 28px; align-items: center; margin-top: 20px; background: #fff; border-radius: 28px; padding: 18px; }
.temple-photo { height: 180px; border-radius: 18px; overflow: hidden; }
.temple p { color: var(--ink-2); margin: 8px 0 0; }

/* mud park prices */
.mudprice { margin-top: 20px; background: var(--gray); border-radius: 28px; padding: 34px; }
.mudprice-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; flex-wrap: wrap; margin-bottom: 18px; }
.mudprice-title { font-size: 28px; letter-spacing: -0.03em; margin-top: 6px; }
.chip-volt { background: #EEF9C9; color: #3E5200; font-size: 14px; padding: 7px 14px; }
.mudprice-rows { display: grid; grid-template-columns: 1fr 1fr; column-gap: 48px; }
.mudprice-row { display: flex; justify-content: space-between; align-items: center; gap: 16px; padding: 18px 0; border-top: 1px solid var(--line); }
.mudprice-row b { display: block; font-weight: 600; }
.mudprice-row div span { font-size: 14px; color: var(--ink-2); }
.mudprice-v { font-size: 24px; font-weight: 600; letter-spacing: -0.03em; white-space: nowrap; }
.fine-left { text-align: left; margin-top: 16px; }
.loc-line { color: var(--ink); font-weight: 600; }

/* pricing */
.prices { display: grid; grid-template-columns: 1.35fr 1fr 1fr; gap: 20px; }
.price { background: var(--gray); border-radius: 28px; padding: 34px; display: flex; flex-direction: column; gap: 14px; }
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
  .steps, .prices, .wash, .mudprice-rows { grid-template-columns: 1fr; }
  .zones { grid-template-columns: repeat(2, 1fr); }
  .wash-photo { min-height: 300px; }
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
  .tile-wide .tile-art { min-height: 240px; }
  .zones { grid-template-columns: 1fr; gap: 20px; }
  .feature { aspect-ratio: 4 / 3; border-radius: 24px; }
  .hero-photo img { border-radius: 20px; }
  .wash-body { padding: 32px 26px 36px; }
  .temple { grid-template-columns: 1fr; }
  .panel-big { font-size: 48px; }
  .price-v { font-size: 64px; }
  .cta-row .btn { flex: 1 1 auto; }
}
`;
