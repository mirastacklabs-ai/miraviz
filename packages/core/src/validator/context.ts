import type { ConnectorType, RuleContext } from "../contracts/index.js";

/** Panel data ids in order. */
export const panelDataIds = (data: string | string[]): string[] =>
  Array.isArray(data) ? data : [data];

/** Connector type of a source entry: from the sources config, else from the loaded snapshot's provenance. */
export function connectorTypeOf(ctx: RuleContext, id: string): ConnectorType | undefined {
  const entry = Object.hasOwn(ctx.spec.data, id) ? ctx.spec.data[id] : undefined;
  if (entry === undefined || !("source" in entry)) return undefined;
  if (ctx.sources !== null) {
    const def = Object.hasOwn(ctx.sources.sources, entry.source)
      ? ctx.sources.sources[entry.source]
      : undefined;
    return def?.type;
  }
  const state = Object.hasOwn(ctx.entries, id) ? ctx.entries[id] : undefined;
  if (state?.status === "loaded" && state.provenance.type === "source") {
    return state.provenance.connector;
  }
  return undefined;
}
