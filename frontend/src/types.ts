// 결과 카드·SSE 이벤트 타입 (CLAUDE_3 1.3·1.4 계약 그대로 + 호출 기록 `call`)
export type Label = "RED" | "AMBER" | "NORMAL" | "UNDECIDABLE";
export type Channel = "sms" | "kakao" | "email";

export interface Message {
  channel: Channel;
  text: string;
}

export interface Evidence {
  e: number;
  doc: string;
  section: string;
  quote: string;
  url?: string;
  score: number;
  method?: string;
}

export interface TriggeredRule {
  id: string;
  level: "RED" | "AMBER";
  title: string;
  because: string;
  citations: string[];
}

export interface DontContact {
  value: string;
  why: string;
  kind?: string;
}

export interface Request {
  action: string;
  detail?: string;
  target?: string | null;
  deadline?: string | null;
  source_span: string;
}

export interface Contact {
  kind: string;
  value: string;
  source_span: string;
}

export interface Extraction {
  requests?: Request[];
  provided_contacts?: Contact[];
  payee?: { holder_name: string | null; bank: string | null; account: string | null };
  [k: string]: unknown;
}

export interface Verdict {
  label: Label;
  headline: string;
  summary: string;
}

export interface VerdictEvent {
  verdict: Verdict;
  triggered_rules: TriggeredRule[];
  dont_contact: DontContact[];
}

export interface UrlFinding {
  url: string;
  host: string;
  level: "RED" | "AMBER" | "NONE";
  code: string;
  reason: string;
  stage: 1 | 2;
  final_host: string | null;
  status: number | null;
}

export interface UrlCheck {
  max_level: "RED" | "AMBER" | "NONE";
  findings: UrlFinding[];
  network_attempted: number;
  network_skipped: number;
  warnings: string[];
}

/** Qwen API·AutoRAG 호출 한 건 (백엔드 src/trace.ts) */
export interface CallTrace {
  id: number;
  kind: "qwen" | "autorag";
  op: string;
  status: "start" | "done" | "error";
  t_ms: number;
  ms?: number;
  request?: Record<string, unknown>;
  response?: Record<string, unknown>;
  error?: string;
  /** 화면용: 어디서 일어난 호출인지(세션 준비·업로드·분석) */
  scope?: string;
}

export interface ResultCard {
  job_id: string;
  verdict: Verdict;
  extraction: Extraction | null;
  triggered_rules: TriggeredRule[];
  explanations: { point: string; citations: string[] }[];
  evidence: Evidence[];
  dont_contact: DontContact[];
  url_check?: UrlCheck;
  next_steps: string[];
  meta: {
    used_autorag: boolean;
    autorag_mode: "cli" | "mcp" | "off";
    qwen_model: string;
    elapsed_ms: number;
    warnings: string[];
    calls?: CallTrace[];
  };
}

export interface Health {
  ok: boolean;
  autorag_mode: "cli" | "mcp" | "off";
  corpus_docs: number;
  platform: string;
  lazykatok_available: boolean;
  lazykatok_reason?: string;
  lazykatok_installable?: boolean;
  lazykatok_version?: string;
  qwen?: string;
  qwen_model?: string;
}

export interface LkRoom {
  chat_id: string;
  chat_name: string;
  chat_type: "direct" | "group";
  last_message: string | null;
  messages: number | null;
  last_at: string | null;
}

export interface UploadChip {
  key: string;
  file_id?: string;
  filename: string;
  chars?: number;
  refreshMode?: string;
  error?: string;
}
