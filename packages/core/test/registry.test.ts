import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ERROR_CODES,
  FetchError,
  MiravizError,
  exitCodeFor,
  isFetchError,
  isMiravizError,
  type Diagnostic,
  type DiagnosticCode,
} from "../src/index.js";

const contracts = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../../../docs/contracts.md"),
  "utf8",
);

/** Rows of the §8 table: | `CODE` | sev | exit | http | message | suggestion | */
function section8Rows(): Array<{
  code: string;
  sev: string;
  exit: string;
  http: string;
  message: string;
  suggestion: string;
}> {
  const start = contracts.indexOf("## 8. Error code registry");
  const end = contracts.indexOf("## 9. CLI contracts");
  const rows: ReturnType<typeof section8Rows> = [];
  for (const line of contracts.slice(start, end).split("\n")) {
    // cells may contain escaped pipes (`\|`), so split on unescaped pipes only
    const m =
      /^\| `([EFW]_[A-Z_]+)` \| (\w+) \| ([^|]+?) \| ((?:[^|]|\\\|)+?) \| (.*) \| (.*) \|$/.exec(
        line,
      );
    if (m)
      rows.push({
        code: m[1] as string,
        sev: m[2] as string,
        exit: m[3] as string,
        http: m[4] as string,
        message: m[5] as string,
        suggestion: m[6] as string,
      });
  }
  return rows;
}

describe("error registry (§8)", () => {
  const rows = section8Rows();

  it("parses the table (guards against the doc layout changing)", () => {
    expect(rows.length).toBe(43);
  });

  it("has exactly one entry for every code listed in §8", () => {
    expect(Object.keys(ERROR_CODES).sort()).toEqual(rows.map((r) => r.code).sort());
    for (const r of rows) expect(ERROR_CODES[r.code as DiagnosticCode].code).toBe(r.code);
  });

  it("matches severity, exit code and HTTP status from the table", () => {
    for (const r of rows) {
      const info = ERROR_CODES[r.code as DiagnosticCode];
      expect(info.severity, r.code).toBe(r.sev);
      expect(info.exit, r.code).toBe(r.exit === "–" ? null : Number(r.exit));
      const http =
        r.http === "–"
          ? r.sev === "warning"
            ? null
            : 422
          : r.http.startsWith("400")
            ? 400
            : Number(r.http);
      expect(info.http, r.code).toBe(r.sev === "warning" ? null : http);
    }
  });

  it("stores the first message and suggestion template of each §8 row", () => {
    // Rows may list alternatives separated by " / " (each a code span or prose); the registry keeps the first.
    // A prose alternative ("did-you-mean over …") leaves `suggestion` unset.
    const spans = (cell: string): string[] =>
      [...cell.matchAll(/`((?:[^`]|\\\|)+)`/g)].map((m) => (m[1] as string).replace(/\\\|/g, "|"));
    for (const r of rows) {
      const info = ERROR_CODES[r.code as DiagnosticCode];
      const msg = spans(r.message)[0];
      expect(msg, `${r.code} message cell`).toBeDefined();
      expect(info.message, r.code).toBe(msg);
      if (r.suggestion.trim().startsWith("`")) {
        expect(info.suggestion, r.code).toBe(spans(r.suggestion)[0]);
      } else if (r.suggestion.trim() === "–") {
        expect(info.suggestion, r.code).toBeUndefined();
      } else {
        expect(info.suggestion === undefined || typeof info.suggestion === "string", r.code).toBe(
          true,
        );
      }
    }
  });

  it("gives every code a message template", () => {
    for (const info of Object.values(ERROR_CODES))
      expect(info.message.length, info.code).toBeGreaterThan(0);
  });
});

describe("exitCodeFor", () => {
  const d = (code: DiagnosticCode): Diagnostic => ({
    code,
    severity: ERROR_CODES[code].severity,
    pointer: "",
    message: "m",
  });
  it("is 0 for none or warnings only", () => {
    expect(exitCodeFor([])).toBe(0);
    expect(exitCodeFor([d("W_GAPS"), d("W_TRUNCATED")])).toBe(0);
  });
  it("uses the code's exit code", () => {
    expect(exitCodeFor([d("E_SCHEMA")])).toBe(1);
    expect(exitCodeFor([d("E_PATH")])).toBe(2);
    expect(exitCodeFor([d("F_QUERY")])).toBe(4);
    expect(exitCodeFor([d("E_INTERNAL")])).toBe(3);
  });
  it("treats a code that is not in the registry as internal (3)", () => {
    const unknown = {
      code: "E_NOT_A_CODE",
      severity: "error",
      pointer: "",
      message: "m",
    } as unknown as Diagnostic;
    expect(exitCodeFor([unknown])).toBe(3);
    expect(exitCodeFor([d("E_SCHEMA"), unknown])).toBe(3);
  });
  it("applies precedence 3 > 2 > 4 > 1 > 0", () => {
    expect(exitCodeFor([d("E_SCHEMA"), d("F_AUTH")])).toBe(4);
    expect(exitCodeFor([d("F_AUTH"), d("E_USAGE")])).toBe(2);
    expect(exitCodeFor([d("E_USAGE"), d("E_INTERNAL"), d("F_AUTH")])).toBe(3);
  });
});

describe("MiravizError / FetchError", () => {
  it("builds one diagnostic from a code and message", () => {
    const e = new MiravizError("E_INTERNAL", "not implemented");
    expect(e).toBeInstanceOf(Error);
    expect(isMiravizError(e)).toBe(true);
    expect(isFetchError(e)).toBe(false);
    expect(e.message).toBe("not implemented");
    expect(e.diagnostics).toEqual([
      { code: "E_INTERNAL", severity: "error", pointer: "", message: "not implemented" },
    ]);
  });
  it("sanitizes and cuts the message and carries extras", () => {
    const e = new MiravizError("E_PATH", `\x1b[31m${"x".repeat(400)}`, {
      pointer: "/data/a/file",
      suggestion: "move‮ it",
      file: "a.json",
    });
    expect(e.message.length).toBe(300);
    expect(e.diagnostics[0]).toMatchObject({
      pointer: "/data/a/file",
      suggestion: "move it",
      file: "a.json",
    });
  });
  it("carries a list of diagnostics", () => {
    const ds: Diagnostic[] = [
      { code: "E_SCHEMA", severity: "error", pointer: "/a", message: "bad" },
    ];
    const e = new MiravizError(ds);
    expect(e.diagnostics).toBe(ds);
    expect(e.message).toBe("bad");
  });
  it("FetchError carries code and status and cuts its message", () => {
    const e = new FetchError("F_QUERY", `boom\n${"y".repeat(500)}`, { status: 400 });
    expect(isFetchError(e)).toBe(true);
    expect(isMiravizError(e)).toBe(false);
    expect(e.code).toBe("F_QUERY");
    expect(e.status).toBe(400);
    expect(e.message.length).toBe(300);
    expect(e.message.endsWith("…")).toBe(true);
    expect(new FetchError("F_AUTH", "x").status).toBeUndefined();
  });
  it("guards reject non-errors", () => {
    expect(isMiravizError({ diagnostics: [] })).toBe(false);
    expect(isFetchError(null)).toBe(false);
  });
});
