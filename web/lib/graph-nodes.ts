/**
 * The agent's LangGraph nodes as the UI knows them (see docs/PLAN.md, section 3).
 * Unknown nodes still render: callers fall back to the raw node name or the event label.
 */

/** How a node does its work; drives the diagram's colours and legend. */
export type NodeKind = "llm" | "code" | "interrupt" | "tool";

export interface GraphNodeInfo {
  label: string; // short human name
  kind: NodeKind;
  description: string; // one line for the "How it works" step list
}

export const GRAPH_NODES: Record<string, GraphNodeInfo> = {
  understand_request: {
    label: "Understand request",
    kind: "llm",
    description:
      "One call parses the request (role, location, seniority, currency) and judges whether it is clear enough; if not, drafts up to 3 questions. Runs again after each round of answers.",
  },
  clarify: {
    label: "Clarify",
    kind: "interrupt",
    description: "Pauses the run with interrupt() until you answer (max 2 rounds), then goes back to understand the request.",
  },
  plan_search: {
    label: "Plan search",
    kind: "llm",
    description: "Chooses title variants, location, country and date window for the job search.",
  },
  review_plan: {
    label: "Review plan",
    kind: "interrupt",
    description:
      "Only when you ask for it: pauses with interrupt() so you can approve the search plan or edit its titles and location.",
  },
  fetch_agent: {
    label: "Fetch agent",
    kind: "llm",
    description:
      "Calls the Adzuna search tool (bind_tools); pages are fetched concurrently. Code stops the loop once the target is fetched.",
  },
  tools: { label: "Tools", kind: "tool", description: "ToolNode runs the search_jobs tool against the Adzuna API." },
  collect_postings: {
    label: "Collect postings",
    kind: "code",
    description: "Normalises, de-duplicates and pre-filters postings by title.",
  },
  broaden: {
    label: "Broaden",
    kind: "code",
    description: "Too few postings: widens titles, location or dates and fetches again (max 2).",
  },
  analyse_batch: {
    label: "Analyse batch ×N",
    kind: "llm",
    description:
      "Batches of up to 25 run in parallel (Send): relevance, overseas, seniority level and skills for each posting.",
  },
  merge_analysis: {
    label: "Merge analysis",
    kind: "code",
    description: "Joins the batches; overseas and not-relevant postings are left out of every number.",
  },
  compute_stats: {
    label: "Compute stats",
    kind: "code",
    description:
      "Computes demand, recency, employers, pay, skills, seniority share, recommendations and confidence in Python.",
  },
  write_brief: {
    label: "Write brief",
    kind: "llm",
    description:
      "Writes the brief with structured output; insights cite stat keys and a validator checks every number.",
  },
  render: { label: "Render", kind: "code", description: "Builds the JSON and Markdown brief and saves the run." },
};

/** Timings name each parallel batch: analyse_batch_1, analyse_batch_2, … */
const BATCH_TIMING = /^analyse_batch_(\d+)$/;

/** True for the analyse_batch node and its per-batch timing names. */
export function isBatchNode(node: string): boolean {
  return node === "analyse_batch" || BATCH_TIMING.test(node);
}

/** The graph node a timing name belongs to: "analyse_batch_2" → "analyse_batch". */
export function graphNode(node: string): string {
  return BATCH_TIMING.test(node) ? "analyse_batch" : node;
}

/** Friendly name for a node, or the raw name for nodes the UI doesn't know yet. */
export function nodeLabel(node: string): string {
  const batch = BATCH_TIMING.exec(node);
  if (batch) return `Analyse batch ${batch[1]}`;
  return GRAPH_NODES[node]?.label ?? node;
}

/**
 * The steps a running run finished before its current execution. A stream opened without a cursor
 * (a reloaded page) replays the current execution from its start, so these are the only steps to
 * show beforehand. An execution after a pause starts with the step that records the decision:
 * `clarify` (answers) or `review_plan` (the plan approved or edited); the first one starts with the
 * run. (A server restart mid-execution also starts a new execution, mid-graph: then the steps
 * between the last pause and the restart aren't shown again.)
 */
export function stepsBeforeCurrentExecution<T extends { node: string }>(timings: readonly T[]): T[] {
  const nodes = timings.map((timing) => timing.node);
  const lastResume = Math.max(nodes.lastIndexOf("clarify"), nodes.lastIndexOf("review_plan"));
  return lastResume === -1 ? [] : timings.slice(0, lastResume);
}
