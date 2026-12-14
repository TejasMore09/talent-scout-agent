"use client";

import { useState, type FormEvent } from "react";
import { Loader2, Sparkles } from "lucide-react";

import { ErrorState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { isFieldError } from "@/lib/api/errors";
import { MAX_REQUEST_CHARS } from "@/lib/api/limits";
import { ApiError, type RunRecord, type StartRunRequest } from "@/lib/api/types";
import type { ServerWarmup } from "@/lib/hooks/use-server-warmup";
import { ADZUNA_COUNTRIES, AUTO, CURRENCIES, EXAMPLE_REQUESTS } from "@/lib/markets";
import { useStartRun } from "@/lib/queries";

/** Builds the POST /runs body, leaving out settings left on "Auto". */
function toStartRunRequest(request: string, country: string, currency: string, reviewPlan: boolean): StartRunRequest {
  return {
    request: request.trim(),
    ...(country !== AUTO && { country }),
    ...(currency !== AUTO && { currency }),
    review_plan: reviewPlan,
  };
}

/** The message for a 422 about one field, shown next to it, or null. */
function fieldMessage(error: unknown, field: string): string | null {
  return isFieldError(error, field) ? error.message : null;
}

interface NewRunFormProps {
  onStarted: (run: RunRecord) => void;
  /** The API's wake-up state: a start pressed while it sleeps is sent once it answers. */
  warmup: ServerWarmup;
}

export function NewRunForm({ onStarted, warmup }: NewRunFormProps) {
  const [request, setRequest] = useState("");
  const [country, setCountry] = useState(AUTO);
  const [currency, setCurrency] = useState(AUTO);
  const [reviewPlan, setReviewPlan] = useState(false);
  const [showEmptyError, setShowEmptyError] = useState(false);
  const [waitingForServer, setWaitingForServer] = useState(false);
  const startRun = useStartRun();

  /** Sends POST /runs once the server answers /health. */
  const startWhenReady = (body: StartRunRequest): void => {
    setWaitingForServer(true);
    warmup.whenReady(() => {
      setWaitingForServer(false);
      start(body);
    });
  };

  const start = (body: StartRunRequest): void => {
    startRun.mutate(body, {
      onSuccess: onStarted,
      onError: (error) => {
        // No answer at all: the server went to sleep. Wait for it to wake, then send again.
        if (error instanceof ApiError && error.code === "network_error") {
          startRun.reset();
          warmup.recheck();
          startWhenReady(body);
        }
      },
    });
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!request.trim()) {
      setShowEmptyError(true);
      return;
    }
    const body = toStartRunRequest(request, country, currency, reviewPlan);
    if (warmup.status === "ready") start(body);
    else startWhenReady(body);
  };

  const editField = (): void => {
    if (startRun.isError) startRun.reset(); // a fixed field clears its error
  };

  const error = startRun.error;
  const isEmptyRequestError = error instanceof ApiError && error.code === "invalid_run_state" && error.status === 422;
  const requestError = showEmptyError
    ? "Describe the role you're hiring for, e.g. \u201cData Analyst, Bangalore\u201d."
    : (fieldMessage(error, "request") ?? (isEmptyRequestError ? error.message : null));
  const countryError = fieldMessage(error, "country");
  const currencyError = fieldMessage(error, "currency");
  const formError = startRun.isError && !requestError && !countryError && !currencyError;
  // Waiting on a sleeping server keeps the form locked, unless we gave up (then Scout tries again).
  const waking = waitingForServer && warmup.status !== "asleep";
  const busy = startRun.isPending || waking;

  return (
    <Card>
      <form onSubmit={handleSubmit} noValidate>
        <CardHeader>
          <CardTitle>What are you hiring for?</CardTitle>
          <CardDescription>
            A role and a location is enough. The agent asks if anything is unclear, then reads live job
            postings and writes a brief.
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-5 pt-4">
          <div className="space-y-2">
            <div className="flex items-baseline justify-between gap-2">
              <Label htmlFor="request">Hiring request</Label>
              <span id="request-count" className="text-xs text-muted-foreground tabular-nums">
                {request.length}/{MAX_REQUEST_CHARS}
              </span>
            </div>
            <Textarea
              id="request"
              value={request}
              onChange={(event) => {
                setRequest(event.target.value);
                if (event.target.value.trim()) setShowEmptyError(false);
                editField();
              }}
              placeholder="e.g. Senior Data Analyst, Bangalore, hybrid"
              maxLength={MAX_REQUEST_CHARS}
              rows={3}
              disabled={busy}
              aria-invalid={requestError ? true : undefined}
              aria-describedby={`${requestError ? "request-error" : "request-hint"} request-count`}
            />
            {requestError ? (
              <p id="request-error" role="alert" className="text-sm text-destructive">
                {requestError}
              </p>
            ) : (
              <div id="request-hint" className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                <span>Try:</span>
                {EXAMPLE_REQUESTS.map((example) => (
                  <Button
                    key={example}
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={busy}
                    onClick={() => setRequest(example)}
                  >
                    {example}
                  </Button>
                ))}
              </div>
            )}
          </div>

          <fieldset className="grid gap-4 sm:grid-cols-2">
            <legend className="mb-2 text-sm font-medium">
              Market settings <span className="font-normal text-muted-foreground">(optional)</span>
            </legend>
            <div className="space-y-2">
              <Label htmlFor="country">Country</Label>
              <Select
                value={country}
                onValueChange={(value) => {
                  setCountry(value);
                  editField();
                }}
                disabled={busy}
              >
                <SelectTrigger
                  id="country"
                  className="w-full"
                  aria-invalid={countryError ? true : undefined}
                  aria-describedby={countryError ? "country-error" : undefined}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={AUTO}>Detect from the request</SelectItem>
                  {ADZUNA_COUNTRIES.map(({ code, name }) => (
                    <SelectItem key={code} value={code}>
                      {name} ({code})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {countryError && (
                <p id="country-error" role="alert" className="text-sm text-destructive">
                  {countryError}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="currency">Currency</Label>
              <Select
                value={currency}
                onValueChange={(value) => {
                  setCurrency(value);
                  editField();
                }}
                disabled={busy}
              >
                <SelectTrigger
                  id="currency"
                  className="w-full"
                  aria-invalid={currencyError ? true : undefined}
                  aria-describedby={currencyError ? "currency-error" : undefined}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={AUTO}>Local currency</SelectItem>
                  {CURRENCIES.map((code) => (
                    <SelectItem key={code} value={code}>
                      {code}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {currencyError && (
                <p id="currency-error" role="alert" className="text-sm text-destructive">
                  {currencyError}
                </p>
              )}
            </div>
            <div className="flex items-start gap-3 sm:col-span-2">
              <Checkbox
                id="review-plan"
                checked={reviewPlan}
                onCheckedChange={(checked) => setReviewPlan(checked === true)}
                disabled={busy}
                aria-describedby="review-plan-hint"
                className="mt-0.5"
              />
              <div className="space-y-1">
                <Label htmlFor="review-plan">Review the search plan before fetching</Label>
                <p id="review-plan-hint" className="text-sm text-muted-foreground">
                  The run pauses after planning so you can approve or edit the titles and location.
                </p>
              </div>
            </div>
          </fieldset>

          {formError && <ErrorState title="Couldn't start the run" error={startRun.error} />}
        </CardContent>

        <CardFooter className="mt-2 justify-end">
          <Button type="submit" size="lg" disabled={busy}>
            {busy ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Sparkles aria-hidden="true" />}
            {waking ? "Waking the server…" : busy ? "Starting…" : "Scout the market"}
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}
