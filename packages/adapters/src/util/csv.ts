import { MiravizError } from "@miraviz/core";

const MAX_ROW_CHARS = 16 * 1024 * 1024;

export interface CsvRow {
  /** 1-based physical line where the row starts. */
  line: number;
  cells: string[];
}

/** Splits one line (no embedded newline expected) into cells; quote-aware. Used for header sniffing. */
export function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i] as string;
    if (q) {
      if (c === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else q = false;
      } else cur += c;
    } else if (c === '"' && cur === "") q = true;
    else if (c === ",") {
      cells.push(cur);
      cur = "";
    } else cur += c;
  }
  cells.push(cur);
  return cells;
}

/** Streaming RFC 4180 reader (comma delimiter, `"` quoting, LF / CRLF / CR line ends, optional BOM).
 *  Blank lines are skipped. Throws E_PARSE on invalid UTF-8, an unterminated quote or a row over 16 MiB;
 *  E_FILE_TOO_LARGE once cumulative bytes exceed `maxBytes`. */
export async function* readCsvRows(
  input: AsyncIterable<Uint8Array>,
  opts: { maxBytes: number },
): AsyncIterable<CsvRow> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let total = 0;
  let line = 1;
  let rowLine = 1;
  let cells: string[] = [];
  let field = "";
  let rowChars = 0;
  let inQuotes = false;
  let quoted = false; // current field was quoted
  let pendingCR = false;
  let pendingQuote = false; // chunk ended on a quote inside a quoted field
  let first = true;

  const decode = (bytes?: Uint8Array): string => {
    try {
      return bytes === undefined ? decoder.decode() : decoder.decode(bytes, { stream: true });
    } catch {
      throw new MiravizError("E_PARSE", "invalid UTF-8 in input");
    }
  };

  function* endRow(): Generator<CsvRow> {
    cells.push(field);
    const blank = cells.length === 1 && cells[0] === "" && !quoted;
    if (!blank) yield { line: rowLine, cells };
    cells = [];
    field = "";
    quoted = false;
    rowChars = 0;
  }

  function* feed(text: string): Generator<CsvRow> {
    let i = 0;
    const n = text.length;
    while (i < n) {
      if (pendingCR) {
        pendingCR = false;
        if (text.charCodeAt(i) === 10) i++;
        if (i >= n) break;
      }
      if (inQuotes) {
        const j = text.indexOf('"', i);
        const end = j < 0 ? n : j;
        const seg = text.slice(i, end);
        for (let k = 0; k < seg.length; k++) if (seg.charCodeAt(k) === 10) line++;
        field += seg;
        rowChars += seg.length;
        if (rowChars > MAX_ROW_CHARS)
          throw new MiravizError("E_PARSE", "row is longer than 16 MiB");
        if (j < 0) {
          i = n;
          break;
        }
        // closing quote or escaped quote (""): the latter needs the next char, which may be in the next chunk
        if (j + 1 >= n) {
          pendingQuote = true;
          i = n;
          break;
        }
        if (text.charCodeAt(j + 1) === 34) {
          field += '"';
          i = j + 2;
        } else {
          inQuotes = false;
          i = j + 1;
        }
        continue;
      }
      // unquoted state: scan to the next special character
      let j = i;
      for (; j < n; j++) {
        const c = text.charCodeAt(j);
        if (c === 44 || c === 10 || c === 13 || c === 34) break;
      }
      if (j > i) {
        field += text.slice(i, j);
        rowChars += j - i;
        if (rowChars > MAX_ROW_CHARS)
          throw new MiravizError("E_PARSE", "row is longer than 16 MiB");
      }
      if (j >= n) break;
      const c = text.charCodeAt(j);
      i = j + 1;
      if (c === 44) {
        cells.push(field);
        field = "";
        quoted = false;
      } else if (c === 34) {
        if (field === "" && !quoted) {
          inQuotes = true;
          quoted = true;
        } else field += '"';
      } else {
        line++;
        yield* endRow();
        rowLine = line;
        if (c === 13) pendingCR = true;
      }
    }
  }

  const run = function* (text: string): Generator<CsvRow> {
    if (pendingQuote) {
      pendingQuote = false;
      // previous chunk ended right after a quote seen inside a quoted field
      if (text.length === 0) {
        pendingQuote = true;
        return;
      }
      if (text.charCodeAt(0) === 34) {
        field += '"';
        text = text.slice(1);
      } else inQuotes = false;
    }
    yield* feed(text);
  };

  for await (const chunk of input) {
    total += chunk.byteLength;
    if (total > opts.maxBytes) {
      throw new MiravizError(
        "E_FILE_TOO_LARGE",
        `input exceeds the limit of ${opts.maxBytes} bytes`,
      );
    }
    let text = decode(chunk);
    if (first && text !== "") {
      first = false;
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    }
    yield* run(text);
  }
  yield* run(decode());
  if (inQuotes && !pendingQuote)
    throw new MiravizError("E_PARSE", `unterminated quote in the row at line ${rowLine}`);
  if (field !== "" || cells.length > 0 || quoted) yield* endRow();
}
