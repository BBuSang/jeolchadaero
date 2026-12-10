// 백엔드 src/masking.ts와 같은 정규식 — 원문 하이라이트를 백엔드가 마스킹한 source_span과 맞추기 위해(CLAUDE_3 3.0.6-8)
const RRN = /\b(\d{6})-?([1-4])\d{6}\b/g;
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
      if (i < firstGroup) return ch;
      if (seen > digits - 3) return ch;
      return "*";
    })
    .join("");
}

export function maskText(s: string): string {
  return s.replace(RRN, (_m, a: string, b: string) => `${a}-${b}******`).replace(ACCOUNT, maskAccount);
}
