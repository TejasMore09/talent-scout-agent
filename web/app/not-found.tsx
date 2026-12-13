import Link from "next/link";

import { EmptyState } from "@/components/states";
import { Button } from "@/components/ui/button";

export default function NotFound() {
  return (
    <EmptyState
      title="Page not found"
      description="The page you were looking for doesn't exist."
      action={
        <Button asChild>
          <Link href="/">Start a new run</Link>
        </Button>
      }
    />
  );
}
