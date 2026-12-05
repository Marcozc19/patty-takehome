"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import clsx from "clsx";
import { LinkSpinner } from "./pending";
import { LayoutDashboard, UtensilsCrossed, Truck, Star } from "lucide-react";

const ITEMS = [
  { href: "/dashboard", label: "Dashboard", icon: <LayoutDashboard size={16} strokeWidth={1.75} /> },
  { href: "/menu", label: "Menu & recipes", icon: <UtensilsCrossed size={16} strokeWidth={1.75} /> },
  { href: "/purchases", label: "Purchases", icon: <Truck size={16} strokeWidth={1.75} /> },
  { href: "/reviews", label: "Reviews & ratings", icon: <Star size={16} strokeWidth={1.75} /> },
];

export function Nav() {
  return (
    <nav className="flex flex-col gap-0.5" aria-label="Main">
      {ITEMS.map((i) => <NavLink key={i.href} href={i.href} icon={i.icon}>{i.label}</NavLink>)}
    </nav>
  );
}

/** Sidebar link with active state. `exact` = only active on this exact path. */
export function NavLink({ href, icon, children, exact }: { href: string; icon: ReactNode; children: ReactNode; exact?: boolean }) {
  const path = usePathname();
  const active = exact ? path === href : path === href || path.startsWith(href + "/");
  return (
    <Link href={href} aria-current={active ? "page" : undefined}
      className={clsx("relative flex items-center gap-2.5 rounded-md px-3 py-2 text-[14px] transition-all select-none active:scale-[0.98] active:bg-card",
        active ? "bg-card font-medium text-foreground shadow-[0_0_0_1px_var(--border)]" : "text-ink-2 hover:bg-white/60")}>
      {active && <span className="absolute inset-y-2 left-0 w-[3px] rounded-r bg-brand" aria-hidden />}
      <span className={active ? "text-brand" : "text-ink-3"}>{icon}</span>
      <span className="truncate">{children}</span>
      <LinkSpinner className="ml-auto text-ink-3" />
    </Link>
  );
}
