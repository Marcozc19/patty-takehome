import type { CSSProperties } from "react";
import Link from "next/link";
import { client as sql } from "@/db";
import { getCtx } from "@/server/context";
import { Settings } from "lucide-react";
import { Nav, NavLink } from "@/components/nav";
import { AppsNav } from "@/components/apps-nav";
import { listSidebarApps } from "@/server/data/apps";
import { UserSwitcher } from "@/components/user-switcher";

export const dynamic = "force-dynamic";

export default async function PlatformLayout({ children }: { children: React.ReactNode }) {
  const ctx = await getCtx();
  // Demo-only: the switcher lists every seeded user. In production this is real auth.
  const apps = await listSidebarApps(ctx);
  const users = await sql`select u.id, u.name, u.title, t.name as tenant from users u join tenants t on t.id = u.tenant_id order by t.id, u.role desc, u.id`;

  return (
    <div className="min-h-screen md:grid md:grid-cols-[248px_1fr]" style={{ "--brand": ctx.tenant.accentColor } as CSSProperties}>
      {/* Portaled UI (dialogs, menus) renders outside this div, so set the tenant color on :root too. */}
      <style>{`:root{--brand:${ctx.tenant.accentColor}}`}</style>
      {/* The app runtime is one large file. Fetch it in the background on any page, so it is already in the browser's cache when someone opens an app. */}
      <link rel="prefetch" href="/runtime/host.js" as="script" />
      <aside className="flex flex-col border-b border-border px-3 py-5 md:sticky md:top-0 md:h-screen md:border-r md:border-b-0">
        <div className="flex items-center gap-2.5 px-2 pb-6">
          <span className="grid size-8 place-items-center rounded-md text-[15px] font-bold text-white" style={{ background: ctx.tenant.accentColor }} aria-hidden>
            {ctx.tenant.name[0]}
          </span>
          <div className="leading-tight">
            <div className="text-[15px] font-semibold">{ctx.tenant.name}</div>
            <div className="text-xs text-ink-3">{ctx.tenant.cuisine}</div>
          </div>
        </div>
        <Nav />
        <AppsNav apps={apps} role={ctx.role} />
        <div className="mt-auto pt-6">
          {ctx.role === "corporate" && <div className="mb-4"><NavLink href="/settings" icon={<Settings size={16} strokeWidth={1.75} />}>Settings</NavLink></div>}
          <div className="mb-3 px-2">
            <div className="text-[13.5px] font-medium">{ctx.user.name}</div>
            <div className="text-xs text-ink-3">{ctx.user.title}</div>
          </div>
          <UserSwitcher users={users.map((u) => ({ id: u.id, name: u.name, title: u.title, tenant: u.tenant }))} currentId={ctx.user.id} />
          {/* Demo-only shortcut to the internal page where the Patty team sees builder hand-offs. */}
          <Link href="/team" className="mt-2 block px-1 text-xs text-ink-3 underline-offset-2 hover:underline">Patty team inbox (internal)</Link>
        </div>
      </aside>
      <main className="min-w-0 px-5 py-7 md:px-10">
        <div className="mx-auto max-w-[1240px]">{children}</div>
      </main>
    </div>
  );
}
