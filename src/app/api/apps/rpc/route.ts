import { NextResponse } from "next/server";
import { handleRpc } from "@/server/apps/gateway";
import { GatewayError } from "@/server/apps/resources";

export const runtime = "nodejs";

/** Gateway endpoint. Called only by the parent-page relay (AppFrame) with the app token. */
export async function POST(req: Request) {
  const token = req.headers.get("authorization")?.replace(/^Bearer /, "") ?? null;
  let body: { method?: string; params?: Record<string, unknown> };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid request." }, { status: 400 }); }
  try {
    const result = await handleRpc(token, String(body.method), body.params ?? {});
    return NextResponse.json({ result });
  } catch (e) {
    if (e instanceof GatewayError) return NextResponse.json({ error: e.message }, { status: 403 });
    console.error("[gateway]", e);
    return NextResponse.json({ error: "Something went wrong on the platform." }, { status: 500 });
  }
}
