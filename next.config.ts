import type { NextConfig } from "next";

/**
 * The builder compiles mini apps at request time (esbuild, TypeScript, Tailwind). Those tools read files that the
 * server bundle doesn't reference in code, so a serverless deployment has to be told to ship them with the builder route:
 * the shared UI source and theme, type definitions for everything a mini app may import, TypeScript's own lib files,
 * Tailwind's CSS, and the Linux builds of the native tools.
 */
const typed = ["recharts", "lucide-react", "date-fns", "react-leaflet", "@react-leaflet/core", "radix-ui", "@radix-ui/*", "class-variance-authority", "clsx", "tailwind-merge", "csstype", "@floating-ui/*"];
const compilerFiles = [
  "src/components/ui/**", "src/lib/utils.ts", "src/runtime/sdk-types.d.ts", "src/styles/theme.css", "src/server/agent/prompt-skeleton.md",
  "node_modules/typescript/lib/lib*.d.ts",
  "node_modules/@types/**",
  ...typed.flatMap((p) => [`node_modules/${p}/**/*.d.ts`, `node_modules/${p}/**/*.d.cts`, `node_modules/${p}/**/*.d.mts`, `node_modules/${p}/**/package.json`]),
  "node_modules/tailwindcss/**",
  "node_modules/@tailwindcss/oxide-linux-x64-gnu/**", "node_modules/lightningcss-linux-x64-gnu/**", "node_modules/@esbuild/linux-x64/**",
];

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
  outputFileTracingIncludes: { "/api/apps/*/agent": compilerFiles },
};

export default nextConfig;
