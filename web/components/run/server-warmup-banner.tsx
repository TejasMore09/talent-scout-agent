"use client";

/** The calm notice while the free-tier API wakes up (see useServerWarmup). Nothing when it's up. */
import { CloudOff, Database, Loader2, RefreshCw } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { ServerWarmup } from "@/lib/hooks/use-server-warmup";

export function ServerWarmupBanner({ warmup }: { warmup: ServerWarmup }) {
  const { status, recheck } = warmup;
  if (status === "waking") {
    return (
      <Alert role="status" className="border-primary/30 bg-primary/5">
        <Loader2 className="animate-spin" aria-hidden="true" />
        <AlertTitle>Waking up the server (free tier, up to ~50 s)</AlertTitle>
        <AlertDescription>
          It sleeps when nobody has used it for a while. You can write your request meanwhile; pressing Scout
          starts it as soon as the server answers.
        </AlertDescription>
      </Alert>
    );
  }
  if (status === "database") {
    return (
      <Alert role="status" className="border-warning/40 bg-warning-soft">
        <Database aria-hidden="true" />
        <AlertTitle>The server can&apos;t reach its database right now. Try again shortly.</AlertTitle>
        <AlertDescription>Checking again every few seconds.</AlertDescription>
      </Alert>
    );
  }
  if (status === "asleep") {
    return (
      <Alert variant="destructive">
        <CloudOff aria-hidden="true" />
        <AlertTitle>The server didn&apos;t wake up. Try again.</AlertTitle>
        <AlertDescription>
          <Button size="sm" variant="outline" className="mt-2" onClick={recheck}>
            <RefreshCw aria-hidden="true" />
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  return null;
}
