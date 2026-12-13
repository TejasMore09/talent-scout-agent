import type { Metadata } from "next";

import { NewRunView } from "@/components/run/new-run-view";

export const metadata: Metadata = { title: "New run" };

export default function NewRunPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Scout a talent market</h1>
        <p className="text-muted-foreground">
          Get demand, pay and skills for a role, with every number traced to real job postings.
        </p>
      </div>
      <NewRunView />
    </div>
  );
}
