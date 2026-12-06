// Import scanner shared by the import-graph test and the browser-safe test: a small lexer (comments, strings,
// template literals and regex literals are understood, so none of them can hide or fake an import) plus a walk
// over the token stream that finds every module specifier in a source file.

export interface ImportRef {
  spec: string;
  typeOnly: boolean;
}
export interface Scan {
  imports: ImportRef[];
  /** `import(...)` or `require(...)` calls whose argument is not a single string literal. */
  dynamic: number;
}

export type TokenKind = "id" | "str" | "num" | "punct" | "tmpl" | "regex";
export interface Token {
  kind: TokenKind;
  /** Identifier name, string value (escapes are not decoded), or the punctuator. */
  value: string;
}

const ID_START = /[A-Za-z_$\u0080-￿]/;
const ID_PART = /[A-Za-z0-9_$\u0080-￿]/;
/** After one of these a `/` starts a regex literal; after any other identifier, `)`, `]`, `}` or a literal it divides. */
const REGEX_AFTER_KEYWORD = new Set([
  "return",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "case",
  "do",
  "else",
  "yield",
  "await",
]);

/** Splits JS/TS source into tokens, dropping comments and whitespace. Template literals become one `tmpl`
 *  token per literal chunk; the code inside `${...}` is tokenized normally (a call hidden there still counts). */
export function tokenize(text: string): Token[] {
  const out: Token[] = [];
  // each entry is a `{`: "tmpl" when it opened a `${` (its `}` resumes the template), else "brace"
  const braces: Array<"brace" | "tmpl"> = [];
  let i = 0;
  const n = text.length;

  const readString = (quote: string): string => {
    let j = i + 1;
    let v = "";
    while (j < n && text[j] !== quote && text[j] !== "\n") {
      if (text[j] === "\\" && j + 1 < n) {
        v += text[j] as string;
        j++;
      }
      v += text[j] as string;
      j++;
    }
    i = j + 1;
    return v;
  };
  /** Reads template text from `i` (just after the opening backtick or a closing `}`) up to the closing
   *  backtick, or to a `${` (returns true: the caller resumes normal lexing). */
  const readTemplateChunk = (): boolean => {
    let v = "";
    while (i < n) {
      const c = text[i] as string;
      if (c === "\\") {
        v += c + (text[i + 1] ?? "");
        i += 2;
      } else if (c === "`") {
        i++;
        out.push({ kind: "tmpl", value: v });
        return false;
      } else if (c === "$" && text[i + 1] === "{") {
        i += 2;
        out.push({ kind: "tmpl", value: v });
        braces.push("tmpl");
        return true;
      } else {
        v += c;
        i++;
      }
    }
    out.push({ kind: "tmpl", value: v });
    return false;
  };
  const regexAllowed = (): boolean => {
    const prev = out[out.length - 1];
    if (prev === undefined) return true;
    if (prev.kind === "id") return REGEX_AFTER_KEYWORD.has(prev.value);
    if (prev.kind === "str" || prev.kind === "num" || prev.kind === "tmpl" || prev.kind === "regex")
      return false;
    return !(prev.value === ")" || prev.value === "]" || prev.value === "}");
  };

  while (i < n) {
    const c = text[i] as string;
    if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      i++;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < n && text[i] !== "\n") i++;
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? n : end + 2;
    } else if (c === '"' || c === "'") {
      out.push({ kind: "str", value: readString(c) });
    } else if (c === "`") {
      i++;
      readTemplateChunk();
    } else if (c === "/" && regexAllowed()) {
      let j = i + 1;
      let inClass = false;
      while (j < n && text[j] !== "\n") {
        const d = text[j] as string;
        if (d === "\\") j++;
        else if (d === "[") inClass = true;
        else if (d === "]") inClass = false;
        else if (d === "/" && !inClass) break;
        j++;
      }
      j++;
      while (j < n && ID_PART.test(text[j] as string)) j++; // flags
      out.push({ kind: "regex", value: text.slice(i, j) });
      i = j;
    } else if (ID_START.test(c)) {
      let j = i + 1;
      while (j < n && ID_PART.test(text[j] as string)) j++;
      out.push({ kind: "id", value: text.slice(i, j) });
      i = j;
    } else if (c >= "0" && c <= "9") {
      let j = i + 1;
      while (j < n && /[0-9A-Za-z_.]/.test(text[j] as string)) j++;
      out.push({ kind: "num", value: text.slice(i, j) });
      i = j;
    } else {
      if (c === "{") braces.push("brace");
      if (c === "}") {
        const top = braces.pop();
        if (top === "tmpl") {
          i++;
          readTemplateChunk();
          continue;
        }
      }
      // multi-character punctuators that matter here
      if (c === "." && text[i + 1] === "." && text[i + 2] === ".") {
        out.push({ kind: "punct", value: "..." });
        i += 3;
      } else {
        out.push({ kind: "punct", value: c });
        i++;
      }
    }
  }
  return out;
}

const isId = (t: Token | undefined, v: string): boolean => t?.kind === "id" && t.value === v;
const isP = (t: Token | undefined, v: string): boolean => t?.kind === "punct" && t.value === v;

/** Finds every static import/export-from and every import()/require() call. */
export function scanImports(text: string): Scan {
  const toks = tokenize(text);
  const imports: ImportRef[] = [];
  let dynamic = 0;

  /** Index just after the `}` that closes the `{` at `open`. */
  const skipBraces = (open: number): number => {
    let depth = 0;
    for (let k = open; k < toks.length; k++) {
      if (isP(toks[k], "{")) depth++;
      else if (isP(toks[k], "}") && --depth === 0) return k + 1;
    }
    return toks.length;
  };

  for (let k = 0; k < toks.length; k++) {
    const t = toks[k] as Token;
    if (t.kind !== "id") continue;
    const prev = toks[k - 1];
    if (isP(prev, ".")) continue; // a member named import/require/export

    if (t.value === "import" || t.value === "require") {
      if (isP(toks[k + 1], "(")) {
        const arg = toks[k + 2];
        // a literal argument counts only when it is the whole argument (`import("a" + b)` is dynamic)
        if (arg?.kind === "str" && (isP(toks[k + 3], ")") || isP(toks[k + 3], ","))) {
          imports.push({ spec: arg.value, typeOnly: false });
        } else if (arg?.kind === "tmpl" && isP(toks[k + 3], ")")) {
          // a template without substitutions is one tmpl token followed by `)`
          imports.push({ spec: arg.value, typeOnly: false });
        } else dynamic++;
        continue;
      }
      if (t.value === "require") continue;
      if (isP(toks[k + 1], ".")) continue; // import.meta
      // static import: `import "x"`, or `import <clause> from "x"`
      let j = k + 1;
      let typeOnly = false;
      if (isId(toks[j], "type")) {
        const after = toks[j + 1];
        const isClause =
          isP(after, "{") ||
          isP(after, "*") ||
          (after?.kind === "id" && (after.value !== "from" || isId(toks[j + 2], "from")));
        if (isClause) {
          typeOnly = true;
          j++;
        }
      }
      if (toks[j]?.kind === "str") {
        imports.push({ spec: (toks[j] as Token).value, typeOnly });
        continue;
      }
      for (; j < toks.length; j++) {
        if (isP(toks[j], "{")) {
          j = skipBraces(j) - 1;
          continue;
        }
        if (isP(toks[j], ";") || isId(toks[j], "import") || isId(toks[j], "export")) break;
        if (isId(toks[j], "from") && toks[j + 1]?.kind === "str") {
          imports.push({ spec: (toks[j + 1] as Token).value, typeOnly });
          break;
        }
      }
    } else if (t.value === "export") {
      let j = k + 1;
      let typeOnly = false;
      if (isId(toks[j], "type") && (isP(toks[j + 1], "{") || isP(toks[j + 1], "*"))) {
        typeOnly = true;
        j++;
      }
      if (isP(toks[j], "{")) j = skipBraces(j);
      else if (isP(toks[j], "*")) {
        j++;
        if (isId(toks[j], "as")) j += 2; // `as name` or `as "name"`
      } else continue;
      if (isId(toks[j], "from") && toks[j + 1]?.kind === "str") {
        imports.push({ spec: (toks[j + 1] as Token).value, typeOnly });
      }
    }
  }
  return { imports, dynamic };
}
