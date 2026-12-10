// src/guards.ts — 모델과 상관없이 코드로 막는 보정 (12/9 Qwen 평가에서 팀원이 찾은 오류)
// 추출 결과를 규칙 엔진에 넘기기 전에 한 번, 설명을 화면에 내기 전에 한 번 거친다.
import type { Extraction } from "./schemas.ts";
import { extractUrls, hostOf, isOfficial, isOfficialBand, isKnownService } from "./urlCheck.ts";

const LINK_WORDS = /링크|URL|url|주소|사이트|홈페이지|QR|큐알|클릭|접속|바로가기/;
// 링크를 눌러 무엇을 하라는 요구 표현 (URL이 있을 때만 본다)
const LINK_ASK = /접속|클릭|누르|눌러|들어가|바로가기|아래\s*(주소|링크)|(에서|로)\s*(조회|확인|신청|납부|이의신청|본인인증|인증|설치|다운)|확인하기|조회하기/;
// 인증번호·비밀번호를 '넘겨 달라'는 표현
// [12/10 팀 QA P0-1] "회신하세요·회신해 주세요·보내세요·말씀하세요"를 못 알아봐 Qwen이 뽑은 인증번호 요구를 지웠다(QA-008·153).
const SHARE_ASK = /(알려|불러|말씀|말해|보내|전달|회신|답장|적어|읽어)\s*(주|줘|달|라|해\s*(주|줘|달)|하세요|하십시오|하시기|하라|해라|세요|십시오|시기|라고)/;
const NEGATED = /(지\s*(마|말)|면\s*안\s*|하지\s*않|금지|절대\s*알려주지)/;
const FIN_NAME = /은행|뱅크|저축|캐피탈|카드|증권|보험|금융|대부|론\b|파이낸스|신협|새마을금고|농협|수협/;

// 다른 업체 물건을 '대신 사 달라'(노쇼·대리구매 사기의 2단계)
const PROXY_BUY = /대리\s*구매|대신\s*(구매|주문|사\s*(주|줘|다)|결제)|먼저\s*(구매|사\s*(주|줘)|결제)/;
const ACCOUNT_LIKE = /\d{2,6}-\d{2,6}-\d{2,8}/;

// (2차, 12/9 오후) 숙박 단어 · 인증 단어 · 자동 처리 · 요청하는 말 · 전화번호
const LODGING = /모텔|호텔|숙소|숙박|투숙|객실|방을?\s*잡/;
const CRED_WORD = /인증\s*번호|OTP|비밀\s*번호|보안\s*카드/;
const AUTO_PAY = /자동\s*(으로\s*)?(처리|이체|출금|납부|상환)|자동이체/;
const ASK_ANY = /주세요|주십시오|주시기|주시면|해\s*줘|하세요|하십시오|하셔야|바랍니다|부탁|할\s*수\s*있어|내줄|보내|입금|이체하|송금|옮기/;
const PHONE = /(?<![\dA-Za-z-])0\d{1,2}-\d{3,4}-[\dX]{4}(?![\dX-])/g; // 앞뒤에 숫자·하이픈이 붙으면(계좌·운송장) 안 뽑는다
const SENDER_TAG = /^\s*\[([^\]]+)\]/;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const noSpace = (s: string) => s.replace(/\s/g, "");

// [12/10 단톡방 오탐] 사기 문장을 따옴표로 인용해 이야기하는 경우("인증번호 불러 주세요"를 놓침, "…" → 넣어도 돼요).
// 따옴표 구절 뒤에 조사·화살표가 붙으면 '언급'이지 상대에게 하는 요구가 아니다. 그 구절을 지운 글로 요구 여부를 본다.
const QUOTE_MENTION = /["“'‘「『][^"”'’」』\n]{1,60}["”'’」』]\s*(?:을|를|이|가|은|는|도|만|로|으로|라고|이라고|라는|이라는|처럼|같은|에서|에|→|->)/g;
// [12/10 팀 QA] 문자·메일에서 처음 보는 링크 + 미끼 단어(부고·청첩장·택배·쿠폰…)면 '누르세요'가 없어도 접속 유도다(QA-066·095·103).
const LURE = /부고|별세|부친상|모친상|빈소|청첩|결혼식|택배|배송|반송|주소지|쿠폰|경품|당첨|이벤트|환급|미수령|보상|과태료|범칙금|지원금|결제|승인|해지|정지/;

const CIVIL_VISIT = /습득|분실물|유실물|분실하신|민원실|발급|수령하러|찾아가|찾으러/;
const INVESTIGATION = /조사|출석요구|출석 요구|피의자|참고인|진술|수사|소환|혐의/;

// 규칙·코드를 설명하는 문장(인증번호|OTP… , credential_share 같은 이름)은 메시지가 아니다 — 코드 보완으로 요구를 넣지 않는다.
const TECHNICAL = /\S\|\S|\b[a-z]+_[a-z_]+\b|=>|\w+\(\)/;
export const unquoteMentions = (s: string) => s.replace(QUOTE_MENTION, " ");
const sentences = (text: string) => text.split(/(?<=[.?!。])\s+|\n+/).filter(Boolean);

export interface GuardResult { ext: Extraction; notes: string[] }

const NEGOTIATE = /협의|조율|조정|편하신|가능하신|원하시는|맞춰|어려우시면|변경\s*가능|언제가\s*좋|일정.{0,10}(알려|회신|말씀)|시간.{0,8}(알려|회신|정해)/;

export function guardExtraction(ext: Extraction, text: string, channel: "sms" | "kakao" | "email" = "sms"): GuardResult {
  const notes: string[] = [];
  const urls = extractUrls(text);

  // 0) 따옴표로 인용해 '언급'한 문장만 근거인 요구는 뺀다(사기 사례를 이야기하는 대화). 인용 구절을 지우고도 요청 표현이 남으면 둔다.
  {
    const n = ext.requests.length;
    ext.requests = ext.requests.filter((r) => {
      const span = r.source_span ?? "";
      if (!QUOTE_MENTION.test(span)) return true;
      QUOTE_MENTION.lastIndex = 0;
      const rest = unquoteMentions(span);
      return SHARE_ASK.test(rest) || ASK_ANY.test(rest) || LINK_ASK.test(rest);
    });
    QUOTE_MENTION.lastIndex = 0;
    if (ext.requests.length < n) notes.push("guard:quoted_mention_removed");
  }

  // 1) 링크가 없는데 링크 접속 요구 → 뺀다. 녹취의 "문자로 보낸 링크 누르세요"는 URL이 없어도 남긴다.
  if (urls.length === 0 && !LINK_WORDS.test(text)) {
    const n = ext.requests.length;
    ext.requests = ext.requests.filter((r) => r.action !== "link_access");
    if (ext.requests.length < n) notes.push("guard:link_access_removed_no_url");
  }

  // 1-2) 원문의 URL이 전부 공식 도메인(정부24·홈택스 등)이면 link_access를 뺀다 — R4는 '출처가 불분명한 링크'다(NOR-34·35).
  //      닮은꼴 도메인은 isOfficial이 아니므로 남는다. 앱 설치 요구 등은 다른 규칙(R1)이 그대로 본다.
  const isOff = (u: string) => { const h = hostOf(u); return isOfficial(h) || isOfficialBand(h); };
  if (urls.length > 0 && urls.every(isOff)) {
    const n = ext.requests.length;
    ext.requests = ext.requests.filter((r) => r.action !== "link_access");
    if (ext.requests.length < n) notes.push("guard:link_access_removed_official_url");
  }

  // 2) 공식 도메인이 아닌 URL + 접속 요구 표현이 있는데 link_access를 놓쳤으면 넣는다.
  if (urls.length > 0 && !ext.requests.some((r) => r.action === "link_access")) {
    const external = urls.filter((u) => !isOff(u));
    const asks = sentences(text).some((s) => LINK_ASK.test(s) && !NEGATED.test(s)) || LINK_ASK.test(text.replace(/https?:\/\/\S+/g, ""));
    if (external.length > 0 && asks) {
      ext.requests.push({ action: "link_access", detail: "원문의 링크 접속 요구(코드 보완)", target: external[0], deadline: null, source_span: external[0] });
      if (!ext.provided_contacts.some((c) => c.value === external[0])) ext.provided_contacts.push({ kind: "url", value: external[0], source_span: external[0] });
      notes.push("guard:link_access_added_from_url");
    }
  }

  // 2-1) 문자·메일 + 처음 보는 링크 + 미끼 단어 → 접속 요구 표현이 없어도 link_access(카톡은 친구·팀 링크가 흔해서 제외)
  if (channel !== "kakao" && urls.length > 0 && !ext.requests.some((r) => r.action === "link_access") && LURE.test(text)) {
    const unknown = urls.filter((u) => { const h = hostOf(u); return !isOff(u) && !isKnownService(h); });
    if (unknown.length > 0) {
      ext.requests.push({ action: "link_access", detail: "미끼 문구와 함께 온 링크(코드 보완)", target: unknown[0], deadline: null, source_span: unknown[0] });
      notes.push("guard:link_access_added_lure");
    }
  }

  // 3) 인증번호 '입력하세요·알려주지 마세요' 안내를 credential_share로 뽑은 경우 → 넘겨 달라는 표현이 없으면 뺀다.
  if (ext.requests.some((r) => r.action === "credential_share")) {
    const asksToShare = sentences(text).some((s) => SHARE_ASK.test(s) && !NEGATED.test(s));
    // 링크에 비밀번호·인증번호를 입력하라는 것(RED-12)은 넘겨 달라는 것과 같다 → 남긴다.
    const linkInput = (urls.length > 0 || LINK_WORDS.test(text)) && /입력/.test(text);
    if (!asksToShare && !linkInput) {
      ext.requests = ext.requests.filter((r) => r.action !== "credential_share");
      notes.push("guard:credential_share_removed_no_ask");
    }
  }

  // 3-1) (2차) "인증번호 불러 주세요"를 놓친 경우 → 같은 문장에 인증 단어 + 넘겨 달라는 표현(부정형 제외)이면 넣는다(RED-37).
  const credSpan = sentences(unquoteMentions(text)).find((s) => !TECHNICAL.test(s) && CRED_WORD.test(s) && SHARE_ASK.test(s) && !NEGATED.test(s));
  if (credSpan && !ext.requests.some((r) => r.action === "credential_share")) {
    const pi = ext.requests.find((r) => r.action === "personal_info_submit" && CRED_WORD.test(`${r.detail} ${r.source_span}`));
    if (pi) pi.action = "credential_share";
    else ext.requests.push({ action: "credential_share", detail: "인증정보를 넘겨 달라는 요구(코드 보완)", target: null, deadline: null, source_span: credSpan.trim() });
    notes.push("guard:credential_share_added");
  }

  // 3-2) 대리구매: "대신 사 달라" + 상대가 준 계좌가 있는데 송금 요구(fund_transfer)를 놓쳤으면 바꾸거나 넣는다.
  //      R5(기관 사칭 + 예금주 다름)·M2(타인 명의 계좌)가 이 값을 본다. 계좌가 없으면 건드리지 않는다.
  const hasPayee = Boolean(ext.payee.account || ext.payee.holder_name) || ACCOUNT_LIKE.test(text);
  if (PROXY_BUY.test(text) && hasPayee && !ext.requests.some((r) => r.action === "fund_transfer")) {
    const span = text.match(PROXY_BUY)![0];
    const other = ext.requests.find((r) => r.action === "other"); // gift_card는 M1이 보므로 바꾸지 않는다
    if (other) { other.action = "fund_transfer"; other.detail = `대리구매 ${other.detail}`.trim(); }
    else ext.requests.push({ action: "fund_transfer", detail: "대리구매 대금 송금(코드 보완)", target: ext.payee.holder_name, deadline: null, source_span: span });
    notes.push("guard:proxy_purchase_to_fund_transfer");
  }

  // 3-3) (2차) 숙박 단어가 없으면 숙박 요구·숙박 장소를 지운다(AMB-20·NOR-21). R2 정답(RED-02·19)은 숙박 단어가 있다.
  if (!LODGING.test(text)) {
    const n = ext.requests.length;
    ext.requests = ext.requests.filter((r) => r.action !== "stay_place");
    if (ext.requests.length < n) notes.push("guard:stay_place_removed_no_lodging");
    if (ext.attendance.place_type === "hotel") { ext.attendance.place_type = "unknown"; notes.push("guard:place_hotel_removed_no_lodging"); }
  }

  // 3-3b) [12/10 팀 QA QA-198] 분실물 수령·서류 발급 같은 민원 방문은 수사 출석요구가 아니다.
  if (ext.attendance.requested === true && CIVIL_VISIT.test(text) && !INVESTIGATION.test(text)) {
    ext.attendance.requested = false;
    notes.push("guard:attendance_civil_visit");
  }

  // 3-4) (2차) 출석 요구가 있는데 방법이 none/unknown이면 받은 채널로 채운다(AMB-20의 A1). 메일은 채우지 않는다.
  if (ext.attendance.requested === true && (ext.attendance.method === "none" || ext.attendance.method === "unknown")) {
    const m = channel === "sms" ? "sms" : channel === "kakao" ? "messenger" : null;
    if (m) { ext.attendance.method = m; notes.push(`guard:attendance_method_from_channel_${m}`); }
  }

  // 3-6) 출석 요구인데 협의 여부를 모델이 비워 두면(null, qwen4-max 실측 AMB-01) 원문에 협의·조율 표현이 없을 때만 false로 본다(A2).
  if (ext.attendance.requested === true && ext.attendance.negotiated == null && !NEGOTIATE.test(text)) {
    ext.attendance.negotiated = false;
    notes.push("guard:attendance_not_negotiated_no_negotiation_words");
  }

  // 3-5) (2차) 자동 상환 안내(NOR-32) — 자동 처리 표현이 있고 요청하는 말이 하나도 없을 때만 송금 요구를 뺀다.
  //      "이체 단어가 없으면 뺀다"는 안 된다: RED-24 "옮기셔야"·RED-32 "상환해 주세요"·AMB-26 "내줄 수 있어?"가 지워진다.
  if (AUTO_PAY.test(text) && !ASK_ANY.test(text)) {
    const n = ext.requests.length;
    ext.requests = ext.requests.filter((r) => r.action !== "fund_transfer");
    if (ext.requests.length < n) notes.push("guard:fund_transfer_removed_auto_payment");
  }

  // 3-6) (2차) 전화번호는 정규식으로 원문에서 직접 뽑는다(AMB-24의 A4). 계좌·운송장 숫자는 앞뒤 경계로 걸러진다.
  let phones = 0;
  for (const m of text.matchAll(PHONE)) {
    const key = m[0].replace(/[^\dX]/g, "");
    if (!ext.provided_contacts.some((c) => c.kind === "phone" && c.value.replace(/[^\dX]/g, "") === key)) {
      ext.provided_contacts.push({ kind: "phone", value: m[0], source_span: m[0] });
      phones++;
    }
  }
  if (phones) notes.push(`guard:phone_added:${phones}`);

  const ci = ext.claimed_identity;

  // 3-7) (2차) 계좌의 은행 이름을 보낸 사람으로 착각(NOR-31·AMB-27). "은행이름 + 계좌번호"를 지운 원문에 그 이름이 더 없을 때만
  //      보낸 사람을 맨 앞 [○○] 표시로 바꾼다. "[가온은행] … 가온은행 000-…"처럼 보낸 쪽도 그 은행이면 그대로 둔다(R5 유지).
  const bank = noSpace(ext.payee.bank ?? ""), org = noSpace(ci.org_name_raw ?? "");
  if (bank && org && (org.includes(bank) || bank.includes(org))) {
    const rest = text.replace(new RegExp(`${esc(ext.payee.bank!)}\\s*(계좌\\s*)?[\\d-]+`, "g"), "");
    if (!noSpace(rest).includes(bank)) {
      const tag = text.match(SENDER_TAG)?.[1]?.trim() ?? null;
      notes.push("guard:claimed_identity_was_payee_bank");
      ci.org_name_raw = tag;
      ci.org_type = tag ? (FIN_NAME.test(tag) ? (/카드/.test(tag) ? "card" : "bank") : "company") : "none";
    }
  }

  // 4) 기관 분류 보정: 이름에 금융회사 표지가 없는데 bank/card → company,
  //    금융회사 표지가 있는데 company/none/unknown → bank(카드면 card). (함정 18)
  const name = ci.org_name_raw ?? "";
  if (name) {
    if ((ci.org_type === "bank" || ci.org_type === "card") && !FIN_NAME.test(name)) {
      notes.push(`guard:org_type_${ci.org_type}_to_company`);
      ci.org_type = "company";
    } else if ((ci.org_type === "company" || ci.org_type === "none" || ci.org_type === "unknown") && FIN_NAME.test(name)) {
      const to = /카드/.test(name) ? "card" : "bank";
      notes.push(`guard:org_type_${ci.org_type}_to_${to}`);
      ci.org_type = to;
    }
  }
  return { ext, notes };
}

// 설명 문장의 단정 표현. 공식 문구를 인용하는 문장(~라고·따르면·밝힙니다·따옴표)은 그대로 둔다.
const QUOTED = /(이?라고\s*(밝|안내|강조|경고|설명|합니다|했))|따르면|“|”|"/;
const ASSERTIONS: [RegExp, string][] = [
  [/100\s*%\s*(보이스피싱|사기|피싱|스미싱)(입니다|이다|임)/g, "$1 수법과 같은 특징이 보입니다"],
  [/(명백한|틀림없는|확실한|분명한)\s*(보이스피싱|사기|피싱|스미싱)(입니다|이다|임)/g, "$2 수법과 같은 특징이 보입니다"],
  [/(보이스피싱|사기|피싱|스미싱)(입니다|이다|임)(?=[.\s]|$)/g, "$1 수법과 같은 특징이 보입니다"],
  [/(확실히|틀림없이|무조건|100\s*%)\s*/g, ""],
  [/(완전히\s*)?안전합니다/g, "지금까지 확인된 위험 신호는 없습니다"],
];

export function scrubAssertion(s: string): { text: string; changed: boolean } {
  if (QUOTED.test(s)) return { text: s, changed: false };
  let out = s;
  for (const [re, rep] of ASSERTIONS) out = out.replace(re, rep);
  return { text: out, changed: out !== s };
}
