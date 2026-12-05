import { randomBytes } from "node:crypto";
import { client as sql } from "@/db";
import { ctxForUser } from "@/server/context";
import { verifyAppToken } from "@/server/apps/token";
import { loadVersion } from "@/server/apps/gateway";
import { resolveSettings } from "@/server/apps/store";
import { getPeriod } from "@/server/period";
import { resolveInputs, inputDefaults } from "@/server/apps/inputs";
import { decodeInputs } from "@/lib/inputs-codec";
import { recordRun } from "@/server/apps/runs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The document loaded inside the mini-app iframe (sandbox="allow-scripts", no allow-same-origin →
 * opaque origin: no platform cookies/storage, can't touch the parent page).
 * CSP: no network at all (connect-src 'none'); scripts only from the runtime host + this nonce;
 * images limited to map tiles. The only way out is postMessage to the parent → gateway.
 */
export async function GET(req: Request, { params }: { params: Promise<{ versionId: string }> }) {
  const { versionId } = await params;
  const url = new URL(req.url);
  const token = verifyAppToken(url.searchParams.get("t"));
  if (!token || token.versionId !== Number(versionId)) return new Response("Session expired. Reload the page.", { status: 403 });

  const version = await loadVersion(token.versionId);
  const ctx = await ctxForUser(token.sub);
  if (!version || !ctx || ctx.tenantId !== token.tenantId) return new Response("Not found", { status: 404 });
  const [row] = await sql`select v.bundle_js, v.bundle_css, v.status, a.name from app_versions v join apps a on a.id = v.app_id where v.id = ${version.id}`;
  if (row.status !== "ready") return new Response("This version didn't build.", { status: 409 });

  const [period, settings, [user]] = await Promise.all([
    getPeriod(), resolveSettings(ctx, version.appId, version.manifest),
    sql`select location_id from users where id = ${ctx.user.id}`,
  ]);
  // Inputs the user chose on the "Use" form. Re-validated here: the iframe URL is not trusted.
  const rawInputs = decodeInputs(url.searchParams.get("i"));
  const resolved = rawInputs ? resolveInputs(ctx, version.manifest, rawInputs, period.asOf) : null;
  if (resolved && !resolved.ok) return new Response("Invalid inputs: " + Object.values(resolved.errors).join(" "), { status: 400 });
  const inputs = resolved?.ok ? resolved.values : inputDefaults(ctx, version.manifest, period.asOf);

  await recordRun(token, url.searchParams.get("t")!, { locationId: user.location_id, inputs });

  const boot = {
    context: {
      user: { id: ctx.user.id, name: ctx.user.name, title: ctx.user.title, role: ctx.role, locationId: user.location_id },
      locations: ctx.locations,
      tenant: { name: ctx.tenant.name, cuisine: ctx.tenant.cuisine },
      dataThrough: period.asOf,
      app: { id: version.appId, name: row.name, version: version.number },
    },
    settings,
    inputs,
  };

  const origin = url.origin;
  const nonce = randomBytes(16).toString("base64");
  const csp = [
    "default-src 'none'",
    `script-src 'nonce-${nonce}' ${origin}/runtime/host.js`,
    `style-src 'unsafe-inline' ${origin}/runtime/`,
    `img-src data: blob: ${origin}/runtime/ https://*.tile.openstreetmap.org https://*.basemaps.cartocdn.com`,
    `font-src ${origin}/runtime/`,
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    `frame-ancestors ${origin}`,
  ].join("; ");

  // Prevent </script> injection from JSON / bundle content.
  const safe = (s: string) => s.replace(/<\/(script)/gi, "<\\/$1");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="${origin}/runtime/leaflet.css">
<style>${row.bundle_css ?? ""}</style>
<style>:root{--brand:${ctx.tenant.accentColor}}html,body{margin:0}body{font-family:"Schibsted Grotesk Variable",ui-sans-serif,system-ui,sans-serif}</style>
</head><body class="bg-transparent text-foreground antialiased"><div id="root"></div>
<script nonce="${nonce}">window.__BOOT__=${safe(JSON.stringify(boot))};</script>
<script src="${origin}/runtime/host.js"></script>
<script nonce="${nonce}">${safe(row.bundle_js ?? "")}</script>
</body></html>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": csp, "cache-control": "no-store" } });
}
