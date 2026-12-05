import type { Review } from "@platform/sdk";

export type BonusRules = { perFiveStar: number; monthlyCap: number; countSurveys: boolean };

export type BonusResult = {
  fiveStarCount: number;
  totalReviews: number;
  avgRating: number;
  uncapped: number;
  amount: number;
  capped: boolean;
  qualifying: Review[];
};

export function calculateBonus(reviews: Review[], rules: BonusRules): BonusResult {
  const counted = rules.countSurveys ? reviews : reviews.filter((r) => r.source !== "internal");
  const qualifying = counted.filter((r) => r.rating === 5);
  const uncapped = qualifying.length * rules.perFiveStar;
  const amount = Math.min(uncapped, rules.monthlyCap);
  const avgRating = counted.length ? counted.reduce((s, r) => s + r.rating, 0) / counted.length : 0;
  return { fiveStarCount: qualifying.length, totalReviews: counted.length, avgRating, uncapped, amount, capped: uncapped > rules.monthlyCap, qualifying };
}

export function rulesFrom(settings: Record<string, string | number | boolean>): BonusRules {
  return {
    perFiveStar: Number(settings.perFiveStar ?? 25),
    monthlyCap: Number(settings.monthlyCap ?? 1000),
    countSurveys: Boolean(settings.countSurveys ?? true),
  };
}

/** Last 6 months ending with the month that contains `dataThrough`. Default = last full month. */
export function monthOptions(dataThrough: string) {
  const [y, m, d] = dataThrough.split("-").map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const opts: { value: string; label: string; from: string; to: string; partial: boolean }[] = [];
  for (let i = 0; i < 6; i++) {
    const dt = new Date(Date.UTC(y, m - 1 - i, 1));
    const yy = dt.getUTCFullYear(), mm = dt.getUTCMonth() + 1;
    const value = `${yy}-${String(mm).padStart(2, "0")}`;
    const end = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
    const partial = i === 0 && d < lastDay;
    opts.push({
      value, partial,
      label: dt.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" }) + (partial ? " (so far)" : ""),
      from: `${value}-01`, to: partial ? dataThrough : `${value}-${String(end).padStart(2, "0")}`,
    });
  }
  const defaultMonth = opts.find((o) => !o.partial)!.value;
  return { opts, defaultMonth };
}

export const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
