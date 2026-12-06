// Import scanner for the import-graph test: finds every module specifier in a source file.

export interface ImportRef {
  spec: string;
  typeOnly: boolean;
}
export interface Scan {
  imports: ImportRef[];
  /** `import(...)` or `require(...)` calls whose argument is not a string literal. */
  dynamic: number;
}

const STATIC =
  /(?:^|[\n;{}])\s*(?:import|export)\s+(type\s+)?(?:[^;'"`]*?\s*from\s*)?(["'])([^"'\n]+)\2/g;
const CALL = /\b(?:import|require)\s*\(\s*(["'])([^"'\n]*)\1\s*\)/g;
const ANY_CALL = /\b(?:import|require)\s*\(/g;

export function scanImports(text: string): Scan {
  const imports: ImportRef[] = [];
  for (const m of text.matchAll(STATIC)) {
    imports.push({ spec: m[3] as string, typeOnly: m[1] !== undefined });
  }
  for (const m of text.matchAll(CALL)) imports.push({ spec: m[2] as string, typeOnly: false });
  const literal = [...text.matchAll(CALL)].length;
  const all = [...text.matchAll(ANY_CALL)].length;
  return { imports, dynamic: all - literal };
}
