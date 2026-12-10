// 화면 2 — 분석 화면 (CLAUDE_3 3.0~3.7). 블록은 위에서 아래로만 늘어난다.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CallPanel } from "./CallPanel.tsx";
import { maskText } from "./masking.ts";
import type { CallTrace, DontContact, Evidence, Message, UrlCheck } from "./types.ts";
import type { Stream } from "./useAnalysis.ts";

const CHANNEL: Record<string, string> = { sms: "문자", kakao: "카톡", email: "메일" };

const ACTION: Record<string, string> = {
  fund_transfer: "송금 요구",
  cash_handover: "현금 전달 요구",
  gift_card: "상품권 요구",
  app_install: "앱 설치 요구",
  app_delete: "앱 삭제 요구",
  remote_control: "원격제어 요구",
  credential_share: "인증번호·비밀번호 요구",
  personal_info_submit: "개인정보 요구",
  link_access: "링크 접속 요구",
  visit_place: "방문 요구",
  stay_place: "숙박·대기 요구",
  keep_on_call: "통화 유지 요구",
  isolation: "고립 유도",
  keep_secret: "비밀유지 요구",
};

const BADGE: Record<string, string> = {
  RED: "명백한 위험 신호",
  AMBER: "추가 확인 필요",
  NORMAL: "위험 신호 없음",
  UNDECIDABLE: "판단 불가",
};

const STEPS = [
  { name: "정리", running: "무엇을 요구하는지 뽑는 중" },
  { name: "근거 찾기", running: "AutoRAG가 공식 문서에서 찾는 중" },
  { name: "규칙 대조", running: "공식 절차와 비교하는 중" },
  { name: "판정", running: "근거 안에서 설명 쓰는 중" },
];

const ERROR_TEXT: Record<string, string> = {
  qwen_timeout: "설명 생성이 지연되었습니다. 결과 일부만 표시합니다.",
  qwen_not_configured: "Qwen 키가 설정되지 않아 요구 행동을 뽑지 못했습니다.",
};

const sec = (ms: number | null | undefined) => `${((ms ?? 0) / 1000).toFixed(1)}s`;
const eNums = (cites: string[]) => cites.map((c) => Number(String(c).replace(/\D/g, ""))).filter((n) => n > 0);

/* ---------- ① 원문 + 하이라이트 (3.4) ---------- */
function Highlighted({ text, requestSpans, contactSpans }: { text: string; requestSpans: string[]; contactSpans: string[] }) {
  const masked = maskText(text);
  const marks: (0 | 1 | 2)[] = new Array(masked.length).fill(0);
  const paint = (spans: string[], kind: 1 | 2) => {
    for (const sp of spans) {
      if (!sp) continue;
      let from = 0;
      for (;;) {
        const i = masked.indexOf(sp, from);
        if (i < 0) break; // 못 찾은 span은 무시
        for (let k = i; k < i + sp.length; k++) if (marks[k] === 0 || kind === 1) marks[k] = kind;
        from = i + sp.length;
      }
    }
  };
  paint(contactSpans, 2);
  paint(requestSpans, 1); // 요구 행동이 우선
  const runs: { kind: number; s: string }[] = [];
  for (let i = 0; i < masked.length; i++) {
    const last = runs[runs.length - 1];
    if (last && last.kind === marks[i]) last.s += masked[i];
    else runs.push({ kind: marks[i], s: masked[i] });
  }
  return (
    <p className="msg-text">
      {runs.map((r, i) =>
        r.kind === 0 ? <span key={i}>{r.s}</span> : <mark key={i} className={r.kind === 1 ? "hl-req" : "hl-contact"}>{r.s}</mark>,
      )}
    </p>
  );
}

/* ---------- 근거 패널 (3.3) — 오른쪽에 고정, 좁은 화면에서는 드로어 ---------- */
function EvidencePanel({ evidence, index, onMove, searchOff }: { evidence: Evidence[]; index: number | null; onMove: (i: number) => void; searchOff: boolean }) {
  useEffect(() => {
    if (index == null) return;
    const k = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") onMove(Math.max(0, index - 1));
      if (e.key === "ArrowRight") onMove(Math.min(evidence.length - 1, index + 1));
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [index, evidence.length, onMove]);
  const ev = index == null ? undefined : evidence[index];
  return (
    <section className="card evpanel">
      {evidence.length > 0 && (
        <div className="ev-tabs" role="group" aria-label="근거 번호">
          {evidence.map((x, i) => (
            <button key={x.e} aria-pressed={i === index} aria-label={`근거 ${x.e}`} className={`ev-tab appear ${i === index ? "on" : ""}`} onClick={() => onMove(i)}>
              {x.e}
            </button>
          ))}
        </div>
      )}
      {!ev ? (
        <p className="muted small ev-empty">
          {searchOff ? "근거 검색이 꺼져 있어 규칙만으로 판정했습니다." : evidence.length ? "번호를 누르면 근거 원문이 여기에 표시됩니다." : "판정의 근거가 여기에 표시됩니다."}
        </p>
      ) : (
        <div key={ev.e} className="appear">
          <div className="drawer-doc">{ev.doc}</div>
          {ev.section && <div className="drawer-section">{ev.section}</div>}
          {ev.method === "forced" && <span className="chip forced">규칙 출처</span>}
          <h3 className="ev-quote-title">근거 문장</h3>
          <blockquote className="quote">{cleanQuote(ev.quote)}</blockquote>
          <div className="drawer-meta">
            {ev.url && <span>출처: <code>{ev.url}</code></span>}
            <details>
              <summary>검색 정보</summary>
              <span>score {Number(ev.score ?? 0).toFixed(3)}</span>
              {ev.method && <span> · 검색 방식 {ev.method}</span>}
            </details>
          </div>
        </div>
      )}
    </section>
  );
}

// [12/10 시연 QA] 검색 조각이 md 그대로라 "####", "**", "> "와 내부 메모("우리 규칙에 쓰는 법")까지 근거 카드에 보였다.
function cleanQuote(q: string): string {
  const lines: string[] = [];
  for (const raw of q.split("\n")) {
    if (/^#{1,6}\s/.test(raw.trim()) && /우리 규칙|이 문서로 답할|출처·검증/.test(raw)) break; // 내부 메모부터는 자른다
    const t = raw.replace(/^\s*>\s?/, "").replace(/^#{1,6}\s+/, "").replace(/\*\*/g, "").replace(/`/g, "");
    lines.push(t);
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/* ---------- ④ 링크 검사 줄 (3.6) ---------- */
function UrlLine({ uc }: { uc: UrlCheck }) {
  const rank = { RED: 2, AMBER: 1, NONE: 0 } as const;
  const groups = new Map<string, { host: string; level: "RED" | "AMBER" | "NONE"; reasons: string[]; codes: string[] }>();
  for (const f of uc.findings) {
    const g = groups.get(f.url);
    if (!g) groups.set(f.url, { host: f.host, level: f.level, reasons: [f.reason], codes: [f.code] });
    else {
      if (rank[f.level] > rank[g.level]) g.level = f.level;
      if (!g.reasons.includes(f.reason)) g.reasons.push(f.reason);
      g.codes.push(f.code);
    }
  }
  const skipped = uc.network_skipped > 0 || uc.network_attempted === 0 || uc.warnings.includes("url_network_skipped");
  const unreachable = uc.findings.some((f) => f.code === "unreachable");
  // [12/10 QA] 일반 서비스(쿠팡·유튜브 등)를 "공식 도메인"이라 부르면 기관 주소로 오해한다 — 코드별로 이름을 나눈다.
  const label = (g: { level: string; codes: string[] }) =>
    g.level === "RED" ? "사칭 의심" : g.level === "AMBER" ? "확인 필요" : g.codes.includes("official_domain") ? "공식 도메인" : g.codes.includes("known_service") ? "일반 서비스" : g.codes.includes("official_band") ? "공공 대역" : "참고";
  return (
    <section className="card urlline appear">
      <div className="urlline-title">
        🔗 이 메시지의 링크 {groups.size}개 — 열지 않았습니다.{" "}
        {unreachable ? "응답을 받지 못해 주소만 대조했습니다." : skipped ? "주소만 대조했습니다." : ""}
      </div>
      <ul>
        {[...groups.values()].map((g) => (
          <li key={g.host + g.reasons.join()} className={`lvl-${g.level}`}>
            <span className="dot" /> <code className="host">{g.host}</code> <b>{label(g)}</b> <span className="muted">{g.reasons.join(" · ")}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Cite({ n, on, onClick }: { n: number; on: boolean; onClick: () => void }) {
  return (
    <button className={`ecite ${on ? "on" : ""}`} onClick={onClick} aria-label={`근거 ${n} 보기`}>
      {n}
    </button>
  );
}

function ContactIcon({ kind, value }: { kind?: string; value: string }) {
  const k = kind ?? (/^https?:|\.[a-z]{2,}/i.test(value) ? "url" : /\d{2,}-\d{2,}-\d{2,}/.test(value) && !/^0\d{1,2}-/.test(value) ? "account" : "phone");
  return <span aria-hidden>{k === "url" ? "🔗" : k === "account" ? "🏦" : k === "email" ? "✉" : "📞"}</span>;
}

/* ---------- 분석 화면 ---------- */
export function AnalysisView({
  stream,
  messages,
  attachmentNames,
  prepCalls,
  showCalls,
  onNew,
  onEdit,
}: {
  stream: Stream;
  messages: Message[];
  attachmentNames: string[];
  prepCalls: CallTrace[];
  showCalls: boolean;
  onNew: () => void;
  onEdit: () => void;
}) {
  const [now, setNow] = useState(Date.now());
  const [folded, setFolded] = useState(false);
  const [sel, setSel] = useState<number | null>(null); // 선택한 근거(stream.evidence 인덱스)
  const [tab, setTab] = useState<"ev" | "calls">("ev");
  const [sideOpen, setSideOpen] = useState(false); // 좁은 화면에서만 의미 있음(드로어)

  useEffect(() => {
    if (stream.phase !== "running") return;
    const t = window.setInterval(() => setNow(Date.now()), 100);
    return () => window.clearInterval(t);
  }, [stream.phase]);
  useEffect(() => setFolded(stream.phase === "done"), [stream.phase]);

  const elapsed = stream.totalMs ?? (stream.startedAt ? now - stream.startedAt : 0);
  const v = stream.verdict;
  const card = stream.card;
  const rules = v?.triggered_rules ?? [];
  const label = v?.verdict.label;
  const openE = (n: number) => {
    const i = stream.evidence.findIndex((x) => x.e === n);
    if (i >= 0) pick(i);
  };
  const idx = sel ?? (stream.evidence.length ? 0 : null);

  // 진행 중인 단계(스켈레톤이 도는 곳)로 스크롤, 끝나면 할 일 카드로. 사용자가 직접 스크롤하면 이번 분석 동안은 따라가지 않는다
  const runIdx = stream.steps.indexOf("run");
  // 단계에서 쓴 모델: 그 단계 Qwen 호출 중 마지막 것(429로 대체 모델로 넘어가면 바뀐 이름이 보인다)
  const modelOf = (op: string) => [...stream.calls].reverse().find((c) => c.kind === "qwen" && c.op.startsWith(op))?.request?.model as string | undefined;
  const stepModel = [modelOf("extract"), undefined, undefined, modelOf("explain")];
  const focusKey =
    stream.phase === "done" ? "end"
    : runIdx === 3 && v ? (label !== "UNDECIDABLE" ? "explain" : "verdict") // 판정 뒤 설명 스켈레톤은 배너 아래 카드에 있다
    : runIdx >= 0 ? `step${runIdx}`
    : null;
  const userScrolled = useRef(false);
  useEffect(() => {
    if (stream.phase !== "running") return;
    userScrolled.current = false;
    const stop = () => (userScrolled.current = true);
    const keys = (e: KeyboardEvent) => ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(e.key) && stop();
    window.addEventListener("wheel", stop, { passive: true });
    window.addEventListener("touchmove", stop, { passive: true });
    window.addEventListener("keydown", keys);
    return () => {
      window.removeEventListener("wheel", stop);
      window.removeEventListener("touchmove", stop);
      window.removeEventListener("keydown", keys);
    };
  }, [stream.phase]);
  useEffect(() => {
    if (!focusKey || userScrolled.current) return;
    const el = document.querySelector(`[data-focus="${focusKey}"]`);
    const smooth = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    const behavior = smooth ? "smooth" : "auto";
    if (focusKey === "end") {
      // 다 나오면 페이지 맨 아래로
      const t = window.setTimeout(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior }), 320);
      return () => window.clearTimeout(t);
    }
    // 높이 전환·접기(--dur-base .25s)가 끝나 레이아웃이 멈춘 뒤의 위치로 간다. 먼저 가면 접히면서 지나친다
    const t = window.setTimeout(() => el?.scrollIntoView({ behavior, block: "nearest" }), 320);
    return () => window.clearTimeout(t);
  }, [focusKey]);
  const selE = idx == null ? null : stream.evidence[idx]?.e;
  const pick = (i: number) => {
    setSel(i);
    setTab("ev");
    setSideOpen(true);
  };
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!sideOpen || !window.matchMedia("(max-width: 1199px)").matches) return; // 넓은 화면은 고정 패널이라 포커스를 옮기지 않는다
    const back = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const k = (e: KeyboardEvent) => e.key === "Escape" && setSideOpen(false);
    window.addEventListener("keydown", k);
    return () => {
      window.removeEventListener("keydown", k);
      back?.focus();
    };
  }, [sideOpen]);
  const reqSpans = useMemo(() => (stream.requests ?? []).map((r) => r.source_span), [stream.requests]);
  const contactSpans = useMemo(() => stream.contacts.map((c) => c.source_span), [stream.contacts]);
  const allCalls = useMemo(() => [...prepCalls, ...stream.calls], [prepCalls, stream.calls]);

  const right = (i: number): string => {
    const st = stream.steps[i];
    if (st === "skip") return i === 1 ? "건너뜀 · 근거 검색 꺼짐" : "건너뜀";
    if (st === "error") return "오류";
    if (st !== "done") return i === 1 && stream.evidence.length ? `근거 ${stream.evidence.length}건` : "";
    const t = sec(stream.stepMs[i]);
    if (i === 0) return `요구 ${stream.requests?.length ?? 0}건 · ${t}`;
    if (i === 1) return `근거 ${stream.evidence.length}건 · ${t}`;
    if (i === 2) return `${rules.length ? `규칙 ${rules.length}건` : "규칙 없음"} · ${t}`;
    return t;
  };

  const errText = stream.error ? (ERROR_TEXT[stream.error.code] ?? stream.error.message) : null;

  return (
    <div className="analysis">
      <p className="sr-only" aria-live="polite">
        {errText
          ? `오류: ${errText}`
          : v
            ? `판정: ${BADGE[label!]}. ${v.verdict.headline}`
            : stream.phase === "running"
              ? (STEPS[stream.steps.indexOf("run")]?.running ?? "분석 중")
              : ""}
      </p>
      {/* ---------- 왼쪽: ① 받은 메시지 ---------- */}
      <div className="col-left">
        <section className="card">
          <h3>내가 받은 메시지</h3>
          <div className="legend">
            <mark className="hl-req">요구 행동</mark> <mark className="hl-contact">상대가 준 연락처</mark>
          </div>
          {messages.map((m, i) => (
            <div key={i} className="msg">
              <span className={`chan chan-${m.channel}`}>{CHANNEL[m.channel]}</span>
              <Highlighted text={m.text} requestSpans={reqSpans} contactSpans={contactSpans} />
            </div>
          ))}
          {attachmentNames.length > 0 && (
            <p className="muted small">
              📎 {attachmentNames.join(", ")} — 첨부 파일을 분석합니다(원문 하이라이트는 붙여넣은 텍스트에만 표시).
            </p>
          )}
          <div className="left-actions">
            {showCalls && (
              <button
                className="btn narrow-only"
                onClick={() => {
                  setTab("calls");
                  setSideOpen(true);
                }}
              >
                API 호출 기록
              </button>
            )}
          </div>
        </section>
      </div>

      {/* ---------- 가운데: ② 진행 → ③ 판정 → ④ 설명 → ⑤ 연락 금지 → ⑥ 링크 → ⑦ 확인 방법 → ⑧ 메타 ---------- */}
      <div className="col-mid">
        <section className="card timeline">
          <header className="tl-title">
            <h3>분석 과정</h3>
            <span className="elapsed">
              {sec(elapsed)}
              {stream.phase === "running" && (
                <button className="link-btn tl-cancel" onClick={onEdit}>
                  취소
                </button>
              )}
            </span>
          </header>
          {folded && (
            <button className="tl-folded appear" onClick={() => setFolded(false)}>
              ✓ 4단계 · 근거 {stream.evidence.length}건 · {rules.length ? `규칙 ${rules.length}건` : "걸린 규칙 없음"} · {sec(stream.totalMs)} <u>펼치기</u>
            </button>
          )}
          {/* React 18: inert="" 문자열로 넘겨야 켜진다 (19로 올리면 inert={folded}) */}
          <div className={`fold ${folded ? "shut" : ""}`} {...(folded ? { inert: "" } : {})}>
            <div>
            <Grow>
            <ol className="steps">
              {STEPS.map((s, i) => (
                <li key={s.name} className={`step st-${stream.steps[i]}`} data-focus={`step${i}`}>
                  <div className="step-row">
                    <span className="step-dot" />
                    <b>
                      {i + 1}. {s.name}
                    </b>
                    <span className="step-desc">{stream.steps[i] === "run" ? s.running : ""}</span>
                    {stepModel[i] && <span className="step-model" title="이 단계에서 쓴 모델">{stepModel[i]}</span>}
                    <span className="step-right">{right(i)}</span>
                  </div>
                  <div className="step-body">
                    {i === 0 &&
                      (stream.requests ? (
                        stream.requests.length ? (
                          <div className="chips">
                            {stream.requests.map((r, k) => (
                              <span key={k} className="chip req appear" style={{ animationDelay: `${k * 60}ms` }}>
                                {ACTION[r.action] ?? "기타 요구"}
                              </span>
                            ))}
                          </div>
                        ) : (
                          stream.steps[0] === "done" && <p className="muted small">요구 행동을 찾지 못했습니다</p>
                        )
                      ) : (
                        stream.steps[0] === "run" && <Skeleton n={2} />
                      ))}
                    {i === 1 && (
                      <>
                        {stream.evidence.length === 0 && stream.steps[1] === "run" && <Skeleton n={2} />}
                        <ul className="ev-list">
                          {stream.evidence.map((e, k) => (
                            // 위 카드 뒤에서 하나씩 내려온다: 먼저 온 카드가 위(z-index 큼)
                            <li key={e.e} className="ev-drop" style={{ zIndex: stream.evidence.length - k, animationDelay: `${Math.min(k, 8) * 90}ms` }}>
                              <button type="button" className="ev-card" onClick={() => pick(k)}>
                                <span className={`ecite ${k === idx ? "on" : ""}`}>{e.e}</span>
                                <span className="ev-doc">{e.doc}</span>
                                {e.section && <span className="ev-sec">{e.section}</span>}
                                {e.method === "forced" && <span className="chip forced">규칙 출처</span>}
                                <span className="ev-quote">— {e.quote.split("\n").find((l) => l.trim()) ?? ""}</span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                    {i === 2 && rules.length > 0 && (
                      <div className="chips">
                        {rules.map((r) => (
                          <span key={r.id} className={`chip rule lvl-${r.level} appear`} title={`${r.id} · ${r.because}`}>
                            {r.title}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </li>
              ))}
            </ol>
            </Grow>
            </div>
          </div>
          {errText && <p className="err-line">⚠ {errText}</p>}
          {stream.phase === "done" && !card && (
            <div className="left-actions err-actions">
              <button className="btn primary" onClick={onEdit}>
                메시지 고쳐서 다시 분석
              </button>
              <button className="btn" onClick={onNew}>
                다른 메시지 분석하기
              </button>
            </div>
          )}
        </section>

        {/* ③ 판정 배너 */}
        {v && (
          <section className={`card banner lbl-${label} banner-in`} data-focus="verdict">
            <div className="badge-row">
              <span className={`badge lbl-${label}`}>{BADGE[label!]}</span>
              <h2>{v.verdict.headline}</h2>
            </div>
            <p className="summary">{v.verdict.summary}</p>
            {label === "NORMAL" && <p className="notice">이 결과는 안전을 보증하지 않습니다. 판단이 어려우면 공식 번호로 확인하세요.</p>}
            {label === "UNDECIDABLE" && (
              <p className="notice">
                상대가 무엇을 요구하는지(이체·앱 설치·출석 등)가 드러나는 메시지 전체를 넣어 다시 분석하거나, 112 · 1394 · 1332 · 118로 직접 확인하세요.
              </p>
            )}
            {rules.length > 0 && (
              <div className="chips">
                {rules.map((r) => (
                  <span key={r.id} className={`chip rule lvl-${r.level}`} title={`${r.id} · ${r.because}`}>
                    {r.title}
                    {eNums(r.citations).map((n) => (
                      <Cite key={n} n={n} on={n === selE} onClick={() => openE(n)} />
                    ))}
                  </span>
                ))}
              </div>
            )}
          </section>
        )}

        {/* ⑤ 이 번호로는 확인하지 마세요 */}
        {v && v.dont_contact.length > 0 && <DontContactBox items={v.dont_contact} />}

        {/* ⑥ 링크 검사 */}
        {card?.url_check && card.url_check.findings.length > 0 && <UrlLine uc={card.url_check} />}

        {/* ⑦ 이렇게 확인하세요 — 할 일이 설명보다 먼저 */}
        {card && (
          <section className="card nextcard appear" style={{ animationDelay: "80ms" }}>
            <h3>이렇게 확인하세요</h3>
            <ol className="next">
              {(card.next_steps ?? []).map((s, k) => (
                <li key={k}>{s}</li>
              ))}
            </ol>
          </section>
        )}

        {/* ④ 설명 — 할 일 다음, 궁금한 사람만 읽는다 */}
        {v && label !== "UNDECIDABLE" && (
          <section className="card" data-focus="explain">
            <h3>왜 이렇게 봤나요</h3>
            {!card ? (
              stream.steps[3] === "run" ? <Skeleton n={3} /> : <p className="muted small">설명을 기다리는 중</p>
            ) : card.explanations?.length ? (
              <ul className="explain">
                {card.explanations.map((x, k) => (
                  <li key={k} className="appear" style={{ animationDelay: `${k * 120}ms` }}>
                    {x.point.replace(/\s*\[e\d+\]/g, "").trim()}{" "}
                    {eNums(x.citations).map((n) => (
                      <Cite key={n} n={n} on={n === selE} onClick={() => openE(n)} />
                    ))}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted small">표시할 설명이 없습니다.</p>
            )}
          </section>
        )}

        {card && <p className="disclaimer">설명은 AI가 공식 문서 안에서 작성했지만 틀릴 수 있습니다. 인용 번호를 눌러 근거 원문을 확인하세요.</p>}
        {stream.phase === "done" && card && (
          <div className="nextcard-actions">
            <button className="btn" onClick={onEdit}>
              메시지 고치기
            </button>
            <button className="btn primary" onClick={onNew}>
              다른 메시지 분석하기
            </button>
          </div>
        )}

        {/* ⑧ 메타 */}
        {card && (
          <footer className="meta">
            <span className={`mode mode-${card.meta.autorag_mode}`}>
              {card.meta.autorag_mode === "mcp" ? "AutoRAG MCP 연결" : card.meta.autorag_mode === "cli" ? "AutoRAG CLI 연결" : "근거 검색 꺼짐"}
            </span>
            <span>{sec(card.meta.elapsed_ms)}</span>
            <span className="muted">{card.meta.qwen_model}</span>
            {card.meta.warnings?.length > 0 && <span className="muted small">경고: {card.meta.warnings.join(", ")}</span>}
          </footer>
        )}
      </div>

      {/* ---------- 오른쪽: 근거 | API 기록 ---------- */}
      <aside className={`col-side ${sideOpen ? "open" : ""}`} aria-label="근거와 API 호출 기록">
        <div className="side-tabs" role="group" aria-label="오른쪽 패널 보기">
          {showCalls ? (
            <>
              <button aria-pressed={tab === "ev"} className={tab === "ev" ? "on" : ""} onClick={() => setTab("ev")}>
                근거 {stream.evidence.length}
              </button>
              <button aria-pressed={tab === "calls"} className={tab === "calls" ? "on" : ""} onClick={() => setTab("calls")}>
                API 기록 {allCalls.length}
              </button>
            </>
          ) : (
            // 보기가 하나뿐이면 누를 것처럼 보이지 않게 제목으로
            <h3 className="side-title">근거 {stream.evidence.length}</h3>
          )}
          <button ref={closeRef} className="side-close narrow-only" onClick={() => setSideOpen(false)} aria-label="근거 패널 닫기">
            ✕
          </button>
        </div>
        {tab === "ev" || !showCalls ? (
          <EvidencePanel evidence={stream.evidence} index={idx} onMove={setSel} searchOff={stream.steps[1] === "skip"} />
        ) : (
          <CallPanel calls={allCalls} />
        )}
      </aside>
    </div>
  );
}

function DontContactBox({ items }: { items: DontContact[] }) {
  return (
    <section className="card warnbox appear" style={{ animationDelay: "80ms" }}>
      <h3>⚠ 이 번호로는 확인하지 마세요</h3>
      <ul>
        {items.map((d) => (
          <li key={d.value}>
            <ContactIcon kind={d.kind} value={d.value} /> <b className="dc-value">{d.value}</b> <span className="muted">({d.why})</span>
          </li>
        ))}
      </ul>
      <p>
        확인은 직접 거세요: <a href="tel:112">112</a>(경찰) · <a href="tel:1394">1394</a>(경찰청 통합대응단) · <a href="tel:1332">1332</a>(금융감독원)
      </p>
    </section>
  );
}

// 내용 높이를 재서 그 값으로 height를 옮긴다 — auto→auto는 CSS만으로 transition이 안 된다
function Grow({ children }: { children: ReactNode }) {
  const inner = useRef<HTMLDivElement>(null);
  const [h, setH] = useState<number>();
  useLayoutEffect(() => {
    const el = inner.current!;
    const ro = new ResizeObserver(() => setH(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div className="grow" style={{ height: h }}>
      <div ref={inner}>{children}</div>
    </div>
  );
}

function Skeleton({ n }: { n: number }) {
  return (
    <div className="skeleton" aria-hidden>
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="sk-bar" style={{ width: `${85 - i * 18}%` }} />
      ))}
    </div>
  );
}
