"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import type { InputDef } from "@/server/apps/manifest";
import { encodeInputs } from "@/lib/inputs-codec";
import { InputForm, type Loc } from "./input-form";

/** "Use" form on the run page: submitting opens the app with these inputs (kept in the URL, so it's shareable). */
export function RunForm(props: { appId: number; inputs: InputDef[]; defaults: Record<string, unknown>; locations: Loc[]; dataThrough: string; errors?: Record<string, string>; draft?: boolean; customCoordinates?: boolean }) {
  const router = useRouter();
  // The results page takes a moment to load: keep the button busy until it has.
  const [pending, start] = useTransition();
  return (
    <InputForm {...props} submitLabel="Run" busy={pending} onSubmit={(v) => start(() => router.push(`/apps/${props.appId}?${props.draft ? "draft=1&" : ""}in=${encodeInputs(v)}`))} />
  );
}
