import type { FetchError, HttpResponse, SourceDef } from "@miraviz/core";
import { isFetchError } from "@miraviz/core";
import { connectorHarness, type ConnectorHarness, type Interaction } from "./harness/index.js";

export const URL_BASE = "https://backend.test:9000";
export const sig = (): AbortSignal => new AbortController().signal;

export function harness(
  interactions: Interaction[],
  def: Record<string, unknown> = {},
  env: Record<string, string> = {},
): ConnectorHarness {
  return connectorHarness({
    def: { type: "loki", url: URL_BASE, ...def } as SourceDef,
    fixture: { interactions },
    env,
  });
}

export async function failure(p: Promise<HttpResponse>): Promise<FetchError> {
  try {
    await p;
  } catch (e) {
    if (isFetchError(e)) return e;
    throw e;
  }
  throw new Error("expected a FetchError");
}

export const get = (path: string[] = ["x"]): { method: "GET"; path: string[] } => ({
  method: "GET",
  path,
});
