/**
 * Mini-app compiler: source files → { js, css } or a list of errors the agent can fix.
 *  1. Import policy — only allowlisted modules (served by the runtime host) or relative files.
 *  2. Typecheck against the real SDK + shadcn types (catches most LLM mistakes before runtime).
 *  3. esbuild bundle (IIFE); allowlisted imports resolve to the host's module registry.
 *  4. Tailwind CSS generated for exactly the classes the app + shared UI use, with the shared theme.
 * Used by the agent's `build` tool and by seed scripts. Pure Node; no Next.js dependencies.
 */
import { build, type Plugin } from "esbuild";
import ts from "typescript";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readdirSync } from "node:fs";
import path from "node:path";

const ROOT = process.env.PLATFORM_ROOT ?? process.cwd();
const UI_DIR = path.join(ROOT, "src/components/ui");

export const ALLOWED_PACKAGES = ["react", "react/jsx-runtime", "react-dom", "recharts", "lucide-react", "date-fns", "leaflet", "react-leaflet", "@platform/sdk", "@/lib/utils"];
export function uiModules() {
  return readdirSync(UI_DIR).filter((f) => f.endsWith(".tsx")).map((f) => `@/components/ui/${f.replace(/\.tsx$/, "")}`);
}

export type CompileResult =
  | { ok: true; js: string; css: string; warnings: string[] }
  | { ok: false; errors: string[] };

const MAX_FILES = 20, MAX_BYTES = 200_000;

export async function compileApp(files: Record<string, string>, opts: { typecheck?: boolean } = {}): Promise<CompileResult> {
  const errors: string[] = [];
  const names = Object.keys(files);
  if (!names.includes("App.tsx")) errors.push("Missing App.tsx (must `export default` the root component).");
  if (names.length > MAX_FILES) errors.push(`Too many files (${names.length} > ${MAX_FILES}).`);
  if (Object.values(files).reduce((s, c) => s + c.length, 0) > MAX_BYTES) errors.push("App source exceeds 200 KB.");
  for (const n of names) if (!/^[\w-]+(\/[\w-]+)*\.(tsx|ts)$/.test(n)) errors.push(`Invalid file name "${n}" (use e.g. components/Map.tsx).`);
  if (errors.length) return { ok: false, errors };

  // Build inside the project so bare imports resolve to the platform's node_modules for typechecking.
  const buildRoot = path.join(ROOT, ".miniapp-builds");
  mkdirSync(buildRoot, { recursive: true });
  const dir = mkdtempSync(path.join(buildRoot, "b-"));
  try {
    for (const [name, src] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      writeFileSync(path.join(dir, name), src);
    }
    writeFileSync(path.join(dir, "__entry.tsx"), `import App from "./App";\n(window as any).__platform_mount(App);\n`);

    // 1+3. bundle with import policy
    const allowed = new Set([...ALLOWED_PACKAGES, ...uiModules()]);
    const policy: Plugin = {
      name: "platform-imports",
      setup(b) {
        b.onResolve({ filter: /^[^./]/ }, (args) => {
          if (allowed.has(args.path)) return { path: args.path, namespace: "rt" };
          return { errors: [{ text: `Import "${args.path}" is not available in mini apps. Allowed: ${[...ALLOWED_PACKAGES].join(", ")}, @/components/ui/<shadcn component>.` }] };
        });
        b.onLoad({ filter: /.*/, namespace: "rt" }, (args) => ({
          contents: `module.exports = window.__modules[${JSON.stringify(args.path)}];`, loader: "js",
        }));
      },
    };
    let js = "";
    try {
      const out = await build({
        entryPoints: [path.join(dir, "__entry.tsx")], bundle: true, format: "iife", write: false, minify: true,
        target: "es2020", jsx: "automatic", plugins: [policy], logLevel: "silent",
        define: { "process.env.NODE_ENV": '"production"' },
      });
      js = out.outputFiles[0].text;
    } catch (e) {
      const be = e as { errors?: { text: string; location?: { file: string; line: number; lineText: string } }[] };
      return { ok: false, errors: (be.errors ?? [{ text: String(e) }]).map((x) => fmtLoc(dir, x.location) + x.text) };
    }

    // 2. typecheck
    if (opts.typecheck !== false) {
      const tErrors = typecheck(dir, names);
      if (tErrors.length) return { ok: false, errors: tErrors.slice(0, 25) };
    }

    // 4. CSS
    const css = await buildCss(dir);
    return { ok: true, js, css, warnings: [] };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function fmtLoc(dir: string, loc?: { file: string; line: number; lineText?: string }) {
  if (!loc) return "";
  return `${path.relative(dir, path.resolve(loc.file))}:${loc.line}: `;
}

let sdkTypesPath: string | null = null;
function typecheck(dir: string, names: string[]): string[] {
  sdkTypesPath ??= path.join(ROOT, "src/runtime/sdk-types.d.ts");
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX, strict: true, noEmit: true, skipLibCheck: true, esModuleInterop: true,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
    baseUrl: ROOT, paths: { "@/*": ["src/*"] }, typeRoots: [path.join(ROOT, "node_modules/@types")], types: ["react", "leaflet"],
    noUnusedLocals: false, allowJs: false,
  };
  const roots = [...names.map((n) => path.join(dir, n)), sdkTypesPath];
  const host = ts.createCompilerHost(options);
  const program = ts.createProgram(roots, options, host);
  const diags = ts.getPreEmitDiagnostics(program).filter((d) => d.file?.fileName.startsWith(dir));
  return diags.map((d) => {
    const { line } = d.file!.getLineAndCharacterOfPosition(d.start ?? 0);
    return `${path.relative(dir, d.file!.fileName)}:${line + 1}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
  });
}

async function buildCss(appDir: string) {
  const input = `
@import "tailwindcss" source(none);
@import "${path.join(ROOT, "src/styles/theme.css")}";
@source "${UI_DIR}";
@source "${appDir}";
@font-face { font-family: "Schibsted Grotesk Variable"; src: url("/runtime/fonts/schibsted.woff2") format("woff2"); font-weight: 400 900; font-display: swap; }
body { background: transparent; }
`;
  const result = await postcss([tailwind({ base: ROOT, optimize: { minify: true } })]).process(input, { from: path.join(appDir, "app.css") });
  return result.css;
}
