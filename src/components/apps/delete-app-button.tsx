"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { deleteAppAction } from "@/server/apps/actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/** Delete a draft or a published app, after a confirm step that says what goes with it. `redirectTo`: where to go afterwards (builder page). */
export function DeleteAppButton({ appId, name, published, variant = "icon", redirectTo }: {
  appId: number; name: string; published: boolean; variant?: "icon" | "text"; redirectTo?: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const what = published ? "app" : "draft";

  const remove = () => start(async () => {
    setError(null);
    const r = await deleteAppAction(appId);
    if (!r.ok) { setError(r.error); return; }
    setOpen(false);
    if (redirectTo) router.push(redirectTo); else router.refresh();
  });

  return (
    <>
      {variant === "icon"
        ? <Button size="icon" variant="ghost" className="ml-auto size-8 text-ink-3 hover:text-destructive" aria-label={`Delete ${name}`} title={`Delete ${what}`} onClick={() => setOpen(true)}><Trash2 size={15} /></Button>
        : <Button size="sm" variant="ghost" className="text-ink-2 hover:text-destructive" onClick={() => setOpen(true)}><Trash2 size={14} /> Delete</Button>}
      <Dialog open={open} onOpenChange={(o) => { if (!pending) setOpen(o); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Delete {published ? `“${name}”` : "this draft"}?</DialogTitle>
            <DialogDescription>
              {published
                ? "Your team loses access right away. Everything saved in the app, its settings and its build history are deleted. This can't be undone."
                : "The draft and its builder conversation are deleted. This can't be undone."}
            </DialogDescription>
          </DialogHeader>
          {error && <p className="text-[13px] text-destructive">{error}</p>}
          <DialogFooter>
            <Button variant="ghost" disabled={pending} onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="destructive" disabled={pending} onClick={remove}>{pending ? "Deleting…" : `Delete ${what}`}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
