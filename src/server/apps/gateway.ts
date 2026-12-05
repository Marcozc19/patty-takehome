import "server-only";
import { client as sql } from "@/db";
import { ctxForUser } from "../context";
import { parseManifest, type Manifest } from "./manifest";
import { verifyAppToken } from "./token";
import { resources, GatewayError } from "./resources";
import { store } from "./store";
import { proxyFetch } from "./connections";
import { aiComplete } from "./ai";
import { noteCall } from "./runs";
import { runQuery } from "./queries";

/**
 * The App Gateway: the single door between a sandboxed mini app and everything else.
 *   verify token → rebuild the user's ctx → check the call against the approved manifest → execute.
 */
type VersionInfo = { id: number; appId: number; tenantId: number; number: number; manifest: Manifest };
const versionCache = new Map<number, VersionInfo>();

export async function loadVersion(versionId: number): Promise<VersionInfo | null> {
  const hit = versionCache.get(versionId);
  if (hit) return hit;
  const [v] = await sql`select id, app_id, tenant_id, number, manifest from app_versions where id = ${versionId}`;
  if (!v) return null;
  const info = { id: v.id, appId: v.app_id, tenantId: v.tenant_id, number: v.number, manifest: parseManifest(v.manifest) };
  versionCache.set(versionId, info); // versions are immutable, so caching is safe
  return info;
}

/** Every call is counted on the run it belongs to (run history), whether it worked or not. */
export async function handleRpc(rawToken: string | null, method: string, params: Record<string, unknown>, sessionUserId: number) {
  try {
    const result = await dispatch(rawToken, method, params, sessionUserId);
    await noteCall(rawToken, null);
    return result;
  } catch (e) {
    await noteCall(rawToken, e instanceof GatewayError ? e.message : "Something went wrong on the platform.");
    throw e;
  }
}

async function dispatch(rawToken: string | null, method: string, params: Record<string, unknown>, sessionUserId: number) {
  const token = verifyAppToken(rawToken);
  if (!token) throw new GatewayError("Session expired. Reload the app.");
  if (token.actor !== sessionUserId) throw new GatewayError("This app session belongs to a different sign-in. Reload the page.");
  let version = await loadVersion(token.versionId);
  if (version && (version.appId !== token.appId || version.tenantId !== token.tenantId)) {
    versionCache.delete(token.versionId); // stale cache (e.g. database re-seeded); re-read once
    version = await loadVersion(token.versionId);
  }
  if (!version || version.appId !== token.appId || version.tenantId !== token.tenantId) throw new GatewayError("Unknown app version.");
  const ctx = await ctxForUser(token.sub);
  if (!ctx || ctx.tenantId !== token.tenantId) throw new GatewayError("User not found.");
  const m = version.manifest;
  const scope = { ctx, appId: version.appId, versionKey: String(version.id), manifest: m, test: token.preview };

  switch (method) {
    case "data.query": {
      const resource = String(params.resource);
      if (resource !== "locations" && !m.data.includes(resource as Manifest["data"][number]))
        throw new GatewayError(`This app isn't approved to read "${resource}". Approved: ${["locations", ...m.data].join(", ")}.`);
      const fn = resources[resource];
      if (!fn) throw new GatewayError(`Unknown resource "${resource}".`);
      return fn(ctx, (params.params as Record<string, unknown>) ?? {});
    }
    case "data.run": {
      // The app names one of its own stored queries; the SQL comes from the saved app version, never from the app.
      const q = m.queries.find((x) => x.name === String(params.name));
      if (!q) throw new GatewayError(`This app has no query called "${String(params.name)}". Its queries: ${m.queries.map((x) => x.name).join(", ") || "none"}.`);
      return runQuery(ctx, q, (params.params as Record<string, unknown>) ?? {});
    }
    case "store.list": return store.list(scope, params as never);
    // In a preview (also under "View as") these save test data only: see store.ts.
    case "store.insert": return store.insert(scope, params as never);
    case "store.update": return store.update(scope, params as never);
    case "store.remove": return store.remove(scope, params as never);
    case "fetch": {
      const conn = String(params.connection);
      if (!m.connections.includes(conn as Manifest["connections"][number]))
        throw new GatewayError(`This app isn't approved to use "${conn}".`);
      return proxyFetch(ctx, version.appId, conn, params.req as never, { draft: token.preview });
    }
    case "ai.complete": {
      if (!m.ai) throw new GatewayError("This app isn't approved to use AI.");
      return aiComplete(ctx, version.appId, m, params as never);
    }
    default:
      throw new GatewayError(`Unknown method "${method}".`);
  }
}
