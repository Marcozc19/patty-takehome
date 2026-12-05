/**
 * App manifest = the plan card in structured form. Written by the agent (propose_plan),
 * approved by the builder, and enforced by the gateway on every call.
 */
import { z } from "zod";
import { PARAM_TYPES, validateQuery, MAX_SQL_LENGTH } from "./query-validate";

export const RESOURCES = ["locations", "reviews", "sales_daily", "menu", "pnl", "purchases", "labor_daily"] as const;
export const PROVIDERS = ["google_places", "web_menus"] as const; // ids of the entries in the connection catalog (connections.ts)

const settingSchema = z.object({
  key: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/),
  label: z.string(),
  type: z.enum(["number", "text", "boolean", "select"]),
  default: z.union([z.string(), z.number(), z.boolean()]),
  description: z.string().optional(),
  unit: z.string().optional(), // e.g. "$", "%", "miles"
  options: z.array(z.object({ value: z.string(), label: z.string() })).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  perLocation: z.boolean().default(false), // can corporate override this per location?
});

/**
 * Inputs: what the person using the app fills in each time they press "Use" (layer 3 in the design doc).
 * Rendered by the platform as a form before the app opens, validated on the server, and handed to the app as
 * `platform.inputs`. Settings (layer 2) are rules corporate fixes once; inputs change per run.
 *  - month: "YYYY-MM" (defaults to the last full month of data)
 *  - location: one of the user's locations, or custom coordinates → { locationId, name, lat, lng }
 */
export const INPUT_TYPES = ["text", "textarea", "number", "boolean", "select", "month", "date", "location"] as const;
const inputSchema = z.object({
  key: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/),
  label: z.string().min(1).max(60),
  type: z.enum(INPUT_TYPES),
  required: z.boolean().default(true),
  default: z.union([z.string(), z.number(), z.boolean()]).optional(),
  placeholder: z.string().max(120).optional(),
  description: z.string().max(200).optional(),
  unit: z.string().optional(),
  options: z.array(z.object({ value: z.string(), label: z.string() })).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  allowCustomCoordinates: z.boolean().default(false), // location: also allow typing latitude/longitude
});

/**
 * Who may write to a collection. Enforced by the gateway on every insert/update/remove, so a generated app
 * (or someone replaying its token) can't do more than the approved plan says.
 *  - insert: may this role add records?
 *  - update / remove: "none" | "own" (records this user created) | "all" (any record the role can see)
 *  - restrictedFields: fields only the listed roles may set or change (e.g. status → corporate). When another
 *    role inserts, the field is forced to `insertValue` (or left out).
 * Reads are not configurable here: they always follow platform visibility (location roles: own location + brand-level).
 */
export const ROLES = ["corporate", "gm", "agm", "kitchen_manager"] as const;
const writeRule = (update: "none" | "own" | "all") => z.object({
  insert: z.boolean().default(true),
  update: z.enum(["none", "own", "all"]).default(update),
  remove: z.enum(["none", "own", "all"]).default(update),
});
const accessSchema = z.object({
  corporate: writeRule("all").prefault({}),
  gm: writeRule("own").prefault({}),
  /** Assistant GMs and kitchen managers follow the GM rule unless given their own. */
  agm: writeRule("own").optional(),
  kitchen_manager: writeRule("own").optional(),
  restrictedFields: z.record(z.string(), z.object({
    roles: z.array(z.enum(ROLES)).min(1),
    insertValue: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
  })).default({}),
});
export type CollectionAccess = z.infer<typeof accessSchema>;

const collectionSchema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]*$/),
  description: z.string(),
  /** JSON Schema (draft-07 subset) validated on every insert/update. */
  schema: z.record(z.string(), z.unknown()),
  access: accessSchema.prefault({}),
});

/**
 * AI output shapes. The builder agent decides at build time exactly what an AI reply looks like; the shape is saved
 * here with the app, the platform forces every reply to match it (structured outputs) and validates it before the
 * app sees it. Apps pick a shape by name (`platform.ai.complete({ prompt, output: "comparison" })`); they can't send
 * a schema at run time. Kept to a small JSON Schema subset so it is always enforceable.
 */
const AI_SCHEMA_KEYS = new Set(["type", "properties", "required", "items", "enum", "description", "additionalProperties"]);
const AI_TYPES = new Set(["object", "array", "string", "number", "integer", "boolean"]);
function aiSchemaProblems(node: unknown, at: string, depth = 0): string[] {
  if (!node || typeof node !== "object" || Array.isArray(node)) return [`${at}: must be a schema object`];
  const n = node as Record<string, unknown>;
  const out: string[] = [];
  if (depth > 5) return [`${at}: nested too deep (max 5 levels)`];
  for (const k of Object.keys(n)) if (!AI_SCHEMA_KEYS.has(k)) out.push(`${at}: "${k}" isn't supported in AI output shapes (allowed: ${[...AI_SCHEMA_KEYS].join(", ")}). Put limits like length in the description instead.`);
  if (typeof n.type !== "string" || !AI_TYPES.has(n.type)) out.push(`${at}: "type" must be one of ${[...AI_TYPES].join(", ")}`);
  if (n.enum !== undefined && !(Array.isArray(n.enum) && n.enum.length && n.enum.every((v) => typeof v === "string"))) out.push(`${at}: "enum" must be a list of strings`);
  if (n.type === "object") {
    if (!n.properties || typeof n.properties !== "object" || !Object.keys(n.properties).length) out.push(`${at}: an object needs "properties"`);
    else for (const [k, v] of Object.entries(n.properties as Record<string, unknown>)) out.push(...aiSchemaProblems(v, `${at}.${k}`, depth + 1));
  }
  if (n.type === "array") out.push(...(n.items ? aiSchemaProblems(n.items, `${at}[]`, depth + 1) : [`${at}: an array needs "items"`]));
  return out;
}
const aiOutputSchema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]*$/).max(40),
  description: z.string().max(200),
  schema: z.record(z.string(), z.unknown()),
}).superRefine((o, ctx) => {
  const problems = (o.schema as { type?: unknown }).type === "object" ? aiSchemaProblems(o.schema, o.name) : [`${o.name}: the top level must be type "object"`];
  for (const message of problems.slice(0, 8)) ctx.addIssue({ code: "custom", message, path: ["schema"] });
});

/** The same shape as OpenAI's strict mode wants it: every object closed, every property required. */
export function strictAiSchema(node: unknown): Record<string, unknown> {
  const n = { ...(node as Record<string, unknown>) };
  if (n.type === "object") {
    const props = Object.fromEntries(Object.entries(n.properties as Record<string, unknown>).map(([k, v]) => [k, strictAiSchema(v)]));
    return { ...n, properties: props, required: Object.keys(props), additionalProperties: false };
  }
  if (n.type === "array") return { ...n, items: strictAiSchema(n.items) };
  return n;
}

/**
 * Stored queries: read-only SQL over the data catalog (query-catalog.ts), written by the builder agent when the app is
 * built and saved here with the app version. At run time the app only names a query and passes values for its
 * parameters (`platform.data.run("weekly_hours", { from, to })`); it can't send SQL. The validator runs on every save.
 */
const querySchema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]*$/).max(40),
  description: z.string().min(3).max(200), // plain words: what it returns
  sql: z.string().min(1).max(MAX_SQL_LENGTH),
  params: z.array(z.object({
    name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).max(40),
    type: z.enum(PARAM_TYPES),
    required: z.boolean().default(true),
    description: z.string().max(120).optional(),
  })).max(8).default([]),
}).superRefine((q, ctx) => {
  const v = validateQuery(q);
  if (!v.ok) for (const message of v.errors.slice(0, 8)) ctx.addIssue({ code: "custom", message, path: ["sql"] });
});

export const manifestSchema = z.object({
  name: z.string().min(2).max(60),
  icon: z.string().default("Boxes"), // lucide icon name
  type: z.enum(["report", "calculator", "tracker", "explorer"]),
  summary: z.string().max(200), // one line, user-facing
  about: z.object({
    uses: z.array(z.string()).max(5), // "Your location's Google, Yelp and survey reviews"
    youChoose: z.array(z.string()).max(5), // "A month (defaults to last full month)"
    youGet: z.array(z.string()).max(5),
  }),
  roles: z.object({ corporate: z.string(), gm: z.string(), agm: z.string().optional(), kitchen_manager: z.string().optional() }), // what each role sees/does (agm / kitchen_manager default to the gm text)
  data: z.array(z.enum(RESOURCES)).default([]),
  collections: z.array(collectionSchema).default([]),
  settings: z.array(settingSchema).default([]),
  inputs: z.array(inputSchema).max(8).default([]),
  connections: z.array(z.enum(PROVIDERS)).default([]),
  ai: z.boolean().default(false),
  aiOutputs: z.array(aiOutputSchema).max(5).default([]),
  queries: z.array(querySchema).max(8).default([]),
  /**
   * What happens when someone opens the app.
   *  - "direct": straight into the app with the defaults (the user's own location, the current period); the inputs
   *    show as a filter bar they can change. For trackers, explorers and reports that make sense with defaults.
   *  - "form": the input form first, prefilled. Only for tools that can't give a useful answer until the user enters something.
   * Left out: explorers and trackers open directly, calculators and reports ask first.
   */
  open: z.enum(["direct", "form"]).optional(),
});

export type Manifest = z.infer<typeof manifestSchema>;
export type SettingDef = z.infer<typeof settingSchema>;
export type InputDef = z.infer<typeof inputSchema>;

export function opensDirect(m: Pick<Manifest, "open" | "type">): boolean {
  return m.open ? m.open === "direct" : m.type === "explorer" || m.type === "tracker";
}

export function parseManifest(raw: unknown): Manifest {
  return manifestSchema.parse(raw);
}

/** Plain-language permissions, used on the plan card, publish dialog and About panel. */
export const RESOURCE_LABEL: Record<(typeof RESOURCES)[number], string> = {
  locations: "Locations",
  reviews: "Reviews & ratings",
  sales_daily: "Daily sales",
  menu: "Menu & prices",
  pnl: "Location P&L",
  purchases: "Purchase orders",
  labor_daily: "Labor hours & cost",
};
export const PROVIDER_LABEL: Record<(typeof PROVIDERS)[number], string> = { google_places: "Google Maps (Places)", web_menus: "Web menu reader" };
