"use client";

/**
 * The postings behind the brief: a sortable, filterable table (TanStack Table v9).
 * An evidence link elsewhere on the page can narrow it to the postings behind one number.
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
import type { Posting } from "@/lib/api/types";
import { formatDate, formatSalaryRange, plural } from "@/lib/format";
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

const column = createColumnHelper<typeof features, Posting>();

/** Middle of the posted range, used to sort by salary; undefined sorts last. */
function salaryMidpoint(posting: Posting): number | undefined {
  const { salary_min: min, salary_max: max } = posting;
  if (min !== null && max !== null) return (min + max) / 2;
  return min ?? max ?? undefined;
}

function SalaryCell({ posting, currency, excluded }: { posting: Posting; currency: string; excluded: boolean }) {
  const range = formatSalaryRange(posting.salary_min, posting.salary_max, currency);
  if (!range) return <span className="text-muted-foreground">Not listed</span>;
  return (
    <div className="flex flex-col items-start gap-1">
      <span className={cn("tabular-nums", posting.salary_is_predicted && "text-muted-foreground")}>{range}</span>
      {posting.salary_is_predicted ? (
        <Badge variant="outline" className="text-muted-foreground" title="Adzuna's estimate: not counted as disclosed pay">
          Estimated
        </Badge>
      ) : excluded ? (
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

function buildColumns(currency: string, excludedIds: ReadonlySet<string>) {
  return column.columns([
    column.accessor("title", {
      header: "Title",
      sortFn: "alphanumeric",
      cell: (info) => <span className="font-medium">{info.getValue()}</span>,
    }),
    column.accessor((posting) => posting.company ?? "", {
      id: "company",
      header: "Company",
      sortFn: "alphanumeric",
    }),
    column.accessor((posting) => posting.location ?? "", {
      id: "location",
      header: "Location",
      sortFn: "alphanumeric",
    }),
    column.accessor((posting) => posting.created ?? undefined, {
      id: "created",
      header: "Posted",
      sortFn: "basic", // ISO strings sort chronologically
      sortUndefined: "last",
      enableGlobalFilter: false,
      cell: (info) => <span className="whitespace-nowrap tabular-nums">{formatDate(info.getValue() ?? null)}</span>,
    }),
    column.accessor(salaryMidpoint, {
      id: "salary",
      header: `Salary (${currency}, as posted)`,
      sortFn: "basic",
      sortUndefined: "last",
      enableGlobalFilter: false,
      cell: (info) => (
        <SalaryCell posting={info.row.original} currency={currency} excluded={excludedIds.has(info.row.original.id)} />
      ),
    }),
    column.display({
      id: "link",
      header: () => <span className="sr-only">Link</span>,
      cell: (info) => (
        <a
          href={info.row.original.url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 rounded text-primary underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
        >
          View
          <ExternalLink className="size-3.5" aria-hidden="true" />
          <span className="sr-only">{`${info.row.original.title} at ${info.row.original.company ?? "unknown company"} (opens in a new tab)`}</span>
        </a>
      ),
    }),
  ]);
}

const ARIA_SORT = { asc: "ascending", desc: "descending" } as const;

interface EvidenceTabProps {
  postings: Posting[];
  /** The currency salaries were posted in (before any conversion). */
  currency: string;
  /** Postings whose stated pay was excluded from the pay figures (stats.evidence). */
  excludedIds: ReadonlySet<string>;
  /** Set by an evidence link: show only the postings behind that number. */
  filter: EvidenceFilter | null;
  onClearFilter: () => void;
}

export function EvidenceTab({ postings, currency, excludedIds, filter, onClearFilter }: EvidenceTabProps) {
  const [sorting, setSorting] = useState<SortingState>([{ id: "created", desc: true }]);
  const [globalFilter, setGlobalFilter] = useState("");
  const [disclosedOnly, setDisclosedOnly] = useState(false);

  const columns = useMemo(() => buildColumns(currency, excludedIds), [currency, excludedIds]);
  const data = useMemo(() => {
    const ids = filter ? new Set(filter.ids) : null;
    return postings.filter(
      (posting) =>
        (!ids || ids.has(posting.id)) &&
        (!disclosedOnly || (!posting.salary_is_predicted && salaryMidpoint(posting) !== undefined)),
    );
  }, [postings, filter, disclosedOnly]);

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
          The job postings the brief is built on, with salaries as posted (per year, month, day or hour). Estimated
          salaries are Adzuna&apos;s predictions and never count as disclosed pay.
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
          <div className="flex items-center gap-2">
            <Switch id="disclosed-only" checked={disclosedOnly} onCheckedChange={setDisclosedOnly} />
            <Label htmlFor="disclosed-only">Disclosed pay only</Label>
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
