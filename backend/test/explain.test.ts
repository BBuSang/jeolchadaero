// node --test test/explain.test.ts — Qwen 설명 응답의 형식 흔들림을 받아 주는지 확인한다(모델 호출 없음).
import { test } from "node:test";
import assert from "node:assert/strict";
import { explainObject, explainPoints } from "../src/qwen.ts";

test("객체 하나면 그대로 쓴다", () => {
  const j = explainObject({ headline: "h", points: [{ point: "문장", citations: ["e1"] }] });
  assert.deepEqual(explainPoints(j), [{ point: "문장", citations: ["e1"] }]);
});

test("배열로 감싼 객체([{headline, points}])는 points가 있는 원소를 꺼낸다 — qwen4-max 실측", () => {
  const j = explainObject([{ headline: "계좌 변경", points: [{ point: "재확인 필요", citations: ["e8"] }] }]);
  assert.equal(j.headline, "계좌 변경");
  assert.equal(explainPoints(j).length, 1);
});

test("발동 규칙 배열을 그대로 돌려주면 because 문장과 근거 번호를 설명으로 쓴다 — qwen4-max 실측", () => {
  const j = explainObject([{ id: "A2", level: "AMBER", title: "일시·장소 협의 없는 출석 통보", because: "출석 일시와 장소는 협의해야 한다.", citations: ["e1"] }]);
  assert.deepEqual(explainPoints(j), [{ point: "출석 일시와 장소는 협의해야 한다.", citations: ["e1"] }]);
});

test("알 수 없는 배열은 빈 설명(→ pipeline의 '확인할 수 없습니다')", () => {
  assert.deepEqual(explainPoints(explainObject([{ foo: 1 }])), []);
});

test("문자열 배열 points도 받는다", () => {
  assert.deepEqual(explainPoints({ points: ["문장 [e2]"] } as never), [{ point: "문장 [e2]", citations: [] }]);
});
