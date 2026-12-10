// src/autorag.ts — AutoRAG 어댑터 (MCP 상주 → CLI → off 폴백)
// 경계: 우리는 AutoRAG의 LLM을 쓰지 않는다. Lite(모델 없음) 검색만 쓴다.
// [12/10] 이 PC(Windows)에서 CLI는 호출마다 약 30초(기동 7~8초 포함)라, 세션마다 autorag-mcp를 상주시켜
//         autorag.search(0.3초)·autorag.refresh(1.7초) 도구를 부르는 MCP 경로를 1순위로 올렸다. 실패하면 그 호출만 CLI로.
// 12/9 리허설(Windows 11 · Node 24 · librarian 2.16.3)에서 실제로 돌려 고친 판이다. 바뀐 곳은 [12/9] 주석.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AutoragMode, SearchResult } from "./types.ts";
import { traced } from "./trace.ts";
import * as mcp from "./autoragMcp.ts";

const run = promisify(execFile);

const ROOT = process.cwd();
const CORPUS = path.join(ROOT, "corpus");
const SESSIONS = path.join(ROOT, "sessions");

// [12/9] 타임아웃: CLI는 뜨는 데만 4.3~4.9초, retrieve 7~8초, BM25 refresh 7~10초였다.
// 예전 값(5·8·20초)이면 검색이 자주 시간 초과로 []가 되고, SPLADE refresh(72초)는 늘 실패했다.
const TIMEOUT = {
  version: 45_000, // 이 PC(Windows)는 CLI 기동만 7~8초, 서버 시작과 겹치면 더 걸린다
  init: 60_000,
  firstRefresh: 120_000, // [12/9 Mac 팀원] 세션 첫 색인은 실측 약 45초(minsync 기동 포함) → 넉넉히
  refresh: 60_000,
  search: Number(process.env.AUTORAG_SEARCH_TIMEOUT_MS ?? 25_000),
};

// [12/9] Windows에서 execFile("autorag")는 autorag.cmd를 못 찾아 ENOENT → 조용히 off가 된다.
// shell:true로 고치면 한글·공백 검색어가 깨진다. 그래서 node로 CLI 스크립트를 직접 실행한다.
function autoragCli(): string | null {
  if (process.env.AUTORAG_CLI && existsSync(process.env.AUTORAG_CLI)) return process.env.AUTORAG_CLI;
  const bin = path.dirname(process.execPath);
  for (const p of [
    path.join(bin, "node_modules", "@autorag", "librarian", "dist", "cli", "index.js"),               // Windows(nvm·fnm·공식 설치)
    path.join(bin, "..", "lib", "node_modules", "@autorag", "librarian", "dist", "cli", "index.js"),  // macOS·Linux
  ]) if (existsSync(p)) return p;
  return null;
}
const CLI = autoragCli();

// [12/9] Windows: Git Bash의 GNU tar가 PATH에 먼저 있으면 minsync 설치가 "Cannot connect to C:"로 실패한다.
const WIN_SYS32 = process.platform === "win32"
  ? path.join(process.env.SystemRoot ?? "C:/Windows", "System32") + path.delimiter : "";

// [12/9] minsync(Windows 386MB)를 세션마다 새로 받지 않게, 첫 세션에서 받은 실행 파일을 backend/.tools/bin에 복사하고
// PATH 맨 앞에 붙인다. AutoRAG는 PATH의 minsync를 먼저 쓰고, 없을 때만 세션 폴더(.autorag/bin)에 받는다.
// .tools/는 .gitignore에 넣는다.
const TOOLS_BIN = path.join(ROOT, ".tools", "bin");
const MINSYNC = process.platform === "win32" ? "minsync.exe" : "minsync";
// [12/9 Mac 팀원] 첫 다운로드도 문제다 — GitHub에서 초당 3KB로 받아 refresh가 6분 넘게 멈췄다.
// preflight 등으로 이미 받아 둔 minsync가 있으면 서버 시작 시 그것을 TOOLS_BIN으로 가져온다(링크 대신 복사: Windows 호환).
// 그래도 없으면 해커톤 전에 한 번 받아 두고(PRE_HACKATHON_TEST_GUIDE 7.3), 현장 와이파이에서 처음 받지 않는다.
export async function seedMinsync() {
  if (existsSync(path.join(TOOLS_BIN, MINSYNC))) return true;
  // ~/.autorag/config.json의 workspacePath(전역 setup 때 받은 워크스페이스)도 본다
  let globalWs: string | null = null;
  try {
    globalWs = (JSON.parse(await readFile(path.join(os.homedir(), ".autorag", "config.json"), "utf8")) as { workspacePath?: string }).workspacePath ?? null;
  } catch {
    /* 없음 */
  }
  for (const dir of [
    ...(globalWs ? [path.join(globalWs, ".autorag", "bin")] : []),
    path.join(os.homedir(), ".autorag", "workspace", ".autorag", "bin"),
    path.join(os.homedir(), ".autorag", "bin"),
  ]) {
    const src = path.join(dir, MINSYNC);
    if (existsSync(src)) {
      await mkdir(TOOLS_BIN, { recursive: true });
      await cp(src, path.join(TOOLS_BIN, MINSYNC));
      return true;
    }
  }
  return false;
}
async function shareMinsync(sessionId: string) {
  const src = path.join(SESSIONS, sessionId, ".autorag", "bin", MINSYNC);
  if (!existsSync(path.join(TOOLS_BIN, MINSYNC)) && existsSync(src)) {
    await mkdir(TOOLS_BIN, { recursive: true });
    await cp(src, path.join(TOOLS_BIN, MINSYNC));
  }
}

function patchEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  // Windows의 환경변수 키는 보통 "Path"다. "PATH"를 따로 붙이면 키가 둘이 되어 원래 값이 쓰인다 → 같은 키를 고쳐 쓴다.
  const env: NodeJS.ProcessEnv = { ...base };
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  env[key] = TOOLS_BIN + path.delimiter + WIN_SYS32 + (env[key] ?? "");
  env.AUTORAG_NO_UPDATE_CHECK = "1"; // 매 호출마다 npm 최신 버전을 조회해 기동이 늦어진다
  return env;
}

function runAutorag(args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeout: number; maxBuffer?: number }) {
  const env = patchEnv(opts.env ?? process.env);
  return CLI ? run(process.execPath, [CLI, ...args], { ...opts, env }) : run("autorag", args, { ...opts, env });
}

let mode: AutoragMode | null = null;

// [12/9 Mac 팀원] 세션 단위 락 — 업로드 refresh와 검색이 같은 세션 색인을 동시에 건드리지 않게 한다.
// 전역 락은 만들지 않는다(다른 세션·SSE까지 멈춘다, 함정 6). 같은 세션 안에서만 줄을 세운다.
const sessionLocks = new Map<string, Promise<unknown>>();
const lastUsed = new Map<string, number>(); // sweepSessions용 — 검색만 해도 "쓰는 중"으로 본다
function withSessionLock<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
  lastUsed.set(sessionId, Date.now());
  const prev = sessionLocks.get(sessionId) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  sessionLocks.set(sessionId, next);
  next.finally(() => { if (sessionLocks.get(sessionId) === next) sessionLocks.delete(sessionId); }).catch(() => {});
  return next;
}

export interface RefreshStatus {
  status: "ok" | "degraded";
  took_ms: number;
  mode: AutoragMode;
  docs: number;
  reason?: string;
}

function sessionEnv(sessionId: string) {
  const home = path.join(SESSIONS, sessionId);
  return {
    ...process.env,
    AUTORAG_HOME: home,
    AUTORAG_CONFIG: path.join(home, ".autorag", "config.json"),
  };
}

async function autorag(args: string[], sessionId: string, timeoutMs: number) {
  const { stdout } = await runAutorag(args, {
    cwd: path.join(SESSIONS, sessionId),
    env: sessionEnv(sessionId),
    timeout: timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
  });
  return stdout;
}

function why(e: unknown) {
  const x = e as { stderr?: string; message?: string; killed?: boolean; code?: unknown };
  return `${x.killed ? "[timeout] " : ""}code=${String(x.code)} ` + String(x.stderr || x.message || e).slice(0, 400);
}

/** [12/9 Mac 팀원] "세션이 끝나면 삭제"인데 DELETE를 부르는 곳이 없었다 → 서버가 오래된 세션을 지운다.
 *  main.ts에서 시작 시 1회 + 10분마다. 기준은 세션 폴더의 마지막 수정 시각. _warmup은 남긴다. */
export async function sweepSessions(maxAgeMs = 60 * 60_000): Promise<number> {
  let n = 0;
  let ents;
  try {
    ents = await readdir(SESSIONS, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const ent of ents) {
    if (!ent.isDirectory() || ent.name === "_warmup" || sessionLocks.has(ent.name)) continue;
    const dir = path.join(SESSIONS, ent.name);
    try {
      const { mtimeMs } = await stat(dir);
      if (Date.now() - Math.max(mtimeMs, lastUsed.get(ent.name) ?? 0) > maxAgeMs) {
        mcp.close(ent.name);
        await rm(dir, { recursive: true, force: true });
        lastUsed.delete(ent.name);
        n += 1;
      }
    } catch {
      /* 이미 지워짐 */
    }
  }
  return n;
}

/** 시작 시 1회. 실패하면 그 실행 동안 유지한다(매번 재시도해서 지연을 만들지 않는다). */
export async function resolveMode(): Promise<AutoragMode> {
  if (mode) return mode;
  try {
    await runAutorag(["--version"], { timeout: TIMEOUT.version });
    mode = process.env.AUTORAG_MCP_MODE !== "off" && mcp.mcpEntry() ? "mcp" : "cli";
  } catch (e) {
    console.error("[autorag] --version failed → off:", why(e)); // [12/9] 이유를 남긴다
    mode = "off";
  }
  return mode;
}

export function currentMode(): AutoragMode {
  return mode ?? "off";
}

export function ensureSession(sessionId: string, opts: { reset?: boolean } = {}): Promise<{ docs: number; indexed: boolean; mode: AutoragMode }> {
  return withSessionLock(sessionId, () => ensureSessionUnlocked(sessionId, opts));
}
async function ensureSessionUnlocked(sessionId: string, opts: { reset?: boolean }): Promise<{ docs: number; indexed: boolean; mode: AutoragMode }> {
  const home = path.join(SESSIONS, sessionId);
  // [12/9 Mac 팀원] 예전 코드는 /api/session을 부를 때마다 rm → 재생성이라 올려 둔 업로드가 사라졌다.
  // 이미 색인된 세션은 재사용한다. 지우고 다시 만들 때만 reset:true (시작 시 _warmup, 세션 삭제 후 재생성).
  // 색인까지 끝난 세션만 재사용한다(.indexed 표식). 색인 도중 실패한 세션은 다음 호출에서 처음부터 다시 만든다.
  if (!opts.reset && existsSync(path.join(home, ".indexed")) && (await resolveMode()) !== "off") {
    if (currentMode() === "mcp" && !mcp.isConnected(sessionId)) await startMcp(sessionId).catch(() => {});
    return { docs: await countDocs(home), indexed: true, mode: currentMode() };
  }
  mcp.close(sessionId);
  await rm(home, { recursive: true, force: true }); // init은 --force 없이는 덮지 않는다
  await mkdir(path.join(home, "corpus"), { recursive: true });
  await mkdir(path.join(home, "uploads"), { recursive: true });
  await cp(CORPUS, path.join(home, "corpus"), { recursive: true });

  if ((await resolveMode()) === "off") return { docs: await countDocs(home), indexed: false, mode: "off" };
  try {
    // --workspace는 격리가 아니다. 격리는 AUTORAG_CONFIG가 한다.
    await autorag(["lite", "init", "--search-paths", path.join(home, "corpus"), "--workspace", home], sessionId, TIMEOUT.init);
    const cfgPath = path.join(home, ".autorag", "config.json");
    const cfg = JSON.parse(await readFile(cfgPath, "utf8"));
    // [12/9] SPLADE는 모든 OS에서 기본 off(BM25만). Windows에서도 SPLADE refresh가 72초라 타임아웃이 났다.
    // 켜려면 AUTORAG_SPARSE=on. (예전 2.3절 코드에만 있고 이 어댑터에는 빠져 있었다.)
    if (process.env.AUTORAG_SPARSE !== "on") cfg.minSync = { ...cfg.minSync, sparse: { id: "none" } };
    // [12/9] Windows에서 세션마다 everything.exe를 받아 띄우고, 서버를 꺼도 남아 세션 폴더를 잠근다 → 끈다.
    cfg.everything = { enabled: false };
    // [12/9] init은 corpus만 검색 경로로 등록한다. 업로드는 uploads/에 저장하므로 함께 넣어야 색인된다.
    cfg.searchPaths = [path.join(home, "corpus"), path.join(home, "uploads")];
    await writeFile(cfgPath, JSON.stringify(cfg, null, 2));
    let refreshed = false;
    if (currentMode() === "mcp") {
      try {
        await startMcp(sessionId);
        await traced("autorag", "MCP autorag.refresh", { tool: "autorag.refresh", arguments: {}, session: sessionId }, () =>
          mcp.callTool(sessionId, "autorag.refresh", {}, TIMEOUT.firstRefresh),
        );
        refreshed = true;
      } catch (e) {
        console.error("[autorag] mcp first refresh failed → CLI:", why(e));
      }
    }
    if (!refreshed) await autorag(["refresh", "--json"], sessionId, TIMEOUT.firstRefresh);
    await shareMinsync(sessionId);
    await writeFile(path.join(home, ".indexed"), new Date().toISOString());
    return { docs: await countDocs(home), indexed: true, mode: currentMode() };
  } catch (e) {
    console.error("[autorag] ensureSession failed:", why(e)); // [12/9] 예전에는 원인을 버리고 조용히 off가 됐다
    // 한 번의 타임아웃(PC가 바쁠 때)으로 서버 전체를 끄지 않는다 — 이 세션만 근거 없이 가고, 다음 세션은 다시 시도한다.
    mcp.close(sessionId);
    return { docs: await countDocs(home), indexed: false, mode: "off" };
  }
}

async function countDocs(home: string): Promise<number> {
  let n = 0;
  async function walk(dir: string) {
    for (const ent of await readdir(dir, { withFileTypes: true })) {
      if (ent.isDirectory()) await walk(path.join(dir, ent.name));
      else if (/\.(md|txt|eml)$/i.test(ent.name)) n += 1;
    }
  }
  try {
    await walk(path.join(home, "corpus"));
  } catch {
    /* 빈 세션 */
  }
  try {
    await walk(path.join(home, "uploads"));
  } catch {
    /* 없음 */
  }
  return n;
}

export function refresh(sessionId: string): Promise<RefreshStatus> {
  return withSessionLock(sessionId, () => refreshUnlocked(sessionId));
}
async function refreshUnlocked(sessionId: string): Promise<RefreshStatus> {
  const home = path.join(SESSIONS, sessionId);
  const started = Date.now();
  if ((await resolveMode()) === "off") {
    return { status: "degraded", took_ms: 0, mode: "off", docs: await countDocs(home), reason: "autorag_off" };
  }
  try {
    if (currentMode() === "mcp" && mcp.isConnected(sessionId)) {
      await traced("autorag", "MCP autorag.refresh", { tool: "autorag.refresh", arguments: {}, session: sessionId }, () =>
        mcp.callTool(sessionId, "autorag.refresh", {}, TIMEOUT.refresh),
      );
    } else {
      await traced("autorag", "CLI refresh", { cmd: "autorag refresh --json", session: sessionId }, () =>
        autorag(["refresh", "--json"], sessionId, TIMEOUT.refresh),
      );
    }
    return { status: "ok", took_ms: Date.now() - started, mode: currentMode(), docs: await countDocs(home) };
  } catch (e) {
    console.error("[autorag] refresh failed:", why(e));
    return { status: "degraded", took_ms: Date.now() - started, mode: currentMode(), docs: await countDocs(home), reason: "refresh_failed" };
  }
}

interface RetrieveEnvelope {
  ok: boolean;
  stale?: boolean;
  results?: { number: number; source: string; method?: string; score?: number; content?: string }[];
}

/** 항상 SearchResult[]를 돌려준다. 어떤 모드든 실패하면 [] (지연·예외를 위로 던지지 않는다).
 *  keepUploads: 이번 분석에 첨부한 file_id들. uploads/의 다른 파일(앞서 올린 것)은 근거에서 뺀다. */
export async function search(sessionId: string, query: string, topK = 6, keepUploads: string[] = []): Promise<SearchResult[]> {
  if ((await resolveMode()) === "off") return [];
  const raw = await withSessionLock(sessionId, () => searchUnlocked(sessionId, query, topK * 2));
  // [12/9 Mac 팀원] ① 같은 세션에서 앞서 올린 파일이 이후 분석 근거에 섞였다 → 이번 첨부만 남긴다.
  // ② 같은 문서·섹션 조각이 6칸을 여러 개 차지했다 → 문서+섹션 단위로 한 번만. 넉넉히(2배) 받아 거른 뒤 topK로 자른다.
  const seen = new Set<string>();
  const out: SearchResult[] = [];
  for (const r of raw) {
    if (r.fromUpload && !keepUploads.some((id) => r.doc.startsWith(id + "_"))) continue;
    const key = r.doc + "#" + r.section;
    if (seen.has(key)) continue;
    seen.add(key);
    const { fromUpload: _u, ...rest } = r;
    out.push({ ...rest, e: out.length + 1 });
    if (out.length >= topK) break;
  }
  return out;
}
async function searchUnlocked(sessionId: string, query: string, topK: number): Promise<(SearchResult & { fromUpload: boolean })[]> {
  try {
    let env: RetrieveEnvelope | null = null;
    if (currentMode() === "mcp" && mcp.isConnected(sessionId)) {
      try {
        env = (await traced(
          "autorag",
          "MCP autorag.search",
          { transport: "MCP stdio (JSON-RPC tools/call)", tool: "autorag.search", arguments: { query, topK }, session: sessionId },
          () => mcp.callTool(sessionId, "autorag.search", { query, topK }),
          (j) => summarizeEnvelope(j as RetrieveEnvelope),
        )) as RetrieveEnvelope;
      } catch (e) {
        console.error("[autorag] mcp search failed → CLI:", why(e));
      }
    }
    if (!env) env = await cliRetrieve(sessionId, query, topK);
    if (!env.ok || !env.results) {
      console.error("[autorag] retrieve not ok:", JSON.stringify(env).slice(0, 300)); // [12/9] ok:false 이유를 남긴다
      return [];
    }
    return toResults(env);
  } catch (e) {
    console.error("[autorag] search failed:", why(e));
    return [];
  }
}

function summarizeEnvelope(j: RetrieveEnvelope) {
  return {
    ok: j.ok,
    stale: j.stale ?? false,
    results: j.results?.length ?? 0,
    top: (j.results ?? []).slice(0, 3).map((r) => ({ doc: path.basename(r.source), method: r.method, score: r.score })),
  };
}

async function cliRetrieve(sessionId: string, query: string, topK: number): Promise<RetrieveEnvelope> {
    const args = ["lite", "retrieve", query, "--top-k", String(topK), "--json"];
    const stdout = await traced(
      "autorag",
      "CLI lite retrieve",
      { cmd: `autorag ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" ")}`, query, top_k: topK, session: sessionId },
      () => autorag(args, sessionId, TIMEOUT.search),
      (out) => {
        try {
          return summarizeEnvelope(JSON.parse(out) as RetrieveEnvelope);
        } catch {
          return { ok: false, parse_error: true };
        }
      },
    );
    return JSON.parse(stdout) as RetrieveEnvelope;
}

function toResults(env: RetrieveEnvelope): (SearchResult & { fromUpload: boolean })[] {
    // [12/9] content 첫 줄은 "files/corpus/X.md.md > 문서 제목 > 절 제목" 같은 경로 줄이다.
    // 그대로 quote에 넣으면 원문 대조가 전부 실패(quote_unverified:6)하고 section이 비어 강제 포함 근거와 중복된다.
    return (env.results ?? []).map((r, i) => {
      const raw = (r.content ?? "").replace(/\r\n/g, "\n");
      const nl = raw.indexOf("\n");
      const first = nl >= 0 ? raw.slice(0, nl) : raw;
      const isCrumb = /^files\/|\.(md|eml|txt)\.md\b/.test(first);
      const crumbs = isCrumb ? first.split(" > ").slice(1) : [];
      const body = (isCrumb ? raw.slice(nl + 1) : raw).replace(/^#+\s.*\n/, "").trim();
      return {
        e: i + 1,
        doc: path.basename(r.source),
        section: crumbs.length > 1 ? crumbs[crumbs.length - 1].trim() : "",
        quote: body.slice(0, 600),
        score: r.score ?? 0,
        method: r.method ?? "cli",
        fromUpload: /[\\/]uploads[\\/]/.test(r.source),
      };
    });
}

async function startMcp(sessionId: string) {
  const home = path.join(SESSIONS, sessionId);
  const c = mcp.connect(sessionId, home, patchEnv(sessionEnv(sessionId)));
  await traced("autorag", "MCP initialize", { transport: "MCP stdio", server: "autorag-mcp (autorag-lite)", session: sessionId }, () => c.ready, (tools) => ({
    tools: tools.length,
    names: tools.filter((t) => /search|refresh|read|evidence/.test(t)),
  }));
}

/** 세션 삭제 때 상주 MCP 서버도 내린다. */
export function closeSession(sessionId: string) {
  mcp.close(sessionId);
}
export function closeAll() {
  mcp.closeAll();
}

// [12/9 Mac 팀원] corpus를 01_…/·02_…/·demo_records/ 하위 폴더째 복사하면 path.join(base, doc)으로는 못 찾는다
// (rules.yaml의 citation.doc은 파일 이름만 있다) → 하위 폴더까지 이름으로 찾는다.
async function findDoc(base: string, name: string): Promise<string | null> {
  let ents;
  try {
    ents = await readdir(base, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const ent of ents) if (ent.isFile() && ent.name === name) return path.join(base, ent.name);
  for (const ent of ents) if (ent.isDirectory()) {
    const hit = await findDoc(path.join(base, ent.name), name);
    if (hit) return hit;
  }
  return null;
}

/** 1.5 근거 강제 포함: rules.yaml의 citation(문서·섹션)으로 본문을 찾아 붙인다. */
export async function forceSection(sessionId: string, doc: string, section: string, needle?: string): Promise<{ quote: string; url?: string } | null> {
  const home = path.join(SESSIONS, sessionId);
  for (const base of [path.join(home, "corpus"), CORPUS]) {
    try {
      const file = await findDoc(base, doc);
      if (!file) continue;
      const text = (await readFile(file, "utf8")).replace(/\r\n/g, "\n");
      const idx = section ? text.indexOf(section) : -1;
      let start = idx >= 0 ? idx : 0;
      // 규칙이 인용하는 문장(citation.quote)이 절 머리에서 600자 밖에 있으면 그 문장 앞에서 자른다(인용문이 화면에 보이게)
      const probe = needle ? needle.replace(/\s+/g, " ").slice(0, 16) : "";
      const at = probe ? text.indexOf(probe, start) : -1;
      if (at >= 0 && at - start > 400) start = Math.max(start, text.lastIndexOf("\n", at - 1) + 1);
      const url = /https?:\/\/\S+/.exec(text)?.[0];
      return { quote: text.slice(start, start + 600).trim(), url };
    } catch {
      continue;
    }
  }
  return null;
}
