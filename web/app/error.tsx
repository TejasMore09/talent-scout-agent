"use client";

import { ErrorState } from "@/components/states";

/** Last-resort boundary for unexpected render errors in any page. `retry` re-fetches and re-renders. */
export default function PageError({ error, retry }: { error: unknown; retry: () => void }) {
  return <ErrorState title="This page hit an unexpected error" error={error} onRetry={retry} />;
}
