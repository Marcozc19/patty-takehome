"use client";

import { useRef, useState } from "react";
import { switchUser } from "@/server/actions";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";

type U = { id: number; name: string; title: string; tenant: string };

export function UserSwitcher({ users, currentId }: { users: U[]; currentId: number }) {
  const form = useRef<HTMLFormElement>(null);
  const [uid, setUid] = useState(String(currentId));
  const tenants = [...new Set(users.map((u) => u.tenant))];
  return (
    <form ref={form} action={switchUser}>
      <input type="hidden" name="uid" value={uid} />
      <label htmlFor="user-switcher" className="mb-1 block px-1 text-xs text-ink-3">Viewing as (demo)</label>
      <Select value={uid} onValueChange={(v) => { setUid(v); requestAnimationFrame(() => form.current?.requestSubmit()); }}>
        <SelectTrigger id="user-switcher" size="sm" className="w-full bg-card text-[13px]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {tenants.map((t) => (
            <SelectGroup key={t}>
              <SelectLabel>{t}</SelectLabel>
              {users.filter((u) => u.tenant === t).map((u) => (
                <SelectItem key={u.id} value={String(u.id)}>
                  {u.name} <span className="text-muted-foreground">{u.title.replace("General Manager, ", "GM, ")}</span>
                </SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
    </form>
  );
}
