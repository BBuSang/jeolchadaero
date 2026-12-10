// [12/10 팀 QA] 팀미션·출금 선입금·원금보장 투자·코인 전송·M2 관계어 규칙
import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluate } from "../src/rules.ts";
import { ExtractionSchema } from "../src/schemas.ts";

const ids = (text: string, req: Record<string, unknown>[], extra: Record<string, unknown> = {}) =>
  evaluate(ExtractionSchema.parse({ claimed_identity: {}, attendance: {}, channel_signals: {}, payee: {}, requests: req, ...extra }), text, [], null, "kakao").map((x) => x.id);
const send = (detail = "송금") => [{ action: "fund_transfer", detail, source_span: detail }];

test("팀미션 참여금 → R11", () => {
  assert.ok(ids("유튜브 좋아요 부업 첫날 수익 3만원 들어왔죠? 이제 팀 미션입니다. 참여금 50만원 입금하시면 1시간 뒤 65만원으로 돌려드려요", send("참여금 50만원 입금")).includes("R11"));
});
test("수익금 출금 전 세금·수수료 → R12", () => {
  assert.ok(ids("회원님 수익금 1,820만원 출금 신청 확인했습니다. 출금 전 세금 및 수수료 22%를 먼저 입금하셔야 출금이 처리됩니다.", send("세금 및 수수료 입금")).includes("R12"));
});
test("원금 보장 투자금 → A7, 코인 지갑 전송 → A8", () => {
  assert.ok(ids("저희 투자 모임에 들어오시면 원금 보장에 월 20% 수익 드립니다. 가입비 100만원 입금해 주세요", send("가입비 입금")).includes("A7"));
  assert.ok(ids("보유 코인을 이 지갑 주소로 옮겨 주세요", send("코인 전송")).includes("A8"));
});
test("M2: 계좌번호 없이 '집주인 계좌로', '제 계좌가 압류돼서'", () => {
  assert.ok(ids("집주인 계좌로 바로 150만원만 보내줘", send("150만원 송금")).includes("M2"));
  assert.ok(ids("제 계좌가 압류돼서 와이프 계좌로 부탁드립니다", send("송금")).includes("M2"));
});
test("정상: 친구 더치페이·본인 계좌·알바 급여 안내는 새 규칙에 안 걸린다", () => {
  assert.deepEqual(ids("어제 회식비 1인당 23,000원이에요~ 카카오페이로 보내주세요!", send("23,000원 송금")), []);
  assert.deepEqual(ids("엄마 나 교통비 모자라서 5만원만 내 국민은행 통장으로 보내줄 수 있어?", send("5만원 송금")), []);
  assert.deepEqual(ids("총무 계좌(내 계좌야)로 회비 2만원씩 보내줘", send("회비 송금")), []);
  assert.deepEqual(ids("이번 달 알바 급여 지급 완료했습니다. 세금 3.3% 공제 후 입금됐어요", []), []);
});
test("메일로 온 회사 보안 프로그램 설치 공지는 R1 아님(QA QN-10)", () => {
  const text = "[사내공지] 사내 포털에서 V3 최신 버전을 설치해 주시기 바랍니다. 문의: 정보보안팀 내선 2210";
  const ext = ExtractionSchema.parse({ claimed_identity: { org_type: "company" }, attendance: {}, channel_signals: {}, payee: {}, requests: [{ action: "app_install", source_span: "설치해 주시기 바랍니다" }] });
  assert.deepEqual(evaluate(ext, text, [], null, "email").map((x) => x.id), []);
});
test("문자 속 홈페이지 주소만 있고 접속 요구가 없으면 U2 없음(NOR-36)", async () => {
  const { checkText } = await import("../src/urlCheck.ts");
  const text = "[가온헬스] 12월 휴관일은 25일(목)입니다. 홈페이지 https://gaon-health.example";
  const ext = ExtractionSchema.parse({ claimed_identity: {}, attendance: {}, channel_signals: {}, payee: {}, requests: [] });
  assert.deepEqual(evaluate(ext, text, [], await checkText(text, { network: false }), "sms").map((x) => x.id), []);
});
test("긴 대화: 키워드는 요구 문장 앞뒤에서만 본다(단톡방 통째 오탐)", () => {
  const talk = "팀원A: 대출 수수료 선입금 시나리오랑 팀 미션 참여금, 코인 지갑 이야기도 평가셋에 넣자\n".repeat(80);
  const settle = "총무: 정산 내용을 확인해주세요. 1인당 55,000원 입금 부탁드려요";
  const text = talk + "\n".repeat(5) + "잡담 ".repeat(200) + "\n" + settle;
  const ext = ExtractionSchema.parse({ claimed_identity: {}, attendance: {}, channel_signals: {}, payee: {}, requests: [{ action: "fund_transfer", detail: "정산 입금", source_span: "1인당 55,000원 입금 부탁드려요" }] });
  assert.deepEqual(evaluate(ext, text, [], null, "kakao").map((x) => x.id), []);
});
test("기관명 없이 '안전계좌로 이체'만 있어도 R13 RED(시연 QA)", () => {
  assert.ok(ids("고객님 계좌가 대포통장으로 신고되어 지급정지 예정입니다. 안전계좌로 잔액을 이체하셔야 보호됩니다", send("안전계좌로 잔액 이체")).includes("R13"));
});
