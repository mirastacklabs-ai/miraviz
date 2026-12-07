// Distinct-stack identity for profile samples without building string keys (D-115). JSON.stringify(stack) costs
// frames x name length per sample (GBs, or a RangeError past V8's string limit, on hostile profiles). Frame names are
// interned to integer ids, a stack is hashed over its id sequence, and equal hashes are confirmed frame by frame
// against the first stack seen with that identity. Memory: one entry per distinct name and per distinct stack.

const sameStack = (a: readonly string[], b: readonly string[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

export class StackIndex {
  private readonly names = new Map<string, number>();
  private readonly buckets = new Map<number, number[]>();
  /** The first stack seen for each distinct-stack index (shared, not copied). */
  readonly stacks: Array<readonly string[]> = [];

  /** Dense index of `stack` among the distinct stacks seen so far (0, 1, 2, ... in first-seen order). */
  indexOf(stack: readonly string[]): number {
    let h1 = 0x811c9dc5;
    let h2 = stack.length | 0;
    for (const f of stack) {
      let id = this.names.get(f);
      if (id === undefined) {
        id = this.names.size;
        this.names.set(f, id);
      }
      h1 = Math.imul(h1 ^ id, 0x01000193);
      h2 = Math.imul(h2 ^ (id + 0x9e3779b9), 0x5bd1e995) ^ (h2 >>> 13);
    }
    const key = (h1 >>> 0) * 2097152 + ((h2 >>> 0) & 0x1fffff); // 53 bits
    const bucket = this.buckets.get(key);
    if (bucket !== undefined) {
      for (const i of bucket) if (sameStack(this.stacks[i] as readonly string[], stack)) return i;
    }
    const i = this.stacks.length;
    this.stacks.push(stack);
    if (bucket !== undefined) bucket.push(i);
    else this.buckets.set(key, [i]);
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
