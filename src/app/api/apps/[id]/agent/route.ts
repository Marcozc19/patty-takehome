import { getCtx } from "@/server/context";
import { client as sql } from "@/db";
import { runAgent, type Action } from "@/server/agent/controller";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300; // Vercel Hobby caps functions at 300 s

/**
 * Builder chat endpoint. POST an action; the response is a Server-Sent Events stream of the session's events
 * (text deltas, steps, plan/ask/connect cards, preview, escalation) ending with `done`.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await getCtx();
  if (ctx.role !== "corporate") return new Response("Only corporate can build apps.", { status: 403 });
  const [app] = await sql`select id from apps where id = ${Number(id)} and tenant_id = ${ctx.tenantId}`;
  if (!app) return new Response("Not found", { status: 404 });

  let action: Action;
  try { action = parseAction(await req.json()); } catch { return new Response("Invalid request", { status: 400 }); }

  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let open = true;
      const send = (e: { type: string; id?: number; payload: Record<string, unknown> }) => {
        if (!open) return;
        try { controller.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`)); } catch { open = false; }
      };
      // A heartbeat every few seconds: the page uses it to tell "still working" apart from "connection lost".
      const ping = setInterval(() => { if (open) try { controller.enqueue(enc.encode(": ping\n\n")); } catch { open = false; } }, 5_000);
      try {
        await runAgent(ctx, app.id, action, send);
      } finally {
        clearInterval(ping);
        if (open) { open = false; controller.close(); }
      }
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", connection: "keep-alive" } });
}

function parseAction(b: Record<string, unknown>): Action {
  const text = typeof b.text === "string" ? b.text : "";
  switch (b.kind) {
    case "message": return { kind: "message", text };
    case "revise_plan": return { kind: "revise_plan", text };
    case "answer": return { kind: "answer", text };
    case "approve_plan": return { kind: "approve_plan" };
    case "preview_error": return { kind: "preview_error", message: String(b.message ?? "") };
    case "continue": return { kind: "continue" };
    default: throw new Error("bad kind");
  }
}
