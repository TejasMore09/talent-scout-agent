"use client";

/**
 * The postings behind the brief: a sortable, filterable table (TanStack Table v9).
 * Each row shows how the batch analysis read it (relevant, not relevant, overseas; level)
 * and its annualised pay as the stats used it. By default only the relevant postings show,
 * the ones every number is computed from. An evidence link elsewhere on the page can narrow
 * the table to the postings behind one number.
 */
import { useMemo, useState } from "react";
import {
  columnFilteringFeature,
  createColumnHelper,
  createFilteredRowModel,
  createSortedRowModel,
  filterFn_includesString,
  globalFilteringFeature,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_basic,
  tableFeatures,
  useTable,
  type SortingState,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown, ExternalLink, Filter, Search, X } from "lucide-react";

import type { EvidenceFilter } from "@/components/run/evidence-link";
import { EmptyState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { PayPeriod, Posting, PostingAnalysis, PostingPay, SeniorityLevel } from "@/lib/api/types";
import { formatDate, formatMoney, formatSalaryRange, plural } from "@/lib/format";
import { cn } from "@/lib/utils";

// v9 features are opt-in: sorting, plus a global text filter (which needs column filtering).
const features = tableFeatures({
  columnFilteringFeature,
  globalFilteringFeature,
  rowSortingFeature,
  filteredRowModel: createFilteredRowModel(),
  sortedRowModel: createSortedRowModel(),
  filterFns: { includesString: filterFn_includesString },
  sortFns: { alphanumeric: sortFn_alphanumeric, basic: sortFn_basic },
});

/** One table row: the posting plus what the analysis and the pay stats made of it. */
interface EvidenceRow {
  posting: Posting;
  /** The batch analysis's reading; null when the run has no analysis (e.g. it failed before it). */
  analysis: PostingAnalysis | null;
  /** stats.pay.by_posting entry: only for disclosed salaries. */
  pay: PostingPay | null;
}

const column = createColumnHelper<typeof features, EvidenceRow>();

/** Which postings to list: the ones the stats use, the ones the analysis left out, or both. */
type Scope = "relevant" | "excluded" | "all";

const SCOPES: readonly { value: Scope; label: string }[] = [
  { value: "relevant", label: "Relevant only" },
  { value: "excluded", label: "Excluded" },
  { value: "all", label: "All" },
];

const isRelevant = (analysis: PostingAnalysis | null): boolean =>
  analysis === null || (analysis.relevant && !analysis.overseas);

const LEVEL_LABEL: Record<SeniorityLevel, string | null> = {
  intern: "Intern",
  junior: "Junior",
  mid: "Mid-level",
  senior: "Senior",
  unknown: null,
};

const PERIOD_LABEL: Record<PayPeriod, string> = {
  annual: "posted per year",
  monthly: "from monthly pay",
  daily: "from daily pay",
  hourly: "from hourly pay",
};

/** Relevant / Not relevant / Overseas, plus the seniority level when one was read. */
function AnalysisBadges({ analysis }: { analysis: PostingAnalysis | null }) {
  if (!analysis) return null;
  const level = LEVEL_LABEL[analysis.seniority_level];
  return (
    <div className="flex flex-wrap gap-1">
      {analysis.overseas ? (
        <Badge variant="outline" className="border-warning/30 bg-warning-soft text-warning" title="The job is outside the searched country: excluded from every number">
          Overseas
        </Badge>
      ) : analysis.relevant ? (
        <Badge variant="outline" className="border-success/30 bg-success-soft text-success" title="Counted in every number">
          Relevant
        </Badge>
      ) : (
        <Badge variant="outline" className="text-muted-foreground" title="Another job that matched the search: excluded from every number">
          Not relevant
        </Badge>
      )}
      {level && <Badge variant="secondary">{level}</Badge>}
      {analysis.source === "code" && (
        <Badge variant="outline" className="text-muted-foreground" title="The model skipped this posting: kept as relevant, level from the title, skills not read">
          Read by code
        </Badge>
      )}
    </div>
  );
}

/** Middle of the posted range, used to sort by salary; undefined sorts last. */
function salaryMidpoint(posting: Posting): number | undefined {
  const { salary_min: min, salary_max: max } = posting;
  if (min !== null && max !== null) return (min + max) / 2;
  return min ?? max ?? undefined;
}

function SalaryCell({ posting, currency, pay }: { posting: Posting; currency: string; pay: PostingPay | null }) {
  const range = formatSalaryRange(posting.salary_min, posting.salary_max, currency);
  if (!range) return <span className="text-muted-foreground">Not listed</span>;
  return (
    <div className="flex flex-col items-start gap-1">
      <span className={cn("tabular-nums", posting.salary_is_predicted && "text-muted-foreground")}>{range}</span>
      {posting.salary_is_predicted ? (
        <Badge variant="outline" className="text-muted-foreground" title="Adzuna's estimate: not counted as disclosed pay">
          Estimated
        </Badge>
      ) : pay?.used === false ? (
        <Badge variant="outline" className="border-warning/30 bg-warning-soft text-warning" title="Range too wide or implausible: not used for pay figures">
          Disclosed, not used
        </Badge>
      ) : (
        <Badge variant="outline" className="border-success/30 bg-success-soft text-success">
          Disclosed
        </Badge>
      )}
    </div>
  );
}

/** The annual figure the pay stats used, with the period it was converted from. */
function AnnualPayCell({ row, currency }: { row: EvidenceRow; currency: string }) {
  const { pay } = row;
  if (!isRelevant(row.analysis)) return <span className="text-muted-foreground">Not counted</span>;
  if (!pay) return <span className="text-muted-foreground">—</span>;
  if (!pay.used || pay.annual === null) return <span className="text-muted-foreground">Not used</span>;
  return (
    <div className="flex flex-col items-start">
      <span className="font-medium tabular-nums">{formatMoney(pay.annual, currency)}</span>
      {pay.period && <span className="text-xs text-muted-foreground">{PERIOD_LABEL[pay.period]}</span>}
    </div>
  );
}

function buildColumns(postedCurrency: string, statsCurrency: string) {
  return column.columns([
    column.accessor((row) => row.posting.title, {
      id: "title",
      header: "Title",
      sortFn: "alphanumeric",
      cell: (info) => (
        <div className="flex flex-col items-start gap-1.5">
          <span className="font-medium">{info.getValue()}</span>
          <AnalysisBadges analysis={info.row.original.analysis} />
        </div>
      ),
    }),
    column.accessor((row) => row.posting.company ?? "", {
      id: "company",
      header: "Company",
      sortFn: "alphanumeric",
    }),
    column.accessor((row) => row.posting.location ?? "", {
      id: "location",
      header: "Location",
      sortFn: "alphanumeric",
    }),
    column.accessor((row) => row.posting.created ?? undefined, {
      id: "created",
      header: "Posted",
      sortFn: "basic", // ISO strings sort chronologically
      sortUndefined: "last",
      enableGlobalFilter: false,
      cell: (info) => <span className="whitespace-nowrap tabular-nums">{formatDate(info.getValue() ?? null)}</span>,
    }),
    column.accessor((row) => salaryMidpoint(row.posting), {
      id: "salary",
      header: `Salary (${postedCurrency}, as posted)`,
      sortFn: "basic",
      sortUndefined: "last",
      enableGlobalFilter: false,
      cell: (info) => (
        <SalaryCell posting={info.row.original.posting} currency={postedCurrency} pay={info.row.original.pay} />
      ),
    }),
    column.accessor((row) => (row.pay?.used ? (row.pay.annual ?? undefined) : undefined), {
      id: "annual",
      header: `Annual pay (${statsCurrency})`,
      sortFn: "basic",
      sortUndefined: "last",
      enableGlobalFilter: false,
      cell: (info) => <AnnualPayCell row={info.row.original} currency={statsCurrency} />,
    }),
    column.display({
      id: "link",
      header: () => <span className="sr-only">Link</span>,
      cell: (info) => (
        <a
          href={info.row.original.posting.url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 rounded text-primary underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
        >
          View
          <ExternalLink className="size-3.5" aria-hidden="true" />
          <span className="sr-only">{`${info.row.original.posting.title} at ${info.row.original.posting.company ?? "unknown company"} (opens in a new tab)`}</span>
        </a>
      ),
    }),
  ]);
}

const ARIA_SORT = { asc: "ascending", desc: "descending" } as const;

interface EvidenceTabProps {
  postings: Posting[];
  /** The batch analysis per posting (RunDetail.posting_analysis); empty if the run has none. */
  analysis: PostingAnalysis[];
  /** stats.pay.by_posting: how the pay stats read each disclosed salary. */
  byPosting: Record<string, PostingPay>;
  /** The currency salaries were posted in (before any conversion). */
  postedCurrency: string;
  /** The currency of the pay stats (after any conversion). */
  statsCurrency: string;
  /** Set by an evidence link: show only the postings behind that number. */
  filter: EvidenceFilter | null;
  onClearFilter: () => void;
}

export function EvidenceTab({
  postings,
  analysis,
  byPosting,
  postedCurrency,
  statsCurrency,
  filter,
  onClearFilter,
}: EvidenceTabProps) {
  const [sorting, setSorting] = useState<SortingState>([{ id: "created", desc: true }]);
  const [globalFilter, setGlobalFilter] = useState("");
  const [disclosedOnly, setDisclosedOnly] = useState(false);
  const [scope, setScope] = useState<Scope>("relevant");

  const allRows = useMemo<EvidenceRow[]>(() => {
    const byId = new Map(analysis.map((item) => [item.id, item]));
    return postings.map((posting) => ({
      posting,
      analysis: byId.get(posting.id) ?? null,
      pay: byPosting[posting.id] ?? null,
    }));
  }, [postings, analysis, byPosting]);
  const excludedCount = allRows.filter((row) => !isRelevant(row.analysis)).length;
  const hasAnalysis = analysis.length > 0;

  const columns = useMemo(() => buildColumns(postedCurrency, statsCurrency), [postedCurrency, statsCurrency]);
  const data = useMemo(() => {
    // An evidence filter names exact postings, so it replaces the relevance scope.
    const ids = filter ? new Set(filter.ids) : null;
    return allRows.filter(
      (row) =>
        (ids
          ? ids.has(row.posting.id)
          : scope === "all" || (scope === "relevant") === isRelevant(row.analysis)) &&
        (!disclosedOnly || (!row.posting.salary_is_predicted && salaryMidpoint(row.posting) !== undefined)),
    );
  }, [allRows, filter, scope, disclosedOnly]);

  const table = useTable({
    features,
    columns,
    data,
    state: { sorting, globalFilter },
    onSortingChange: setSorting,
    onGlobalFilterChange: setGlobalFilter,
    globalFilterFn: "includesString",
  });

  const rows = table.getRowModel().rows;

  if (postings.length === 0) {
    return <EmptyState title="No postings" description="This run didn't keep any postings to show." />;
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Evidence</CardTitle>
        <CardDescription>
          The job postings the brief is built on. Every number uses only the relevant postings; overseas and
          not-relevant ones are listed under Excluded. Salaries show as posted and as the annual figure the pay stats
          used. Estimated salaries are Adzuna&apos;s predictions and never count as disclosed pay.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative w-full sm:max-w-xs">
            <Label htmlFor="evidence-filter" className="sr-only">
              Filter postings by title, company or location
            </Label>
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              id="evidence-filter"
              type="search"
              placeholder="Filter by title, company, location…"
              value={globalFilter}
              onChange={(event) => setGlobalFilter(event.target.value)}
              className="pl-8"
            />
          </div>
          <div className="flex flex-wrap items-center gap-4">
            {hasAnalysis && (
              <div role="group" aria-label="Which postings to show" className="inline-flex rounded-lg border p-0.5">
                {SCOPES.map((option) => (
                  <Button
                    key={option.value}
                    variant={scope === option.value ? "secondary" : "ghost"}
                    size="sm"
                    aria-pressed={scope === option.value}
                    disabled={filter !== null}
                    onClick={() => setScope(option.value)}
                  >
                    {option.label}
                    {option.value === "excluded" && ` (${excludedCount})`}
                  </Button>
                ))}
              </div>
            )}
            <div className="flex items-center gap-2">
              <Switch id="disclosed-only" checked={disclosedOnly} onCheckedChange={setDisclosedOnly} />
              <Label htmlFor="disclosed-only">Disclosed pay only</Label>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {filter && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 py-0.5 pr-0.5 pl-2.5 text-sm text-primary">
              <Filter className="size-3.5" aria-hidden="true" />
              Filtered: {plural(filter.ids.length, "posting")} behind {filter.label}
              <Button
                variant="ghost"
                size="icon-xs"
                className="rounded-full text-primary hover:bg-primary/15 hover:text-primary"
                onClick={onClearFilter}
                aria-label="Clear the evidence filter"
              >
                <X aria-hidden="true" />
              </Button>
            </span>
          )}
          <p className="text-sm text-muted-foreground" aria-live="polite">
            Showing {rows.length} of {postings.length} postings
            {filter && hasAnalysis && " (the relevance filter is off while an evidence filter is on)"}
          </p>
        </div>

        <div className="rounded-lg border">
          <Table>
            <TableHeader>
              {table.getHeaderGroups().map((group) => (
                <TableRow key={group.id}>
                  {group.headers.map((header) => {
                    const sorted = header.column.getIsSorted();
                    const canSort = header.column.getCanSort();
                    return (
                      <TableHead key={header.id} aria-sort={sorted ? ARIA_SORT[sorted] : canSort ? "none" : undefined}>
                        {header.isPlaceholder ? null : canSort ? (
                          <button
                            type="button"
                            onClick={header.column.getToggleSortingHandler()}
                            className="-ml-1 inline-flex items-center gap-1 rounded px-1 py-0.5 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                          >
                            <table.FlexRender header={header} />
                            {sorted === "asc" ? (
                              <ArrowUp className="size-3.5" aria-hidden="true" />
                            ) : sorted === "desc" ? (
                              <ArrowDown className="size-3.5" aria-hidden="true" />
                            ) : (
                              <ArrowUpDown className="size-3.5 opacity-40" aria-hidden="true" />
                            )}
                          </button>
                        ) : (
                          <table.FlexRender header={header} />
                        )}
                      </TableHead>
                    );
                  })}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody>
              {rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={columns.length} className="py-10 text-center text-muted-foreground">
                    No postings match these filters.
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((row) => (
                  <TableRow key={row.id}>
                    {row.getAllCells().map((cell) => (
                      <TableCell key={cell.id} className="align-top whitespace-normal">
                        <table.FlexRender cell={cell} />
                      </TableCell>
                    ))}
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}
