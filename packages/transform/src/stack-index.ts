// Distinct-stack identity for profile samples without building string keys (D-115). JSON.stringify(stack) costs
// frames x name length per sample (GBs, or a RangeError past V8's string limit, on hostile profiles). Frame names are
// interned to integer ids, a stack is hashed over its id sequence, and equal hashes are confirmed frame by frame
// against the first stack seen with that identity. A hash bucket holds at most PROBE_CAP stacks: a stack that matches
// none of a full bucket is resolved in an exact trie over the interned ids instead, so constructed hash collisions
// cost O(PROBE_CAP + stack length) per lookup and the result stays exact (one index per distinct stack).
// Memory: one entry per distinct name and per distinct stack, plus one trie edge per overflow stack frame.

/** Stacks compared per hash bucket; past it the overflow trie decides (D-115). */
const PROBE_CAP = 8;
/** Trie edge key = node * NAME_SPACE + name id. Name ids stay below 2^24 (V8's Map size limit) and trie nodes below
 *  2^24 (one edge each), so the key is an exact integer below 2^53. */
const NAME_SPACE = 2 ** 25;

const sameStack = (a: readonly string[], b: readonly string[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

export class StackIndex {
  private readonly names = new Map<string, number>();
  private readonly buckets = new Map<number, number[]>();
  /** Overflow trie: edge key -> child node (the root is node 0), and node -> distinct-stack index. */
  private readonly edges = new Map<number, number>();
  private readonly ends = new Map<number, number>();
  private nodes = 1;
  private ids = new Int32Array(64);
  /** The first stack seen for each distinct-stack index (shared, not copied). */
  readonly stacks: Array<readonly string[]> = [];
  /** Stored stacks compared so far (at most PROBE_CAP per lookup); a work counter for tests. */
  probes = 0;

  /** Hash key of the first `n` interned ids (53 bits). Overridable so tests can force collisions. */
  protected key(ids: Int32Array, n: number): number {
    let h1 = 0x811c9dc5;
    let h2 = n | 0;
    for (let i = 0; i < n; i++) {
      const id = ids[i] as number;
      h1 = Math.imul(h1 ^ id, 0x01000193);
      h2 = Math.imul(h2 ^ (id + 0x9e3779b9), 0x5bd1e995) ^ (h2 >>> 13);
    }
    return (h1 >>> 0) * 2097152 + ((h2 >>> 0) & 0x1fffff);
  }

  /** Dense index of `stack` among the distinct stacks seen so far (0, 1, 2, ... in first-seen order). */
  indexOf(stack: readonly string[]): number {
    const n = stack.length;
    if (this.ids.length < n) this.ids = new Int32Array(Math.max(n, this.ids.length * 2));
    const ids = this.ids;
    for (let i = 0; i < n; i++) {
      const f = stack[i] as string;
      let id = this.names.get(f);
      if (id === undefined) {
        id = this.names.size;
        this.names.set(f, id);
      }
      ids[i] = id;
    }
    const key = this.key(ids, n);
    const bucket = this.buckets.get(key);
    if (bucket !== undefined) {
      for (const i of bucket) {
        this.probes++;
        if (sameStack(this.stacks[i] as readonly string[], stack)) return i;
      }
      // A full bucket never changes, so a stack absent from it lives (or will live) in the trie.
      if (bucket.length >= PROBE_CAP) return this.overflow(stack, n);
    }
    const i = this.stacks.length;
    this.stacks.push(stack);
    if (bucket !== undefined) bucket.push(i);
    else this.buckets.set(key, [i]);
    return i;
  }

  private overflow(stack: readonly string[], n: number): number {
    let node = 0;
    for (let i = 0; i < n; i++) {
      const k = node * NAME_SPACE + (this.ids[i] as number);
      let next = this.edges.get(k);
      if (next === undefined) {
        next = this.nodes++;
        this.edges.set(k, next);
      }
      node = next;
    }
    let i = this.ends.get(node);
    if (i === undefined) {
      i = this.stacks.length;
      this.stacks.push(stack);
      this.ends.set(node, i);
    }
    return i;
  }

  /** Number of distinct stacks seen. */
  get size(): number {
    return this.stacks.length;
  }
}

/** Number of distinct stacks among the samples. */
export function distinctStacks(samples: ReadonlyArray<{ stack: readonly string[] }>): number {
  const ix = new StackIndex();
  for (const s of samples) ix.indexOf(s.stack);
  return ix.size;
}
