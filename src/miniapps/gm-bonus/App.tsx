import { useState } from "react";
import { platform } from "@platform/sdk";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { monthOptions } from "./lib/bonus";
import { GmView } from "./components/GmView";
import { CorporateView } from "./components/CorporateView";

/**
 * GM Bonus Calculator (type: calculator).
 * Pattern: inputs prefilled with sensible defaults → result first → how it was calculated → details.
 * Role-aware: GMs see their own store; corporate sees every location and approves payouts.
 */
export default function App() {
  const { user, dataThrough } = platform.context;
  const { opts, defaultMonth } = monthOptions(dataThrough);
  const [month, setMonth] = useState(defaultMonth);
  const selected = opts.find((o) => o.value === month)!;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-3">
        <label htmlFor="month" className="text-sm text-muted-foreground">Month</label>
        <Select value={month} onValueChange={setMonth}>
          <SelectTrigger id="month" className="w-56 bg-card"><SelectValue /></SelectTrigger>
          <SelectContent>
            {opts.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      {user.role === "gm" ? <GmView month={selected} /> : <CorporateView month={selected} />}
    </div>
  );
}
