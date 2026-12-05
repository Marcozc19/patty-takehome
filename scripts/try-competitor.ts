import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { compileApp } from "../src/server/apps/compiler";
const dir = path.join(process.cwd(), "scripts/mock-model/competitor-research");
const files: Record<string, string> = {};
const walk = (d: string) => { for (const f of readdirSync(d)) { const p = path.join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(f)) files[path.relative(dir, p)] = readFileSync(p, "utf8"); } };
walk(dir);
compileApp(files).then((r) => { console.log(r.ok ? `ok js=${r.js.length} css=${r.css.length}` : r.errors.join("\n")); });
