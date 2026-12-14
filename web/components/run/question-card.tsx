"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Loader2, MessageCircleQuestion } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { isFieldError } from "@/lib/api/errors";
import { MAX_ANSWER_CHARS, MAX_ANSWERS } from "@/lib/api/limits";

interface QuestionCardProps {
  questions: string[];
  round: 1 | 2 | null;
  submitting: boolean;
  onSubmit: (answers: string[]) => void;
  /** The resume request's error, when the server rejected the answers (422 validation_error). */
  error?: unknown;
}

/** The clarifying pause: one labelled input per question; submitting resumes the run. */
export function QuestionCard({ questions, round, submitting, onSubmit, error }: QuestionCardProps) {
  const shown = questions.slice(0, MAX_ANSWERS); // the server sends 1-3 and accepts at most 3 answers
  const [answers, setAnswers] = useState<string[]>(() => questions.map(() => ""));
  const firstInput = useRef<HTMLInputElement>(null);

  // Move focus to the first answer so keyboard and screen-reader users land on the question.
  useEffect(() => {
    firstInput.current?.focus();
  }, []);

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    onSubmit(answers.slice(0, MAX_ANSWERS).map((answer) => answer.trim()));
  };

  return (
    <Card className="border-warning/40 ring-4 ring-warning-soft">
      <form onSubmit={handleSubmit} aria-describedby="question-card-help">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <MessageCircleQuestion className="size-5 text-warning" aria-hidden="true" />
            The agent needs a little more detail
          </CardTitle>
          <CardDescription id="question-card-help">
            {round === 2 ? "Last round of questions. " : ""}
            Answer what you can. A blank answer lets the agent {round === 2 ? "state an assumption" : "ask once more or assume"}.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 pt-4">
          {shown.map((question, index) => {
            const answerError = isFieldError(error, `answers.${index}`) ? error.message : null;
            return (
              <div key={question} className="space-y-1.5">
                <Label htmlFor={`answer-${index}`} className="leading-snug">
                  <span className="mr-1 text-muted-foreground">
                    {index + 1}/{shown.length}
                  </span>
                  {question}
                </Label>
                <Input
                  id={`answer-${index}`}
                  ref={index === 0 ? firstInput : undefined}
                  value={answers[index]}
                  disabled={submitting}
                  autoComplete="off"
                  maxLength={MAX_ANSWER_CHARS}
                  aria-invalid={answerError ? true : undefined}
                  aria-describedby={`answer-${index}-count${answerError ? ` answer-${index}-error` : ""}`}
                  onChange={(event) =>
                    setAnswers((current) => current.map((value, i) => (i === index ? event.target.value : value)))
                  }
                />
                <div className="flex justify-between gap-2 text-xs">
                  <span id={`answer-${index}-error`} role={answerError ? "alert" : undefined} className="text-destructive">
                    {answerError}
                  </span>
                  <span id={`answer-${index}-count`} className="text-muted-foreground tabular-nums">
                    {answers[index].length}/{MAX_ANSWER_CHARS}
                  </span>
                </div>
              </div>
            );
          })}
          {isFieldError(error, "answers") && !/^answers\.\d/.test(error.field ?? "") && (
            <p role="alert" className="text-sm text-destructive">
              {error.message}
            </p>
          )}
        </CardContent>
        <CardFooter className="mt-4 justify-end">
          <Button type="submit" disabled={submitting}>
            {submitting && <Loader2 className="animate-spin" aria-hidden="true" />}
            {submitting ? "Resuming…" : "Continue run"}
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}
