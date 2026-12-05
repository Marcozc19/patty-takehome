import "server-only";
import { cache } from "react";
import { client as sql } from "@/db";

export type Period = {
  start: string; // inclusive YYYY-MM-DD (Monday)
  end: string; // exclusive (Monday after last full week)
  prevStart: string;
  prevEnd: string;
  days: number;
  label: string;
  asOf: string; // latest day with POS data
};

const fmt = (d: string) => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const add = (d: string, n: number) => new Date(new Date(d + "T00:00:00Z").getTime() + n * 86400000).toISOString().slice(0, 10);

/**
 * Restaurant P&Ls are reported in full weeks (Mon–Sun): purchases land weekly, so a
 * rolling 30-day window would misstate food cost. Period = last N complete weeks.
 */
export const getPeriod = cache(async (weeks = 4): Promise<Period> => {
  const [{ max }] = await sql`select max(date)::text as max from daily_location_sales`;
  const asOf: string = max;
  const dow = new Date(asOf + "T00:00:00Z").getUTCDay(); // 0=Sun
  // end = the Monday after the last complete Sunday
  const end = dow === 0 ? add(asOf, 1) : add(asOf, -((dow + 6) % 7));
  const days = weeks * 7;
  const start = add(end, -days);
  return {
    start, end, prevStart: add(start, -days), prevEnd: start, days, asOf,
    label: `${fmt(start)} – ${fmt(add(end, -1))}, the last ${weeks} full weeks`,
  };
});

export { add as addDays };
