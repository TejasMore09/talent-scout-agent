"use client";

/** A small warning when one employer posted more than 20% of the relevant postings. */
import { Building2 } from "lucide-react";

import { EvidenceLink } from "@/components/run/evidence-link";
import type { Stats } from "@/lib/api/types";
import { formatPercent } from "@/lib/format";

export function ConcentrationWarning({ stats }: { stats: Stats }) {
  const concentration = stats.employer_concentration;
  if (!concentration) return null;
  return (
    <p role="note" className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning-soft px-3 py-2 text-sm text-warning">
      <Building2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span>
        {concentration.name} posted{" "}
        <EvidenceLink path="employer_concentration.share" metric={`${concentration.name}'s postings`} className="font-medium">
          {concentration.count} of {stats.postings_relevant}
        </EvidenceLink>{" "}
        relevant postings ({formatPercent(concentration.share)}); counts lean on one employer.
      </span>
    </p>
  );
}
