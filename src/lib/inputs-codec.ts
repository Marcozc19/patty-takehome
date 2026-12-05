/** URL-safe encoding for a run's inputs (`/apps/12?in=…`). Works in the browser and on the server. */
export function encodeInputs(values: Record<string, unknown>): string {
  const bytes = new TextEncoder().encode(JSON.stringify(values));
  let bin = "";
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeInputs(s: string | null | undefined): Record<string, unknown> | null {
  if (!s) return null;
  try {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
    const json = new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
    const v = JSON.parse(json);
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/** Last full calendar month before the data date ("YYYY-MM"). */
export function lastFullMonth(dataThrough: string): string {
  const [y, m, d] = dataThrough.split("-").map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const dt = new Date(Date.UTC(y, m - 1 - (d < lastDay ? 1 : 0), 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`;
}
