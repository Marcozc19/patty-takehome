/**
 * Runtime host: bundled ONCE (scripts/build-runtime.ts → public/runtime/host.js) and loaded in
 * every mini-app iframe. It provides the allowlisted libraries as a module registry; app bundles
 * import from it instead of shipping their own copies (and can't import anything else).
 */
import * as React from "react";
import * as ReactJsxRuntime from "react/jsx-runtime";
import * as ReactDOM from "react-dom";
import { createRoot } from "react-dom/client";
import * as Recharts from "recharts";
import * as Lucide from "lucide-react";
import * as DateFns from "date-fns";
import * as Leaflet from "leaflet";
import * as ReactLeaflet from "react-leaflet";
import * as Utils from "@/lib/utils";
import * as Sdk from "./sdk";
import { UI_MODULES } from "./registry.generated";

// Leaflet's default marker images are served next to the runtime.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
delete (Leaflet.Icon.Default.prototype as any)._getIconUrl;
Leaflet.Icon.Default.mergeOptions({
  iconUrl: "/runtime/images/marker-icon.png",
  iconRetinaUrl: "/runtime/images/marker-icon-2x.png",
  shadowUrl: "/runtime/images/marker-shadow.png",
});

const modules: Record<string, unknown> = {
  react: React,
  "react/jsx-runtime": ReactJsxRuntime,
  "react-dom": ReactDOM,
  recharts: Recharts,
  "lucide-react": Lucide,
  "date-fns": DateFns,
  leaflet: Leaflet,
  "react-leaflet": ReactLeaflet,
  "@/lib/utils": Utils,
  "@platform/sdk": Sdk,
  ...UI_MODULES,
};

const post = (msg: unknown) => window.parent.postMessage(msg, "*");

class ErrorBoundary extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { post({ __event: "error", message: error.message, stack: error.stack?.split("\n").slice(0, 6).join("\n") }); }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div style={{ padding: 24, fontSize: 14 }}>
        <strong>This app hit an error.</strong>
        <p style={{ color: "#6b7772", marginTop: 6 }}>{this.state.error.message}</p>
      </div>
    );
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
(window as any).__modules = modules;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(window as any).__platform_mount = (App: React.ComponentType) => {
  createRoot(document.getElementById("root")!).render(<ErrorBoundary><App /></ErrorBoundary>);
  post({ __event: "ready" });
};

window.addEventListener("error", (e) => post({ __event: "error", message: e.message }));
window.addEventListener("unhandledrejection", (e) => post({ __event: "error", message: String(e.reason?.message ?? e.reason) }));

// Report height so the parent can size the iframe to its content.
new ResizeObserver(() => post({ __event: "resize", height: document.documentElement.scrollHeight }))
  .observe(document.documentElement);
