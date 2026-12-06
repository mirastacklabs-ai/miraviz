import { writeFileSync } from "node:fs";
import {
  GENERATED_PATH,
  assertInlineSafe,
  buildBrowserScripts,
  generatedSource,
} from "./browser.mjs";

const s = await buildBrowserScripts();
assertInlineSafe("snapshot bootstrap", s.snapshot);
assertInlineSafe("live bootstrap", s.live);
writeFileSync(GENERATED_PATH, generatedSource(s));
console.log(
  `bootstraps: snapshot ${s.snapshot.length} B, live ${s.live.length} B -> ${GENERATED_PATH}`,
);
