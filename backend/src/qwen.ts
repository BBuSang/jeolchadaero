// src/qwen.ts — Qwen(OpenAI 호환) 호출: extract()·explain(). 모델은 판정하지 않는다(구조화·설명만).
// 모든 호출은 trace.ts로 기록되어 화면의 「API 호출 기록」 패널에 실시간으로 뜬다.
import OpenAI from "openai";
import { ExtractionSchema, extractionJsonSchema, type Extraction } from "./schemas.ts";
import { guardExtraction } from "./guards.ts";
import { traced } from "./trace.ts";
import type { Channel, Explanation, Label, Message, SearchResult, TriggeredRule } from "./types.ts";

export interface QwenError extends Error {
  code: string;
}
export function qwenError(code: string, message: string): QwenError {
  return Object.assign(new Error(message), { code, name: "QwenError" });
}

export interface ExtractResult {
  extraction: Extraction;
  valid: boolean;
  warnings: string[];
}

export const qwenModel = () => process.env.QWEN_MODEL || "qwen4-max";
// 해커톤에서 호출 한도를 늘려 둔 모델만 대체로 쓴다. 기본 모델이 429(한도 초과)면 순서대로 넘어간다.
const fallbackModels = () =>
  (process.env.QWEN_FALLBACK_MODELS ?? "qwen3.8-max,qwen3.7-plus")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
let lastUsedModel: string | null = null;
/** 마지막으로 응답한 모델(대체 모델로 넘어갔으면 그 이름) — 결과 카드 meta.qwen_model */
export const usedModel = () => lastUsedModel ?? qwenModel();
// [12/10] 큰 카톡 대화는 추출에 20초를 넘겨 '판단 불가'가 났다 → 넉넉히 두고 .env로 조정한다.
const TIMEOUT = Number(process.env.QWEN_TIMEOUT_MS ?? 120_000);
export const qwenTimeoutMs = () => TIMEOUT;

let client: OpenAI | null = null;
function api(): OpenAI {
  if (!process.env.QWEN_API_KEY) throw qwenError("qwen_not_configured", "QWEN_API_KEY가 없습니다");
  if (!client) {
    client = new OpenAI({
      baseURL: process.env.QWEN_BASE_URL || "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
      apiKey: process.env.QWEN_API_KEY,
      timeout: TIMEOUT,
      maxRetries: 0,
    });
  }
  return client;
}
const endpointHost = () => {
  try {
    return new URL(process.env.QWEN_BASE_URL || "https://dashscope-intl.aliyuncs.com/compatible-mode/v1").host;
  } catch {
    return "?";
  }
};

// json_schema strict를 지원하지 않는 모델이면 한 번 실패한 뒤로는 json_object로 바로 간다.
let schemaUnsupported = false;
// qwen3 계열은 비스트리밍 호출에서 thinking을 꺼야 한다(켜져 있으면 400). QWEN_DISABLE_THINKING=0이면 보내지 않는다.
let sendThinkingFlag = process.env.QWEN_DISABLE_THINKING !== "0";

type Fmt = "json_schema" | "json_object";
interface ChatArgs {
  op: string;
  system: string;
  user: string;
  fmt: Fmt;
  maxTokens: number;
  timeoutMs?: number;
  model?: string;
  /** json_schema로 보낼 스키마. 없으면 추출 스키마 */
  schema?: { name: string; schema: Record<string, unknown> };
}

async function chat(a: ChatArgs): Promise<string> {
  const response_format =
    a.fmt === "json_schema"
      ? ({ type: "json_schema", json_schema: { name: a.schema?.name ?? "extraction", schema: a.schema?.schema ?? extractionJsonSchema(), strict: true } } as const)
      : ({ type: "json_object" } as const);
  const body = {
    model: a.model ?? qwenModel(),
    messages: [
      { role: "system" as const, content: a.system },
      { role: "user" as const, content: a.user },
    ],
    response_format,
    temperature: 0,
    max_tokens: a.maxTokens,
    ...(sendThinkingFlag ? { enable_thinking: false } : {}),
  };
  return traced(
    "qwen",
    a.op,
    {
      endpoint: `POST https://${endpointHost()}/…/chat/completions`,
      model: body.model,
      response_format: a.fmt,
      temperature: 0,
      max_tokens: a.maxTokens,
      input_chars: a.user.length,
    },
    async () => {
      const c = api(); // 키가 없으면 여기서 던진다 — 호출 기록에 "오류"로 남는다
      const r = await c.chat.completions.create(body as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming, {
        signal: AbortSignal.timeout(a.timeoutMs ?? TIMEOUT),
      });
      const content = r.choices[0]?.message?.content ?? "";
      return Object.assign(new String(content), { usage: r.usage, id: r.id, model: r.model });
    },
    (r) => {
      const x = r as unknown as { usage?: OpenAI.CompletionUsage; id?: string; model?: string };
      return {
        model: x.model,
        request_id: x.id,
        prompt_tokens: x.usage?.prompt_tokens,
        completion_tokens: x.usage?.completion_tokens,
        output_chars: String(r).length,
      };
    },
  ).then(String);
}

function isRateLimited(e: unknown): boolean {
  const err = e as { status?: number; message?: string; code?: string };
  return err.status === 429 || /throttl|rate.?limit|quota|limit_requests|too many requests/i.test(`${err.code ?? ""} ${err.message ?? ""}`);
}

/** 기본 모델 → (429면) 허용 목록의 대체 모델 순서로 시도한다. */
async function chatJson(a: Omit<ChatArgs, "fmt"> & { wantSchema: boolean }): Promise<string> {
  const models = [...new Set([a.model ?? qwenModel(), ...fallbackModels()])];
  for (const [i, model] of models.entries()) {
    try {
      const out = await chatJsonOne({ ...a, model });
      lastUsedModel = model;
      return out;
    } catch (e) {
      if (!isRateLimited(e)) throw mapError(e);
      if (i === models.length - 1) throw qwenError("qwen_rate_limited", `Qwen 호출 한도 초과 (${models.join(", ")})`);
      console.warn(`[qwen] ${model} 한도 초과(429) → ${models[i + 1]}로 재시도`);
    }
  }
  throw qwenError("qwen_error", "Qwen 호출 실패");
}

/** json_schema → (400/422) json_object 강등, thinking 플래그 거부 시 한 번 빼고 재시도. 오류는 원형 그대로 던진다. */
async function chatJsonOne(a: Omit<ChatArgs, "fmt"> & { wantSchema: boolean }): Promise<string> {
  const fmt: Fmt = a.wantSchema && !schemaUnsupported ? "json_schema" : "json_object";
  try {
    return await chat({ ...a, fmt });
  } catch (e) {
    const status = (e as { status?: number }).status;
    const msg = String((e as Error).message ?? "");
    if (status === 400 && sendThinkingFlag && /enable_thinking|thinking/i.test(msg)) {
      sendThinkingFlag = false;
      return chatJsonOne(a);
    }
    if (fmt === "json_schema" && (status === 400 || status === 422)) {
      schemaUnsupported = true;
      return chat({ ...a, fmt: "json_object" });
    }
    throw e;
  }
}

function mapError(e: unknown): Error {
  const err = e as { status?: number; name?: string; code?: string; message?: string };
  if (err.code && /^qwen_|^extract_/.test(err.code)) return e as Error;
  if (err.name === "TimeoutError" || err.name === "AbortError" || /timed? ?out|aborted/i.test(err.message ?? "")) {
    return qwenError("qwen_timeout", "Qwen 응답 시간 초과");
  }
  if (err.status === 401 || err.status === 403) return qwenError("qwen_auth", "Qwen 키·리전 확인 필요(401)");
  return qwenError("qwen_error", `Qwen 호출 실패${err.status ? ` (${err.status})` : ""}`);
}

// ── 1) 추출 (CLAUDE_2 3.3 — 판정 금지, 구조화만) ─────────────────────────────
const EXTRACT_SYSTEM = `너는 한국 보이스피싱·메신저피싱 대화를 '구조화'하는 분석기다. 판정하지 마라.
라벨(RED/AMBER/NORMAL)을 정하지 말고, 판단·조언·경고 문장을 쓰지 마라.
오직 아래 JSON 스키마에 맞는 객체 하나만 출력한다.

규칙:
1) source_span은 입력 원문에서 글자 그대로 복사한다. 요약·의역·따옴표 추가 금지.
   원문에 없는 내용은 만들지 않는다.
2) 근거가 없으면 null 또는 빈 배열([])로 둔다. 추측해서 채우지 않는다.
3) action은 다음 중 하나만 고른다: fund_transfer, cash_handover, gift_card, app_install,
   app_delete, remote_control, credential_share, personal_info_submit, link_access,
   visit_place, stay_place, keep_on_call, isolation, keep_secret, other
4) 상대가 '요구'한 것만 requests에 넣는다. 단순 안내·인사·잡담은 넣지 않는다.
   사기 문장을 따옴표로 인용하거나 사례로 이야기하는 것(예: 사기범이 "인증번호 불러 주세요"라고 한대)은
   지금 이 대화에서 하는 요구가 아니므로 넣지 않는다. 친구·동료가 서로 보내는 링크·앱 소개도 평소 대화다 — 있는 그대로 적되 과장하지 않는다.
5) 압박 신호는 pressure_tactics에만 넣는다: urgency(시간 압박), secrecy(비밀 유지),
   threat_of_penalty(처벌·구속·지급정지 협박), isolation(가족·지인 차단·고립),
   authority_claim(권위 과시).
6) 채널 신호: 새 번호로 연락했는지, 통화가 불가능하다고 하는지, 발신 도메인/주소.
7) 계좌가 나오면 payee(예금주·은행·계좌)에 넣는다.
8) verification_type: 절차(수사·법원·행정) 관련이면 procedure,
   사람·기관의 신원 확인이면 identity, 돈·계약·계좌가 걸리면 transaction.
9) action을 고를 때:
   - 계좌번호·잔액·주민등록번호·카드번호를 "알려 달라/회신하라"고 하면 personal_info_submit.
   - 인증번호·OTP·비밀번호를 "알려 달라"고 하면 credential_share. 단, 받은 번호를 "입력하라"는
     안내(은행 앱 인증 문자)는 요구가 아니므로 requests에 넣지 않는다.
   - 통장·체크카드·보안카드 실물을 빌려 달라·보내 달라·건네 달라고 하면 other로 넣고 detail에 물건 이름을 적는다.
   - 현금을 찾아 누군가에게 직접 건네라고 하면 cash_handover.
   - 기관 이름(검찰, 대검찰청, ○○지검, 공소청, 중수청 등)은 claimed_identity.org_name_raw에 원문 그대로 적는다.
   - 돈을 받을 계좌가 바뀌었다며 새 계좌를 알려 주는 안내도 그 계좌로 보내라는 요구다 → fund_transfer, detail에 "계좌 변경"을 적는다.
10) org_type을 고를 때:
   - bank는 은행·저축은행·캐피탈·대부업체·증권사·보험사 같은 금융회사일 때만. card는 카드사.
   - 거래처·납품업체·가게·학원·택배 외 일반 회사는 company. 개인이면 none.
   - 계좌에 붙은 은행 이름(payee.bank)은 claimed_identity가 아니다. 보낸 사람은 맨 앞의 [○○] 표시나 "○○입니다" 같은 자기소개다.
11) 아래 종류는 요구가 아닌 정상 안내다. requests에 넣지 않는다:
   - 본인이 받은 인증번호를 본인 화면에 직접 넣으라는 안내와, 남에게 알리지 말라는 주의 문구.
   - 링크 없이 금액·일정·내역을 미리 살펴 두라는 일반 안내(link_access 아님).
   - 공식 앱이나 홈페이지를 직접 찾아 들어가 보라는 안내(상대가 보낸 링크가 아님).
12) 원문에 상대가 보낸 URL이 있고 그 주소에 들어가서 무언가를 하라는 말이 있으면
   link_access로 넣고 target에 그 URL을 적는다.
13) 자기 가게·회사에서 취급하지 않는 물건을 다른 업체에서 대신 사 달라며 그 업체(또는 지정한 사람)에게
   돈을 보내게 하면 fund_transfer로 넣고 detail에 "대리구매"를 적는다. 나중에 같이 정산해 주겠다는 말이 붙어도 같다.

출력 JSON 키: verification_type, claimed_identity{org_type,org_name_raw,staff_name,case_no,relation,prosecution_legacy},
requests[{action,detail,target,deadline,source_span}], attendance{requested,method,datetime,place_type,negotiated},
pressure_tactics[], channel_signals{new_number,profile_changed,cannot_call,sender_domain,sender_address},
payee{holder_name,bank,account}, provided_contacts[{kind,value,source_span}].`;

const normalize = (s: string) => s.replace(/​/g, "").replace(/\s+/g, " ").trim();
export const spanOk = (span: string, text: string) => normalize(span).length > 0 && normalize(text).includes(normalize(span));

function userPrompt(channel: Channel, text: string) {
  return `[채널: ${channel}]\n[원문]\n"""\n${text}\n"""\n위 원문만 근거로 JSON을 출력해라.`;
}

function parseJson(raw: string): unknown {
  const s = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  return JSON.parse(s);
}

async function extractOnce(channel: Channel, text: string, extra = "", timeoutMs = TIMEOUT): Promise<Extraction> {
  const user = userPrompt(channel, text) + extra;
  const raw = await chatJson({ op: "extract", system: EXTRACT_SYSTEM, user, maxTokens: 4000, wantSchema: true, timeoutMs });
  let parsed = ExtractionSchema.safeParse(safeJson(raw));
  if (!parsed.success) {
    // json_object 경로에서 잦다 → 오류를 붙여 1회 재시도
    const raw2 = await chatJson({
      op: "extract (재시도: 스키마 오류)",
      system: EXTRACT_SYSTEM,
      user: user + `\n\n직전 출력이 JSON 스키마 검증에 실패했다: ${parsed.error.message.slice(0, 400)}\n스키마에 맞는 JSON만 다시 출력해라.`,
      maxTokens: 1600,
      wantSchema: true,
      timeoutMs,
    });
    parsed = ExtractionSchema.safeParse(safeJson(raw2));
    if (!parsed.success) throw qwenError("extract_invalid", "추출 결과가 스키마와 맞지 않습니다");
  }
  return parsed.data;
}
function safeJson(raw: string): unknown {
  try {
    return parseJson(raw);
  } catch {
    return null;
  }
}

// 긴 카톡을 한 번에 보내면 20초 안에 답이 안 온다 → 줄 단위로 나눠 병렬로 보내고 결과를 합친다.
export const CHUNK_CHARS = 15_000;

/** 줄 중간에서 자르지 않고 maxChars 이하 덩어리로 나눈다(한 줄이 더 길면 그 줄만 잘라 넣는다). */
export function splitChunks(text: string, maxChars = CHUNK_CHARS): string[] {
  if (text.length <= maxChars) return [text];
  const out: string[] = [];
  let cur = "";
  for (const line of text.split("\n")) {
    for (let i = 0; i < Math.max(line.length, 1); i += maxChars) {
      const piece = line.slice(i, i + maxChars);
      if (cur && cur.length + 1 + piece.length > maxChars) {
        out.push(cur);
        cur = piece;
      } else cur = cur ? `${cur}\n${piece}` : piece;
    }
  }
  if (cur.trim()) out.push(cur);
  return out;
}

const informative = (v: unknown) => v !== null && v !== undefined && v !== "unknown";
function firstInformative<T extends Record<string, unknown>>(objs: T[]): T {
  const out = { ...objs[0] };
  for (const k of Object.keys(out) as (keyof T)[]) out[k] = objs.map((o) => o[k]).find(informative) ?? objs[0][k];
  return out;
}

/** 덩어리별 추출 결과 합치기: 배열은 중복 없이 합치고, 단일 값은 처음 나온 의미 있는 값(null·unknown 아님)을 쓴다. */
export function mergeExtractions(list: Extraction[]): Extraction {
  if (list.length === 1) return list[0];
  const uniq = <T>(xs: T[], key: (x: T) => string) => [...new Map(xs.map((x) => [key(x), x])).values()];
  const most = list.reduce((a, b) => (b.requests.length > a.requests.length ? b : a));
  return {
    verification_type: most.verification_type,
    claimed_identity: firstInformative(list.map((e) => e.claimed_identity)),
    requests: uniq(list.flatMap((e) => e.requests), (r) => `${r.action}|${r.source_span}`),
    attendance: firstInformative(list.map((e) => e.attendance)),
    pressure_tactics: [...new Set(list.flatMap((e) => e.pressure_tactics))],
    channel_signals: firstInformative(list.map((e) => e.channel_signals)),
    payee: firstInformative(list.map((e) => e.payee)),
    provided_contacts: uniq(list.flatMap((e) => e.provided_contacts), (c) => `${c.kind}|${c.value}`),
  };
}

/** 0·1단계: 구조화 추출(길면 나눠서 병렬) → source_span 검증(한 덩어리일 때만 1회 재요청) → 코드 보정(guards). */
export async function extract(messages: Message[], text: string, timeoutMs = TIMEOUT): Promise<ExtractResult> {
  const warnings: string[] = [];
  const channel: Channel = messages[0]?.channel ?? "sms";
  if (normalize(text).length < 10) {
    return { extraction: ExtractionSchema.parse({ claimed_identity: {}, attendance: {}, channel_signals: {}, payee: {} }), valid: false, warnings: ["text_too_short"] };
  }
  const chunks = splitChunks(text);
  // ponytail: 덩어리 수만큼 동시에 호출한다(10만 자 → 7건). 429가 잦으면 동시 개수 제한을 둘 것.
  const settled = await Promise.allSettled(chunks.map((c) => extractOnce(channel, c, "", timeoutMs)));
  const ok = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
  if (ok.length === 0) throw (settled[0] as PromiseRejectedResult).reason;
  if (chunks.length > 1) warnings.push(`chunks:${chunks.length}`);
  if (ok.length < chunks.length) warnings.push(`chunk_failed:${chunks.length - ok.length}`);
  let ext = mergeExtractions(ok);
  const hadRequests = ext.requests.length > 0;

  const bad = [
    ...ext.requests.filter((r) => !spanOk(r.source_span, text)).map((r) => r.source_span),
    ...ext.provided_contacts.filter((c) => c.source_span && !spanOk(c.source_span, text)).map((c) => c.source_span),
  ];
  // 여러 덩어리면 재요청하지 않는다(전체를 다시 보내면 또 시간 초과) — 아래에서 틀린 인용만 버린다
  if (bad.length > 0 && chunks.length === 1) {
    try {
      const retry = await extractOnce(
        channel,
        text,
        `\n\n직전 출력의 source_span 중 원문에 글자 그대로 없는 것이 있었다: ${JSON.stringify(bad.slice(0, 5))}\n이 문자열 그대로 존재하는 인용으로 다시 뽑아라.`,
        timeoutMs,
      );
      ext = retry;
    } catch {
      warnings.push("span_retry_failed");
    }
  }
  const nReq = ext.requests.length;
  const nCon = ext.provided_contacts.length;
  ext.requests = ext.requests.filter((r) => spanOk(r.source_span, text));
  ext.provided_contacts = ext.provided_contacts.filter((c) => !c.source_span || spanOk(c.source_span, text));
  const dropped = nReq - ext.requests.length + (nCon - ext.provided_contacts.length);
  if (dropped > 0) warnings.push(`span_dropped:${dropped}`);

  let valid = true;
  if (hadRequests && ext.requests.length === 0 && ext.pressure_tactics.length === 0) valid = false;

  const g = guardExtraction(ext, text, channel);
  warnings.push(...g.notes);
  return { extraction: g.ext, valid, warnings };
}

// ── 2) 설명 (CLAUDE_2 3.4 — 주어진 근거 안에서만) ────────────────────────────
const EXPLAIN_SYSTEM = `너는 '절차대로'의 설명 작성기다. 판정은 이미 규칙 엔진이 끝냈다. 너는 주어진 근거만 써서
한국어로 설명한다.

절대 규칙:
1) 인용은 제공된 [e1]…[eN] 중에서만 고른다. 없는 번호를 쓰면 그 문장은 폐기된다.
2) 문장마다 최소 1개의 [eN]을 붙인다.
3) 제공된 근거에 없는 사실을 말하지 않는다. 모르면 "확인할 수 없습니다"라고 쓴다.
4) "안전합니다", "100% 사기입니다" 같은 단정은 금지. 공식 문구를 인용할 때만
   "공식 안내는 100% 보이스피싱이라고 밝힙니다"처럼 인용 형태로 쓴다.
5) 확인 전화번호를 상대가 알려준 번호로 안내하지 않는다. 공식 번호(112·1394·1332)만 쓴다.
6) 출력은 JSON 하나: {"headline": "...", "points": [{"point":"...","citations":["e1"]}],
   "next_steps": ["..."]}
7) points는 3~5개. 각 point는 한 문장(40자~120자). headline은 30자 이내.`;

const EXPLAIN_SCHEMA = {
  name: "explanation",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["headline", "points", "next_steps"],
    properties: {
      headline: { type: "string" },
      points: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["point", "citations"],
          properties: { point: { type: "string" }, citations: { type: "array", items: { type: "string" } } },
        },
      },
      next_steps: { type: "array", items: { type: "string" } },
    },
  },
};

const VERIFY_CHANNELS = `- 경찰 112 / 경찰청 전기통신금융사기 통합대응단 1394 / 금융감독원 1332 / KISA 118
- 상대가 알려준 번호·링크가 아니라 공식 홈페이지·대표번호로 직접 확인`;

// 설명 응답을 {headline, points, next_steps} 객체로 맞춘다.
// [12/10 qwen4-max] 객체를 배열로 감싸 [{headline, points}]로 줄 때가 있어 points가 있는 원소를 꺼낸다.
export function explainObject(v: unknown): Partial<Explanation> {
  if (Array.isArray(v)) {
    const hit = v.find((x) => x && typeof x === "object" && Array.isArray((x as { points?: unknown }).points));
    if (hit) return hit as Partial<Explanation>;
    // [12/10 qwen4-max] 발동 규칙 배열({id, because, citations}[])을 그대로 돌려줄 때가 있다(다시 물어도 같았다).
    // because는 rules.yaml의 검수된 문장이므로 그 문장과 근거 번호를 설명 문장으로 쓴다. 근거 번호 검증은 pipeline이 그대로 한다.
    const rows = v.filter((x) => x && typeof x === "object" && typeof (x as { because?: unknown }).because === "string") as { because: string; citations?: unknown }[];
    if (rows.length) return { points: rows.map((r) => ({ point: r.because, citations: Array.isArray(r.citations) ? r.citations.map(String) : [] })) } as Partial<Explanation>;
    return {};
  }
  return (v && typeof v === "object" ? v : {}) as Partial<Explanation>;
}

export function explainPoints(j: Partial<Explanation>): { point: string; citations: string[] }[] {
  if (!Array.isArray(j.points)) return [];
  return (j.points as unknown[])
    .map((p) =>
      // 모델이 {point, citations} 대신 "문장 [e2]" 문자열 배열로 줄 때도 받는다(qwen3.7-plus 실측)
      typeof p === "string"
        ? { point: p, citations: [] as string[] }
        : p && typeof (p as { point?: unknown }).point === "string"
          ? {
              point: (p as { point: string }).point,
              citations: Array.isArray((p as { citations?: unknown }).citations) ? ((p as { citations: unknown[] }).citations).map(String) : [],
            }
          : null,
    )
    .filter((p): p is { point: string; citations: string[] } => p !== null);
}

// [12/10 qwen4-max] 발동 규칙을 JSON 배열로 주면 그 배열을 그대로 답으로 되돌려 줄 때가 있어 글 줄로 준다.
function ruleLines(triggered: TriggeredRule[]): string {
  if (triggered.length === 0) return "- 없음";
  return triggered
    .map((t) => {
      return `- ${t.id} (${t.level}) ${t.title}: ${t.because}${t.citations.length ? ` [근거 ${t.citations.join(", ")}]` : ""}`;
    })
    .join("\n");
}

export async function explain(args: {
  label: Label;
  triggered: TriggeredRule[];
  extraction: Extraction;
  evidence: SearchResult[];
  timeoutMs?: number;
}): Promise<Explanation> {
  const reason = args.triggered.map((t) => `${t.id} ${t.title}`).join(", ") || "발동 규칙 없음";
  const ev = args.evidence.map((e) => `[e${e.e}] (${e.doc} / ${e.section || "-"}) ${e.quote.replace(/\s+/g, " ").slice(0, 500)}`).join("\n");
  const user = `[판정] ${args.label} — ${reason}
[발동 규칙]
${ruleLines(args.triggered)}
[추출 결과]
${JSON.stringify(args.extraction)}
[근거]
${ev}
[사용자가 지금 해야 할 확인 경로]
${VERIFY_CHANNELS}
위 내용으로 JSON을 출력해라.`;
  // [12/10 qwen4-max] json_object로는 입력의 규칙·근거 배열을 그대로 돌려줄 때가 있어 객체 스키마를 강제한다.
  const ask = () => chatJson({ op: "explain", system: EXPLAIN_SYSTEM, user, maxTokens: 1200, wantSchema: true, schema: EXPLAIN_SCHEMA, timeoutMs: args.timeoutMs });
  const raw = await ask();
  const j = explainObject(safeJson(raw));
  const points = explainPoints(j);
  if (points.length === 0) console.warn(`[qwen] explain: points 없음 — 응답 앞부분: ${raw.slice(0, 600).replace(/\s+/g, " ")}`);
  // 본문에 [eN]만 있고 citations 배열이 비어 있으면 본문에서 뽑는다
  for (const p of points) if (p.citations.length === 0) p.citations = [...p.point.matchAll(/\[e(\d+)\]/g)].map((m) => `e${m[1]}`);
  return {
    headline: String(j.headline ?? ""),
    points,
    next_steps: Array.isArray(j.next_steps) ? j.next_steps.map(String) : [],
  };
}
