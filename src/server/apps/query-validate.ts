/**
 * The validator for app queries. Every stored query passes through here: when the builder agent proposes it, when the
 * manifest is saved, and again right before it runs. Pure text checks (no database), so it is cheap and can run anywhere.
 *
 * It accepts one read-only SELECT over the catalog views and nothing else:
 *   - one statement, starting with SELECT or WITH; no comments, no semicolons, no dollar-quoting
 *   - no data-changing or session-changing keywords
 *   - only functions on an allowlist (this is what blocks set_config, current_setting, pg_sleep, file and network functions)
 *   - only catalog views or the query's own CTEs after FROM / JOIN; no other schemas, no system tables
 *   - every :parameter is declared, and parameters are values only
 *
 * The database is the second line: the query runs as a role that can read the catalog views and nothing else, inside a
 * read-only transaction (see queries.ts). The validator's job is the things permissions can't express.
 */
import { API_SCHEMA, VIEW_NAMES } from "./query-catalog";

export const PARAM_TYPES = ["text", "number", "date", "boolean", "location"] as const;
export type ParamType = (typeof PARAM_TYPES)[number];
export type QueryParam = { name: string; type: ParamType; required?: boolean; description?: string };
export type QueryDef = { name: string; description: string; sql: string; params: QueryParam[] };

const PG_TYPE: Record<ParamType, string> = { text: "text", number: "numeric", date: "date", boolean: "boolean", location: "integer" };
export const MAX_SQL_LENGTH = 4000;

/** Words that take parentheses but aren't function calls. */
const PAREN_KEYWORDS = new Set(["in", "exists", "any", "all", "some", "over", "filter", "as", "and", "or", "not", "on", "when", "then", "else", "from", "where", "by", "having",
  "union", "except", "intersect", "join", "using", "lateral", "array", "row", "distinct", "group", "values", "limit", "offset", "between", "like", "ilike", "select", "materialized", "is", "case"]);

const ALLOWED_FUNCTIONS = new Set([
  // aggregates and statistics
  "count", "sum", "avg", "min", "max", "bool_and", "bool_or", "every", "string_agg", "array_agg", "json_agg", "jsonb_agg", "stddev", "stddev_pop", "stddev_samp", "variance",
  "corr", "percentile_cont", "percentile_disc", "mode",
  // window
  "row_number", "rank", "dense_rank", "percent_rank", "cume_dist", "ntile", "lag", "lead", "first_value", "last_value", "nth_value",
  // numbers
  "round", "floor", "ceil", "ceiling", "abs", "trunc", "mod", "div", "power", "sqrt", "sign", "ln", "log", "exp", "width_bucket", "greatest", "least", "numeric", "decimal",
  // nulls and types
  "coalesce", "nullif", "cast", "varchar", "char",
  // dates
  "date_trunc", "date_part", "extract", "to_char", "to_date", "to_timestamp", "age", "now", "make_date", "make_interval", "timezone", "date", "generate_series", "justify_days",
  // text
  "lower", "upper", "initcap", "length", "char_length", "trim", "btrim", "ltrim", "rtrim", "left", "right", "substring", "substr", "replace", "concat", "concat_ws", "split_part",
  "position", "strpos", "starts_with", "format", "regexp_replace", "lpad", "rpad",
  // arrays and json
  "array_length", "cardinality", "unnest", "jsonb_each", "jsonb_each_text", "jsonb_object_keys", "jsonb_array_elements", "jsonb_array_elements_text", "jsonb_extract_path_text",
  "jsonb_build_object", "json_build_object", "jsonb_object_agg", "json_object_agg", "to_jsonb", "to_json", "jsonb_array_length",
]);

const FORBIDDEN_WORDS = new Set(["insert", "update", "delete", "merge", "into", "create", "alter", "drop", "truncate", "grant", "revoke", "copy", "call", "do", "set", "reset", "show",
  "listen", "notify", "unlisten", "vacuum", "analyze", "explain", "lock", "begin", "commit", "rollback", "savepoint", "prepare", "execute", "deallocate", "declare", "fetch", "move",
  "refresh", "reindex", "cluster", "discard", "load", "import", "tablesample", "returning"]);

const FORBIDDEN_SCHEMAS = new Set(["public", "pg_catalog", "information_schema", "pg_toast", "pg_temp", "auth", "storage", "vault", "extensions", "graphql", "graphql_public", "realtime",
  "supabase_functions", "net", "cron", "pgsodium", "pgbouncer", "supabase_migrations"]);

type Tok = { t: "ident" | "string" | "number" | "param" | "punct"; v: string; start: number; end: number };

/** Split the SQL into tokens. Anything the lexer doesn't know how to read safely is an error, not a guess. */
function lex(sql: string): { tokens: Tok[]; errors: string[] } {
  const tokens: Tok[] = [], errors: string[] = [];
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === "-" && sql[i + 1] === "-") { errors.push("Comments aren't allowed in a query."); break; }
    if (c === "/" && sql[i + 1] === "*") { errors.push("Comments aren't allowed in a query."); break; }
    if (c === ";") { errors.push("Write one statement with no semicolon."); i++; continue; }
    if (c === "$") { errors.push("Dollar signs aren't allowed. Use :name for parameters and plain quotes for text."); i++; continue; }
    if (c === "\\") { errors.push("Backslashes aren't allowed."); i++; continue; }
    if (c === "'") {
      let k = i + 1;
      for (;;) {
        if (k >= n) { errors.push("A text value is missing its closing quote."); break; }
        if (sql[k] === "'") { if (sql[k + 1] === "'") { k += 2; continue; } break; }
        k++;
      }
      tokens.push({ t: "string", v: sql.slice(i, k + 1), start: i, end: k + 1 });
      i = k + 1; continue;
    }
    if (c === '"') {
      const k = sql.indexOf('"', i + 1);
      if (k < 0) { errors.push("A quoted name is missing its closing quote."); break; }
      // A quoted name is still a name: check it like any other, so quoting can't hide a function or table.
      tokens.push({ t: "ident", v: sql.slice(i + 1, k).toLowerCase(), start: i, end: k + 1 });
      i = k + 1; continue;
    }
    if (c === ":" && sql[i + 1] === ":") { tokens.push({ t: "punct", v: "::", start: i, end: i + 2 }); i += 2; continue; }
    if (c === ":") {
      const m = /^:([A-Za-z_][A-Za-z0-9_]*)/.exec(sql.slice(i));
      if (!m) { errors.push("A colon must be followed by a parameter name, like :from."); i++; continue; }
      tokens.push({ t: "param", v: m[1], start: i, end: i + m[0].length });
      i += m[0].length; continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(sql.slice(i))!;
      const word = m[0].toLowerCase();
      // E'..', B'..', X'..', U&'..': escape-string forms that could smuggle characters past the checks.
      if (sql[i + m[0].length] === "'" || (word === "u" && sql[i + 1] === "&")) errors.push("Prefixed text values (E'…', B'…', X'…', U&'…') aren't allowed. Use plain quotes.");
      tokens.push({ t: "ident", v: word, start: i, end: i + m[0].length });
      i += m[0].length; continue;
    }
    if (/[0-9]/.test(c)) {
      const m = /^[0-9]+(\.[0-9]+)?/.exec(sql.slice(i))!;
      tokens.push({ t: "number", v: m[0], start: i, end: i + m[0].length });
      i += m[0].length; continue;
    }
    tokens.push({ t: "punct", v: c, start: i, end: i + 1 });
    i++;
  }
  return { tokens, errors };
}

export type Validation = { ok: true; tokens: Tok[] } | { ok: false; errors: string[] };

/** Check a query's SQL and its declared parameters. Returns every problem found, worded so the agent can fix it. */
export function validateQuery(q: Pick<QueryDef, "sql" | "params">): Validation {
  const errors: string[] = [];
  const sql = q.sql ?? "";
  if (!sql.trim()) return { ok: false, errors: ["The query is empty."] };
  if (sql.length > MAX_SQL_LENGTH) errors.push(`The query is too long (${sql.length} characters, max ${MAX_SQL_LENGTH}).`);
  const { tokens, errors: lexErrors } = lex(sql);
  errors.push(...lexErrors);
  if (!tokens.length) return { ok: false, errors: errors.length ? errors : ["The query is empty."] };

  const first = tokens[0];
  if (first.t !== "ident" || (first.v !== "select" && first.v !== "with")) errors.push("A query must start with SELECT (or WITH … SELECT). It can only read data.");
  if (!tokens.some((t) => t.t === "ident" && t.v === "select")) errors.push("A query must contain a SELECT.");

  // Names this query defines itself: CTEs (`name as (` / `name as materialized (`).
  const ctes = new Set<string>();
  tokens.forEach((t, i) => {
    if (t.t !== "ident" || tokens[i + 1]?.v !== "as") return;
    const after = tokens[i + 2]?.v === "materialized" || (tokens[i + 2]?.v === "not" && tokens[i + 3]?.v === "materialized") ? tokens[i + (tokens[i + 2].v === "not" ? 4 : 3)] : tokens[i + 2];
    if (after?.v === "(" && (i === 1 || tokens[i - 1]?.v === "," || tokens[i - 1]?.v === "with" || tokens[i - 1]?.v === "recursive")) ctes.add(t.v);
  });
  if (tokens.some((t) => t.t === "ident" && t.v === "recursive")) errors.push("Recursive queries aren't allowed.");

  const declared = new Map(q.params.map((p) => [p.name, p]));
  for (const p of q.params) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(p.name)) errors.push(`Parameter name "${p.name}" must be letters, digits and underscores.`);
    if (!PARAM_TYPES.includes(p.type)) errors.push(`Parameter "${p.name}" has unknown type "${p.type}". Use one of: ${PARAM_TYPES.join(", ")}.`);
  }
  const used = new Set<string>();

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i], prev = tokens[i - 1], next = tokens[i + 1];
    if (t.t === "param") {
      used.add(t.v);
      if (!declared.has(t.v)) errors.push(`Parameter :${t.v} is used but not declared in "params".`);
      // A parameter is a value. It can never stand where a table or column name goes.
      if (prev?.t === "ident" && ["from", "join", "table", "lateral", "only"].includes(prev.v)) errors.push(`:${t.v} can't be used as a table name. Parameters are values only.`);
      continue;
    }
    if (t.t !== "ident") continue;

    if (FORBIDDEN_WORDS.has(t.v) && prev?.v !== ".") errors.push(`"${t.v.toUpperCase()}" isn't allowed. A query can only read data with SELECT.`);
    if (t.v.startsWith("pg_") || t.v.startsWith("_pg_")) errors.push(`"${t.v}" is a system name and can't be used.`);
    if (prev?.v === "::" && t.v.startsWith("reg")) errors.push(`Casting to "${t.v}" isn't allowed.`);

    // schema.name: only the catalog schema may be named, and it is never needed.
    if (next?.v === "." && FORBIDDEN_SCHEMAS.has(t.v)) errors.push(`The "${t.v}" schema can't be read. Use the catalog views by their plain names (e.g. reviews).`);

    // name( → a function call, unless it is a keyword that takes parentheses.
    if (next?.v === "(" && !PAREN_KEYWORDS.has(t.v)) {
      if (ctes.has(t.v)) errors.push(`Don't give "${t.v}" a column list in parentheses. Name the columns inside its SELECT instead.`);
      else if (!ALLOWED_FUNCTIONS.has(t.v)) errors.push(`The function "${t.v}" isn't available in app queries.`);
    }

    // What follows FROM / JOIN must be a catalog view, one of this query's CTEs, a subquery, or an allowed function.
    if ((t.v === "from" || t.v === "join") && next) {
      // `extract(day from x)`, `substring(x from 2)`, `trim(both from x)`: FROM inside a function call is not a table list.
      if (t.v === "from" && insideFunctionCall(tokens, i)) continue;
      let k = i + 1;
      while (tokens[k]?.t === "ident" && (tokens[k].v === "lateral" || tokens[k].v === "only")) k++;
      for (;;) {
        const rel = tokens[k];
        if (!rel) { errors.push(`Something is missing after ${t.v.toUpperCase()}.`); break; }
        if (rel.v === "(") break; // subquery: its own FROM is checked when we reach it
        if (rel.t !== "ident") { errors.push(`Expected a view name after ${t.v.toUpperCase()}.`); break; }
        let name = rel.v, end = k;
        if (tokens[k + 1]?.v === "." && tokens[k + 2]?.t === "ident") {
          if (rel.v !== API_SCHEMA) errors.push(`"${rel.v}.${tokens[k + 2].v}" can't be read. Use the catalog views by their plain names.`);
          name = tokens[k + 2].v; end = k + 2;
        }
        const isCall = tokens[end + 1]?.v === "(";
        if (!isCall && !VIEW_NAMES.has(name) && !ctes.has(name)) errors.push(`"${name}" isn't a view in the data catalog. Available: ${[...VIEW_NAMES].join(", ")}.`);
        if (t.v !== "from") break;
        // Walk a comma-separated FROM list (`from a x, b y`) so every table in it is checked.
        const comma = nextTopLevelComma(tokens, end + 1);
        if (comma < 0) break;
        k = comma + 1;
        while (tokens[k]?.t === "ident" && tokens[k].v === "lateral") k++;
      }
    }
  }
  for (const p of q.params) if (!used.has(p.name)) errors.push(`Parameter "${p.name}" is declared but never used as :${p.name}.`);

  let depth = 0;
  for (const t of tokens) { if (t.v === "(") depth++; if (t.v === ")") depth--; if (depth < 0) break; }
  if (depth !== 0) errors.push("Parentheses don't match.");

  return errors.length ? { ok: false, errors: [...new Set(errors)].slice(0, 12) } : { ok: true, tokens };
}

/** Is the token at `at` inside the parentheses of a function call (as opposed to a subquery or a plain group)? */
function insideFunctionCall(tokens: Tok[], at: number): boolean {
  let depth = 0;
  for (let k = at - 1; k >= 0; k--) {
    const v = tokens[k].v;
    if (v === ")") depth++;
    else if (v === "(") {
      if (depth > 0) { depth--; continue; }
      const before = tokens[k - 1];
      const afterOpen = tokens[k + 1];
      // `( select …` is a subquery, whose FROM is a real table list.
      if (afterOpen?.t === "ident" && (afterOpen.v === "select" || afterOpen.v === "with")) return false;
      return before?.t === "ident" && !PAREN_KEYWORDS.has(before.v);
    }
  }
  return false;
}

/** In a FROM list, the next comma at the same nesting level before the list ends; -1 if the list ends first. */
function nextTopLevelComma(tokens: Tok[], from: number): number {
  const END = new Set(["where", "group", "order", "having", "limit", "offset", "union", "except", "intersect", "join", "inner", "left", "right", "full", "cross", "natural", "window", "on", "using", "select", "from"]);
  let depth = 0;
  for (let k = from; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.v === "(") depth++;
    else if (t.v === ")") { if (depth === 0) return -1; depth--; }
    else if (depth === 0 && t.v === ",") return k;
    else if (depth === 0 && t.t === "ident" && END.has(t.v)) return -1;
  }
  return -1;
}

/**
 * Turn a validated query into what the database receives: each :name becomes a numbered, typed placeholder
 * ($1::date …), and the values travel separately. Values are never written into the SQL text.
 */
export function compileQuery(q: Pick<QueryDef, "sql" | "params">, tokens: Tok[]): { text: string; order: string[] } {
  const order: string[] = [];
  const types = new Map(q.params.map((p) => [p.name, PG_TYPE[p.type]]));
  let text = "", at = 0;
  for (const t of tokens) {
    if (t.t !== "param") continue;
    let n = order.indexOf(t.v) + 1;
    if (!n) { order.push(t.v); n = order.length; }
    text += q.sql.slice(at, t.start) + `$${n}::${types.get(t.v)}`;
    at = t.end;
  }
  return { text: text + q.sql.slice(at), order };
}
