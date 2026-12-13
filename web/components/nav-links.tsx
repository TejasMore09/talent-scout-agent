"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { History, Plus } from "lucide-react";

import { cn } from "@/lib/utils";

const LINKS = [
  { href: "/", label: "New run", icon: Plus, isActive: (path: string) => path === "/" },
  { href: "/runs", label: "Past runs", icon: History, isActive: (path: string) => path.startsWith("/runs") },
] as const;

export function NavLinks() {
  const pathname = usePathname();

  return (
    <nav aria-label="Main" className="ml-auto flex items-center gap-1">
      {LINKS.map(({ href, label, icon: Icon, isActive }) => {
        const active = isActive(pathname);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none",
              active && "bg-muted text-foreground",
            )}
          >
            <Icon className="size-4" aria-hidden="true" />
            {/* Icon-only on phones; the label stays available to screen readers. */}
            <span className="sr-only sm:not-sr-only">{label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
