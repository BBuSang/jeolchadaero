// src/pipeline.ts — 0~4단계 오케스트레이션 (CLAUDE_1 1.4). 이벤트 순서는 프론트 계약(CLAUDE_3 3.0.4)이다.
//   stage0/1 start → (Qwen extract) → stage0/1 done → extraction
//   → stage2 (AutoRAG lite retrieve) → evidence × N → stage2 done
//   → stage3 (URL 검사 + 규칙 엔진 + 근거 강제 포함 evidence) → stage3 done → verdict
//   → stage4 (Qwen explain) → result → done
// 그리고 Qwen·AutoRAG 호출마다 `call` 이벤트(start/done/error)가 끼어든다(화면의 「API 호출 기록」).
import { readFile } from "node:fs/promises";
import path from "node:path";
import * as autorag from "./autorag.ts";
import { emit, type Job } from "./jobs.ts";
import { maskExtraction } from "./masking.ts";
import { explain, extract, usedModel, qwenTimeoutMs } from "./qwen.ts";
import { HEADLINES, evaluate, ruleById, summaryOf, verdictOf } from "./rules.ts";
import { scrubAssertion } from "./guards.ts";
import { ExtractionSchema, type Extraction } from "./schemas.ts";
import { runWithTrace } from "./trace.ts";
import type { CallTrace, DontContact, ExplanationPoint, Label, Message, ResultCard, SearchResult, TriggeredRule } from "./types.ts";
import { checkText, reportToJson, type UrlReport } from "./urlCheck.ts";
import { readAttachments } from "./uploads.ts";

export const ACTION_QUERY: Record<string, string> = {
  fund_transfer: "계좌 이체 송금 안전계좌",
  cash_handover: "현금 전달 수거 대면편취",
  gift_card: "상품권 핀번호 구매",
  app_install: "앱 설치 원격제어 악성앱",
  app_delete: "앱 삭제",
  remote_control: "원격제어 앱 설치",
  credential_share: "인증번호 OTP 비밀번호",
  personal_info_submit: "개인정보 신분증 제출",
  link_access: "링크 접속 URL 클릭",
  visit_place: "출석 방문 장소 출석요구",
  stay_place: "모텔 숙박 장소 이동 고립",
  keep_on_call: "통화 유지 전화 끊지 말라",
  isolation: "고립 가족에게 알리지 말라",
  keep_secret: "비밀 유지 발설 금지",
  other: "",
};

const STAGE_NAMES = ["유형 분류", "요구 행동 추출", "근거 검색", "규칙 대조", "판정·설명"];
const JOB_TIMEOUT_MS = Number(process.env.JOB_TIMEOUT_MS ?? 300_000); // [12/10] 큰 카톡 대화용으로 넉넉히(5분)
const CITE = /\[e(\d+)\]/g;
const normalize = (s: string) => s.replace(/​/g, "").replace(/\s+/g, " ").trim();

export interface AnalyzeOptions {
  skip_autorag: boolean;
  url_check: boolean;
}

export function buildQuery(ext: Extraction, text: string): string {
  return (
    [...ext.requests.map((r) => `${ACTION_QUERY[r.action] ?? ""} ${r.detail}`), ext.claimed_identity.org_name_raw ?? ""]
      .join(" ")
      .replace(/\s+/g, " ")
      .trim() || text.slice(0, 120)
  );
}

export function validateCitations(points: ExplanationPoint[], evidence: { e: number }[]) {
  const valid = new Set(evidence.map((ev) => ev.e));
  const kept: ExplanationPoint[] = [];
  let dropped = 0;
  for (const p of points) {
    const cits = p.citations.map((c) => Number(String(c).replace(/[^\d]/g, ""))).filter((n) => valid.has(n));
    if (cits.length === 0) {
      dropped += 1;
      continue;
    }
    const text = p.point.replace(CITE, (m, n) => (valid.has(Number(n)) ? m : ""));
    kept.push({ point: text.replace(/\s{2,}/g, " ").trim(), citations: [...new Set(cits)].map((n) => `e${n}`) });
  }
  return { kept, dropped };
}

const BASE_STEPS: Record<Label, string[]> = {
  RED: [
    "지금 대화를 멈추고, 상대가 알려준 번호·링크·계좌로는 아무것도 확인하지 마세요.",
    "112(경찰) · 1394(경찰청 통합대응단) · 1332(금융감독원)로 직접 걸어 확인하세요.",
    "이미 돈을 보냈다면 즉시 112 또는 송금한 은행 고객센터에 지급정지를 요청하세요.",
  ],
  AMBER: [
    "상대가 알려준 번호가 아니라 기관·회사의 공식 대표번호나 공식 앱으로 직접 확인하세요.",
    "확인이 끝나기 전에는 송금·앱 설치·개인정보 제공을 미루세요.",
    "판단이 어려우면 112 · 1394 · 1332로 문의하세요.",
  ],
  NORMAL: ["이상하면 상대가 알려준 번호가 아니라 공식 번호(112 · 1394 · 1332)로 확인하세요."],
  UNDECIDABLE: ["요구 내용이 드러나는 메시지 전체를 넣어 다시 분석하거나, 112 · 1394 · 1332 · 118로 직접 확인하세요."],
};

function dontContactOf(ext: Extraction): DontContact[] {
  const WHY: Record<string, string> = {
    phone: "상대가 알려준 번호",
    url: "상대가 보낸 링크",
    account: "상대가 지정한 계좌",
    app: "상대가 설치하라는 앱",
    address: "상대가 알려준 주소",
  };
  const out: DontContact[] = [];
  const seen = new Set<string>();
  const add = (value: string | null, kind: string) => {
    if (!value) return;
    const k = value.replace(/\s/g, "");
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ value, why: WHY[kind] ?? "상대가 알려준 연락처", kind });
  };
  for (const c of ext.provided_contacts) add(c.value, c.kind);
  add(ext.payee.account, "account");
  return out;
}

// 근거 문서 원문 대조(quote_unverified) — .eml·업로드는 AutoRAG가 마크다운으로 바꿔 색인하므로 대조에서 뺀다(CLAUDE_2 6장)
const docCache = new Map<string, string>();
async function docText(name: string): Promise<string | null> {
  if (docCache.has(name)) return docCache.get(name)!;
  const root = path.join(process.cwd(), "corpus");
  for (const sub of ["01_official_procedures", "02_scam_patterns", "demo_records"]) {
    try {
      const t = await readFile(path.join(root, sub, name), "utf8");
      docCache.set(name, t);
      return t;
    } catch {
      /* 다음 */
    }
  }
  return null;
}
async function countUnverified(evidence: SearchResult[]): Promise<number> {
  let n = 0;
  for (const ev of evidence) {
    if (/\.eml$/i.test(ev.doc) || /^f_[0-9a-f]+_/.test(ev.doc)) continue;
    const t = await docText(ev.doc);
    if (!t) continue;
    const body = normalize(t.replace(/[#>*|`_-]/g, " "));
    const lines = ev.quote.split("\n").map((l) => normalize(l.replace(/[#>*|`_-]/g, " "))).filter((l) => l.length >= 12);
    if (lines.length && !lines.some((l) => body.includes(l.slice(0, 40)))) n += 1;
  }
  return n;
}

function emptyExtraction(): Extraction {
  return ExtractionSchema.parse({ claimed_identity: {}, attendance: {}, channel_signals: {}, payee: {} });
}

/** analyze 1건. 예외를 위로 던지지 않는다 — 실패하면 error 이벤트 + 부분 결과. */
export function runPipeline(job: Job, sessionId: string, messages: Message[], attachments: string[], options: AnalyzeOptions) {
  let getCalls: () => CallTrace[] = () => [];
  const traced = runWithTrace(
    (c) => emit(job, "call", c),
    () => pipeline(job, sessionId, messages, attachments, options, () => getCalls()),
  );
  getCalls = traced.calls;
  return traced.promise.catch((e) => {
    console.error("[pipeline] crashed:", (e as Error).message);
    emit(job, "error", { code: "internal_error", message: "분석 중 오류가 발생했습니다", stage: null });
    emit(job, "done", { job_id: job.id, total_ms: Date.now() - job.createdAt });
  });
}

async function pipeline(
  job: Job,
  sessionId: string,
  messagesIn: Message[],
  attachments: string[],
  options: AnalyzeOptions,
  calls: () => CallTrace[],
) {
  const t0 = Date.now();
  const deadline = t0 + JOB_TIMEOUT_MS;
  const t = () => Date.now() - t0;
  const warnings: string[] = [];
  const stage = (n: number, status: "start" | "done" | "skip", detail = "") =>
    emit(job, "stage", { stage: n, name: STAGE_NAMES[n], status, detail, t_ms: t() });

  // 0) 입력 합치기: 붙여넣은 메시지 + 이번 첨부 본문
  const att = await readAttachments(sessionId, attachments);
  const messages: Message[] = [...messagesIn.filter((m) => m.text.trim()), ...att.map(({ channel, text }) => ({ channel, text }))];
  const text = messages.map((m) => m.text).join("\n\n");
  console.log(`[pipeline] job=${job.id} messages=${messages.length} chars=${text.length}`); // 본문은 남기지 않는다

  let extraction: Extraction | null = null;
  let valid = false;
  let evidence: SearchResult[] = [];
  let triggered: TriggeredRule[] = [];
  let label: Label = "UNDECIDABLE";
  let dontContact: DontContact[] = [];
  let urlJson: unknown = undefined;
  let usedAutorag = false;

  const finish = (explanations: ExplanationPoint[], nextFromModel: string[]) => {
    const summary = summaryOf(label, triggered);
    const next = [...BASE_STEPS[label], ...nextFromModel]
      .map((s) => scrubAssertion(s.replace(/\s*\[e\d+\]/g, "")).text.trim())
      .filter((s, i, a) => s && a.indexOf(s) === i)
      .slice(0, 6);
    const card: ResultCard = {
      job_id: job.id,
      verdict: { label, headline: HEADLINES[label], summary },
      extraction: extraction ? maskExtraction(extraction) : null,
      triggered_rules: triggered,
      explanations,
      evidence,
      dont_contact: dontContact,
      ...(urlJson ? { url_check: urlJson } : {}),
      next_steps: next,
      meta: {
        used_autorag: usedAutorag,
        autorag_mode: autorag.currentMode(),
        qwen_model: usedModel(),
        elapsed_ms: t(),
        warnings,
        calls: calls().map(({ status: _s, ...c }) => c),
      },
    };
    emit(job, "result", card);
    emit(job, "done", { job_id: job.id, total_ms: t() });
  };

  const undecidable = () => {
    label = "UNDECIDABLE";
    emit(job, "verdict", { verdict: { label, headline: HEADLINES[label], summary: summaryOf(label, []) }, triggered_rules: [], dont_contact: [] });
    stage(2, "skip", "판단 불가");
    stage(3, "skip", "판단 불가");
    stage(4, "skip", "판단 불가");
    finish([], []);
  };

  // ── stage 0+1: Qwen 추출 ──
  stage(0, "start");
  stage(1, "start");
  try {
    const r = await extract(messages, text);
    extraction = r.extraction;
    valid = r.valid;
    warnings.push(...r.warnings);
  } catch (e) {
    const code = (e as { code?: string }).code ?? "qwen_error";
    const message =
      code === "qwen_not_configured" ? "Qwen 키가 설정되지 않아 요구 행동을 뽑지 못했습니다." : (e as Error).message || "요구 행동 추출 실패";
    emit(job, "error", { code, message, stage: 1 });
    warnings.push(code);
    stage(0, "done");
    stage(1, "done", "추출 실패");
    extraction = null;
    return undecidable();
  }
  stage(0, "done", extraction.verification_type);
  stage(1, "done", `요구 ${extraction.requests.length}건`);
  emit(job, "extraction", maskExtraction(extraction));
  if (!valid) return undecidable();

  // ── stage 2: AutoRAG 근거 검색 ──
  if (options.skip_autorag) {
    stage(2, "skip", "평가: Qwen 단독");
  } else if (autorag.currentMode() === "off") {
    stage(2, "skip", "근거 검색 꺼짐");
    warnings.push("autorag_off");
  } else {
    stage(2, "start");
    const query = buildQuery(extraction, text);
    evidence = await autorag.search(sessionId, query, 6, attachments);
    usedAutorag = true;
    for (const ev of evidence) emit(job, "evidence", ev);
    if (evidence.length === 0) warnings.push("autorag_no_results");
    stage(2, "done", `근거 ${evidence.length}건`);
  }

  // ── stage 3: URL 검사 + 규칙 대조 + 근거 강제 포함 ──
  stage(3, "start");
  let urlReport: UrlReport | null = null;
  if (options.url_check) {
    try {
      urlReport = await checkText(text, { network: process.env.URL_CHECK_NETWORK !== "0", timeoutMs: 2000 });
      if (urlReport.urls.length > 0) {
        urlJson = reportToJson(urlReport);
        warnings.push(...urlReport.warnings.filter((w) => /^url_limit|^url_network_skipped|^unreachable/.test(w)));
        console.log(`[url] ${urlReport.findings.map((f) => `${f.host}:${f.code}`).join(" ")}`); // 호스트·코드만
      }
    } catch {
      warnings.push("url_check_error");
    }
  }
  // 카톡만 온 대화는 친구·팀 링크가 흔하다 — 문자·메일이 하나라도 있으면 '모르는 발신' 맥락으로 본다
  const channel = messages.length > 0 && messages.every((m) => m.channel === "kakao") ? "kakao" : messages.some((m) => m.channel === "email") ? "email" : "sms";
  triggered = evaluate(extraction, text, evidence, urlReport, channel);
  label = verdictOf(triggered, extraction, valid, urlReport);

  // 1.5 근거 강제 포함 — 발동 규칙마다 출처 절이 evidence에 있어야 한다. skip_autorag(평가 단독 모드)면 끈다.
  for (const rule of triggered) {
    const c = ruleById(rule.id)?.citation;
    if (!c) continue;
    const needle = normalize(c.quote).slice(0, 24);
    let hits = evidence.filter(
      (ev) =>
        ev.doc === c.doc &&
        ((ev.section && (c.section.includes(ev.section) || ev.section.includes(c.section))) || normalize(ev.quote).includes(needle)),
    );
    if (hits.length === 0 && !options.skip_autorag) {
      const forced = await autorag.forceSection(sessionId, c.doc, c.section, c.quote);
      if (forced) {
        const ev: SearchResult = { e: evidence.length + 1, doc: c.doc, section: c.section, quote: forced.quote, score: 0, method: "forced", url: c.url ?? forced.url };
        evidence.push(ev);
        emit(job, "evidence", ev);
        hits = [ev];
      }
    }
    rule.citations = hits.map((h) => `e${h.e}`);
  }
  if (["RED", "AMBER"].includes(label)) dontContact = dontContactOf(extraction);
  const unverified = await countUnverified(evidence);
  if (unverified) warnings.push(`quote_unverified:${unverified}`);
  stage(3, "done", triggered.map((r) => r.id).join(" ") || "규칙 없음");
  emit(job, "verdict", { verdict: { label, headline: HEADLINES[label], summary: summaryOf(label, triggered) }, triggered_rules: triggered, dont_contact: dontContact });

  // ── stage 4: Qwen 설명 (근거가 있을 때만) ──
  if (evidence.length === 0) {
    stage(4, "skip", options.skip_autorag ? "근거 없음(단독 모드)" : "근거 없음");
    return finish([], []);
  }
  const remain = deadline - Date.now();
  if (remain < 4000) {
    warnings.push("job_timeout");
    stage(4, "skip", "시간 초과");
    return finish([], []);
  }
  stage(4, "start");
  try {
    const ex = await explain({ label, triggered, extraction, evidence, timeoutMs: Math.min(qwenTimeoutMs(), remain) });
    const { kept, dropped } = validateCitations(ex.points, evidence);
    if (dropped) warnings.push(`citations_dropped:${dropped}`);
    let scrubbed = 0;
    const points = (kept.length ? kept : [{ point: "제공된 근거만으로는 이 부분을 확인할 수 없습니다. [e1]", citations: ["e1"] }]).map((p) => {
      const s = scrubAssertion(p.point);
      if (s.changed) scrubbed += 1;
      return { ...p, point: s.text };
    });
    if (scrubbed) warnings.push(`assertion_scrubbed:${scrubbed}`);
    stage(4, "done", `설명 ${points.length}문장`);
    finish(points, ex.next_steps);
  } catch (e) {
    const code = (e as { code?: string }).code ?? "qwen_error";
    emit(job, "error", { code, message: code === "qwen_timeout" ? "설명 생성 시간 초과" : "설명 생성 실패", stage: 4 });
    warnings.push(code);
    stage(4, "done", "설명 실패");
    finish([], []);
  }
}
