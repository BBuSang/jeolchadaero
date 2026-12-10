// src/schemas.ts — 나호성 담당. zod 스키마가 곧 계약이다(1.3 · CLAUDE_2 2장).
import { z } from "zod";

export const ACTIONS = [
  "fund_transfer", "cash_handover", "gift_card", "app_install", "app_delete", "remote_control",
  "credential_share", "personal_info_submit", "link_access", "visit_place", "stay_place",
  "keep_on_call", "isolation", "keep_secret", "other",
] as const;

export const PRESSURE = ["urgency", "secrecy", "threat_of_penalty", "isolation", "authority_claim"] as const;

export const OrgType = z.enum([
  "prosecution", "police", "fss", "bank", "card", "court", "delivery", "gov", "telco", "company", "none", "unknown", // company: 일반 회사·거래처(12/9, 3.5)
]);

export const RequestSchema = z.object({
  action: z.enum(ACTIONS).catch("other"), // 모르는 값은 other로 강등
  detail: z.string().default(""),
  target: z.string().nullable().default(null),
  deadline: z.string().nullable().default(null),
  source_span: z.string().default(""),
});

export const ExtractionSchema = z.object({
  verification_type: z.enum(["procedure", "identity", "transaction"]).default("identity"),
  claimed_identity: z.object({
    org_type: OrgType.default("unknown"),
    org_name_raw: z.string().nullable().default(null),
    staff_name: z.string().nullable().default(null),
    case_no: z.string().nullable().default(null),
    relation: z.enum(["family", "friend", "coworker", "institution", "none", "unknown"]).default("unknown"),
    prosecution_legacy: z.boolean().nullable().default(null),
  }),
  requests: z.array(RequestSchema).default([]),
  attendance: z.object({
    requested: z.boolean().nullable().default(null),
    method: z.enum(["written_notice", "phone", "sms", "messenger", "none", "unknown"]).default("unknown"),
    datetime: z.string().nullable().default(null),
    place_type: z.enum([
      "investigation_office", "police_station", "public_office", "hotel", "residence", "other", "unknown",
    ]).default("unknown"),
    negotiated: z.boolean().nullable().default(null), // null(언급 없음)과 false(일방통보)를 구분
  }),
  pressure_tactics: z.array(z.enum(PRESSURE)).default([]),
  channel_signals: z.object({
    new_number: z.boolean().nullable().default(null),
    profile_changed: z.boolean().nullable().default(null),
    cannot_call: z.boolean().nullable().default(null),
    sender_domain: z.string().nullable().default(null),
    sender_address: z.string().nullable().default(null),
  }),
  payee: z.object({
    holder_name: z.string().nullable().default(null),
    bank: z.string().nullable().default(null),
    account: z.string().nullable().default(null),
  }),
  provided_contacts: z
    .array(z.object({ kind: z.enum(["phone", "url", "account", "app", "address"]), value: z.string(), source_span: z.string().default("") }))
    .default([]),
});

export type Extraction = z.infer<typeof ExtractionSchema>;

/** strict 모드는 모든 object에 additionalProperties:false와 전체 required를 요구한다. */
function strictify(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(strictify);
  if (!node || typeof node !== "object") return node;
  const src = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (k === "properties" && v && typeof v === "object") {
      out.properties = Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([pk, pv]) => [pk, strictify(pv)]));
    } else {
      out[k] = strictify(v);
    }
  }
  if (out.type === "object" && out.properties) {
    out.additionalProperties = false;
    out.required = Object.keys(out.properties as Record<string, unknown>);
  }
  return out;
}

/** 1차 response_format(json_schema strict)에 넣을 JSON Schema. zod 4의 toJSONSchema를 쓴다. */
export function extractionJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(ExtractionSchema, { io: "input" }) as Record<string, unknown>;
  const { $schema: _drop, ...rest } = schema; // 엔드포인트에 따라 $schema가 방해가 된다
  return strictify(rest) as Record<string, unknown>;
}

export const AnalyzeInput = z.object({
  session_id: z.string(),
  messages: z.array(z.object({ channel: z.enum(["sms", "kakao", "email"]), text: z.string() })).default([]),
  attachments: z.array(z.string()).default([]),
  options: z
    .object({ skip_autorag: z.boolean().default(false), url_check: z.boolean().default(true) })
    .default({ skip_autorag: false, url_check: true }),
});
export const LazykatokImportInput = z.object({
  session_id: z.string(),
  chat_id: z.string(),
  since: z.string().optional(),
  target: z.enum(["upload", "corpus"]).default("upload"),
});
