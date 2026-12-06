import { mountSnapshot } from "./snapshot.js";
import type { Doc, Win } from "./types.js";

declare const document: Doc;
declare const window: Win;
mountSnapshot(document, window);
