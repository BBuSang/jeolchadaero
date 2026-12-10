// SSE 이벤트 1개 = 액션 1개 (CLAUDE_3 3.0.3). 도착하면 바로 그리고, result가 와도 이미 그린 것은 다시 그리지 않는다.
import { useCallback, useEffect, useReducer, useRef } from "react";
import { api, ApiError } from "./api.ts";
import type { CallTrace, Contact, Evidence, Message, ResultCard, VerdictEvent } from "./types.ts";

export type StepState = "wait" | "run" | "done" | "skip" | "error";

export interface Stream {
  phase: "idle" | "running" | "done";
  jobId: string | null;
  startedAt: number | null;
  steps: StepState[];
  stepStart: (number | null)[];
  stepMs: (number | null)[];
  requests: { action: string; source_span: string }[] | null;
  contacts: Contact[];
  evidence: Evidence[];
  verdict: VerdictEvent | null;
  card: ResultCard | null;
  calls: CallTrace[];
  error: { code: string; message: string; stage: number | null } | null;
  totalMs: number | null;
}

const initial: Stream = {
  phase: "idle",
  jobId: null,
  startedAt: null,
  steps: ["wait", "wait", "wait", "wait"],
  stepStart: [null, null, null, null],
  stepMs: [null, null, null, null],
  requests: null,
  contacts: [],
  evidence: [],
  verdict: null,
  card: null,
  calls: [],
  error: null,
  totalMs: null,
};

/** stage 0·1 → 화면 1칸, 2 → 2칸, 3 → 3칸, 4 → 4칸 */
const stepOf = (stage: number) => (stage <= 1 ? 0 : stage - 1);

type Action =
  | { type: "start"; jobId: string }
  | { type: "stage"; stage: number; status: "start" | "done" | "skip"; t_ms: number }
  | { type: "extraction"; data: { requests?: { action: string; source_span: string }[]; provided_contacts?: Contact[] } }
  | { type: "evidence"; data: Evidence }
  | { type: "verdict"; data: VerdictEvent }
  | { type: "call"; data: CallTrace }
  | { type: "result"; data: ResultCard }
  | { type: "error"; code: string; message: string; stage: number | null }
  | { type: "done"; totalMs: number }
  | { type: "reset" };

function upsertCall(calls: CallTrace[], c: CallTrace): CallTrace[] {
  const i = calls.findIndex((x) => x.id === c.id);
  if (i < 0) return [...calls, c];
  const next = calls.slice();
  next[i] = { ...calls[i], ...c };
  return next;
}

function reducer(s: Stream, a: Action): Stream {
  switch (a.type) {
    case "reset":
      return initial;
    case "start":
      return { ...initial, phase: "running", jobId: a.jobId, startedAt: Date.now() };
    case "stage": {
      const i = stepOf(a.stage);
      const steps = s.steps.slice();
      const stepStart = s.stepStart.slice();
      const stepMs = s.stepMs.slice();
      if (a.status === "start") {
        if (steps[i] === "wait") {
          steps[i] = "run";
          stepStart[i] = a.t_ms;
        }
      } else if (a.status === "skip") {
        if (steps[i] !== "error") steps[i] = "skip";
      } else if (a.stage !== 0) {
        // stage 0 done은 1칸이 아직 진행 중이다(stage 1 done에서 닫는다)
        if (steps[i] !== "error") steps[i] = "done";
        stepMs[i] = a.t_ms - (stepStart[i] ?? a.t_ms);
      }
      return { ...s, steps, stepStart, stepMs };
    }
    case "extraction":
      if (s.requests) return s;
      return {
        ...s,
        requests: (a.data.requests ?? []).map((r) => ({ action: r.action, source_span: r.source_span })),
        contacts: a.data.provided_contacts ?? [],
      };
    case "evidence":
      if (s.evidence.some((x) => x.e === a.data.e)) return s;
      return { ...s, evidence: [...s.evidence, a.data] };
    case "verdict":
      return s.verdict ? s : { ...s, verdict: a.data };
    case "call":
      return { ...s, calls: upsertCall(s.calls, { ...a.data, scope: "분석" }) };
    case "result": {
      const c = a.data;
      const evidence = s.evidence.slice();
      for (const ev of c.evidence ?? []) if (!evidence.some((x) => x.e === ev.e)) evidence.push(ev);
      let calls = s.calls;
      for (const call of c.meta?.calls ?? []) calls = upsertCall(calls, { ...call, status: call.error ? "error" : "done", scope: "분석" });
      return {
        ...s,
        card: c,
        evidence,
        calls,
        requests: s.requests ?? (c.extraction?.requests ?? []).map((r) => ({ action: r.action, source_span: r.source_span })),
        contacts: s.requests ? s.contacts : (c.extraction?.provided_contacts ?? []),
        verdict: s.verdict ?? { verdict: c.verdict, triggered_rules: c.triggered_rules ?? [], dont_contact: c.dont_contact ?? [] },
      };
    }
    case "error": {
      const steps = s.steps.slice();
      if (a.stage != null) steps[stepOf(a.stage)] = "error";
      else {
        const run = steps.indexOf("run");
        if (run >= 0) steps[run] = "error";
      }
      return { ...s, steps, error: { code: a.code, message: a.message, stage: a.stage } };
    }
    case "done": {
      // 끝났는데 아직 진행 중인 칸은 닫는다(오류 후 남은 칸은 그대로 회색)
      const steps = s.steps.map((x) => (x === "run" ? "done" : x));
      return { ...s, steps, phase: "done", totalMs: a.totalMs };
    }
  }
}

export function useAnalysis() {
  const [state, dispatch] = useReducer(reducer, initial);
  const esRef = useRef<EventSource | null>(null);
  const busy = useRef(false);
  const fallback = useRef<number | null>(null);
  const cardRef = useRef<ResultCard | null>(null);
  cardRef.current = state.card;

  const cleanup = useCallback(() => {
    esRef.current?.close();
    esRef.current = null;
    if (fallback.current) window.clearTimeout(fallback.current);
    fallback.current = null;
  }, []);

  useEffect(() => cleanup, [cleanup]);

  const start = useCallback(
    async (sessionReady: Promise<string>, messages: Message[], attachments: string[]) => {
      if (busy.current) return; // StrictMode 이중 실행·연타 가드
      busy.current = true;
      cleanup();
      dispatch({ type: "reset" });
      try {
        const sid = await sessionReady;
        const { job_id } = await api.analyze(sid, messages, attachments);
        dispatch({ type: "start", jobId: job_id });
        const es = new EventSource(api.streamUrl(job_id));
        esRef.current = es;
        const on = <T,>(name: string, fn: (d: T) => void) =>
          es.addEventListener(name, (ev) => fn(JSON.parse((ev as MessageEvent).data) as T));
        on<{ stage: number; status: "start" | "done" | "skip"; t_ms: number }>("stage", (d) =>
          dispatch({ type: "stage", stage: d.stage, status: d.status, t_ms: d.t_ms }),
        );
        on<Stream["requests"] & object>("extraction", (d) => dispatch({ type: "extraction", data: d as never }));
        on<Evidence>("evidence", (d) => dispatch({ type: "evidence", data: d }));
        on<VerdictEvent>("verdict", (d) => dispatch({ type: "verdict", data: d }));
        on<CallTrace>("call", (d) => dispatch({ type: "call", data: d }));
        on<ResultCard>("result", (d) => dispatch({ type: "result", data: d }));
        on<{ code: string; message: string; stage?: number }>("error", (d) =>
          dispatch({ type: "error", code: d.code, message: d.message, stage: d.stage ?? null }),
        );
        on<{ total_ms: number }>("done", (d) => {
          dispatch({ type: "done", totalMs: d.total_ms });
          es.close(); // 안 닫으면 자동 재연결로 이벤트가 다시 흘러온다
          esRef.current = null;
          busy.current = false;
          if (fallback.current) window.clearTimeout(fallback.current);
        });
        // 결과 없이 330초(백엔드 분석 제한 300초 + 여유) → 결과 폴링 1회. [12/10] 큰 카톡 대화는 오래 걸린다
        fallback.current = window.setTimeout(async () => {
          if (cardRef.current) return;
          const card = await api.result(job_id).catch(() => null);
          if (card) {
            dispatch({ type: "result", data: card });
            dispatch({ type: "done", totalMs: card.meta?.elapsed_ms ?? 0 });
          } else {
            dispatch({ type: "error", code: "no_result", message: "결과를 받지 못했습니다.", stage: null });
            dispatch({ type: "done", totalMs: 330_000 });
          }
          cleanup();
          busy.current = false;
        }, 330_000);
      } catch (e) {
        const code = e instanceof ApiError ? e.code : "network";
        dispatch({ type: "start", jobId: "" });
        dispatch({ type: "error", code: "start_failed", message: `분석을 시작하지 못했습니다 (${code})`, stage: null });
        dispatch({ type: "done", totalMs: 0 });
        busy.current = false;
      }
    },
    [cleanup],
  );

  const reset = useCallback(() => {
    cleanup();
    busy.current = false;
    dispatch({ type: "reset" });
  }, [cleanup]);

  return { state, start, reset };
}
