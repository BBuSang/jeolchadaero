import test from "node:test";
import assert from "node:assert/strict";
import { keepLatest, markdownToDemoTxt } from "../src/lazykatok.ts";

test("keepLatest: 제한 안이면 그대로", () => {
  assert.deepEqual(keepLatest("a\nb\nc", 100), { text: "a\nb\nc", kept: 3, total: 3 });
});

test("keepLatest: 넘으면 오래된 줄부터 버리고 최근 줄을 남긴다(줄 중간에서 자르지 않음)", () => {
  const r = keepLatest("old-1\nold-2\nnew-1\nnew-2", 11);
  assert.equal(r.text, "new-1\nnew-2");
  assert.equal(r.kept, 2);
  assert.equal(r.total, 4);
  assert.ok(r.text.length <= 11);
});

test("keepLatest: 빈 문자열", () => {
  assert.deepEqual(keepLatest("", 10), { text: "", kept: 0, total: 0 });
});

test("markdownToDemoTxt: lazykatok transcript 줄을 [보낸사람] [시각] 본문으로", () => {
  const md = "# Room (chat c1)\n\n- messages: 1\n\n**[2026-01-01T09:00:00+00:00] 민지**: 안녕";
  assert.equal(markdownToDemoTxt(md), "[민지] [2026-01-01T09:00:00+00:00] 안녕");
});
