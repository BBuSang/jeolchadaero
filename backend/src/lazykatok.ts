// src/lazykatok.ts — 서버가 자기 환경을 판정한다(프론트가 OS를 추측하지 않는다).
// [12/10] 팀원 Mac마다 설치 위치가 달라 PATH만 보면 "미설치"가 된다. 찾는 순서:
//   1) .env의 LAZYKATOK_BIN  2) backend/.tools/bin/lazykatok(버튼으로 자동 설치되는 곳)  3) PATH의 lazykatok
// 없으면 /api/lazykatok/install이 GitHub 릴리스(버전·SHA-256 고정)를 받아 2)에 넣는다.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import os from "node:os";
import path from "node:path";

const run = promisify(execFile);

export type PlatformTag = "macos-arm64" | "macos-x86" | "windows" | "linux";
export type LazykatokReason = "not_macos_arm64" | "lazykatok_not_installed" | "permission_denied" | "probe_timeout";

export function platformTag(): PlatformTag {
  if (process.platform === "darwin") return os.arch() === "arm64" ? "macos-arm64" : "macos-x86";
  if (process.platform === "win32") return "windows";
  return "linux";
}

// ── 설치 대상: 버전과 체크섬을 고정한다(최신을 그때그때 받지 않는다) ──
export const LAZYKATOK_VERSION = "0.3.5";
const ASSET = `lazykatok-${LAZYKATOK_VERSION}-aarch64-apple-darwin`;
const RELEASE_URL = `https://github.com/changeroa/lazykatok/releases/download/v${LAZYKATOK_VERSION}/${ASSET}.tar.gz`;
const RELEASE_SHA256 = "09c8ac3ea30124cbe12f87ad2635bfb4f5b0a6036fb28ed24aa5726fb2d8c551";
const TOOLS_BIN = path.join(process.cwd(), ".tools", "bin");
const LOCAL_BIN = path.join(TOOLS_BIN, "lazykatok");

// 첫 sync는 카톡 DB 전체를 아카이브로 옮기므로 오래 걸릴 수 있다
const TIMEOUT = { doctor: 5_000, sync: 120_000, chats: 30_000, transcript: 30_000, download: 180_000 };

type Status = { available: boolean; reason: LazykatokReason | null; bin: string | null };
let cached: Status | null = null;

function candidates(): string[] {
  const out: string[] = [];
  const env = process.env.LAZYKATOK_BIN?.trim();
  if (env) {
    if (existsSync(env)) out.push(env);
    else console.error(`[lazykatok] LAZYKATOK_BIN=${env} 파일이 없어 건너뜁니다`);
  }
  if (existsSync(LOCAL_BIN)) out.push(LOCAL_BIN);
  out.push("lazykatok"); // PATH
  return out;
}

/** (available, reason). 서버 시작 시 1회 계산해 캐시한다(매 요청 probe 금지). 설치 직후에만 다시 계산한다. */
export async function lazykatokStatus(): Promise<{ available: boolean; reason: LazykatokReason | null }> {
  const s = await probe();
  return { available: s.available, reason: s.reason };
}

async function probe(): Promise<Status> {
  if (cached) return cached;
  if (platformTag() !== "macos-arm64") return (cached = { available: false, reason: "not_macos_arm64", bin: null });
  let reason: LazykatokReason = "lazykatok_not_installed";
  for (const bin of candidates()) {
    try {
      // doctor는 플래그 없이 부르면 macOS 권한 프롬프트를 띄우지 않는다.
      // --macos-probe를 붙이지 마라(다른 앱 데이터 접근 프롬프트가 뜬다).
      await run(bin, ["doctor", "--json"], { timeout: TIMEOUT.doctor });
      return (cached = { available: true, reason: null, bin });
    } catch (e) {
      const err = e as NodeJS.ErrnoException & { killed?: boolean };
      if (err.code === "ENOENT") continue;
      reason = err.killed ? "probe_timeout" : "permission_denied";
    }
  }
  return (cached = { available: false, reason, bin: null });
}

async function lk(args: string[], timeout: number) {
  const s = await probe();
  if (!s.bin) throw Object.assign(new Error("lazykatok unavailable"), { code: "lazykatok_unavailable" });
  return run(s.bin, args, { timeout, maxBuffer: 16 * 1024 * 1024 });
}

/** lazykatok이 실패하면 stdout에 {ok:false,error:{code,message,cause}}를 찍는다 → 화면에 쓸 코드로 바꾼다 */
function sourceError(e: unknown): Error {
  const err = e as { stdout?: string; killed?: boolean; message?: string };
  if (err.killed) return Object.assign(new Error("timeout"), { killed: true });
  let detail = err.message ?? "";
  try {
    const j = JSON.parse(err.stdout ?? "") as { error?: { message?: string; cause?: string } };
    detail = j.error?.cause ?? j.error?.message ?? detail;
  } catch {
    /* JSON이 아니면 message 그대로 */
  }
  // 전체 디스크 접근 권한이 없으면 카톡 컨테이너를 못 읽는다(EPERM = "Operation not permitted")
  const code = /not permitted|permission|denied|os error 1\b/i.test(detail) ? "lazykatok_permission" : "lazykatok_source_failed";
  return Object.assign(new Error(detail), { code, detail: detail.slice(0, 300) });
}

// ── 자동 설치 ──
let installing: Promise<{ installed: boolean; version: string; path: string }> | null = null;

/** 동시에 여러 번 눌러도 한 번만 받는다 */
export function installLazykatok() {
  installing ??= doInstall().finally(() => {
    installing = null;
  });
  return installing;
}

async function doInstall(): Promise<{ installed: boolean; version: string; path: string }> {
  if (platformTag() !== "macos-arm64") throw Object.assign(new Error("not macos arm64"), { code: "not_macos_arm64" });
  const cur = await probe();
  if (cur.available && cur.bin) return { installed: false, version: LAZYKATOK_VERSION, path: cur.bin };

  let buf: Buffer;
  try {
    const res = await fetch(RELEASE_URL, { signal: AbortSignal.timeout(TIMEOUT.download) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    buf = Buffer.from(await res.arrayBuffer());
  } catch (e) {
    throw Object.assign(new Error(`download failed: ${(e as Error).message}`), { code: "lazykatok_download_failed" });
  }
  const digest = createHash("sha256").update(buf).digest("hex");
  if (digest !== RELEASE_SHA256) throw Object.assign(new Error(`sha256 ${digest}`), { code: "lazykatok_checksum_mismatch" });

  const tmp = await mkdtemp(path.join(os.tmpdir(), "lazykatok-install-"));
  try {
    await writeFile(path.join(tmp, "release.tar.gz"), buf);
    await run("tar", ["-xzf", "release.tar.gz", `${ASSET}/lazykatok`], { cwd: tmp });
    await mkdir(TOOLS_BIN, { recursive: true });
    const staged = `${LOCAL_BIN}.partial`;
    await copyFile(path.join(tmp, ASSET, "lazykatok"), staged);
    await chmod(staged, 0o755);
    await rename(staged, LOCAL_BIN); // 다 받은 뒤에만 제자리에 둔다(0바이트 파일이 남지 않게)
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }

  cached = null;
  const after = await probe();
  if (!after.available) throw Object.assign(new Error("installed binary did not start"), { code: "lazykatok_install_verify_failed" });
  console.log(`[lazykatok] ${LAZYKATOK_VERSION} 설치 완료 → ${LOCAL_BIN}`);
  return { installed: true, version: LAZYKATOK_VERSION, path: LOCAL_BIN };
}

/** 시스템 설정 > 전체 디스크 접근 권한 화면을 연다(권한은 사용자가 직접 켜야 한다) */
export async function openPermissionSettings() {
  await lk(["permissions", "macos", "--json"], TIMEOUT.doctor);
}

export interface Room {
  chat_id: string;
  chat_name: string;
  chat_type: "direct" | "group";
  last_message: string | null; // 카톡 목록처럼 방 이름 밑에 보일 마지막 메시지 한 줄
  messages: number | null; // source chats는 메시지 수를 주지 않는다
  last_at: string | null;
}

// ── 마지막 메시지 미리보기 ──
// source chats는 미리보기를 주지 않는다. sync가 만든 lazykatok 아카이브(SQLite)에서 방마다 마지막 메시지를 읽는다.
// 아카이브 스키마는 lazykatok 내부라 버전(LAZYKATOK_VERSION)에 묶인다 — 실패하면 미리보기 없이 간다.
const ARCHIVE = path.join(os.homedir(), "Library", "Application Support", "katok", "archive.sqlite3");

// 카톡 메시지 종류 번호 → 목록에 보일 문구(텍스트가 아닌 메시지)
const TYPE_LABEL: Record<string, string> = {
  type_2: "사진",
  type_27: "사진 여러 장",
  type_3: "동영상",
  type_4: "연락처",
  type_5: "음성메시지",
  type_6: "이모티콘",
  type_12: "이모티콘",
  type_20: "이모티콘",
  type_22: "이모티콘",
  type_25: "이모티콘",
  type_14: "투표",
  type_16: "위치",
  type_17: "프로필",
  type_18: "파일",
  type_24: "공지",
  type_51: "통화",
};

export function previewOf(messageType: string, text: string): string {
  const label = TYPE_LABEL[messageType];
  if (label) return label;
  const t = text.trim();
  if (!t) return "";
  // 입장·퇴장 피드나 통화 기록처럼 본문이 JSON인 것만 문구로 바꾼다("[Web발신] …", "[공지] …" 같은 글은 그대로)
  if (t.startsWith("{")) {
    try {
      JSON.parse(t);
      return messageType === "type_0" ? "알림" : "메시지";
    } catch {
      /* JSON이 아니면 글로 보여 준다 */
    }
  }
  const line = t.split(/\r?\n/)[0];
  return line.length > 60 ? line.slice(0, 60) + "…" : line;
}

async function lastMessages(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!existsSync(ARCHIVE)) return out;
  try {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(ARCHIVE, { readOnly: true });
    try {
      const rows = db
        .prepare(
          `SELECT m.chat_id, m.message_type, m.text FROM messages m
           JOIN (SELECT chat_id, MAX(timestamp) AS ts FROM messages GROUP BY chat_id) l
             ON l.chat_id = m.chat_id AND l.ts = m.timestamp`,
        )
        .all() as { chat_id: string; message_type: string; text: string }[];
      for (const r of rows) out.set(String(r.chat_id), previewOf(r.message_type, r.text ?? ""));
    } finally {
      db.close();
    }
  } catch (e) {
    console.error("[lazykatok] 미리보기 읽기 실패(미리보기 없이 계속):", (e as Error).message);
  }
  return out;
}

// ── 카톡 DB → 아카이브 동기화 ──
// 방 목록을 열 때 이미 sync했는데 가져올 때 또 하면 그만큼 기다린다 → 최근에 했으면 건너뛴다.
const SYNC_FRESH_MS = 2 * 60_000; // 그 사이 온 메시지는 빠질 수 있다 → 짧게
let lastSyncAt = 0;
/** maxAgeMs 안에 성공한 sync가 있으면 건너뛴다. 실패해도 던지지 않는다(아카이브로 계속) → 성공 여부만 돌려준다. */
async function sync(maxAgeMs: number): Promise<boolean> {
  if (Date.now() - lastSyncAt < maxAgeMs) return true;
  try {
    await lk(["sync", "--source", "macos", "--json"], TIMEOUT.sync);
    lastSyncAt = Date.now();
    return true;
  } catch {
    return false;
  }
}

export async function rooms(): Promise<{ rooms: Room[]; synced: boolean; took_ms: number }> {
  const started = Date.now();
  // source chats는 카톡 DB를 직접 읽어 sync와 상관없다 → 동시에 돌린다(차례로 하면 약 5초 + 6초)
  const [synced, chats] = await Promise.all([sync(0), lk(["source", "chats", "--source", "macos", "--json"], TIMEOUT.chats).catch((e: unknown) => e)]);
  if (chats instanceof Error || !(chats as { stdout?: string }).stdout) throw sourceError(chats);
  const { stdout } = chats as { stdout: string };
  const previews = await lastMessages(); // 미리보기는 sync가 채운 아카이브에서 읽으므로 sync 뒤에
  // 출력은 배열 그대로다: [{chat_id, chat_name, chat_type, last_message_at}]
  const parsed = JSON.parse(stdout) as unknown;
  const list = (Array.isArray(parsed) ? parsed : ((parsed as { chats?: unknown[] }).chats ?? [])) as {
    chat_id?: string;
    chat_name?: string;
    chat_type?: string;
    last_message_at?: string;
  }[];
  return {
    rooms: list
      .map((c) => ({
        chat_id: String(c.chat_id ?? ""),
        chat_name: c.chat_name || "이름 없는 방",
        chat_type: (c.chat_type === "direct" ? "direct" : "group") as Room["chat_type"],
        last_message: previews.get(String(c.chat_id ?? "")) || null,
        messages: null,
        last_at: c.last_message_at ?? null,
      }))
      .filter((r) => r.chat_id)
      .sort((a, b) => (b.last_at ?? "").localeCompare(a.last_at ?? "")),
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

/** 글자 수 제한을 넘으면 오래된 줄부터 버리고 최근 메시지를 남긴다(줄 중간에서 자르지 않는다) */
export function keepLatest(text: string, maxChars: number): { text: string; kept: number; total: number } {
  const lines = text ? text.split("\n") : [];
  let len = 0;
  let start = lines.length;
  while (start > 0 && len + lines[start - 1].length + (start < lines.length ? 1 : 0) <= maxChars) {
    len += lines[start - 1].length + (start < lines.length ? 1 : 0);
    start -= 1;
  }
  const kept = lines.slice(start);
  return { text: kept.join("\n"), kept: kept.length, total: lines.length };
}

/** transcript(Markdown) → 데모 형식 .txt. 메시지 0건이면 lazykatok_empty_range. (macOS에서만 실행된다) */
export async function transcript(chatId: string, since: string, maxChars: number): Promise<{ text: string; messages: number; total_messages: number }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "katok-export-"));
  try {
    await sync(SYNC_FRESH_MS); // 방 목록에서 막 동기화했으면 건너뛴다(sync는 수십 초 걸린다)
    let stdout: string;
    try {
      ({ stdout } = await lk(["transcript", "--chat", chatId, "--since", since, "--out", dir, "--json"], TIMEOUT.transcript));
    } catch (e) {
      throw sourceError(e);
    }
    // 기간 안에 메시지가 없으면 path:null, messages:0 (파일을 만들지 않는다)
    const parsed = JSON.parse(stdout) as { path?: string | null; messages?: number };
    if (!parsed.path) {
      const code = parsed.messages === 0 ? "lazykatok_empty_range" : "lazykatok_chat_not_found";
      throw Object.assign(new Error(code), { code });
    }
    // 큰 방은 업로드 글자 제한에 걸린다 — 앞(오래된 쪽)이 아니라 최근 메시지를 남긴다
    const r = keepLatest(markdownToDemoTxt(await readFile(parsed.path, "utf8")), maxChars);
    if (r.kept === 0) throw Object.assign(new Error("empty"), { code: "lazykatok_empty_range" });
    return { text: r.text, messages: r.kept, total_messages: r.total };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
