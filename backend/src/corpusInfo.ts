// src/corpusInfo.ts — 색인 대상 문서 수(/api/health의 corpus_docs)
import { readdir } from "node:fs/promises";
import path from "node:path";

export async function countCorpusDocs(dir = path.join(process.cwd(), "corpus")): Promise<number> {
  let n = 0;
  try {
    for (const ent of await readdir(dir, { withFileTypes: true })) {
      if (ent.isDirectory()) n += await countCorpusDocs(path.join(dir, ent.name));
      else if (/\.(md|txt|eml)$/i.test(ent.name)) n += 1;
    }
  } catch {
    /* 없음 */
  }
  return n;
}
