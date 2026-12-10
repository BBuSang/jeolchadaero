// node --test test/guards.test.ts — 모델 오류를 코드로 막는 보정(CLAUDE_2 3.5). 잘못된 추출을 그대로 넣어 확인한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { guardExtraction, scrubAssertion } from "../src/guards.ts";
import { ExtractionSchema, type Extraction } from "../src/schemas.ts";

type Req = Extraction["requests"][number];
const req = (action: Req["action"], source_span = "", detail = ""): Req => ({ action, detail, target: null, deadline: null, source_span });
function ext(patch: Partial<Extraction> = {}): Extraction {
  return { ...ExtractionSchema.parse({ claimed_identity: {}, attendance: {}, channel_signals: {}, payee: {} }), ...patch };
}
const actions = (e: Extraction) => e.requests.map((r) => r.action);

test("URL 없는 '잔액을 확인해 주세요'의 link_access는 뺀다", () => {
  const g = guardExtraction(ext({ requests: [req("link_access")] }), "[가온은행] 이번 달 잔액을 확인해 주세요.");
  assert.deepEqual(actions(g.ext), []);
});

test("녹취의 '문자로 보낸 링크 누르세요'는 URL이 없어도 남긴다", () => {
  const g = guardExtraction(ext({ requests: [req("link_access")] }), "지금 문자로 보낸 링크 누르세요");
  assert.deepEqual(actions(g.ext), ["link_access"]);
});

test("비공식 URL + 접속 요구 표현이면 link_access를 넣는다", () => {
  const g = guardExtraction(ext(), "과태료 조회는 https://pay-check.example/x 에서 확인하세요");
  assert.ok(actions(g.ext).includes("link_access"));
});

test("공식 도메인 URL은 link_access를 넣지 않고, 있으면 뺀다", () => {
  const g1 = guardExtraction(ext(), "자세한 내용은 https://www.gov.kr 에서 확인하세요");
  assert.ok(!actions(g1.ext).includes("link_access"));
  const g2 = guardExtraction(ext({ requests: [req("link_access")] }), "https://www.hometax.go.kr 접속해 신고하세요");
  assert.deepEqual(actions(g2.ext), []);
});

test("닮은꼴 도메인의 link_access는 남는다", () => {
  const g = guardExtraction(ext({ requests: [req("link_access")] }), "https://gov-kr.example/x 접속하세요");
  assert.deepEqual(actions(g.ext), ["link_access"]);
});

test("'입력해 주세요. 알려주지 마세요'의 credential_share는 뺀다", () => {
  const g = guardExtraction(ext({ requests: [req("credential_share")] }), "인증번호 123456을 화면에 입력해 주세요. 타인에게 알려주지 마세요.");
  assert.deepEqual(actions(g.ext), []);
});

test("'인증번호 불러 주세요'는 credential_share로 넣는다", () => {
  const g = guardExtraction(ext({ requests: [req("personal_info_submit", "", "인증번호")] }), "방금 받은 인증번호 불러 주세요.");
  assert.deepEqual(actions(g.ext), ["credential_share"]);
});

test("대리구매 + 계좌가 있으면 other를 fund_transfer로", () => {
  const g = guardExtraction(ext({ requests: [req("other", "", "물품")] }), "다른 업체에서 대신 구매해 주시면 같이 결제하겠습니다. 국민 123-45-678901");
  assert.deepEqual(actions(g.ext), ["fund_transfer"]);
});

test("대리구매라도 계좌가 없으면 그대로", () => {
  const g = guardExtraction(ext({ requests: [req("other")] }), "대신 구매해 주실 수 있나요?");
  assert.deepEqual(actions(g.ext), ["other"]);
});

test("거래처 이름을 bank로 뽑으면 company로, 캐피탈은 bank로", () => {
  const g1 = guardExtraction(ext({ claimed_identity: { ...ext().claimed_identity, org_type: "bank", org_name_raw: "한결기획" } }), "[한결기획] 안내");
  assert.equal(g1.ext.claimed_identity.org_type, "company");
  const g2 = guardExtraction(ext({ claimed_identity: { ...ext().claimed_identity, org_type: "company", org_name_raw: "가온캐피탈" } }), "가온캐피탈입니다");
  assert.equal(g2.ext.claimed_identity.org_type, "bank");
});

test("숙박 단어가 없으면 stay_place를 지우고, 출석 방법은 채널로 채운다", () => {
  const e = ext({ requests: [req("stay_place")] });
  e.attendance = { ...e.attendance, requested: true, method: "unknown" };
  const g = guardExtraction(e, "12월 15일까지 경찰서로 출석하셔야 합니다", "sms");
  assert.deepEqual(actions(g.ext), []);
  assert.equal(g.ext.attendance.method, "sms");
});

test("모텔 단어가 있으면 stay_place 유지", () => {
  const g = guardExtraction(ext({ requests: [req("stay_place")] }), "근처 모텔에 투숙해서 대기하세요");
  assert.deepEqual(actions(g.ext), ["stay_place"]);
});

test("전화번호는 정규식으로 넣고, 계좌·운송장 숫자는 번호로 잡지 않는다", () => {
  const g1 = guardExtraction(ext(), "배송 문의는 010-0110-7788로 연락 주세요");
  assert.deepEqual(g1.ext.provided_contacts.map((c) => c.value), ["010-0110-7788"]);
  const g2 = guardExtraction(ext(), "우리은행 1002-000-000202 내 계좌야. 운송장 0000-0000-0000");
  assert.deepEqual(g2.ext.provided_contacts, []);
});

test("자동 상환 안내는 fund_transfer를 빼고, '상환해 주세요'는 유지", () => {
  const g1 = guardExtraction(ext({ requests: [req("fund_transfer")] }), "이번 달 상환금은 등록 계좌에서 자동으로 처리됩니다.");
  assert.deepEqual(actions(g1.ext), []);
  const g2 = guardExtraction(ext({ requests: [req("fund_transfer")] }), "자동이체가 안 되니 아래 계좌로 상환해 주세요.");
  assert.deepEqual(actions(g2.ext), ["fund_transfer"]);
});

test("단정 표현은 고치고 공식 문구 인용은 그대로", () => {
  assert.equal(scrubAssertion("이것은 100% 보이스피싱입니다.").changed, true);
  assert.equal(scrubAssertion("공식 안내는 100% 보이스피싱이라고 밝힙니다.").changed, false);
  assert.equal(scrubAssertion("이 문자는 안전합니다").text.includes("안전합니다"), false);
});

test("출석 요구의 협의 여부가 비어 있으면 협의 표현이 없을 때만 false", () => {
  const e1 = ext();
  e1.attendance = { ...e1.attendance, requested: true, method: "sms", negotiated: null };
  const g1 = guardExtraction(e1, "다음 주 화요일 오전 10시까지 의정부경찰서로 나오시기 바랍니다.", "sms");
  assert.equal(g1.ext.attendance.negotiated, false);
  const e2 = ext();
  e2.attendance = { ...e2.attendance, requested: true, method: "sms", negotiated: null };
  const g2 = guardExtraction(e2, "출석 일정은 편하신 시간으로 조율 가능합니다. 가능한 날짜를 회신 주세요.", "sms");
  assert.equal(g2.ext.attendance.negotiated, null);
});

// [12/10 단톡방 오탐] 사기 문장을 따옴표로 인용해 이야기하는 대화는 요구가 아니다
test("따옴표 인용 '언급'은 credential_share로 남기지도, 보태지도 않는다", () => {
  const text = `- RED-37: "인증번호 불러 주세요"를 personal_info_submit으로 뽑았습니다.\n2. "인증번호 불러 주세요"를 놓침 (RED-37)\n"인증번호 불러 주세요" → 넣어도 돼요.`;
  const e = ext({ requests: [req("credential_share", `- RED-37: "인증번호 불러 주세요"를 personal_info_s`)] });
  const g = guardExtraction(e, text, "kakao");
  assert.deepEqual(actions(g.ext), []);
});

test("인용 구절이 있어도 요청 표현이 남으면 요구다", () => {
  const text = `본인 확인을 위해 "인증번호"를 알려 주세요`;
  const e = ext({ requests: [req("credential_share", text)] });
  const g = guardExtraction(e, text, "sms");
  assert.deepEqual(actions(g.ext), ["credential_share"]);
});

test("규칙을 설명하는 문장(인증번호|OTP… 불러|알려 주세요)은 코드 보완으로 credential_share를 넣지 않는다", () => {
  const text = "- 보정: 원문에 인증번호|OTP|비밀번호|보안카드와 불러|알려|말해|보내|적어 주세요(부정형 제외)가 함께 있으면 credential_share로 바꾸거나 넣습니다.";
  assert.deepEqual(actions(guardExtraction(ext(), text, "kakao").ext), []);
});

test("실제 요구 '인증번호 불러 주세요'는 그대로 보완한다(RED-37)", () => {
  assert.deepEqual(actions(guardExtraction(ext(), "고객님 확인을 위해 문자로 받은 인증번호 불러 주세요.", "sms").ext), ["credential_share"]);
});

test("[12/10 팀 QA P0-1] '회신하세요·회신해 주세요·보내세요'도 인증번호 요구로 남긴다", () => {
  for (const text of [
    "[금융감독원] 피해 신고 해제를 위해 방금 발송된 인증번호와 OTP 6자리를 이 번호로 회신하세요.",
    "[사내 IT지원팀] 사내 계정 비밀번호와 OTP 번호를 이 메일에 회신해 주세요.",
    "인증번호 6자리 보내세요",
  ]) {
    const ext = ExtractionSchema.parse({ claimed_identity: {}, attendance: {}, channel_signals: {}, payee: {}, requests: [{ action: "credential_share", source_span: "인증번호" }] });
    const g = guardExtraction(ext, text, "sms");
    assert.ok(g.ext.requests.some((r) => r.action === "credential_share"), text);
  }
});

test("[12/10 팀 QA] 문자 + 미끼 단어 + 처음 보는 링크면 '누르세요'가 없어도 link_access, 카톡은 그대로", () => {
  const text = "[부고] 저희 아버님께서 별세하셨기에 삼가 알려드립니다. 장례식장 안내 https://bugo-notice.example/v";
  const mk = () => ExtractionSchema.parse({ claimed_identity: {}, attendance: {}, channel_signals: {}, payee: {}, requests: [] });
  assert.ok(guardExtraction(mk(), text, "sms").ext.requests.some((r) => r.action === "link_access"));
  assert.ok(!guardExtraction(mk(), text, "kakao").ext.requests.some((r) => r.action === "link_access"));
  assert.ok(!guardExtraction(mk(), "[부고] 장례식장 안내 https://www.naver.com/x", "sms").ext.requests.some((r) => r.action === "link_access"));
});

test("[12/10 팀 QA QA-198] 분실물 수령 안내는 출석요구로 보지 않는다", () => {
  const text = "○○경찰서입니다. 분실하신 지갑이 습득되어 보관 중입니다. 신분증 지참 후 경찰서 민원실로 방문해 주세요.";
  const ext = ExtractionSchema.parse({ claimed_identity: { org_type: "police" }, attendance: { requested: true, method: "sms" }, channel_signals: {}, payee: {}, requests: [{ action: "visit_place", source_span: "방문해 주세요" }] });
  assert.equal(guardExtraction(ext, text, "sms").ext.attendance.requested, false);
});
