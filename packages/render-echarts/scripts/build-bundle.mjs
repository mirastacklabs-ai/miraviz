import { writeFileSync } from "node:fs";
import { GENERATED_PATH, buildEchartsBundle, generatedSource } from "./bundle.mjs";

const text = await buildEchartsBundle();
writeFileSync(GENERATED_PATH, generatedSource(text));
console.log(`echarts bundle: ${text.length} bytes -> ${GENERATED_PATH}`);
