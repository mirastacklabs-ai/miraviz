// Safety checks for `filter` regex values (contracts §3.7): compile error, backreference, lookaround and nested
// quantifier are rejected, which bounds the work done on untrusted data.

const QUANT_BRACES = /^\{\d+(?:,\d*)?\}/;

/** A problem description, or undefined when the pattern is acceptable. */
export function filterRegexProblem(value: string): string | undefined {
  try {
    new RegExp(`^(?:${value})$`);
  } catch {
    return "must be a valid regular expression";
  }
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
