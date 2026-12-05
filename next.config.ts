import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The mini-app compiler uses native/Node tooling at request time; keep it out of the server bundle.
  serverExternalPackages: ["esbuild", "typescript", "postcss", "@tailwindcss/postcss", "@tailwindcss/node", "@tailwindcss/oxide", "lightningcss", "ajv"],
  // Mini-app iframes have an opaque origin, so runtime assets (fonts) need CORS.
  async headers() {
    return [{ source: "/runtime/:path*", headers: [{ key: "Access-Control-Allow-Origin", value: "*" }] }];
  },
  outputFileTracingExcludes: { "*": [".miniapp-builds/**"] },
};

export default nextConfig;
