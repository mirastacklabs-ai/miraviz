import { mountLive } from "./live.js";
import type { Doc, FetchFn, Win } from "./types.js";

declare const document: Doc;
declare const window: Win;
declare const fetch: FetchFn;
void mountLive(document, window, fetch);
