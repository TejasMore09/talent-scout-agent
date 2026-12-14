"use client";

/**
 * stats.funnel as one line: "101 fetched → 92 unique → 74 after title filter → 74 analysed →
 * 51 relevant (excluded: 0 overseas, 23 not relevant)". The funnel is the one source for every
 * posting count, so the UI never derives these itself. Steps with posting ids are evidence links.
 */
import { Fragment } from "react";

import { EvidenceLink } from "@/components/run/evidence-link";
import type { Funnel } from "@/lib/api/types";
import { cn } from "@/lib/utils";

const STEPS: readonly { key: keyof Funnel; label: string; path?: string }[] = [
  { key: "fetched", label: "fetched" }, // traced through the fetch log, not posting ids
  { key: "unique", label: "unique" },
  { key: "after_title_filter", label: "after title filter", path: "funnel.after_title_filter" },
  { key: "analysed", label: "analysed", path: "funnel.analysed" },
  { key: "relevant", label: "relevant", path: "funnel.relevant" },
];

export function FunnelLine({ funnel, className }: { funnel: Funnel; className?: string }) {
  return (
    <p className={cn("text-sm text-muted-foreground", className)}>
      <span className="sr-only">Postings funnel: </span>
      {STEPS.map((step, index) => (
        <Fragment key={step.key}>
          {index > 0 && <span aria-hidden="true"> → </span>}
          <span className={cn("whitespace-nowrap", step.key === "relevant" && "font-medium text-foreground")}>
            {step.path ? (
              <EvidenceLink path={step.path} metric={`postings ${step.label}`} className="tabular-nums">
                {funnel[step.key]}
              </EvidenceLink>
            ) : (
              <span className="tabular-nums">{funnel[step.key]}</span>
            )}{" "}
            {step.label}
          </span>
        </Fragment>
      ))}{" "}
      <span className="whitespace-nowrap">
        (excluded:{" "}
        <EvidenceLink path="funnel.excluded_overseas" metric="overseas postings" className="tabular-nums">
          {funnel.excluded_overseas}
        </EvidenceLink>{" "}
        overseas,{" "}
        <EvidenceLink path="funnel.excluded_not_relevant" metric="postings not relevant to the role" className="tabular-nums">
          {funnel.excluded_not_relevant}
        </EvidenceLink>{" "}
        not relevant)
      </span>
    </p>
  );
}
