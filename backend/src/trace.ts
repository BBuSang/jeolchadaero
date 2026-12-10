// src/trace.ts — Qwen API·AutoRAG 호출을 job 단위로 기록해 SSE `call` 이벤트로 화면에 흘린다.
// AsyncLocalStorage로 현재 job을 찾으므로 qwen.ts·autorag.ts는 job을 몰라도 된다.
// 로그·화면에는 요청의 "모양"(모델·명령·질의·결과 수·시간)만 남기고 원문 본문은 넣지 않는다.
import { AsyncLocalStorage } from "node:async_hooks";
import type { CallTrace } from "./types.ts";

interface TraceCtx {
  started: number;
  seq: number;
  calls: CallTrace[];
  sink: (c: CallTrace) => void;
}

const store = new AsyncLocalStorage<TraceCtx>();

export function runWithTrace<T>(sink: (c: CallTrace) => void, fn: () => Promise<T>): { promise: Promise<T>; calls: () => CallTrace[] } {
  const ctx: TraceCtx = { started: Date.now(), seq: 0, calls: [], sink };
  return { promise: store.run(ctx, fn), calls: () => ctx.calls };
}

/** 호출 하나를 감싼다. job 밖(업로드·세션 준비)에서 부르면 콘솔에만 남긴다. */
export async function traced<T>(
  kind: CallTrace["kind"],
  op: string,
  request: Record<string, unknown>,
  fn: () => Promise<T>,
  summarize: (r: T) => Record<string, unknown> = () => ({}),
): Promise<T> {
  const ctx = store.getStore();
  const id = ctx ? ++ctx.seq : 0;
  const t0 = Date.now();
  const base = { id, kind, op, request };
  const push = (c: CallTrace) => {
    if (!ctx) return;
    const i = ctx.calls.findIndex((x) => x.id === c.id);
    if (i >= 0) ctx.calls[i] = c;
    else ctx.calls.push(c);
    ctx.sink(c);
  };
  push({ ...base, status: "start", t_ms: ctx ? t0 - ctx.started : 0 });
  try {
    const r = await fn();
    const ms = Date.now() - t0;
    push({ ...base, status: "done", t_ms: ctx ? Date.now() - ctx.started : 0, ms, response: summarize(r) });
    console.log(`[call] ${kind} ${op} ${ms}ms`);
    return r;
  } catch (e) {
    const ms = Date.now() - t0;
    const msg = String((e as { code?: string; message?: string }).code ?? (e as Error).message ?? e).slice(0, 160);
    push({ ...base, status: "error", t_ms: ctx ? Date.now() - ctx.started : 0, ms, error: msg });
    console.log(`[call] ${kind} ${op} error ${ms}ms`);
    throw e;
  }
}

/** job 밖(세션 준비·업로드 색인)의 호출도 화면 호출 기록에 보이도록, 응답에 실어 보낼 목록을 모은다. */
export async function collectCalls<T>(fn: () => Promise<T>): Promise<{ result: T; calls: CallTrace[] }> {
  const t = runWithTrace(() => {}, fn);
  const result = await t.promise;
  return { result, calls: t.calls().filter((c) => c.status !== "start") };
}
