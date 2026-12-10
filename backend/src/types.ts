// src/types.ts — 결과 카드·SSE 계약(CLAUDE_1 1.3)의 공용 타입. 프론트가 그대로 복사해 쓴다.
import type { Extraction } from "./schemas.ts";

export type AutoragMode = "cli" | "mcp" | "off";
export type Label = "RED" | "AMBER" | "NORMAL" | "UNDECIDABLE";
export type Channel = "sms" | "kakao" | "email";

export interface Message {
  channel: Channel;
  text: string;
}

export interface SearchResult {
  e: number;
  doc: string;
  section: string;
  quote: string;
  score: number;
  method: string;
  url?: string;
}

export interface TriggeredRule {
  id: string;
  level: "RED" | "AMBER";
  title: string;
  because: string;
  citations: string[];
}

export interface ExplanationPoint {
  point: string;
  citations: string[];
}

export interface Explanation {
  headline: string;
  points: ExplanationPoint[];
  next_steps: string[];
}

export interface DontContact {
  value: string;
  why: string;
  kind?: string;
}

/** (추가) 화면의 「API 호출 기록」 패널용 — Qwen API·AutoRAG 호출 1건. */
export interface CallTrace {
  id: number;
  kind: "qwen" | "autorag";
  op: string; // extract / explain / lite retrieve / refresh …
  status: "start" | "done" | "error";
  t_ms: number; // job 시작부터
  ms?: number; // 걸린 시간
  request?: Record<string, unknown>;
  response?: Record<string, unknown>;
  error?: string;
}

export interface ResultCard {
  job_id: string;
  verdict: { label: Label; headline: string; summary: string };
  extraction: Extraction | null;
  triggered_rules: TriggeredRule[];
  explanations: ExplanationPoint[];
  evidence: SearchResult[];
  dont_contact: DontContact[];
  url_check?: unknown;
  next_steps: string[];
  meta: {
    used_autorag: boolean;
    autorag_mode: AutoragMode;
    qwen_model: string;
    elapsed_ms: number;
    warnings: string[];
    calls?: Omit<CallTrace, "status">[];
  };
}
