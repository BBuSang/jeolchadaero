// src/uploads.ts — 업로드 저장(/api/upload와 lazykatok 가져오기가 함께 쓰는 saveUpload) + 분석 때 첨부 본문 읽기
import { randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { currentMode, refresh, type RefreshStatus } from "./autorag.ts";
import { emlToAnalysisText } from "./eml.ts";
import type { Channel } from "./types.ts";

const SESSIONS = path.join(process.cwd(), "sessions");
export const MAX_BODY_CHARS = 100_000;

export function uploadsDir(sessionId: string) {
  return path.join(SESSIONS, sessionId, "uploads");
}

/** multipart 파일명은 바이트를 latin1로 읽어 온다 → utf-8(브라우저)·euc-kr(Windows 콘솔 curl) 순으로 되살린다. */
export function fixFilename(name: string): string {
  if (!/[\u0080-\u00ff]/.test(name) || /[^\u0000-\u00ff]/.test(name)) return name;
  const bytes = Buffer.from(name, "latin1");
  for (const label of ["utf-8", "euc-kr"]) {
    try {
      return new TextDecoder(label, { fatal: true }).decode(bytes);
    } catch {
      /* 다음 */
    }
  }
  return name;
}

export function safeName(name: string): string {
  const base = path.basename(name).normalize("NFC");
  return base.replace(/[^\p{L}\p{N}._-]+/gu, "_").slice(0, 120) || "upload.txt";
}

export function channelOf(filename: string): Channel {
  return /\.eml$/i.test(filename) ? "email" : "kakao";
}

export interface SavedUpload {
  session_id: string;
  file_id: string;
  filename: string;
  channel: Channel;
  chars: number;
  refresh: RefreshStatus | { status: "pending"; mode: RefreshStatus["mode"] };
}

/** 본문을 utf-8로 저장하고 AutoRAG refresh. refresh가 실패해도 업로드는 성공(degraded).
 *  waitRefresh:false면 색인(약 9초)을 기다리지 않고 바로 돌려준다 — 검색은 세션 락으로 색인이 끝난 뒤에 돈다. */
export async function saveUpload(sessionId: string, filename: string, content: string, channel: Channel, opts: { waitRefresh?: boolean } = {}): Promise<SavedUpload> {
  const fileId = "f_" + randomBytes(3).toString("hex");
  const name = safeName(filename);
  const body = content.slice(0, channel === "email" ? content.length : MAX_BODY_CHARS);
  await mkdir(uploadsDir(sessionId), { recursive: true });
  await writeFile(path.join(uploadsDir(sessionId), `${fileId}_${name}`), body, "utf8");
  const chars = channel === "email" ? emlToAnalysisText(body).length : body.length;
  if (opts.waitRefresh === false) {
    void refresh(sessionId).catch((e) => console.error("[upload] background refresh failed:", (e as Error).message));
    return { session_id: sessionId, file_id: fileId, filename: name, channel, chars, refresh: { status: "pending", mode: currentMode() } };
  }
  const r = await refresh(sessionId);
  return { session_id: sessionId, file_id: fileId, filename: name, channel, chars, refresh: r };
}

/** analyze의 attachments(file_id들) → 분석용 메시지. 없는 id는 건너뛴다. */
export async function readAttachments(sessionId: string, fileIds: string[]): Promise<{ channel: Channel; text: string; file_id: string }[]> {
  if (fileIds.length === 0) return [];
  let names: string[] = [];
  try {
    names = await readdir(uploadsDir(sessionId));
  } catch {
    return [];
  }
  const out: { channel: Channel; text: string; file_id: string }[] = [];
  for (const id of fileIds) {
    const hit = names.find((n) => n.startsWith(id + "_"));
    if (!hit) continue;
    const raw = await readFile(path.join(uploadsDir(sessionId), hit), "utf8");
    const channel = channelOf(hit);
    const text = channel === "email" ? emlToAnalysisText(raw) : raw;
    out.push({ channel, text: text.slice(0, MAX_BODY_CHARS), file_id: id });
  }
  return out;
}
