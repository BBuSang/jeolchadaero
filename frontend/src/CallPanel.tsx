// API 호출 기록 — Qwen API와 AutoRAG(MCP 도구 호출)를 실시간으로 보여 준다.
// 백엔드가 SSE `call` 이벤트로 보내는 요청 모양·응답 요약만 표시한다(원문 본문은 서버가 애초에 싣지 않는다).
import { useState } from "react";
import type { CallTrace } from "./types.ts";

const KIND: Record<CallTrace["kind"], string> = { qwen: "Qwen API", autorag: "AutoRAG" };

function oneLine(c: CallTrace): string {
  const q = c.request ?? {};
  const args = (q.arguments ?? {}) as Record<string, unknown>;
  const r = c.response ?? {};
  if (c.kind === "qwen") {
    const parts = [String(q.model ?? ""), q.response_format ? `format=${String(q.response_format)}` : ""];
    if (r.prompt_tokens != null) parts.push(`토큰 ${String(r.prompt_tokens)}→${String(r.completion_tokens ?? "?")}`);
    return parts.filter(Boolean).join(" · ");
  }
  if (args.query) {
    const n = r.results ?? r.count;
    return `query="${String(args.query).slice(0, 48)}"${n != null ? ` → ${String(n)}건` : ""}`;
  }
  if (q.cmd) return String(q.cmd).slice(0, 80);
  if (r.tools != null) return `도구 ${String(r.tools)}개 노출 · ${((r.names as string[]) ?? []).join(", ")}`;
  if (r.docs != null) return `문서 ${String(r.docs)}건 색인`;
  return String(q.tool ?? q.transport ?? "");
}

function Row({ c }: { c: CallTrace }) {
  const [open, setOpen] = useState(false);
  return (
    <li className={`call call-${c.kind} call-${c.status}`}>
      <button className="call-head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span className={`call-kind k-${c.kind}`}>{KIND[c.kind]}</span>
        <span className="call-op">{c.op}</span>
        <span className="call-sum">{oneLine(c)}</span>
        <span className="call-ms">
          {c.status === "start" ? <span className="pulse-dot" aria-label="호출 중" /> : c.status === "error" ? "오류" : `${((c.ms ?? 0) / 1000).toFixed(2)}s`}
        </span>
      </button>
      {open && (
        <div className="call-body">
          {c.scope && <div className="call-scope">{c.scope} · 시작 +{(c.t_ms / 1000).toFixed(1)}s</div>}
          <div className="call-col">
            <b>요청</b>
            <pre>{JSON.stringify(c.request ?? {}, null, 2)}</pre>
          </div>
          <div className="call-col">
            <b>{c.error ? "오류" : "응답 요약"}</b>
            <pre>{c.error ?? JSON.stringify(c.response ?? {}, null, 2)}</pre>
          </div>
        </div>
      )}
    </li>
  );
}

export function CallPanel({ calls, title = "API 호출 기록", compact = false }: { calls: CallTrace[]; title?: string; compact?: boolean }) {
  const qwen = calls.filter((c) => c.kind === "qwen").length;
  const rag = calls.filter((c) => c.kind === "autorag").length;
  return (
    <section className={`card calls ${compact ? "compact" : ""}`} aria-label={title}>
      <header className="calls-title">
        <h3>{title}</h3>
        <span className="call-count">
          <span className="call-kind k-qwen">Qwen API {qwen}회</span>
          <span className="call-kind k-autorag">AutoRAG {rag}회</span>
        </span>
      </header>
      {calls.length === 0 ? (
        <p className="muted small">아직 호출이 없습니다.</p>
      ) : (
        <ol className="call-list">
          {calls.map((c) => (
            <Row key={`${c.scope ?? ""}-${c.id}-${c.op}`} c={c} />
          ))}
        </ol>
      )}
    </section>
  );
}
