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
  intake: { label: "Intake", kind: "llm", description: "Parses the request into role, location, seniority and currency." },
  assess_clarity: {
    label: "Assess clarity",
    kind: "llm",
    description: "Decides whether the request is clear enough; if not, drafts up to 3 questions.",
  },
  clarify: {
    label: "Clarify",
    kind: "interrupt",
    description: "Pauses the run with interrupt() until you answer (max 2 rounds), then re-checks.",
  },
  plan_search: {
    label: "Plan search",
    kind: "llm",
    description: "Chooses title variants, location, country and date window for the job search.",
  },
  fetch_agent: {
    label: "Fetch agent",
    kind: "llm",
    description: "Calls the Adzuna search tool (bind_tools); pages are fetched concurrently.",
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
    description: "Batches run in parallel (Send): relevance and skills for each posting.",
  },
  merge_analysis: {
    label: "Merge analysis",
    kind: "code",
    description: "Keeps relevant postings and merges skill aliases, counting each once per posting.",
  },
  compute_stats: {
    label: "Compute stats",
    kind: "code",
    description: "Computes demand, recency, employers, pay percentiles and confidence in Python.",
  },
  write_brief: {
    label: "Write brief",
    kind: "llm",
    description: "Writes the brief with structured output; a validator checks every number against the stats.",
  },
  render: { label: "Render", kind: "code", description: "Builds the JSON and Markdown brief and saves the run." },
};

/** Friendly name for a node, or the raw name for nodes the UI doesn't know yet. */
export function nodeLabel(node: string): string {
  return GRAPH_NODES[node]?.label ?? node;
}
