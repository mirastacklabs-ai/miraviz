// contracts §5.7: flame tree build and widget data (§6).
import type {
  FlameNode,
  FlameTree,
  FlameWidgetData,
  ProfileData,
  ProfileDiffData,
} from "@miraviz/core";

interface Work {
  node: FlameNode;
  /** created on the node's first child */
  kids: Map<string, Work> | undefined;
}

function mk(name: string, diff: boolean): Work {
  const node: FlameNode = { name, total: 0, self: 0, children: [] };
  if (diff) {
    node.baselineTotal = 0;
    node.baselineSelf = 0;
  }
  return { node, kids: undefined };
}

/** Nodes built for one flame tree (the synthetic root excluded). Frames whose node would pass it are not built: their
 *  values stay in the ancestors' totals and they are counted (per sample) in `FlameTree.omitted` (D-72, D-115). */
export const FLAME_MAX_TREE_NODES = 500_000;

const byName = (a: FlameNode, b: FlameNode): number =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

/** Merges samples into a tree rooted at a synthetic "all" frame. Children are sorted by name (UTF-16 order). */
export function buildFlameTree(d: ProfileData | ProfileDiffData): FlameTree {
  const diff = d.kind === "profile-diff";
  const root = mk("all", diff);
  let maxDepth = 0;
  let built = 0;
  let omitted = 0;
  for (const s of d.samples as ReadonlyArray<{
    stack: string[];
    value: number;
    baseline?: number;
  }>) {
    const base = diff ? (s.baseline ?? 0) : 0;
    let cur = root;
    cur.node.total += s.value;
    if (diff) cur.node.baselineTotal = (cur.node.baselineTotal ?? 0) + base;
    let placed = true;
    let depth = s.stack.length; // the depth reached: shorter when the node cap stops the walk
    for (let i = 0; i < s.stack.length; i++) {
      const frame = s.stack[i] as string;
      let next = cur.kids?.get(frame);
      if (next === undefined) {
        if (built >= FLAME_MAX_TREE_NODES) {
          omitted += s.stack.length - i; // this frame and the rest of the stack are not built
          placed = false;
          depth = i;
          break;
        }
        built++;
        next = mk(frame, diff);
        (cur.kids ??= new Map()).set(frame, next);
        cur.node.children.push(next.node);
      }
      cur = next;
      cur.node.total += s.value;
      if (diff) cur.node.baselineTotal = (cur.node.baselineTotal ?? 0) + base;
    }
    if (placed) {
      cur.node.self += s.value;
      if (diff) cur.node.baselineSelf = (cur.node.baselineSelf ?? 0) + base;
    }
    if (depth > maxDepth) maxDepth = depth;
  }
  const todo: FlameNode[] = [root.node];
  for (let n = todo.pop(); n !== undefined; n = todo.pop()) {
    n.children.sort(byName);
    for (const c of n.children) todo.push(c);
  }
  const totals: FlameTree["totals"] =
    d.kind === "profile-diff"
      ? { value: d.totals.value, baseline: d.totals.baseline }
      : { value: root.node.total };
  const tree: FlameTree = { root: root.node, unit: d.unit, diff, totals, maxDepth };
  if (omitted > 0) tree.omitted = omitted;
  return tree;
}

/** Caps (contracts §5.7, D-71): rows and frames drawn, for the SVG and the widget data alike. */
export const FLAME_MAX_DEPTH = 128;
export const FLAME_MAX_FRAMES = 10000;

export interface FlameSelection {
  /** Kept frames, breadth-first (by depth, then x order). Parent index is -1 for the root. */
  order: Array<{ n: FlameNode; depth: number; parent: number }>;
  kept: Set<FlameNode>;
  /** Frames dropped by the depth/frame caps (subtrees included), plus the frames never built (`FlameTree.omitted`). */
  omitted: number;
  /** Diff only: frames absent from the target (total 0) that are not drawn. */
  baselineOnly: number;
}

function subtreeSize(n: FlameNode): number {
  let c = 0;
  const todo: FlameNode[] = [n];
  for (let e = todo.pop(); e !== undefined; e = todo.pop()) {
    c++;
    for (const k of e.children) todo.push(k);
  }
  return c;
}

/** Breadth-first frame selection shared by the SVG and the widget data: truncation is uniform across the tree. */
export function selectFrames(t: FlameTree): FlameSelection {
  const order: FlameSelection["order"] = [];
  const kept = new Set<FlameNode>();
  let omitted = 0;
  let baselineOnly = 0;
  const queue: Array<{ n: FlameNode; depth: number; parent: number }> = [
    { n: t.root, depth: 0, parent: -1 },
  ];
  for (let qi = 0; qi < queue.length; qi++) {
    const e = queue[qi] as (typeof queue)[number];
    if (t.diff && e.depth > 0 && e.n.total === 0) {
      baselineOnly += subtreeSize(e.n);
      continue;
    }
    if (e.depth >= FLAME_MAX_DEPTH || order.length >= FLAME_MAX_FRAMES) {
      omitted += subtreeSize(e.n);
      continue;
    }
    const idx = order.length;
    order.push(e);
    kept.add(e.n);
    for (const c of e.n.children) queue.push({ n: c, depth: e.depth + 1, parent: idx });
  }
  return { order, kept, omitted: omitted + (t.omitted ?? 0), baselineOnly };
}

/** Pre-order DFS rows of the kept frames: [nameIdx, depth, total, self] (diff adds baselineTotal, baselineSelf). */
export function flameWidgetData(t: FlameTree): FlameWidgetData {
  const sel = selectFrames(t);
  const nameSet = new Set<string>();
  const order: Array<{ n: FlameNode; depth: number }> = [];
  const stack: Array<{ n: FlameNode; depth: number }> = [{ n: t.root, depth: 0 }];
  for (let e = stack.pop(); e !== undefined; e = stack.pop()) {
    order.push(e);
    nameSet.add(e.n.name);
    for (let i = e.n.children.length - 1; i >= 0; i--) {
      const c = e.n.children[i] as FlameNode;
      if (sel.kept.has(c)) stack.push({ n: c, depth: e.depth + 1 });
    }
  }
  const names = [...nameSet].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const idx = new Map(names.map((n, i) => [n, i]));
  const nodes = order.map(({ n, depth }) => {
    const row = [idx.get(n.name) as number, depth, n.total, n.self];
    if (t.diff) row.push(n.baselineTotal ?? 0, n.baselineSelf ?? 0);
    return row;
  });
  const widget: FlameWidgetData = { unit: t.unit, diff: t.diff, totals: t.totals, names, nodes };
  if (sel.omitted > 0) widget.omitted = sel.omitted;
  if (sel.baselineOnly > 0) widget.baselineOnly = sel.baselineOnly;
  return widget;
}
