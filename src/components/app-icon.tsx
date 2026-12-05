import { icons, Boxes } from "lucide-react";
import { cn } from "@/lib/utils";

/** Renders a lucide icon by name (apps store their icon name in the manifest). */
export function AppIcon({ name, className, size = 16 }: { name: string; className?: string; size?: number }) {
  const Icon = (icons as Record<string, typeof Boxes>)[name] ?? Boxes;
  return <Icon size={size} strokeWidth={1.75} className={cn(className)} aria-hidden />;
}
