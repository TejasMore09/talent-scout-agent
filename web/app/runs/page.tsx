import type { Metadata } from "next";
import Link from "next/link";
import { Plus } from "lucide-react";

import { RunsList } from "@/components/run/runs-list";
import { Button } from "@/components/ui/button";

export const metadata: Metadata = { title: "Past runs" };

export default function RunsPage() {
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Past runs</h1>
          <p className="text-muted-foreground">Every run, newest first. Paused runs can be answered from here.</p>
        </div>
        <Button asChild>
          <Link href="/">
            <Plus aria-hidden="true" />
            New run
          </Link>
        </Button>
      </div>
      <RunsList />
    </div>
  );
}
