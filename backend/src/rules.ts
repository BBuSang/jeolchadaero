// src/rules.ts — 규칙 엔진. 라벨은 여기서만 정한다(모델은 판정하지 않는다 — CLAUDE_2 0장 원칙 5).
// data/rules.yaml을 읽어 R1~R12·A1~A8·M1~M4를 순서대로 평가하고, U1·U2(링크 검사)는 맨 뒤에 붙인다.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { load } from "js-yaml";
import type { Extraction } from "./schemas.ts";
import type { Label, SearchResult, TriggeredRule } from "./types.ts";
import { ruleHits, type UrlReport } from "./urlCheck.ts";

export type { Label, TriggeredRule };

type Cond = Record<string, unknown>;
export interface RuleDef {
  id: string;
  level: "RED" | "AMBER";
  title: string;
  when: Cond;
  or_when?: Cond;
  because: string;
  citation: { doc: string; section: string; quote: string; url?: string };
}

const RULES_PATH = path.join(process.cwd(), "data", "rules.yaml");
let cache: RuleDef[] | null = null;
export function rules(): RuleDef[] {
  if (!cache) cache = (load(readFileSync(RULES_PATH, "utf8")) as { rules: RuleDef[] }).rules;
  return cache;
}
export function ruleById(id: string): RuleDef | undefined {
  return rules().find((r) => r.id === id);
}

// ── 의미론 (CLAUDE_2 4.1) ────────────────────────────────────────────────
const strip = (s: string) => s.replace(/\s|\(주\)|㈜|주식회사/g, "");
const WRITTEN = /출석요구서|서면|등기|우편/;
const NEG = /않|없[이었습다는]|안 /;
export const noWrittenNoticeMentioned = (text: string) => !text.split(/[.?!\n]/).some((s) => WRITTEN.test(s) && !NEG.test(s));

function payeeHolderDiffers(ext: Extraction): boolean {
  const holder = ext.payee.holder_name;
  const org = ext.claimed_identity.org_name_raw;
  if (!holder || !org) return false;
  const a = strip(holder);
  const b = strip(org);
  if (!a || !b) return false;
  return !(a.includes(b) || b.includes(a));
}

// 과거 기록(색인된 정상 기록) 안의 계좌와 지금 요구하는 계좌가 다른가 (M4). 근거로 검색된 과거 기록만 본다.
const ACCOUNT_RE = /(?<![\d-])\d{2,6}(?:-\d{2,8}){2,3}(?![\d-])/g;
const PHONE_SHAPE = /^0\d{1,2}-\d{3,4}-\d{4}$/;
const digits = (s: string) => s.replace(/\D/g, "");
let recordFiles: Map<string, string> | null = null;
function recordText(doc: string): string {
  if (!recordFiles) {
    recordFiles = new Map();
    const dir = path.join(process.cwd(), "corpus", "demo_records");
    try {
      for (const f of readdirSync(dir)) recordFiles.set(f, readFileSync(path.join(dir, f), "utf8"));
    } catch {
      /* 없음 */
    }
  }
  return recordFiles.get(doc) ?? "";
}
export function pastRecordConflict(ext: Extraction, text: string, evidence: SearchResult[]): boolean {
  const past = evidence.filter((e) => /_정상_/.test(e.doc) && !/^f_[0-9a-f]+_/.test(e.doc)); // 업로드(f_…)는 과거 기록이 아니다
  if (past.length === 0) return false;
  const pastAccounts = new Set<string>();
  for (const e of past) {
    const body = recordText(e.doc) || e.quote;
    for (const m of body.matchAll(ACCOUNT_RE)) if (!PHONE_SHAPE.test(m[0])) pastAccounts.add(digits(m[0]));
  }
  if (pastAccounts.size === 0) return false;
  const now = new Set<string>();
  if (ext.payee.account) now.add(digits(ext.payee.account));
  for (const m of text.matchAll(ACCOUNT_RE)) if (!PHONE_SHAPE.test(m[0])) now.add(digits(m[0]));
  if (now.size === 0) return false;
  return [...now].some((a) => a.length >= 6 && !pastAccounts.has(a));
}

interface Ctx {
  ext: Extraction;
  text: string;
  lower: string;
  evidence: SearchResult[];
}

function check(key: string, val: unknown, c: Ctx): boolean {
  const { ext, text, lower } = c;
  const list = Array.isArray(val) ? (val as string[]) : [];
  switch (key) {
    case "action_any":
      return ext.requests.some((r) => list.includes(r.action));
    case "or_place_type_any":
      return list.includes(ext.attendance.place_type);
    case "claimed_org_any":
      return list.includes(ext.claimed_identity.org_type);
    case "detail_contains_any": {
      const hay = ext.requests.map((r) => `${r.detail} ${r.target ?? ""}`).join(" ") + " " + text;
      return list.some((k) => hay.includes(k));
    }
    case "text_contains_any":
      return list.some((k) => lower.includes(k.toLowerCase()));
    case "text_matches_any": // 정규식(문장 형태가 중요한 조건 — 예: "집주인 계좌로")
      return list.some((k) => new RegExp(k).test(text));
    case "org_name_matches":
      return Boolean(ext.claimed_identity.org_name_raw && new RegExp(String(val)).test(ext.claimed_identity.org_name_raw));
    case "channel_cannot_call":
      return ext.channel_signals.cannot_call === true;
    case "payee_holder_differs_from_claim":
      return payeeHolderDiffers(ext) === val;
    case "payee_present":
      return Boolean(ext.payee.account || ext.payee.holder_name) === val;
    case "provided_contacts_kind_any":
      return ext.provided_contacts.some((p) => list.includes(p.kind));
    case "attendance_requested":
      return ext.attendance.requested === val;
    case "attendance_method_any":
      return ext.attendance.requested !== null && list.includes(ext.attendance.method);
    case "no_written_notice_mentioned":
      return noWrittenNoticeMentioned(text) === val;
    case "negotiated_false":
      return ext.attendance.negotiated === false;
    case "pressure_any":
      return ext.pressure_tactics.some((p) => list.includes(p));
    case "past_record_conflict":
      return pastRecordConflict(ext, text, c.evidence) === val;
    case "any_of":
      return (val as Cond[]).some((sub) => matches(sub, c));
    default:
      return false; // url_* 키는 U1·U2 전용(urlRules)
  }
}

function matches(when: Cond, c: Ctx): boolean {
  const keys = Object.keys(when);
  // R2: action_any와 or_place_type_any는 OR
  const hasOrPlace = keys.includes("or_place_type_any");
  for (const k of keys) {
    if (k === "or_place_type_any") continue;
    if (k === "action_any" && hasOrPlace) {
      if (!(check("action_any", when.action_any, c) || check("or_place_type_any", when.or_place_type_any, c))) return false;
      continue;
    }
    if (!check(k, when[k], c)) return false;
  }
  return true;
}

// ── U1·U2 (CLAUDE_2 5.6) ────────────────────────────────────────────────
export const URL_RULE_CODES: Record<"U1" | "U2", string[]> = {
  U1: ["lookalike_official", "userinfo_trick", "ip_literal", "executable_link", "attachment_header"],
  U2: ["short_url", "unofficial_domain", "install_path", "punycode_host", "service_lookalike"],
};

// [12/10 단톡방 오탐] '처음 보는 도메인'·'다른 주소로 넘어감'은 약한 신호다. 친구·팀 대화의 행사·도구 링크가 다 여기 걸렸다.
// 약한 신호만 있는 링크는 사칭·압박 같은 다른 사기 신호가 함께 있을 때만 규칙으로 쓴다.
const WEAK_URL_CODES = new Set(["unofficial_domain", "redirect_offsite"]);
const ORG_IMPERSONATION = new Set(["prosecution", "police", "fss", "bank", "card", "court", "delivery", "gov", "telco"]);
const LINK_GATED = new Set(["R1", "R4"]);

/** 링크·앱 설치 요구를 위험하게 만드는 '함께 있는 사기 신호'. 친구가 보낸 링크와 사칭 문자를 가른다. */
export function suspiciousContext(ext: Extraction, triggered: TriggeredRule[], unsolicited = false): boolean {
  // [12/10 팀 QA] 문자·메일로 온 '처음 보는 링크'는 그 자체가 스미싱 전형이다. 카톡(친구·팀 대화)만 다른 신호를 더 요구한다.
  if (unsolicited) return true;
  if (ORG_IMPERSONATION.has(ext.claimed_identity.org_type)) return true;
  if (ext.channel_signals.new_number === true || ext.channel_signals.cannot_call === true) return true;
  if (ext.pressure_tactics.some((p) => p === "threat_of_penalty" || p === "secrecy" || p === "isolation")) return true;
  // 링크·설치 규칙(R1·R4)을 빼고도 다른 규칙이 걸렸으면 사기 맥락이다(송금·인증번호 요구 등)
  return triggered.some((t) => !LINK_GATED.has(t.id) && t.id !== "U1" && t.id !== "U2");
}

/** 약한 신호(처음 보는 도메인·다른 주소로 넘어감)가 아닌 링크 위험 신호 */
export function riskyUrlHits(report: UrlReport | null | undefined) {
  return ruleHits(report).filter((h) => !WEAK_URL_CODES.has(h.code) || h.level === "RED");
}

export function urlRules(report: UrlReport | null | undefined, context = true): TriggeredRule[] {
  const hits = ruleHits(report).filter((h) => context || !WEAK_URL_CODES.has(h.code) || h.level === "RED");
  const out: TriggeredRule[] = [];
  for (const id of ["U1", "U2"] as const) {
    const mine = hits.filter(
      (h) =>
        URL_RULE_CODES[id].includes(h.code) ||
        (h.code === "redirect_offsite" && ((id === "U1" && h.level === "RED") || (id === "U2" && h.level === "AMBER"))),
    );
    if (mine.length === 0) continue;
    const def = ruleById(id);
    const because = mine.slice(0, 3).map((h) => `${h.host}: ${h.reason}`).join("; ");
    out.push({ id, level: id === "U1" ? "RED" : "AMBER", title: def?.title ?? id, because, citations: [] });
  }
  return out;
}

// ── 공개 함수 (CLAUDE_1 3장 시그니처) ──────────────────────────────────────
// [12/10 단톡방 통째 오탐] 긴 대화에서 키워드 조건(대출·미션·수수료·코인…)을 대화 전체에서 찾으면
// 사기 이야기를 나눈 다른 부분에 걸린다(1,350줄 → R10·R11·R12·A6·A8). 길면 요구 문장 앞뒤만 본다.
export const LONG_TEXT = 3000;
const WINDOW = 400;
export function scopeText(ext: Extraction, text: string): string {
  if (text.length <= LONG_TEXT) return text;
  const parts: string[] = [];
  for (const q of ext.requests) {
    const span = (q.source_span ?? "").trim();
    if (!span) continue;
    let at = text.indexOf(span);
    if (at < 0) at = text.indexOf(span.slice(0, 20));
    parts.push(at < 0 ? span : text.slice(Math.max(0, at - WINDOW), Math.min(text.length, at + span.length + WINDOW)));
  }
  return parts.join("\n…\n");
}

export function evaluate(ext: Extraction, text: string, evidence: SearchResult[] = [], urlReport: UrlReport | null = null, channel: "sms" | "kakao" | "email" = "sms"): TriggeredRule[] {
  const scoped = scopeText(ext, text);
  const c: Ctx = { ext, text: scoped, lower: scoped.toLowerCase(), evidence };
  const triggered: TriggeredRule[] = [];
  for (const r of rules()) {
    if (r.id === "U1" || r.id === "U2") continue;
    const hit = matches(r.when, c) || (r.or_when ? matches(r.or_when, c) : false);
    if (hit) triggered.push({ id: r.id, level: r.level, title: r.title, because: r.because, citations: [] });
  }
  // [12/10 단톡방 오탐] 링크 접속(R4)·앱 설치(R1) 요구는 그 자체로는 친구·행사 안내에도 흔하다.
  // 위험한 링크(단축 URL·사칭 도메인·설치 파일 등)이거나 사칭·압박 같은 다른 사기 신호가 함께 있을 때만 남긴다.
  // 앱 삭제·원격제어 요구는 그대로 R1이다.
  // 문자·메일 + 링크 접속 요구가 있을 때만 "모르는 발신" 맥락으로 본다(그냥 홈페이지 주소만 적힌 안내는 제외, NOR-36)
  const context = suspiciousContext(ext, triggered, channel !== "kakao" && ext.requests.some((q) => q.action === "link_access"));
  // 앱 설치(R1)는 문자·메일이라는 이유만으로 살리지 않는다 — 회사 공지 "V3 설치" 같은 정상 안내가 많다(12/10 QA QN-10)
  const appContext = suspiciousContext(ext, triggered);
  const risky = riskyUrlHits(urlReport).length > 0;
  const hardR1 = ext.requests.some((q) => q.action === "app_delete" || q.action === "remote_control") || /\.apk\b|원격|팀뷰어|애니데스크|anydesk|teamviewer/i.test(text);
  for (let i = triggered.length - 1; i >= 0; i--) {
    const t = triggered[i];
    if (t.id === "R4" && !context && !risky) triggered.splice(i, 1);
    else if (t.id === "R1" && !hardR1 && !appContext && !risky) triggered.splice(i, 1);
  }
  // R4가 이미 걸렸고 링크 검사 결과가 있으면 because에 링크 정보를 덧붙인다(R4를 새로 만들지 않는다).
  const r4 = triggered.find((t) => t.id === "R4");
  const firstHit = ruleHits(urlReport)[0];
  if (r4 && firstHit) r4.because += ` (링크: ${firstHit.host} — ${firstHit.reason})`;
  triggered.push(...urlRules(urlReport, context)); // U1·U2는 항상 맨 뒤
  return triggered;
}

export function verdictOf(triggered: TriggeredRule[], ext: Extraction | null, extractionValid = true, urlReport: UrlReport | null = null): Label {
  if (ext === null || !extractionValid) return "UNDECIDABLE";
  const urlSignal = ruleHits(urlReport).length > 0;
  if (
    triggered.length === 0 &&
    ext.requests.length === 0 &&
    ext.pressure_tactics.length === 0 &&
    ext.attendance.requested !== true &&
    !urlSignal
  ) {
    return "NORMAL";
  }
  if (triggered.some((r) => r.level === "RED")) return "RED";
  if (triggered.some((r) => r.level === "AMBER")) return "AMBER";
  return "NORMAL";
}

/** 발동 규칙의 출처 [문서, 절] — 근거 강제 포함(CLAUDE_1 1.5)에 쓴다. 순서는 triggered와 같다. */
export function requiredSections(triggered: TriggeredRule[]): [string, string][] {
  return triggered.map((t) => {
    const c = ruleById(t.id)?.citation;
    return c ? ([c.doc, c.section] as [string, string]) : (["", ""] as [string, string]);
  });
}

// ── 판정 문구 (CLAUDE_2 3.4 고정 headline) ────────────────────────────────
export const HEADLINES: Record<Label, string> = {
  RED: "명백한 위험 신호가 있습니다",
  AMBER: "추가 확인이 필요합니다",
  NORMAL: "지금까지 확인된 위험 신호는 없습니다",
  UNDECIDABLE: "판단에 필요한 정보가 부족합니다",
};

export function summaryOf(label: Label, triggered: TriggeredRule[]): string {
  // [12/10 QA] 제목과 같은 문장·면책 문구가 화면에 세 번 반복돼서 요약은 무엇을 봤는지만 말한다(면책은 화면 안내 한 곳).
  if (label === "NORMAL") return "상대가 요구하는 행동 중 공식 절차와 어긋나는 것을 찾지 못했습니다.";
  if (label === "UNDECIDABLE") return "상대가 무엇을 요구하는지 확인할 수 없어 판정을 내리지 않았습니다.";
  const top = triggered.filter((t) => t.level === label).slice(0, 2).map((t) => t.title);
  const rest = triggered.length - top.length;
  return `${top.join(", ")}${rest > 0 ? ` 외 ${rest}건` : ""}에 해당하는 요구가 있습니다.`;
}
