import test from "node:test";
import assert from "node:assert/strict";
import { mergeExtractions, splitChunks } from "../src/qwen.ts";
import { ExtractionSchema } from "../src/schemas.ts";

test("splitChunks: 짧으면 그대로, 길면 줄 단위로 나누고 이어 붙이면 원문", () => {
  assert.deepEqual(splitChunks("a\nb", 10), ["a\nb"]);
  const text = ["1111", "2222", "3333", "4444", "5555"].join("\n");
  const parts = splitChunks(text, 9);
  assert.deepEqual(parts, ["1111\n2222", "3333\n4444", "5555"]);
  assert.equal(parts.join("\n"), text);
  assert.ok(splitChunks("x".repeat(25), 10).every((p) => p.length <= 10)); // 한 줄이 길어도 제한 안
});

test("mergeExtractions: 배열은 중복 없이 합치고, 단일 값은 처음 나온 의미 있는 값", () => {
  const base = { claimed_identity: {}, attendance: {}, channel_signals: {}, payee: {} };
  const a = ExtractionSchema.parse({ ...base, pressure_tactics: ["urgency"], requests: [{ action: "fund_transfer", source_span: "송금해" }] });
  const b = ExtractionSchema.parse({
    ...base,
    claimed_identity: { org_type: "prosecution", staff_name: "김검사" },
    payee: { account: "123-45" },
    pressure_tactics: ["urgency", "secrecy"],
    requests: [
      { action: "fund_transfer", source_span: "송금해" },
      { action: "app_install", source_span: "앱 깔아" },
    ],
  });
  const m = mergeExtractions([a, b]);
  assert.equal(m.claimed_identity.org_type, "prosecution");
  assert.equal(m.claimed_identity.staff_name, "김검사");
  assert.equal(m.payee.account, "123-45");
  assert.deepEqual(m.pressure_tactics, ["urgency", "secrecy"]);
  assert.equal(m.requests.length, 2);
});
