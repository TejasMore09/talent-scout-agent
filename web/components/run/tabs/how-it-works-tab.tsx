/** The agent's graph as an SVG diagram, with the nodes this run executed highlighted. */
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { NodeTiming } from "@/lib/api/types";
import { GRAPH_NODES, graphNode, type NodeKind } from "@/lib/graph-nodes";
import { cn } from "@/lib/utils";

// ---------- Layout (SVG units) ----------

const COLUMN_X = { left: 105, main: 335, right: 565 } as const;
const NODE_WIDTH = { side: 150, main: 190 } as const;
const NODE_HEIGHT = 40;
const ROW_GAP = 66;
const rowY = (row: number): number => 24 + row * ROW_GAP;

type Column = keyof typeof COLUMN_X;

interface DiagramNode {
  id: string;
  column: Column;
  row: number;
}

/** START, END and the graph's nodes, placed on a 3-column grid. */
const DIAGRAM_NODES: DiagramNode[] = [
  { id: "understand_request", column: "main", row: 1 },
  { id: "clarify", column: "right", row: 1 },
  { id: "plan_search", column: "main", row: 2 },
  { id: "review_plan", column: "left", row: 2 },
  { id: "fetch_agent", column: "main", row: 3 },
  { id: "tools", column: "right", row: 3 },
  { id: "collect_postings", column: "main", row: 4 },
  { id: "broaden", column: "left", row: 4 },
  { id: "analyse_batch", column: "main", row: 5 },
  { id: "merge_analysis", column: "main", row: 6 },
  { id: "compute_stats", column: "main", row: 7 },
  { id: "write_brief", column: "main", row: 8 },
  { id: "render", column: "main", row: 9 },
];

const END_ROW = 10;

/** Bounding box of a node, by id (START/END are pseudo-nodes in the main column). */
function box(id: string): { x: number; y: number; width: number; height: number } {
  if (id === "START" || id === "END") {
    const row = id === "START" ? 0 : END_ROW;
    return { x: COLUMN_X.main - 40, y: rowY(row) + 6, width: 80, height: 28 };
  }
  const node = DIAGRAM_NODES.find((item) => item.id === id);
  if (!node) throw new Error(`Unknown diagram node: ${id}`);
  const width = node.column === "main" ? NODE_WIDTH.main : NODE_WIDTH.side;
  return { x: COLUMN_X[node.column] - width / 2, y: rowY(node.row), width, height: NODE_HEIGHT };
}

interface DiagramEdge {
  path: string;
  label?: string;
  labelAt?: [number, number];
  labelAnchor?: "start" | "middle" | "end"; // "start"/"end" for labels beside a vertical arrow
  conditional?: boolean; // drawn dashed: a routing decision
}

/** Straight arrow from the bottom of one node to the top of the next. */
function down(from: string, to: string, label?: string, conditional = false): DiagramEdge {
  const a = box(from);
  const b = box(to);
  const x = COLUMN_X.main;
  return {
    path: `M ${x} ${a.y + a.height} L ${x} ${b.y}`,
    label,
    labelAt: [x + 8, (a.y + a.height + b.y) / 2 + 4],
    labelAnchor: "start",
    conditional,
  };
}

/** Horizontal arrow between side-by-side nodes; `offset` separates a there-and-back pair. */
function across(from: string, to: string, offset: number, label?: string, conditional = false): DiagramEdge {
  const a = box(from);
  const b = box(to);
  const y = a.y + a.height / 2 + offset;
  const goingRight = b.x > a.x;
  const startX = goingRight ? a.x + a.width : a.x;
  const endX = goingRight ? b.x : b.x + b.width;
  return {
    path: `M ${startX} ${y} L ${endX} ${y}`,
    label,
    labelAt: [(startX + endX) / 2, y + (offset < 0 ? -6 : 14)],
    conditional,
  };
}

const EDGES: DiagramEdge[] = [
  down("START", "understand_request"),
  across("understand_request", "clarify", -7, "unclear", true),
  across("clarify", "understand_request", 7, "answers"),
  down("understand_request", "plan_search", "clear", true),
  across("plan_search", "review_plan", 0, "review on", true),
  {
    // review_plan → fetch_agent once the plan is approved or edited; runs beside broaden's retry arrow
    path: `M ${box("review_plan").x + NODE_WIDTH.side - 30} ${box("review_plan").y + NODE_HEIGHT} L ${box("review_plan").x + NODE_WIDTH.side - 30} ${rowY(3) + NODE_HEIGHT / 2 - 8} L ${box("fetch_agent").x} ${rowY(3) + NODE_HEIGHT / 2 - 8}`,
    label: "approved / edited",
    labelAt: [box("review_plan").x + NODE_WIDTH.side - 26, rowY(2) + NODE_HEIGHT + 16],
    labelAnchor: "start",
  },
  down("plan_search", "fetch_agent", "default", true),
  across("fetch_agent", "tools", -7, "tool call", true),
  across("tools", "fetch_agent", 7, "more", true),
  {
    // tools → collect_postings once this attempt fetched the target (code stops the loop)
    path: `M ${COLUMN_X.right} ${box("tools").y + NODE_HEIGHT} L ${COLUMN_X.right} ${rowY(4) + NODE_HEIGHT / 2} L ${box("collect_postings").x + NODE_WIDTH.main} ${rowY(4) + NODE_HEIGHT / 2}`,
    label: "target reached",
    labelAt: [COLUMN_X.right + 6, rowY(4) - 6],
    labelAnchor: "start",
    conditional: true,
  },
  { ...down("fetch_agent", "collect_postings", "done", true), labelAt: [COLUMN_X.main - 8, rowY(4) - 9], labelAnchor: "end" },
  across("collect_postings", "broaden", 0, "too few", true),
  {
    // broaden → back up to fetch_agent (retry with a wider search)
    path: `M ${COLUMN_X.left} ${box("broaden").y} L ${COLUMN_X.left} ${rowY(3) + NODE_HEIGHT / 2} L ${box("fetch_agent").x} ${rowY(3) + NODE_HEIGHT / 2}`,
    label: "retry (max 2)",
    labelAt: [COLUMN_X.left - 4, rowY(3) + NODE_HEIGHT / 2 - 6],
  },
  {
    // Label on the left, clear of the stacked batch boxes on the right.
    ...down("collect_postings", "analyse_batch", "enough · Send ×N", true),
    labelAt: [COLUMN_X.main - 8, rowY(5) - 9],
    labelAnchor: "end",
  },
  down("analyse_batch", "merge_analysis"),
  down("merge_analysis", "compute_stats"),
  down("compute_stats", "write_brief"),
  down("write_brief", "render"),
  down("render", "END"),
];

const KIND_STYLE: Record<NodeKind, { fill: string; stroke: string; name: string }> = {
  llm: { fill: "var(--primary)", stroke: "var(--primary)", name: "LLM step" },
  code: { fill: "var(--muted-foreground)", stroke: "var(--muted-foreground)", name: "Python code" },
  interrupt: { fill: "var(--warning)", stroke: "var(--warning)", name: "Human-in-the-loop pause" },
  tool: { fill: "var(--chart-2)", stroke: "var(--chart-2)", name: "Tool (Adzuna API)" },
};

const VIEW_WIDTH = 680;
const VIEW_HEIGHT = rowY(END_ROW) + 44;

function GraphDiagram({ executed }: { executed: ReadonlySet<string> }) {
  const showRunPath = executed.size > 0;

  return (
    <svg
      viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
      className="mx-auto h-auto w-full max-w-2xl"
      role="img"
      aria-labelledby="graph-title graph-desc"
    >
      <title id="graph-title">Agent graph</title>
      <desc id="graph-desc">
        Intake, clarity check with an optional clarifying pause, search planning with an optional plan review pause,
        fetching postings with a tool
        (broadening the search up to twice if too few), parallel batch analysis, stats, brief writing and rendering.
      </desc>
      <defs>
        <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--muted-foreground)" />
        </marker>
      </defs>

      {EDGES.map((edge, index) => (
        <g key={index}>
          <path
            d={edge.path}
            fill="none"
            stroke="var(--muted-foreground)"
            strokeWidth={1.25}
            strokeDasharray={edge.conditional ? "5 4" : undefined}
            markerEnd="url(#arrow)"
          />
          {edge.label && edge.labelAt && (
            <text
              x={edge.labelAt[0]}
              y={edge.labelAt[1]}
              fontSize={11}
              fill="var(--muted-foreground)"
              textAnchor={edge.labelAnchor ?? "middle"}
            >
              {edge.label}
            </text>
          )}
        </g>
      ))}

      {(["START", "END"] as const).map((id) => {
        const { x, y, width, height } = box(id);
        return (
          <g key={id}>
            <rect x={x} y={y} width={width} height={height} rx={height / 2} fill="var(--foreground)" />
            <text x={x + width / 2} y={y + height / 2 + 4} fontSize={11} fontWeight={600} textAnchor="middle" fill="var(--background)">
              {id}
            </text>
          </g>
        );
      })}

      {DIAGRAM_NODES.map(({ id }) => {
        const info = GRAPH_NODES[id];
        const style = KIND_STYLE[info.kind];
        const { x, y, width, height } = box(id);
        const ran = executed.has(id);
        const dimmed = showRunPath && !ran;
        const stacked = id === "analyse_batch";
        return (
          <g key={id} opacity={dimmed ? 0.45 : 1}>
            {stacked &&
              [8, 4].map((shift) => (
                <rect
                  key={shift}
                  x={x + shift}
                  y={y - shift}
                  width={width}
                  height={height}
                  rx={8}
                  fill="var(--background)"
                  stroke={style.stroke}
                  strokeOpacity={0.5}
                />
              ))}
            <rect x={x} y={y} width={width} height={height} rx={8} fill="var(--background)" />
            <rect
              x={x}
              y={y}
              width={width}
              height={height}
              rx={8}
              fill={style.fill}
              fillOpacity={0.1}
              stroke={style.stroke}
              strokeWidth={ran ? 2 : 1}
            />
            <text x={x + width / 2} y={y + 17} fontSize={13} fontWeight={600} textAnchor="middle" fill="var(--foreground)">
              {info.label}
            </text>
            <text x={x + width / 2} y={y + 31} fontSize={10} textAnchor="middle" fill="var(--muted-foreground)" fontFamily="var(--font-geist-mono)">
              {id}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function Legend({ showRunPath }: { showRunPath: boolean }) {
  return (
    <ul className="flex flex-wrap gap-x-5 gap-y-2 text-xs text-muted-foreground" aria-label="Legend">
      {(Object.keys(KIND_STYLE) as NodeKind[]).map((kind) => (
        <li key={kind} className="flex items-center gap-1.5">
          <span
            className="size-3 rounded-sm border"
            style={{ borderColor: KIND_STYLE[kind].stroke, backgroundColor: `color-mix(in oklch, ${KIND_STYLE[kind].fill} 12%, transparent)` }}
            aria-hidden="true"
          />
          {KIND_STYLE[kind].name}
        </li>
      ))}
      <li className="flex items-center gap-1.5">
        <svg width="22" height="6" aria-hidden="true">
          <line x1="0" y1="3" x2="22" y2="3" stroke="currentColor" strokeDasharray="5 4" />
        </svg>
        Conditional edge
      </li>
      {showRunPath && <li>Bold outline: ran in this run · faded: skipped</li>}
    </ul>
  );
}

export function HowItWorksTab({ timings }: { timings: NodeTiming[] }) {
  const executed = new Set(timings.map((timing) => graphNode(timing.node)));

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <Card>
        <CardHeader>
          <CardTitle>The agent&apos;s graph</CardTitle>
          <CardDescription>A LangGraph StateGraph with a checkpointer, so a paused run resumes on the same thread.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <GraphDiagram executed={executed} />
          <Legend showRunPath={executed.size > 0} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Step by step</CardTitle>
          <CardDescription>The LLM reads and writes words; code computes every number.</CardDescription>
        </CardHeader>
        <CardContent>
          <ol className="grid gap-3 md:grid-cols-2 xl:grid-cols-1">
            {DIAGRAM_NODES.map(({ id }) => {
              const info = GRAPH_NODES[id];
              return (
                <li key={id} className={cn("text-sm", executed.size > 0 && !executed.has(id) && "opacity-60")}>
                  <p className="font-medium">
                    {info.label}{" "}
                    <span className="font-normal text-muted-foreground">· {KIND_STYLE[info.kind].name}</span>
                  </p>
                  <p className="text-muted-foreground">{info.description}</p>
                </li>
              );
            })}
          </ol>
        </CardContent>
      </Card>
    </div>
  );
}
