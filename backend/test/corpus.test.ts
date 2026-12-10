// node --test test/corpus.test.ts — 규칙 인용(rules.yaml citation)이 corpus 원문과 어긋나지 않는지 확인한다.
// 인용 문장은 근거 카드에 그대로 나가므로, 문서 이름·절 제목·문장이 바뀌면 여기서 먼저 깨진다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { rules } from "../src/rules.ts";

const CORPUS = path.join(import.meta.dirname, "..", "corpus");
function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}
const docs = new Map(files(CORPUS).map((f) => [path.basename(f), readFileSync(f, "utf8").replace(/\r\n/g, "\n")]));
const squash = (s: string) => s.replace(/\s+/g, "");

for (const r of rules()) {
  const c = r.citation;
  if (!c?.doc) continue;
  test(`${r.id} 인용이 ${c.doc}에 있다`, () => {
    const text = docs.get(c.doc);
    assert.ok(text, `문서 없음: ${c.doc}`);
    if (c.section) assert.ok(text.includes(c.section), `절 없음: ${c.section}`);
    if (c.quote) assert.ok(squash(text).includes(squash(c.quote)), `인용 문장 없음: ${c.quote}`);
  });
}

test("corpus 문서마다 doc_id·title·covers_rules가 있고 doc_id가 겹치지 않는다", () => {
  const ids = new Set<string>();
  for (const [name, text] of docs) {
    if (!name.endsWith(".md")) continue;
    const fm = /^---\n([\s\S]*?)\n---/.exec(text)?.[1];
    if (!fm) continue; // 안내용 문서(README 등)는 머리말 없음
    const id = /^doc_id:\s*(\S+)/m.exec(fm)?.[1];
    assert.ok(id, `${name}: doc_id 없음`);
    assert.ok(/^title:/m.test(fm), `${name}: title 없음`);
    assert.ok(/^covers_rules:/m.test(fm), `${name}: covers_rules 없음`);
    assert.ok(!ids.has(id!), `${name}: doc_id 중복 ${id}`);
    ids.add(id!);
  }
});
