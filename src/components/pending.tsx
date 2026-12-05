"use client";

import type { ComponentProps, ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { useLinkStatus } from "next/link";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Feedback for clicks that take a moment (a form saving, a page loading), so the person can see the click registered.
 */

/** Submit button for a `<form action={…}>`: while the form is sending it shows a spinner and can't be pressed again. */
export function SubmitButton({ children, pendingLabel, disabled, ...props }: ComponentProps<typeof Button> & { pendingLabel?: ReactNode }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" {...props} disabled={disabled || pending} aria-busy={pending || undefined} className={cn("disabled:opacity-80", props.className)}>
      {pending ? <><Loader2 className="animate-spin" aria-hidden /> {pendingLabel ?? children}</> : children}
    </Button>
  );
}

/** Put inside a `<Link>`: a small spinner while the page it points to is loading. Renders nothing otherwise. */
export function LinkSpinner({ className }: { className?: string }) {
  const { pending } = useLinkStatus();
  if (!pending) return null;
  return <Loader2 size={14} className={cn("shrink-0 animate-spin", className)} aria-label="Loading" />;
}
