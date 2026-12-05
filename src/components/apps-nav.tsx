import Link from "next/link";
import { LinkSpinner } from "./pending";
import { Plus, LayoutGrid, MessageSquarePlus } from "lucide-react";
import type { SidebarApp } from "@/server/data/apps";
import { NavLink } from "./nav";
import { AppIcon } from "./app-icon";

/**
 * Sidebar "Apps" section.
 *  Corporate: their published apps + "All apps" (library) + "Build an app".
 *  GM: the apps published to them + "Request a tool".
 * Apps sit next to native pages on purpose: to a GM they're just part of the platform.
 */
export function AppsNav({ apps, role }: { apps: SidebarApp[]; role: "corporate" | "gm" | "agm" | "kitchen_manager" }) {
  return (
    <div className="mt-6">
      <div className="px-3 pb-1.5 text-xs font-medium text-ink-3">Apps</div>
      <div className="flex flex-col gap-0.5">
        {apps.map((a) => (
          <NavLink key={a.id} href={`/apps/${a.id}`} icon={<AppIcon name={a.icon} />}>{a.name}</NavLink>
        ))}
        <NavLink href="/apps" exact icon={<LayoutGrid size={16} strokeWidth={1.75} />}>All apps</NavLink>
        {role === "corporate" ? (
          <>
            <Link href="/apps/new" className="mt-1 flex items-center gap-2.5 rounded-md border border-dashed border-border px-3 py-2 text-[13.5px] text-ink-2 transition-all select-none hover:border-brand hover:text-foreground active:scale-[0.98] active:bg-card">
              <Plus size={16} strokeWidth={1.75} className="text-brand" /> Build an app
              <LinkSpinner className="ml-auto text-ink-3" />
            </Link>
          </>
        ) : (
          <NavLink href="/apps/request" icon={<MessageSquarePlus size={16} strokeWidth={1.75} />}>Request a tool</NavLink>
        )}
      </div>
    </div>
  );
}
