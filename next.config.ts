import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The mini-app compiler uses native/Node tooling at request time; keep it out of the server bundle.
  serverExternalPackages: ["esbuild", "typescript", "postcss", "@tailwindcss/postcss", "@tailwindcss/node", "@tailwindcss/oxide", "lightningcss", "ajv"],
  // Mini-app iframes have an opaque origin, so runtime assets (fonts) need CORS.
  async headers() {
    return [
      { source: "/runtime/:path*", headers: [{ key: "Access-Control-Allow-Origin", value: "*" }] },
      // A sandboxed mini app can still navigate its own frame. frame-src on the embedding pages limits where that frame
      // may go to this origin, so app code can't send data out by loading https://elsewhere/?data=... in itself.
      { source: "/((?!runtime/).*)", headers: [{ key: "Content-Security-Policy", value: "frame-src 'self'" }] },
    ];
  },
  outputFileTracingExcludes: { "*": [".miniapp-builds/**"] },
};

export default nextConfig;
