"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { ClipboardList, Loader2, Plus, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { isFieldError } from "@/lib/api/errors";
import { MAX_PLAN_LOCATION_CHARS, MAX_PLAN_TITLE_CHARS, MAX_PLAN_TITLES } from "@/lib/api/limits";
import type { PlanDecision, PlanForReview } from "@/lib/api/types";
import { ADZUNA_COUNTRIES } from "@/lib/markets";

interface PlanCardProps {
  plan: PlanForReview;
  submitting: boolean;
  onSubmit: (decision: PlanDecision) => void;
  /** The resume request's error, when the server rejected the edit (422 validation_error). */
  error?: unknown;
}

/** Trimmed, non-empty titles without duplicates (the server cleans the edit the same way). */
function cleanTitles(titles: readonly string[]): string[] {
  const seen = new Set<string>();
  return titles
    .map((title) => title.trim())
    .filter((title) => {
      const key = title.toLowerCase();
      if (!title || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function sameTitles(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((title, index) => title === b[index]);
}

function countryName(code: string): string {
  const match = ADZUNA_COUNTRIES.find((country) => country.code === code.toLowerCase());
  return match ? `${match.name} (${code})` : code;
}

/**
 * The plan review pause: the search the agent is about to run. The user approves it, or edits the
 * titles and location; only the fields that changed are sent.
 */
export function PlanCard({ plan, submitting, onSubmit, error }: PlanCardProps) {
  const [titles, setTitles] = useState<string[]>(() => plan.titles.slice(0, MAX_PLAN_TITLES));
  const [location, setLocation] = useState(plan.location);
  const heading = useRef<HTMLHeadingElement>(null);

  // Move focus to the card so keyboard and screen-reader users land on the plan.
  useEffect(() => {
    heading.current?.focus();
  }, []);

  const editedTitles = cleanTitles(titles);
  const titlesChanged = editedTitles.length > 0 && !sameTitles(editedTitles, plan.titles);
  const locationChanged = location.trim() !== "" && location.trim() !== plan.location;
  const changed = titlesChanged || locationChanged;

  const approve = (): void => onSubmit({ action: "approve" });

  const submitEdits = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!changed) return;
    onSubmit({
      action: "edit",
      ...(titlesChanged && { titles: editedTitles }),
      ...(locationChanged && { location: location.trim() }),
    });
  };

  const setTitle = (index: number, value: string): void =>
    setTitles((current) => current.map((title, i) => (i === index ? value : title)));
  const removeTitle = (index: number): void => setTitles((current) => current.filter((_, i) => i !== index));
  const addTitle = (): void => setTitles((current) => [...current, ""]);

  const titlesError = isFieldError(error, "plan.titles") ? error.message : null;
  const locationError = isFieldError(error, "plan.location") ? error.message : null;

  return (
    <Card className="border-warning/40 ring-4 ring-warning-soft">
      <form onSubmit={submitEdits} aria-describedby="plan-card-help">
        <CardHeader>
          <CardTitle>
            <h2 ref={heading} tabIndex={-1} className="flex items-center gap-2 text-base outline-none">
              <ClipboardList className="size-5 text-warning" aria-hidden="true" />
              Review the search plan
            </h2>
          </CardTitle>
          <CardDescription id="plan-card-help">
            Nothing has been fetched yet. Approve the plan, or change the titles or location and search with your
            edits.
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-5 pt-4">
          <fieldset className="space-y-2" aria-describedby={titlesError ? "plan-titles-error" : undefined}>
            <legend className="mb-2 text-sm font-medium">
              Job titles to search{" "}
              <span className="font-normal text-muted-foreground">
                ({titles.length}/{MAX_PLAN_TITLES})
              </span>
            </legend>
            {titles.map((title, index) => (
              <div key={index} className="flex items-center gap-2">
                <Label htmlFor={`plan-title-${index}`} className="sr-only">
                  Title {index + 1}
                </Label>
                <Input
                  id={`plan-title-${index}`}
                  value={title}
                  disabled={submitting}
                  autoComplete="off"
                  maxLength={MAX_PLAN_TITLE_CHARS}
                  aria-invalid={titlesError ? true : undefined}
                  onChange={(event) => setTitle(index, event.target.value)}
                />
                <span className="w-12 shrink-0 text-right text-xs text-muted-foreground tabular-nums">
                  {title.length}/{MAX_PLAN_TITLE_CHARS}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={submitting || titles.length <= 1}
                  aria-label={`Remove title ${index + 1}${title.trim() ? `: ${title.trim()}` : ""}`}
                  onClick={() => removeTitle(index)}
                >
                  <X aria-hidden="true" />
                </Button>
              </div>
            ))}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={submitting || titles.length >= MAX_PLAN_TITLES}
              onClick={addTitle}
            >
              <Plus aria-hidden="true" />
              Add title
            </Button>
            {titlesError && (
              <p id="plan-titles-error" role="alert" className="text-sm text-destructive">
                {titlesError}
              </p>
            )}
          </fieldset>

          <div className="space-y-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <Label htmlFor="plan-location">Location</Label>
              <span id="plan-location-count" className="text-xs text-muted-foreground tabular-nums">
                {location.length}/{MAX_PLAN_LOCATION_CHARS}
              </span>
            </div>
            <Input
              id="plan-location"
              value={location}
              disabled={submitting}
              autoComplete="off"
              maxLength={MAX_PLAN_LOCATION_CHARS}
              aria-invalid={locationError ? true : undefined}
              aria-describedby={`plan-location-count${locationError ? " plan-location-error" : ""}`}
              onChange={(event) => setLocation(event.target.value)}
            />
            {locationError && (
              <p id="plan-location-error" role="alert" className="text-sm text-destructive">
                {locationError}
              </p>
            )}
          </div>

          <dl className="grid gap-3 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-muted-foreground">Country</dt>
              <dd className="font-medium">{countryName(plan.country)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Posted within</dt>
              <dd className="font-medium">Last {plan.max_days_old} days</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Target postings</dt>
              <dd className="font-medium tabular-nums">{plan.target_postings}</dd>
            </div>
          </dl>
        </CardContent>

        <CardFooter className="mt-4 flex-wrap justify-end gap-2">
          <Button type="submit" variant="outline" disabled={submitting || !changed}>
            Search with my edits
          </Button>
          <Button type="button" disabled={submitting} onClick={approve}>
            {submitting && <Loader2 className="animate-spin" aria-hidden="true" />}
            {submitting ? "Resuming…" : "Approve and search"}
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}
