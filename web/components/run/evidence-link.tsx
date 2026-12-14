"use client";

/**
 * Evidence links: a number in the brief or the charts that has posting ids behind it
 * (stats.evidence) becomes a button. Clicking it opens the Evidence tab filtered to
 * exactly those postings.
 */
import { createContext, useContext, type ReactNode } from "react";

import { cn } from "@/lib/utils";

/** The postings behind one number, and what to call that number in the filter chip. */
export interface EvidenceFilter {
  label: string;
  ids: string[];
}

interface EvidenceContextValue {
  /** stats.evidence: number path → posting ids. */
  evidence: Record<string, string[]>;
  showEvidence: (filter: EvidenceFilter) => void;
}

const EvidenceContext = createContext<EvidenceContextValue | null>(null);

export function EvidenceProvider({
  evidence,
  showEvidence,
  children,
}: EvidenceContextValue & { children: ReactNode }) {
  return <EvidenceContext.Provider value={{ evidence, showEvidence }}>{children}</EvidenceContext.Provider>;
}

/** The postings behind one or more evidence paths (the union, in first-seen order). */
export function idsForPaths(evidence: Record<string, string[]>, paths: string | readonly string[]): string[] {
  const list = typeof paths === "string" ? [paths] : paths;
  return [...new Set(list.flatMap((path) => evidence[path] ?? []))];
}

interface EvidenceLinkProps {
  /** The stats.evidence path, e.g. "pay.median", or several (an insight's keys): their union. */
  path: string | readonly string[];
  /** Names the metric in the filter chip and for screen readers, e.g. "median pay". */
  metric: string;
  children: ReactNode;
  className?: string;
}

/** Renders the number as a button when it has evidence; otherwise as plain text. */
export function EvidenceLink({ path, metric, children, className }: EvidenceLinkProps) {
  const context = useContext(EvidenceContext);
  const ids = context ? idsForPaths(context.evidence, path) : [];
  if (!context || ids.length === 0) return <span className={className}>{children}</span>;

  return (
    <button
      type="button"
      onClick={() => context.showEvidence({ label: metric, ids })}
      title={`Show the ${ids.length} postings behind ${metric}`}
      className={cn(
        "cursor-pointer rounded-sm underline decoration-primary/40 decoration-dotted underline-offset-4 hover:text-primary hover:decoration-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none",
        className,
      )}
    >
      {children}
      <span className="sr-only"> (show the {ids.length} postings behind {metric})</span>
    </button>
  );
}

/** For charts: lets a click on a bar open the same filter as an EvidenceLink. */
export function useShowEvidence(): ((path: string, metric: string) => void) | null {
  const context = useContext(EvidenceContext);
  if (!context) return null;
  return (path, metric) => {
    const ids = context.evidence[path] ?? [];
    if (ids.length > 0) context.showEvidence({ label: metric, ids });
  };
}
