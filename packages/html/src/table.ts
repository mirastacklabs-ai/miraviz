// Owning task: LG3 (virtualized log table, its SvgNode render and the log table data). Stubs until then.
/* eslint-disable @typescript-eslint/no-unused-vars -- stub: parameters document the signature */
import { MiravizError } from "@miraviz/core";
import type { LogData, SvgNode, TableData } from "@miraviz/core";
import type { ThemeTokens } from "@miraviz/themes";

export function renderTableSvg(
  _t: TableData,
  _theme: ThemeTokens,
  _width: number,
  _maxRows?: number,
): SvgNode {
  throw new MiravizError("E_INTERNAL", "not implemented");
}

export function logTableData(
  _d: LogData,
  _caps: { maxRows?: number; maxBytes?: number; messageMax: number },
): TableData {
  throw new MiravizError("E_INTERNAL", "not implemented");
}
