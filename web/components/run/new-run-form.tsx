"use client";

import { useState, type FormEvent } from "react";
import { Loader2, Sparkles } from "lucide-react";

import { ErrorState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { RunRecord, StartRunRequest } from "@/lib/api/types";
import { ADZUNA_COUNTRIES, AUTO, CURRENCIES, EXAMPLE_REQUESTS } from "@/lib/markets";
import { useStartRun } from "@/lib/queries";

const MAX_REQUEST_LENGTH = 300;

/** Builds the POST /runs body, leaving out settings left on "Auto". */
function toStartRunRequest(request: string, country: string, currency: string): StartRunRequest {
  return {
    request: request.trim(),
    ...(country !== AUTO && { country }),
    ...(currency !== AUTO && { currency }),
  };
}

export function NewRunForm({ onStarted }: { onStarted: (run: RunRecord) => void }) {
  const [request, setRequest] = useState("");
  const [country, setCountry] = useState(AUTO);
  const [currency, setCurrency] = useState(AUTO);
  const [showEmptyError, setShowEmptyError] = useState(false);
  const startRun = useStartRun();

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!request.trim()) {
      setShowEmptyError(true);
      return;
    }
    startRun.mutate(toStartRunRequest(request, country, currency), { onSuccess: onStarted });
  };

  const busy = startRun.isPending;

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
            <Label htmlFor="request">Hiring request</Label>
            <Textarea
              id="request"
              value={request}
              onChange={(event) => {
                setRequest(event.target.value);
                if (event.target.value.trim()) setShowEmptyError(false);
              }}
              placeholder="e.g. Senior Data Analyst, Bangalore, hybrid"
              maxLength={MAX_REQUEST_LENGTH}
              rows={3}
              disabled={busy}
              aria-invalid={showEmptyError || undefined}
              aria-describedby={showEmptyError ? "request-error" : "request-hint"}
            />
            {showEmptyError ? (
              <p id="request-error" className="text-sm text-destructive">
                Describe the role you&apos;re hiring for, e.g. &ldquo;Data Analyst, Bangalore&rdquo;.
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
              <Select value={country} onValueChange={setCountry} disabled={busy}>
                <SelectTrigger id="country" className="w-full">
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
            </div>
            <div className="space-y-2">
              <Label htmlFor="currency">Currency</Label>
              <Select value={currency} onValueChange={setCurrency} disabled={busy}>
                <SelectTrigger id="currency" className="w-full">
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
            </div>
          </fieldset>

          {startRun.isError && <ErrorState title="Couldn't start the run" error={startRun.error} />}
        </CardContent>

        <CardFooter className="mt-2 justify-end">
          <Button type="submit" size="lg" disabled={busy}>
            {busy ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Sparkles aria-hidden="true" />}
            {busy ? "Starting…" : "Scout the market"}
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}
