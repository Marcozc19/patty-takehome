"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { deleteUnbuiltDraftsAction } from "@/server/apps/actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/** Apps page, next to "Drafts": clear every draft that never reached a first build, after one confirm step. */
export function DeleteUnbuiltDraftsButton() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const remove = () => start(async () => {
    setError(null);
    const r = await deleteUnbuiltDraftsAction();
    if (!r.ok) { setError(r.error); return; }
    setOpen(false);
    setMessage(r.deleted === 0 ? "No unbuilt drafts to delete." : `Deleted ${r.deleted} unbuilt draft${r.deleted === 1 ? "" : "s"}.`);
    router.refresh();
  });

  return (
    <>
      <span className="ml-auto flex items-center gap-3">
        {message && <span className="text-xs text-ink-3" role="status">{message}</span>}
        <Button size="sm" variant="ghost" className="text-ink-2 hover:text-destructive" onClick={() => { setMessage(null); setOpen(true); }}><Trash2 size={14} /> Delete unbuilt drafts</Button>
      </span>
      <Dialog open={open} onOpenChange={(o) => { if (!pending) setOpen(o); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Delete all unbuilt drafts?</DialogTitle>
            <DialogDescription>
              This removes every draft that never got to a first working version, along with its builder conversation. Drafts with a built app,
              published apps, and anything started in the last 30 minutes are kept. This can&apos;t be undone.
            </DialogDescription>
          </DialogHeader>
          {error && <p className="text-[13px] text-destructive">{error}</p>}
          <DialogFooter>
            <Button variant="ghost" disabled={pending} onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="destructive" disabled={pending} onClick={remove}>{pending ? "Deleting…" : "Delete unbuilt drafts"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
