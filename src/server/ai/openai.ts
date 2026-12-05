import "server-only";
import OpenAI from "openai";

/**
 * One place for the OpenAI client and model choice.
 *  - AGENT model: the builder agent (tool calling over many turns).
 *  - FAST model: intake classifier, stuck/escalation summaries, and platform.ai.complete inside mini apps.
 * Override either with env vars; ids from https://developers.openai.com/api/docs/models/all (Dec 2026).
 */
export const AGENT_MODEL = process.env.OPENAI_AGENT_MODEL || "gpt-6.2-sol";
export const FAST_MODEL = process.env.OPENAI_FAST_MODEL || "gpt-6-luna";

export function aiConfigured() {
  return Boolean(process.env.OPENAI_API_KEY);
}

let client: OpenAI | null = null;
export function openai(): OpenAI {
  if (!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY is not set.");
  client ??= new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  return client;
}

/** One stateless call that must return JSON matching `schema` (structured outputs). */
export async function fastJson<T>(opts: { name: string; system: string; input: string; schema: Record<string, unknown>; maxOutputTokens?: number }): Promise<T> {
  const res = await openai().responses.create({
    model: FAST_MODEL,
    instructions: opts.system,
    input: opts.input,
    max_output_tokens: opts.maxOutputTokens ?? 1500,
    store: false,
    text: { format: { type: "json_schema", name: opts.name, schema: opts.schema, strict: true } },
  });
  return JSON.parse(res.output_text) as T;
}
