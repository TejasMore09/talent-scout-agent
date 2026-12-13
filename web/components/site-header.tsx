import Link from "next/link";
import { Suspense } from "react";
import { Radar } from "lucide-react";

import { NavLinks } from "@/components/nav-links";
import { Badge } from "@/components/ui/badge";
import { USE_MOCKS } from "@/lib/config";

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-40 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
      <div className="mx-auto flex h-14 w-full max-w-6xl items-center gap-4 px-4 sm:px-6">
        <Link
          href="/"
          className="flex items-center gap-2 rounded-md font-semibold tracking-tight whitespace-nowrap focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
        >
          <Radar className="size-5 text-primary" aria-hidden="true" />
          <span>Talent Market Scout</span>
        </Link>
        {USE_MOCKS && (
          <Badge variant="outline" className="hidden border-warning/40 bg-warning-soft text-warning sm:inline-flex">
            Mock data
          </Badge>
        )}
        {/* NavLinks reads the URL, so it renders inside Suspense (Cache Components). */}
        <Suspense fallback={<nav aria-label="Main" className="ml-auto" />}>
          <NavLinks />
        </Suspense>
      </div>
    </header>
  );
}
