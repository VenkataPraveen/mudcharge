import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import MudChargeSite from "./MudChargeSite.jsx";
import CsmsConsole from "./csms-console.jsx";

// "/"            → public website
// "/#/console"   → operator console
function Root() {
  const isConsole = () => window.location.hash.startsWith("#/console");
  const [onConsole, setOnConsole] = useState(isConsole);
  useEffect(() => {
    const onChange = () => setOnConsole(isConsole());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  // Jump to the top only when switching between site and console, not for in-page links like #pricing.
  useEffect(() => { window.scrollTo(0, 0); }, [onConsole]);
  return onConsole ? <CsmsConsole /> : <MudChargeSite />;
}

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <Root />
  </StrictMode>
);
