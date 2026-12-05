/**
 * @platform/sdk implementation, bundled into the runtime host (runs INSIDE the sandboxed iframe).
 * All calls are relayed to the parent window via postMessage; the parent forwards them to the
 * gateway with the app token. The iframe itself has no network access (CSP connect-src 'none').
 */
import { useCallback, useEffect, useRef, useState } from "react";

type Boot = {
  context: Record<string, unknown> & { user: { locationId: number | null } };
  settings: { brand: Record<string, unknown>; byLocation: Record<string, Record<string, unknown>> };
  inputs?: Record<string, unknown>;
};

declare global {
  interface Window { __BOOT__: Boot }
}

let seq = 0;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

window.addEventListener("message", (e) => {
  if (e.source !== window.parent) return;
  const m = e.data;
  if (m && typeof m === "object" && "__rpcResult" in m) {
    const p = pending.get(m.__rpcResult);
    if (!p) return;
    pending.delete(m.__rpcResult);
    if (m.error) p.reject(new Error(m.error));
    else p.resolve(m.result);
  }
});

function call<T>(method: string, params: unknown): Promise<T> {
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    window.parent.postMessage({ __rpc: id, method, params }, "*");
    setTimeout(() => {
      if (pending.has(id)) { pending.delete(id); reject(new Error(`Request timed out: ${method}`)); }
    }, 30000);
  });
}

const boot = window.__BOOT__;
const ownLoc = boot.context.user.locationId;
const resolvedFor = (locationId: number) => ({ ...boot.settings.brand, ...(boot.settings.byLocation[String(locationId)] ?? {}) });

function collection(name: string) {
  return {
    list: (opts?: unknown) => call<unknown[]>("store.list", { collection: name, ...((opts as object) ?? {}) }),
    insert: (data: unknown, opts?: { locationId?: number | null }) => call("store.insert", { collection: name, data, ...(opts ?? {}) }),
    update: (id: number, patch: unknown) => call("store.update", { collection: name, id, patch }),
    remove: (id: number) => call<void>("store.remove", { collection: name, id }),
  };
}

export const platform = {
  context: boot.context,
  data: {
    query: (resource: string, params?: unknown) => call<unknown[]>("data.query", { resource, params: params ?? {} }),
    run: (name: string, params?: unknown) => call<unknown[]>("data.run", { name, params: params ?? {} }),
  },
  store: collection,
  settings: ownLoc ? resolvedFor(ownLoc) : boot.settings.brand,
  settingsFor: resolvedFor,
  inputs: boot.inputs ?? {},
  fetch: (connection: string, req: unknown) => call("fetch", { connection, req }),
  ai: { complete: (req: unknown) => call<{ text: string }>("ai.complete", req) },
};

/** Stable key for params objects so hooks don't refetch on every render. */
const keyOf = (v: unknown) => JSON.stringify(v ?? {});

export function useData(resource: string, params?: unknown) {
  const [state, setState] = useState<{ data: unknown[] | undefined; loading: boolean; error: string | null }>({ data: undefined, loading: true, error: null });
  const [tick, setTick] = useState(0);
  const key = keyOf(params);
  const latest = useRef(0);
  useEffect(() => {
    const run = ++latest.current;
    setState((s) => ({ ...s, loading: true, error: null }));
    platform.data.query(resource, JSON.parse(key))
      .then((data) => run === latest.current && setState({ data, loading: false, error: null }))
      .catch((e: Error) => run === latest.current && setState({ data: undefined, loading: false, error: e.message }));
  }, [resource, key, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { ...state, reload };
}

export function useQuery(name: string, params?: unknown) {
  const [state, setState] = useState<{ data: unknown[] | undefined; loading: boolean; error: string | null }>({ data: undefined, loading: true, error: null });
  const [tick, setTick] = useState(0);
  const key = keyOf(params);
  const latest = useRef(0);
  useEffect(() => {
    const run = ++latest.current;
    setState((s) => ({ ...s, loading: true, error: null }));
    platform.data.run(name, JSON.parse(key))
      .then((data) => run === latest.current && setState({ data, loading: false, error: null }))
      .catch((e: Error) => run === latest.current && setState({ data: undefined, loading: false, error: e.message }));
  }, [name, key, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { ...state, reload };
}

export function useCollection(name: string, opts?: unknown) {
  const [state, setState] = useState<{ records: unknown[]; loading: boolean; error: string | null }>({ records: [], loading: true, error: null });
  const [tick, setTick] = useState(0);
  const key = keyOf(opts);
  const col = useRef(collection(name)).current;
  useEffect(() => {
    let live = true;
    col.list(JSON.parse(key))
      .then((records) => live && setState({ records, loading: false, error: null }))
      .catch((e: Error) => live && setState({ records: [], loading: false, error: e.message }));
    return () => { live = false; };
  }, [col, key, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { ...state, reload, collection: col };
}
