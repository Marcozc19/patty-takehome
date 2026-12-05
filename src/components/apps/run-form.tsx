"use client";

import { useRouter } from "next/navigation";
import type { InputDef } from "@/server/apps/manifest";
import { encodeInputs } from "@/lib/inputs-codec";
import { InputForm, type Loc } from "./input-form";

/** "Use" form on the run page: submitting opens the app with these inputs (kept in the URL, so it's shareable). */
export function RunForm(props: { appId: number; inputs: InputDef[]; defaults: Record<string, unknown>; locations: Loc[]; dataThrough: string; errors?: Record<string, string>; draft?: boolean; customCoordinates?: boolean }) {
  const router = useRouter();
  return (
    <InputForm {...props} submitLabel="Run" onSubmit={(v) => router.push(`/apps/${props.appId}?${props.draft ? "draft=1&" : ""}in=${encodeInputs(v)}`)} />
  );
}
