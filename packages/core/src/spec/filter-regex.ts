// Safety checks for `filter` regex values (contracts §3.7): compile error, backreference, lookaround and nested
// quantifier are rejected, which bounds the work done on untrusted data.

import { setFlagsFromString } from "node:v8";

const MAX_LENGTH = 256;
let engineEnabled = false;

/**
 * Compiles a `filter` regex value as `^(?:value)$` with V8's linear-time engine (flag `l`, D-18). The flag is
 * enabled once per process. Throws a `SyntaxError` when the pattern is longer than 256, fails the scan checks
 * (backreference, lookaround, nested quantifier, unbalanced `)`; D-133), is invalid, or the linear engine refuses it.
 */
export function compileFilterRegex(value: string): RegExp {
  // C3 Q10: every caller gets the length and scan checks (an unbalanced `)` would escape the anchors).
  const problem =
    value.length > MAX_LENGTH ? `must be at most ${MAX_LENGTH} characters` : scanProblem(value);
  if (problem !== undefined) throw new SyntaxError(`filter regex ${problem}`);
  return compileAnchored(value);
}

function compileAnchored(value: string): RegExp {
  if (!engineEnabled) {
    setFlagsFromString("--enable-experimental-regexp-engine");
    engineEnabled = true;
  }
  // eslint-disable-next-line no-invalid-regexp -- `l` is the V8 linear-time engine flag, enabled just above
  return new RegExp(`^(?:${value})$`, "l");
}

const QUANT_BRACES = /^\{\d+(?:,\d*)?\}/;

/** A problem description, or undefined when the pattern is acceptable. */
export function filterRegexProblem(value: string): string | undefined {
  if (value.length > MAX_LENGTH) return `must be at most ${MAX_LENGTH} characters`;
  return scanProblem(value) ?? compileProblem(value);
}

function compileProblem(value: string): string | undefined {
  try {
    compileAnchored(value);
  } catch {
    return "must be a valid regular expression";
  }
  return undefined;
}

function scanProblem(value: string): string | undefined {
  // Each frame records whether the group so far contains a quantifier.
  const stack: boolean[] = [false];
  let i = 0;
  while (i < value.length) {
    const c = value.charAt(i);
    if (c === "\\") {
      const n = value.charAt(i + 1);
      if (/[1-9]/.test(n) || (n === "k" && value.charAt(i + 2) === "<")) {
        return "must not use backreferences";
      }
      i += 2;
      continue;
    }
    if (c === "[") {
      i++;
      while (i < value.length && value.charAt(i) !== "]") i += value.charAt(i) === "\\" ? 2 : 1;
      i++;
      continue;
    }
    if (c === "(") {
      if (/^\(\?(?:=|!|<=|<!)/.test(value.slice(i, i + 4)))
        return "must not use lookahead or lookbehind";
      stack.push(false);
      i++;
      // Skip group-syntax characters so `(?:` and `(?<name>` do not read as quantifiers.
      if (value.charAt(i) === "?") {
        i++;
        if (value.charAt(i) === "<") i = value.indexOf(">", i) + 1 || value.length;
        else i++;
      }
      continue;
    }
    if (c === ")") {
      // A `)` with no open group would close the `^(?:` wrapper and leave the rest unanchored (`a)|(.*`).
      if (stack.length === 1) return "must have balanced parentheses";
      const inner = stack.pop() ?? false;
      const rest = value.slice(i + 1);
      const quantified = /^[*+?]/.test(rest) || QUANT_BRACES.test(rest);
      if (quantified && inner) return "must not use nested quantifiers such as (a+)+";
      stack[stack.length - 1] = (stack[stack.length - 1] ?? false) || inner || quantified;
      i++;
      continue;
    }
    if (c === "*" || c === "+" || c === "?") {
      stack[stack.length - 1] = true;
      i++;
      continue;
    }
    if (c === "{") {
      const m = QUANT_BRACES.exec(value.slice(i));
      if (m) {
        stack[stack.length - 1] = true;
        i += m[0].length;
        continue;
      }
    }
    i++;
  }
  return undefined;
}
