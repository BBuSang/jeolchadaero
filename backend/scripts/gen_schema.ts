// npx tsx scripts/gen_schema.ts — zod 스키마 → data/extraction_schema.json (Qwen json_schema strict 응답 형식)
import { writeFileSync } from "node:fs";
import { extractionJsonSchema } from "../src/schemas.ts";
writeFileSync("data/extraction_schema.json", JSON.stringify(extractionJsonSchema(), null, 2) + "\n");
console.log("data/extraction_schema.json");
