// src/masking.ts — 계좌번호·주민등록번호 마스킹 (CLAUDE_1 7장, 함정 23)
// 화면 원문 하이라이트도 같은 규칙으로 마스킹한 뒤 indexOf로 찾으므로(CLAUDE_3 3.0.6-8),
// frontend/src/masking.ts와 정규식을 똑같이 유지한다.
import type { Extraction } from "./schemas.ts";

const RRN = /\b(\d{6})-?([1-4])\d{6}\b/g;
// 계좌: 숫자 묶음 3~4개를 하이픈으로 이은 것. 전화번호(0으로 시작하는 2-3/3-4/4 형태)는 제외한다.
const ACCOUNT = /(?<![\d-])\d{2,6}(?:-\d{2,8}){2,3}(?![\d-])/g;
const PHONE_SHAPE = /^0\d{1,2}-\d{3,4}-[\dX]{4}$/;

function maskAccount(acc: string): string {
  if (PHONE_SHAPE.test(acc)) return acc;
  const digits = acc.replace(/\D/g, "").length;
  let seen = 0;
  const firstGroup = acc.indexOf("-");
  return acc
    .split("")
    .map((ch, i) => {
      if (!/\d/.test(ch)) return ch;
      seen += 1;
      if (i < firstGroup) return ch; // 첫 묶음(은행 식별)은 둔다
      if (seen > digits - 3) return ch; // 끝 3자리는 둔다
      return "*";
    })
    .join("");
}

export function maskText(s: string): string;
export function maskText(s: string | null): string | null;
export function maskText(s: string | null): string | null {
  if (s == null) return s;
  return s.replace(RRN, (_m, a: string, b: string) => `${a}-${b}******`).replace(ACCOUNT, maskAccount);
}

/** 결과 카드·extraction 이벤트에 내보내기 전에 거친다. dont_contact는 사용자가 피해야 할 번호라 그대로 둔다. */
export function maskExtraction(ext: Extraction): Extraction {
  const e: Extraction = structuredClone(ext);
  e.payee.account = maskText(e.payee.account);
  e.requests = e.requests.map((r) => ({
    ...r,
    detail: maskText(r.detail),
    target: maskText(r.target),
    source_span: maskText(r.source_span),
  }));
  e.provided_contacts = e.provided_contacts.map((c) => ({ ...c, value: maskText(c.value), source_span: maskText(c.source_span) }));
  return e;
}
