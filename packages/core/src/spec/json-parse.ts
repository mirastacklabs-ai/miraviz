// Strict JSON parser that reports line:column and detects duplicate object keys (contracts §3.2).

export interface JsonParseIssue {
  kind: "syntax" | "duplicate";
  /** Syntax: what is wrong. Duplicate: the key. */
  detail: string;
  line: number;
  col: number;
}

export interface JsonParseResult {
  value?: unknown;
  issues: JsonParseIssue[];
}

const MAX_DEPTH = 256;
const MAX_ISSUES = 50;

class SyntaxFail extends Error {
  constructor(
    readonly detail: string,
    readonly offset: number,
  ) {
    super(detail);
  }
}

const WS = new Set([0x20, 0x09, 0x0a, 0x0d]);

export function parseJsonStrict(text: string): JsonParseResult {
  const issues: JsonParseIssue[] = [];
  const lineStarts: number[] = [0];
  for (let k = 0; k < text.length; k++) if (text.charCodeAt(k) === 0x0a) lineStarts.push(k + 1);
  const position = (offset: number): { line: number; col: number } => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, col: offset - lineStarts[lo]! + 1 };
  };

  let i = 0;
  const skipWs = (): void => {
    while (i < text.length && WS.has(text.charCodeAt(i))) i++;
  };
  const describe = (): string =>
    i >= text.length
      ? "unexpected end of input"
      : `unexpected token ${JSON.stringify(text.charAt(i))}`;

  const parseString = (): string => {
    const start = i;
    i++; // opening quote
    let out = "";
    let from = i;
    for (;;) {
      if (i >= text.length) throw new SyntaxFail("unterminated string", start);
      const c = text.charCodeAt(i);
      if (c === 0x22) {
        out += text.slice(from, i);
        i++;
        return out;
      }
      if (c < 0x20) throw new SyntaxFail("control character in string", i);
      if (c === 0x5c) {
        out += text.slice(from, i);
        const e = text.charAt(i + 1);
        const simple: Record<string, string> = {
          '"': '"',
          "\\": "\\",
          "/": "/",
          b: "\b",
          f: "\f",
          n: "\n",
          r: "\r",
          t: "\t",
        };
        if (e in simple) {
          out += simple[e];
          i += 2;
        } else if (e === "u") {
          const hex = text.slice(i + 2, i + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new SyntaxFail("invalid unicode escape", i);
          out += String.fromCharCode(parseInt(hex, 16));
          i += 6;
        } else {
          throw new SyntaxFail("invalid escape sequence", i);
        }
        from = i;
      } else {
        i++;
      }
    }
  };

  const parseNumber = (): number => {
    const m = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(text.slice(i, i + 400));
    if (!m) throw new SyntaxFail("invalid number", i);
    i += m[0].length;
    return Number(m[0]);
  };

  const parseValue = (depth: number): unknown => {
    skipWs();
    if (depth > MAX_DEPTH) throw new SyntaxFail(`nesting deeper than ${MAX_DEPTH}`, i);
    const ch = text.charAt(i);
    if (ch === "{") {
      i++;
      const obj: Record<string, unknown> = {};
      const seen = new Set<string>();
      skipWs();
      if (text.charAt(i) === "}") {
        i++;
        return obj;
      }
      for (;;) {
        skipWs();
        if (text.charAt(i) !== '"') throw new SyntaxFail(describe(), i);
        const keyAt = i;
        const key = parseString();
        if (seen.has(key)) {
          if (issues.length < MAX_ISSUES) {
            issues.push({ kind: "duplicate", detail: key, ...position(keyAt) });
          }
        }
        seen.add(key);
        skipWs();
        if (text.charAt(i) !== ":") throw new SyntaxFail(describe(), i);
        i++;
        const value = parseValue(depth + 1);
        if (key === "__proto__") {
          Object.defineProperty(obj, key, {
            value,
            enumerable: true,
            writable: true,
            configurable: true,
          });
        } else {
          obj[key] = value;
        }
        skipWs();
        const sep = text.charAt(i);
        if (sep === ",") {
          i++;
          continue;
        }
        if (sep === "}") {
          i++;
          return obj;
        }
        throw new SyntaxFail(describe(), i);
      }
    }
    if (ch === "[") {
      i++;
      const arr: unknown[] = [];
      skipWs();
      if (text.charAt(i) === "]") {
        i++;
        return arr;
      }
      for (;;) {
        arr.push(parseValue(depth + 1));
        skipWs();
        const sep = text.charAt(i);
        if (sep === ",") {
          i++;
          continue;
        }
        if (sep === "]") {
          i++;
          return arr;
        }
        throw new SyntaxFail(describe(), i);
      }
    }
    if (ch === '"') return parseString();
    if (ch === "-" || (ch >= "0" && ch <= "9")) return parseNumber();
    for (const [word, v] of [
      ["true", true],
      ["false", false],
      ["null", null],
    ] as const) {
      if (text.startsWith(word, i)) {
        i += word.length;
        return v;
      }
    }
    throw new SyntaxFail(describe(), i);
  };

  try {
    const value = parseValue(0);
    skipWs();
    if (i < text.length) throw new SyntaxFail(describe(), i);
    return issues.length === 0 ? { value, issues } : { issues };
  } catch (e) {
    if (!(e instanceof SyntaxFail)) throw e;
    // A syntax error hides everything after it, so report it alone (duplicates before it stay).
    return { issues: [...issues, { kind: "syntax", detail: e.detail, ...position(e.offset) }] };
  }
}
