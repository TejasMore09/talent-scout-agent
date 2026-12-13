/** Small badges that carry meaning in text and icon, never colour alone. */
import { AlertTriangle, CheckCircle2, CircleDashed, Loader2, MessageCircleQuestion, XCircle } from "lucide-react";
import type { LucideIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { Confidence, OutlookRating, RunStatus } from "@/lib/api/types";
import { cn } from "@/lib/utils";

const STATUS_STYLE: Record<RunStatus, { label: string; icon: LucideIcon; className: string }> = {
  pending: { label: "Pending", icon: CircleDashed, className: "border-border bg-muted text-muted-foreground" },
  running: { label: "Running", icon: Loader2, className: "border-primary/30 bg-primary/10 text-primary" },
  awaiting_input: {
    label: "Needs answers",
    icon: MessageCircleQuestion,
    className: "border-warning/30 bg-warning-soft text-warning",
  },
  completed: { label: "Completed", icon: CheckCircle2, className: "border-success/30 bg-success-soft text-success" },
  failed: { label: "Failed", icon: XCircle, className: "border-destructive/30 bg-destructive/10 text-destructive" },
};

export function RunStatusBadge({ status }: { status: RunStatus }) {
  const { label, icon: Icon, className } = STATUS_STYLE[status];
  return (
    <Badge variant="outline" className={className}>
      <Icon className={cn(status === "running" && "animate-spin")} aria-hidden="true" />
      {label}
    </Badge>
  );
}

const OUTLOOK_STYLE: Record<OutlookRating, { icon: LucideIcon; className: string }> = {
  Favourable: { icon: CheckCircle2, className: "border-success/30 bg-success-soft text-success" },
  Competitive: { icon: AlertTriangle, className: "border-warning/30 bg-warning-soft text-warning" },
  "Hard to fill": { icon: XCircle, className: "border-destructive/30 bg-destructive/10 text-destructive" },
};

export function OutlookBadge({ rating, className }: { rating: OutlookRating; className?: string }) {
  const { icon: Icon, className: tone } = OUTLOOK_STYLE[rating];
  return (
    <Badge variant="outline" className={cn(tone, className)}>
      <Icon aria-hidden="true" />
      <span>
        <span className="sr-only">Hiring outlook: </span>
        {rating}
      </span>
    </Badge>
  );
}

const CONFIDENCE_STYLE: Record<Confidence, { bars: number; className: string }> = {
  High: { bars: 3, className: "border-success/30 bg-success-soft text-success" },
  Medium: { bars: 2, className: "border-warning/30 bg-warning-soft text-warning" },
  Low: { bars: 1, className: "border-border bg-muted text-muted-foreground" },
};

/**
 * "High confidence" chip with a 3-bar meter (the bars are decorative; the text carries it).
 * With a reason (stats.confidence.reasons), the chip is focusable and shows it as a tooltip.
 */
export function ConfidenceChip({ confidence, reason }: { confidence: Confidence; reason?: string }) {
  const { bars, className } = CONFIDENCE_STYLE[confidence];
  const chip = (
    <Badge variant="outline" className={className}>
      <span className="flex items-end gap-px" aria-hidden="true">
        {[1, 2, 3].map((level) => (
          <span
            key={level}
            className={cn("w-0.5 rounded-sm bg-current", level > bars && "opacity-25")}
            style={{ height: `${4 + level * 2}px` }}
          />
        ))}
      </span>
      {confidence} confidence
    </Badge>
  );
  if (!reason) return chip;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="inline-flex cursor-help rounded-4xl focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
          aria-label={`${confidence} confidence: ${reason}`}
        >
          {chip}
        </button>
      </TooltipTrigger>
      <TooltipContent>{reason}</TooltipContent>
    </Tooltip>
  );
}

/** "Limited data" marker: the outlook guard was applied (few postings or a country-wide proxy). */
export function LimitedDataBadge() {
  return (
    <Badge variant="outline" className="border-warning/30 bg-warning-soft text-warning">
      <AlertTriangle aria-hidden="true" />
      Limited data
    </Badge>
  );
}
