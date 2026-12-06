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
  kids: Map<string, Work>;
}

function mk(name: string, diff: boolean): Work {
  const node: FlameNode = { name, total: 0, self: 0, children: [] };
  if (diff) {
    node.baselineTotal = 0;
    node.baselineSelf = 0;
  }
  return { node, kids: new Map() };
}

const byName = (a: FlameNode, b: FlameNode): number =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

/** Merges samples into a tree rooted at a synthetic "all" frame. Children are sorted by name (UTF-16 order). */
export function buildFlameTree(d: ProfileData | ProfileDiffData): FlameTree {
  const diff = d.kind === "profile-diff";
  const root = mk("all", diff);
  let maxDepth = 0;
  for (const s of d.samples as ReadonlyArray<{
    stack: string[];
    value: number;
    baseline?: number;
  }>) {
    const base = diff ? (s.baseline ?? 0) : 0;
    let cur = root;
    cur.node.total += s.value;
    if (diff) cur.node.baselineTotal = (cur.node.baselineTotal ?? 0) + base;
    for (const frame of s.stack) {
      let next = cur.kids.get(frame);
      if (next === undefined) {
        next = mk(frame, diff);
        cur.kids.set(frame, next);
        cur.node.children.push(next.node);
      }
      cur = next;
      cur.node.total += s.value;
      if (diff) cur.node.baselineTotal = (cur.node.baselineTotal ?? 0) + base;
    }
    cur.node.self += s.value;
    if (diff) cur.node.baselineSelf = (cur.node.baselineSelf ?? 0) + base;
    if (s.stack.length > maxDepth) maxDepth = s.stack.length;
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
  return { root: root.node, unit: d.unit, diff, totals, maxDepth };
}

/** Pre-order DFS rows: [nameIdx, depth, total, self] (diff adds baselineTotal, baselineSelf). */
export function flameWidgetData(t: FlameTree): FlameWidgetData {
  const nameSet = new Set<string>();
  const order: Array<{ n: FlameNode; depth: number }> = [];
  const stack: Array<{ n: FlameNode; depth: number }> = [{ n: t.root, depth: 0 }];
  for (let e = stack.pop(); e !== undefined; e = stack.pop()) {
    order.push(e);
    nameSet.add(e.n.name);
    for (let i = e.n.children.length - 1; i >= 0; i--) {
      stack.push({ n: e.n.children[i] as FlameNode, depth: e.depth + 1 });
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
  return widget;
}
