import { platform } from "@platform/sdk";
import { monthOptions } from "./lib/bonus";
import { GmView } from "./components/GmView";
import { CorporateView } from "./components/CorporateView";

/**
 * GM Bonus Calculator (type: calculator).
 * The month comes from the platform's input form (manifest `inputs`), so the app opens straight to results.
 * Pattern: result first → how it was calculated → details.
 * Role-aware: GMs see their own store; corporate sees every location and approves payouts.
 */
export default function App() {
  const { user, dataThrough } = platform.context;
  const { opts, defaultMonth } = monthOptions(dataThrough);
  const chosen = typeof platform.inputs.month === "string" ? platform.inputs.month : defaultMonth;
  const selected = opts.find((o) => o.value === chosen) ?? monthFor(chosen, dataThrough);

  return (
    <div className="flex flex-col gap-5">
      {user.role === "corporate" ? <CorporateView month={selected} /> : <GmView month={selected} />}
    </div>
  );
}

/** A month outside the last six (still valid input): build its range by hand. */
function monthFor(value: string, dataThrough: string) {
  const [y, m] = value.split("-").map(Number);
  const end = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const to = `${value}-${String(end).padStart(2, "0")}`;
  const partial = to > dataThrough;
  return {
    value, partial, from: `${value}-01`, to: partial ? dataThrough : to,
    label: new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" }) + (partial ? " (so far)" : ""),
  };
}
