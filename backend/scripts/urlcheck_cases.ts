// npx tsx scripts/urlcheck_cases.ts — 평가셋 정적 링크 검사 요약(네트워크 0회)
import { readFileSync } from "node:fs";
import { checkText, maxLevel } from "../src/urlCheck.ts";
const rows = readFileSync("eval/eval_cases.jsonl", "utf8").split("\n").filter((l) => l.trim());
for (const line of rows) {
  const c = JSON.parse(line) as { id: string; text: string };
  const r = await checkText(c.text, { network: false });
  if (r.urls.length === 0) continue;
  console.log(c.id, maxLevel(r), r.findings.map((f) => [f.code, f.host]));
}
