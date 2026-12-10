// src/encoding.ts — 업로드 인코딩 3단 시도 (utf-8 → utf-16le → euc-kr)
// 주의: Node의 TextDecoder에는 "cp949" 라벨이 없다(파이썬 codec 이름과 다르다).
//       CP949(=UHC)를 읽으려면 "euc-kr" 또는 "windows-949" 라벨을 쓴다.
export interface Decoded {
  text: string;
  encoding: "utf-8" | "utf-16le" | "euc-kr";
}

export function decodeText(buf: Buffer): Decoded | null {
  // 1) UTF-8 (BOM은 TextDecoder가 알아서 떼어 낸다 — 파이썬 utf-8-sig와 같다)
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(buf), encoding: "utf-8" };
  } catch {
    /* 다음 */
  }
  // 2) UTF-16LE — Windows 카카오톡 내보내기는 BOM(FF FE)이 붙는 경우가 많다
  const hasBom = buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe;
  const nulHeavy = buf.length >= 4 && buf.subarray(0, 200).filter((b) => b === 0).length > 20;
  if (hasBom || nulHeavy) {
    try {
      return { text: new TextDecoder("utf-16le").decode(buf), encoding: "utf-16le" };
    } catch {
      /* 다음 */
    }
  }
  // 3) CP949 — euc-kr 라벨
  try {
    return { text: new TextDecoder("euc-kr").decode(buf), encoding: "euc-kr" };
  } catch {
    return null;
  }
}
