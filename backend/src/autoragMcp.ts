// src/autoragMcp.ts — AutoRAG MCP 서버(autorag-mcp)를 세션마다 하나씩 상주시켜 도구를 부른다.
// 새 패키지 없이 MCP stdio(JSON-RPC 2.0, 한 줄에 메시지 하나)를 직접 말한다.
// 왜: 이 PC에서 CLI는 호출마다 프로세스 기동 7~8초 + 검색 = 약 30초였다. MCP 상주 검색은 0.3초, refresh 1.7초.
import { spawn, execFile, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const INIT_TIMEOUT = 60_000;
const CALL_TIMEOUT = Number(process.env.AUTORAG_MCP_CALL_TIMEOUT_MS ?? 30_000);

export function mcpEntry(): string | null {
  if (process.env.AUTORAG_MCP && existsSync(process.env.AUTORAG_MCP)) return process.env.AUTORAG_MCP;
  const bin = path.dirname(process.execPath);
  for (const p of [
    path.join(bin, "node_modules", "@autorag", "librarian", "dist", "mcp", "index.js"),
    path.join(bin, "..", "lib", "node_modules", "@autorag", "librarian", "dist", "mcp", "index.js"),
  ]) if (existsSync(p)) return p;
  return null;
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

interface McpConn {
  proc: ChildProcessWithoutNullStreams;
  ready: Promise<string[]>; // tool 이름 목록
  pending: Map<number, Pending>;
  seq: number;
  dead: boolean;
}

const conns = new Map<string, McpConn>();

function killTree(pid: number | undefined) {
  if (!pid) return;
  if (process.platform === "win32") execFile("taskkill", ["/pid", String(pid), "/T", "/F"], () => {});
  else {
    try {
      process.kill(pid);
    } catch {
      /* 이미 종료 */
    }
  }
}

function send(c: McpConn, method: string, params: unknown, timeoutMs: number): Promise<unknown> {
  if (c.dead) return Promise.reject(new Error("mcp_dead"));
  const id = ++c.seq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      c.pending.delete(id);
      reject(Object.assign(new Error(`mcp ${method} timeout`), { killed: true }));
    }, timeoutMs);
    c.pending.set(id, { resolve, reject, timer });
    c.proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

/** 세션의 MCP 서버를 띄우고 initialize·tools/list까지 마친다. 이미 있으면 재사용. */
export function connect(sessionId: string, cwd: string, env: NodeJS.ProcessEnv): McpConn {
  const have = conns.get(sessionId);
  if (have && !have.dead) return have;
  const entry = mcpEntry();
  if (!entry) throw new Error("autorag-mcp not found");
  const proc = spawn(process.execPath, [entry], { cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const c: McpConn = { proc, pending: new Map(), seq: 0, dead: false, ready: Promise.resolve([]) };
  let buf = "";
  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (d: string) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let m: { id?: number; result?: unknown; error?: { message?: string } };
      try {
        m = JSON.parse(line);
      } catch {
        continue; // 로그 줄
      }
      if (typeof m.id !== "number") continue;
      const p = c.pending.get(m.id);
      if (!p) continue;
      c.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.error) p.reject(new Error(m.error.message ?? "mcp error"));
      else p.resolve(m.result);
    }
  });
  proc.stderr.on("data", () => {}); // 진행 로그는 버린다(본문이 섞일 수 있다)
  const die = () => {
    c.dead = true;
    for (const p of c.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error("mcp_exited"));
    }
    c.pending.clear();
    if (conns.get(sessionId) === c) conns.delete(sessionId);
  };
  proc.on("exit", die);
  proc.on("error", die);
  c.ready = (async () => {
    await send(c, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "jeolchadaero", version: "1.0" } }, INIT_TIMEOUT);
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    const tl = (await send(c, "tools/list", {}, INIT_TIMEOUT)) as { tools?: { name: string }[] };
    return (tl.tools ?? []).map((t) => t.name);
  })();
  c.ready.catch(() => close(sessionId));
  conns.set(sessionId, c);
  return c;
}

export function isConnected(sessionId: string): boolean {
  const c = conns.get(sessionId);
  return Boolean(c && !c.dead);
}

/** tools/call → content[0].text를 JSON으로. 도구 오류(isError)는 예외. */
export async function callTool(sessionId: string, name: string, args: Record<string, unknown>, timeoutMs = CALL_TIMEOUT): Promise<unknown> {
  const c = conns.get(sessionId);
  if (!c || c.dead) throw new Error("mcp_not_connected");
  const tools = await c.ready;
  if (!tools.includes(name)) throw new Error(`mcp tool missing: ${name}`);
  const r = (await send(c, "tools/call", { name, arguments: args }, timeoutMs)) as {
    content?: { type: string; text?: string }[];
    isError?: boolean;
  };
  const text = r.content?.find((x) => x.type === "text")?.text ?? "";
  if (r.isError) throw new Error(`mcp tool error: ${text.slice(0, 200)}`);
  try {
    return JSON.parse(text);
  } catch {
    return { text };
  }
}

export function close(sessionId: string) {
  const c = conns.get(sessionId);
  if (!c) return;
  conns.delete(sessionId);
  c.dead = true;
  killTree(c.proc.pid);
}

export function closeAll() {
  for (const id of [...conns.keys()]) close(id);
}
