// src/eml.ts — .eml(MIME)에서 헤더와 text/plain 본문을 꺼낸다. (새 패키지 없이 표준 라이브러리만)
// 업로드된 .eml을 분석용 텍스트로 바꾼다(12/9 결정: IMAP 메일함 연결은 하지 않는다).

const QP_CHARS = /=\r?\n/g;

export function decodeQuotedPrintable(s: string): string {
  const noSoftBreak = s.replace(QP_CHARS, "");
  const bytes: number[] = [];
  for (let i = 0; i < noSoftBreak.length; i += 1) {
    const ch = noSoftBreak[i];
    if (ch === "=" && /^[0-9A-Fa-f]{2}$/.test(noSoftBreak.slice(i + 1, i + 3))) {
      bytes.push(parseInt(noSoftBreak.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(...Buffer.from(ch, "utf8"));
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

/** RFC 2047(=?UTF-8?B?...?=) 헤더 디코드. 깨진 헤더는 살릴 수 있는 만큼만 살린다. */
export function decodeHeader(raw: string): string {
  const oneLine = raw.replace(/\r?\n/g, " ");
  return oneLine.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_, charset: string, enc: string, payload: string) => {
    try {
      const buf = enc.toUpperCase() === "B" ? Buffer.from(payload, "base64") : Buffer.from(decodeQuotedPrintable(payload.replace(/_/g, " ")), "utf8");
      const label = /utf-?8/i.test(charset) ? "utf-8" : /euc-?kr|ks_c_5601|cp949/i.test(charset) ? "euc-kr" : "utf-8";
      return new TextDecoder(label).decode(buf);
    } catch {
      return payload;
    }
  }).trim();
}

export interface ParsedMail {
  from: string;
  to: string;
  date: string;
  subject: string;
  messageId: string;
  text: string;
}

function splitHeadBody(raw: string): [string, string] {
  const idx = raw.indexOf("\r\n\r\n");
  if (idx >= 0) return [raw.slice(0, idx), raw.slice(idx + 4)];
  const idx2 = raw.indexOf("\n\n");
  if (idx2 >= 0) return [raw.slice(0, idx2), raw.slice(idx2 + 2)];
  return [raw, ""];
}

function parseHeaders(head: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of head.split(/\r?\n(?=[^\s])/)) {
    const m = /^([^:]+):\s*([\s\S]*)$/.exec(line);
    if (m) out[m[1].trim().toLowerCase()] = m[2].replace(/\r?\n[ \t]+/g, " ").trim();
  }
  return out;
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** base64/quoted-printable은 바이트로 풀고, 7bit/8bit는 본문 문자열을 그대로 쓴다. */
function decodePart(body: string, encoding: string, charset: string): string {
  const enc = encoding.toLowerCase();
  const label = /euc-?kr|ks_c_5601|cp949/i.test(charset) ? "euc-kr" : /utf-?16/i.test(charset) ? "utf-16le" : "utf-8";
  if (enc === "base64") return new TextDecoder(label).decode(Buffer.from(body.replace(/\s+/g, ""), "base64"));
  if (enc === "quoted-printable") return decodeQuotedPrintable(body);
  return body; // 7bit / 8bit / binary: 이미 문자열이다(이중 디코드 금지)
}

function collectText(body: string, headers: Record<string, string>, out: { plain: string[]; html: string[] }, depth = 0): void {
  if (depth > 4) return;
  const ctype = headers["content-type"] ?? "text/plain";
  const disposition = headers["content-disposition"] ?? "";
  if (/attachment/i.test(disposition) || /name=|filename=/i.test(disposition)) return; // 첨부는 건너뛴다
  const boundary = /boundary="?([^";]+)"?/i.exec(ctype)?.[1];
  if (/multipart\//i.test(ctype) && boundary) {
    const parts = body.split(new RegExp(`--${boundary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    for (const part of parts.slice(1)) {
      if (/^--/.test(part.trim())) break; // 종료 구분자
      const [h, b] = splitHeadBody(part.replace(/^\r?\n/, ""));
      collectText(b, parseHeaders(h), out, depth + 1);
    }
    return;
  }
  const charset = /charset="?([^";]+)"?/i.exec(ctype)?.[1] ?? "utf-8";
  const text = decodePart(body, headers["content-transfer-encoding"] ?? "7bit", charset);
  if (/text\/html/i.test(ctype)) out.html.push(text);
  else if (/text\//i.test(ctype)) out.plain.push(text);
}

export function parseEml(raw: string): ParsedMail {
  const [head, body] = splitHeadBody(raw);
  const headers = parseHeaders(head);
  const out = { plain: [] as string[], html: [] as string[] };
  collectText(body, headers, out);
  const plain = out.plain.join("\n").trim();
  const text = plain || (out.html.length ? stripHtml(out.html[0]) : "");
  return {
    from: decodeHeader(headers["from"] ?? ""),
    to: decodeHeader(headers["to"] ?? ""),
    date: headers["date"] ?? "",
    subject: decodeHeader(headers["subject"] ?? "") || "(제목 없음)",
    messageId: headers["message-id"] ?? "",
    text,
  };
}

/** 분석 파이프라인에 넣을 "채널: email" 본문 — 헤더 3줄 + 본문. */
export function emlToAnalysisText(raw: string): string {
  const m = parseEml(raw);
  return [`[보낸사람] ${m.from}`, `[제목] ${m.subject}`, `[날짜] ${m.date}`, "", m.text].join("\n").trim();
}
