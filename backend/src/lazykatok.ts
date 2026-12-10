// src/lazykatok.ts — 서버가 자기 환경을 판정한다(프론트가 OS를 추측하지 않는다).
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import os from "node:os";

const run = promisify(execFile);

export type PlatformTag = "macos-arm64" | "macos-x86" | "windows" | "linux";
export type LazykatokReason = "not_macos_arm64" | "lazykatok_not_installed" | "permission_denied" | "probe_timeout";

export function platformTag(): PlatformTag {
  if (process.platform === "darwin") return os.arch() === "arm64" ? "macos-arm64" : "macos-x86";
  if (process.platform === "win32") return "windows";
  return "linux";
}

let cached: { available: boolean; reason: LazykatokReason | null } | null = null;

/** (available, reason). 서버 시작 시 1회 계산해 캐시한다(매 요청 probe 금지). */
export async function lazykatokStatus(): Promise<{ available: boolean; reason: LazykatokReason | null }> {
  if (cached) return cached;
  if (platformTag() !== "macos-arm64") {
    cached = { available: false, reason: "not_macos_arm64" };
    return cached;
  }
  try {
    // doctor는 플래그 없이 부르면 macOS 권한 프롬프트를 띄우지 않는다.
    // --macos-probe를 붙이지 마라(다른 앱 데이터 접근 프롬프트가 뜬다).
    await run("lazykatok", ["doctor", "--json"], { timeout: 3000 });
    cached = { available: true, reason: null };
  } catch (e) {
    const err = e as NodeJS.ErrnoException & { killed?: boolean };
    if (err.code === "ENOENT") cached = { available: false, reason: "lazykatok_not_installed" };
    else if (err.killed) cached = { available: false, reason: "probe_timeout" };
    else cached = { available: false, reason: "permission_denied" };
  }
  return cached;
}

export interface Room {
  chat_id: string;
  chat_name: string;
  messages: number;
  last_at: string | null;
}

export async function rooms(): Promise<{ rooms: Room[]; synced: boolean; took_ms: number }> {
  const started = Date.now();
  let synced = true;
  try {
    await run("lazykatok", ["sync", "--source", "macos", "--json"], { timeout: 8000 });
  } catch {
    synced = false; // 아카이브로 계속
  }
  const { stdout } = await run("lazykatok", ["source", "chats", "--source", "macos", "--json"], { timeout: 8000 });
  const parsed = JSON.parse(stdout) as { chats?: { chat_id?: string; id?: string; name?: string; title?: string; messages?: number; last_at?: string }[] };
  return {
    rooms: (parsed.chats ?? []).map((c) => ({
      chat_id: String(c.chat_id ?? c.id ?? ""),
      chat_name: c.name ?? c.title ?? "이름 없는 방",
      messages: c.messages ?? 0,
      last_at: c.last_at ?? null,
    })),
    synced,
    took_ms: Date.now() - started,
  };
}

/** lazykatok transcript(Markdown) → 업로드와 같은 .txt([보낸사람] [시각] 본문) */
export function markdownToDemoTxt(md: string): string {
  const out: string[] = [];
  for (const line of md.split(/\r?\n/)) {
    const m = /^\*\*\[([^\]]+)\]\s*([^*]+)\*\*:\s*(.*)$/.exec(line.trim());
    if (m) out.push(`[${m[2].trim()}] [${m[1].trim()}] ${m[3].trim()}`);
  }
  return out.join("\n");
}

/** transcript(Markdown) → 데모 형식 .txt. 메시지 0건이면 lazykatok_empty_range. (macOS에서만 실행된다 — Windows에서는 검증 못 함) */
export async function transcript(chatId: string, since: string): Promise<{ text: string; messages: number }> {
  const { mkdtemp, readFile, rm } = await import("node:fs/promises");
  const path = await import("node:path");
  const dir = await mkdtemp(path.join(os.tmpdir(), "katok-export-"));
  try {
    try {
      await run("lazykatok", ["sync", "--source", "macos", "--json"], { timeout: 8000 });
    } catch {
      /* 아카이브로 계속 */
    }
    const { stdout } = await run("lazykatok", ["transcript", "--chat", chatId, "--since", since, "--out", dir, "--json"], { timeout: 8000 });
    const parsed = JSON.parse(stdout) as { path?: string; files?: { path?: string }[]; error?: string };
    const file = parsed.path ?? parsed.files?.[0]?.path;
    if (!file) throw Object.assign(new Error("chat not found"), { code: "lazykatok_chat_not_found" });
    const text = markdownToDemoTxt(await readFile(file, "utf8"));
    const messages = text ? text.split("\n").length : 0;
    if (messages === 0) throw Object.assign(new Error("empty"), { code: "lazykatok_empty_range" });
    return { text, messages };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
