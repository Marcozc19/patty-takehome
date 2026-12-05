"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Parent-side relay for a sandboxed mini app.
 * The iframe can only postMessage us; we forward RPCs to the gateway with the app token and
 * post results back. Messages are accepted only from this iframe's window.
 */
export function AppFrame({ versionId, token, inputs, minHeight = 480, onEvent }: {
  versionId: number; token: string; minHeight?: number; /** encoded inputs (see lib/inputs-codec) */ inputs?: string;
  onEvent?: (e: { type: "ready" | "error" | "rpc"; message?: string; method?: string; ok?: boolean }) => void;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(minHeight);
  const [error, setError] = useState<string | null>(null);
  // The iframe is only added once the relay below is listening. If it were in the server-rendered HTML, the app could
  // start and send its first calls before this component hydrates, and those calls would be lost (they time out).
  const [listening, setListening] = useState(false);
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  useEffect(() => {
    setError(null);
    async function onMessage(e: MessageEvent) {
      const win = ref.current?.contentWindow;
      if (!win || e.source !== win) return;
      const m = e.data;
      if (m?.__event === "resize") setHeight(Math.max(minHeight, Math.min(Number(m.height) + 8, 6000)));
      else if (m?.__event === "error") { setError(String(m.message)); onEventRef.current?.({ type: "error", message: String(m.message) }); }
      else if (m?.__event === "ready") onEventRef.current?.({ type: "ready" });
      else if (typeof m?.__rpc === "number") {
        let reply: { __rpcResult: number; result?: unknown; error?: string };
        try {
          const res = await fetch("/api/apps/rpc", {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
            body: JSON.stringify({ method: m.method, params: m.params }),
          });
          const json = await res.json();
          reply = json.error ? { __rpcResult: m.__rpc, error: json.error } : { __rpcResult: m.__rpc, result: json.result };
        } catch {
          reply = { __rpcResult: m.__rpc, error: "Network error. Check your connection." };
        }
        onEventRef.current?.({ type: "rpc", method: m.method, ok: !reply.error, message: reply.error });
        win.postMessage(reply, "*"); // opaque-origin iframe → "*" is required; source check above guards inbound
      }
    }
    window.addEventListener("message", onMessage);
    setListening(true);
    return () => window.removeEventListener("message", onMessage);
  }, [token, minHeight]);

  return (
    <div className="relative">
      {error && (
        <div className="mb-3 rounded-md border border-destructive/30 bg-[#fde8e6] px-3 py-2 text-[13px] text-destructive" role="alert">
          The app reported an error: {error}
        </div>
      )}
      {!listening && <div style={{ height: minHeight }} aria-hidden />}
      {listening && <iframe
        ref={ref}
        key={`${versionId}:${token}:${inputs ?? ""}`}
        src={`/runtime/v/${versionId}?t=${encodeURIComponent(token)}${inputs ? `&i=${encodeURIComponent(inputs)}` : ""}`}
        sandbox="allow-scripts allow-forms"
        title="Mini app"
        className="block w-full border-0"
        style={{ height }}
      />}
    </div>
  );
}
