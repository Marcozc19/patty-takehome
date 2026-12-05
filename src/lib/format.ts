export const money = (cents: number, opts: { compact?: boolean; exact?: boolean } = {}) => {
  const d = cents / 100;
  if (opts.compact && Math.abs(d) >= 10000) return `$${(d / 1000).toFixed(Math.abs(d) >= 100000 ? 0 : 1)}k`;
  return d.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: opts.exact ? 2 : 0, minimumFractionDigits: opts.exact ? 2 : 0 });
};
export const pct = (v: number, digits = 1) => `${v.toFixed(digits)}%`;
export const int = (v: number) => Math.round(v).toLocaleString("en-US");
export const delta = (cur: number, prev: number) => (prev ? (100 * (cur - prev)) / Math.abs(prev) : 0);
export const date = (d: Date | string, opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" }) =>
  new Date(d).toLocaleDateString("en-US", { timeZone: "America/Los_Angeles", ...opts });
export const relDays = (d: Date | string, asOf: string) => {
  const days = Math.round((new Date(asOf + "T23:59:00-08:00").getTime() - new Date(d).getTime()) / 86400000);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
};
export const CHANNEL_LABEL: Record<string, string> = { dine_in: "Dine-in", takeout: "Takeout", doordash: "DoorDash", ubereats: "Uber Eats" };
export const DAYPART_LABEL: Record<string, string> = { breakfast: "Breakfast", lunch: "Lunch", afternoon: "Afternoon", dinner: "Dinner", late: "Late night" };

/** Operating targets used for highlighting. */
export const TARGETS = { laborPct: 31, primePct: 58, variancePts: 1.5, rating: 4.2, replyRate: 60 };
