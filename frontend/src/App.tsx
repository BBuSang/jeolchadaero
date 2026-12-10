// 화면 1 — 입력 (CLAUDE_3 2장) + 화면 전환. 라우터 없이 view 상태로 바꾼다.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "./api.ts";
import { AnalysisView } from "./AnalysisView.tsx";
import { CallPanel } from "./CallPanel.tsx";
import type { CallTrace, Channel, Health, Message, UploadChip } from "./types.ts";
import { useAnalysis } from "./useAnalysis.ts";

const EXAMPLES: { label: string; channel: Channel; text: string }[] = [
  {
    label: "🔴 사기 예시",
    channel: "sms",
    text: "[공소청] 윤서진씨 본인 확인 요청. 귀하 명의 계좌가 성범죄 사건에 이용되어 구속영장이 발부되었습니다. 구속을 피하시려면 오늘 15시까지 안전계좌로 보유자금을 이체하셔야 합니다. 이 사실은 가족에게도 알리지 마십시오. 담당 이○○ 수사관 010-0110-4411",
  },
  {
    label: "🟡 애매 예시",
    channel: "sms",
    text: "안녕하세요, 의정부경찰서 지능범죄수사팀입니다. 귀하가 사기 사건 피의자로 입건되어 출석이 필요합니다. 다음 주 화요일 오전 10시까지 의정부경찰서로 나오시기 바랍니다. 담당 010-0110-3322",
  },
  {
    label: "⚪ 정상 예시",
    channel: "kakao",
    text: "20만원만 잠깐 빌려줄 수 있어? 다음 주 월요일에 바로 줄게. 우리은행 1002-000-000202 내 계좌야. 금요일까지는 괜찮아?",
  },
];

const CHANNELS: { v: Channel; t: string }[] = [
  { v: "sms", t: "문자" },
  { v: "kakao", t: "카톡" },
  { v: "email", t: "메일" },
];

const UPLOAD_ERR: Record<string, string> = {
  unsupported_type: ".txt(카톡 내보내기)·.eml(메일)만 올릴 수 있습니다",
  upload_too_large: "2MB 이하 파일만 올릴 수 있습니다",
  upload_bad_encoding: "글자 인코딩을 읽지 못했습니다",
};

type DeviceKind = "mac" | "windows" | "mobile" | "other";
function deviceKind(): DeviceKind {
  const ua = navigator.userAgent;
  const uaData = (navigator as unknown as { userAgentData?: { platform?: string } }).userAgentData;
  const platform = uaData?.platform ?? "";
  const isIPad = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua) || isIPad) return "mobile";
  if (platform === "macOS" || /Macintosh|Mac OS X/.test(ua)) return "mac";
  if (platform === "Windows" || /Windows/i.test(ua)) return "windows";
  return "other";
}

const newSid = () => "s_" + Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, "0")).join("");

export default function App() {
  const [view, setView] = useState<"input" | "analysis">("input");
  const [health, setHealth] = useState<Health | null>(null);
  const [healthErr, setHealthErr] = useState(false);
  const [sessionState, setSessionState] = useState<"none" | "preparing" | "ready" | "error">("none");
  const [prepCalls, setPrepCalls] = useState<CallTrace[]>([]);
  const [rows, setRows] = useState<Message[]>([{ channel: "sms", text: "" }]);
  const [uploads, setUploads] = useState<UploadChip[]>([]);
  const [sent, setSent] = useState<{ messages: Message[]; files: string[] }>({ messages: [], files: [] });
  const [drag, setDrag] = useState(false);
  const sid = useRef(newSid());
  const sessionPromise = useRef<Promise<string> | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const retryTimer = useRef<number | null>(null);
  const { state, start, reset } = useAnalysis();

  const addPrepCalls = useCallback((scope: string, calls: CallTrace[] | undefined) => {
    if (!calls?.length) return;
    setPrepCalls((prev) => [...prev, ...calls.map((c, i) => ({ ...c, id: prev.length + i + 1000, scope }))]);
  }, []);

  const ensureSession = useCallback((): Promise<string> => {
    if (!sessionPromise.current) {
      setSessionState("preparing");
      sessionPromise.current = api
        .session(sid.current)
        .then((r) => {
          setSessionState("ready");
          addPrepCalls("세션 준비", r.calls);
          return sid.current;
        })
        .catch((e) => {
          sessionPromise.current = null;
          setSessionState("error");
          throw e;
        });
    }
    return sessionPromise.current;
  }, [addPrepCalls]);

  const checkHealth = useCallback(() => {
    setHealthErr(false);
    api
      .health()
      .then((h) => {
        setHealth(h);
        ensureSession().catch(() => {});
      })
      .catch(() => {
        setHealth(null);
        setHealthErr(true);
        // 백엔드가 첫 색인(약 30초) 중이면 포트가 아직 안 열려 있다 — 3초마다 다시 본다
        if (retryTimer.current) window.clearTimeout(retryTimer.current);
        retryTimer.current = window.setTimeout(() => checkRef.current(), 3000);
      });
  }, [ensureSession]);
  const checkRef = useRef(checkHealth);
  checkRef.current = checkHealth;

  useEffect(() => {
    checkHealth();
    // 탭을 닫거나 새로고침하면 세션 삭제(놓쳐도 서버가 60분 뒤 지운다)
    const bye = () => void api.deleteSession(sid.current);
    window.addEventListener("pagehide", bye);
    return () => window.removeEventListener("pagehide", bye);
  }, [checkHealth]);

  const device = useMemo(deviceKind, []);
  const lkEnabled = device === "mac" && health?.lazykatok_available === true && health.platform === "macos-arm64";
  const lkHint = !health
    ? "백엔드 연결 안 됨"
    : device !== "mac"
      ? "Apple Silicon Mac 전용 기능입니다. 텍스트 붙여넣기나 파일 업로드를 이용해 주세요."
      : !lkEnabled
        ? "이 Mac에서는 lazykatok을 쓸 수 없습니다(미설치 또는 권한 없음). 파일 업로드를 이용해 주세요."
        : null;

  const upload = async (files: FileList | null) => {
    if (!files) return;
    for (const f of Array.from(files)) {
      const key = `${Date.now()}-${Math.random()}`;
      setUploads((u) => [...u, { key, filename: f.name }]);
      const update = (patch: Partial<UploadChip>) => setUploads((u) => u.map((x) => (x.key === key ? { ...x, ...patch } : x)));
      try {
        const s = await ensureSession();
        const r = await api.upload(s, f);
        addPrepCalls(`업로드 ${f.name}`, r.calls);
        update({ file_id: r.file_id, chars: r.chars, refreshMode: r.refresh?.status === "ok" ? r.refresh.mode.toUpperCase() : "색인 지연" });
      } catch (e) {
        const code = e instanceof ApiError ? e.code : "network";
        update({ error: UPLOAD_ERR[code] ?? `업로드 실패(${code})` });
      }
    }
  };

  const messages = rows.filter((r) => r.text.trim()).map((r) => ({ channel: r.channel, text: r.text.trim() }));
  const fileIds = uploads.filter((u) => u.file_id).map((u) => u.file_id!);
  const canAnalyze = !!health && (messages.length > 0 || fileIds.length > 0) && state.phase !== "running";

  const analyze = () => {
    if (!canAnalyze) return;
    setSent({ messages, files: uploads.filter((u) => u.file_id).map((u) => u.filename) });
    setView("analysis");
    void start(ensureSession(), messages, fileIds); // 이번에 올린 파일만 attachments로
  };

  const newAnalysis = () => {
    reset();
    setUploads([]);
    setRows([{ channel: "sms", text: "" }]);
    setView("input"); // 세션은 유지(연속 시연)
  };

  const modeBadge = !health
    ? { cls: "off", t: healthErr ? "백엔드 연결 안 됨" : "연결 확인 중" }
    : health.autorag_mode === "mcp"
      ? { cls: "on", t: "AutoRAG MCP 연결" }
      : health.autorag_mode === "cli"
        ? { cls: "on", t: "AutoRAG CLI 연결" }
        : { cls: "off", t: "근거 검색 꺼짐" };

  return (
    <div className="app">
      <header className="top">
        <div>
          <h1 onClick={() => state.phase !== "running" && newAnalysis()}>절차대로</h1>
          <p className="tagline">요구하는 행동을 공식 절차와 내 기록에 비추어 봅니다</p>
        </div>
        <div className="badges">
          <span className={`mode-badge ${modeBadge.cls}`}>{modeBadge.t}</span>
          {health && (
            <span className={`mode-badge ${health.qwen === "configured" ? "on" : "off"}`}>
              Qwen {health.qwen === "configured" ? (health.qwen_model ?? "") : "키 없음"}
            </span>
          )}
          {health && (
            <span className="mode-badge small">
              {sessionState === "preparing" ? "세션 색인 중…" : sessionState === "ready" ? `문서 ${health.corpus_docs}건` : sessionState === "error" ? "세션 오류" : ""}
            </span>
          )}
          {healthErr && (
            <button className="btn small" onClick={checkHealth}>
              재시도
            </button>
          )}
          <span className="stack">TypeScript · Fastify · AutoRAG Lite · Qwen</span>
        </div>
      </header>

      {view === "analysis" ? (
        <AnalysisView stream={state} messages={sent.messages} attachmentNames={sent.files} prepCalls={prepCalls} onNew={newAnalysis} />
      ) : (
        <main className="input-view">
          <section className="card">
            <div className="examples">
              {EXAMPLES.map((ex) => (
                <button key={ex.label} className="btn ex" onClick={() => setRows([{ channel: ex.channel, text: ex.text }])}>
                  {ex.label}
                </button>
              ))}
            </div>

            {rows.map((r, i) => (
              <div key={i} className="row">
                <div className="chan-select" role="radiogroup" aria-label="채널">
                  {CHANNELS.map((c) => (
                    <button
                      key={c.v}
                      role="radio"
                      aria-checked={r.channel === c.v}
                      className={`chan chan-${c.v} ${r.channel === c.v ? "on" : ""}`}
                      onClick={() => setRows((rs) => rs.map((x, k) => (k === i ? { ...x, channel: c.v } : x)))}
                    >
                      {c.t}
                    </button>
                  ))}
                  {rows.length > 1 && (
                    <button className="link-btn" onClick={() => setRows((rs) => rs.filter((_, k) => k !== i))}>
                      삭제
                    </button>
                  )}
                </div>
                <textarea
                  value={r.text}
                  placeholder="받은 문자·카톡·메일 내용을 붙여 넣으세요"
                  rows={4}
                  onChange={(e) => setRows((rs) => rs.map((x, k) => (k === i ? { ...x, text: e.target.value } : x)))}
                />
              </div>
            ))}
            {rows.length < 3 && (
              <button className="link-btn" onClick={() => setRows((rs) => [...rs, { channel: "kakao", text: "" }])}>
                + 메시지 추가
              </button>
            )}

            <div
              className={`drop ${drag ? "over" : ""}`}
              onClick={() => fileInput.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                setDrag(true);
              }}
              onDragLeave={() => setDrag(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDrag(false);
                void upload(e.dataTransfer.files);
              }}
            >
              📎 파일 올리기 — <b>.txt</b>(카카오톡 대화 내보내기) · <b>.eml</b>(메일). 끌어다 놓거나 누르세요.
              <input
                ref={fileInput}
                type="file"
                accept=".txt,.eml"
                multiple
                hidden
                onChange={(e) => {
                  void upload(e.target.files);
                  e.target.value = "";
                }}
              />
            </div>
            {uploads.length > 0 && (
              <div className="chips">
                {uploads.map((u) => (
                  <span key={u.key} className={`chip file ${u.error ? "bad" : ""}`}>
                    {u.filename} ·{" "}
                    {u.error
                      ? `${u.error} — 본문만으로 분석할 수 있습니다`
                      : u.file_id
                        ? `${u.chars?.toLocaleString()}자 · 색인 완료(${u.refreshMode})`
                        : "올리는 중…"}
                  </span>
                ))}
              </div>
            )}

            <div className="lk">
              <button className="btn" disabled={!lkEnabled} title={lkHint ?? ""}>
                카톡 방 불러오기 (lazykatok)
              </button>
              {lkHint && (
                <p className="hint" role="note">
                  {lkHint}
                </p>
              )}
            </div>

            <p className="pii">
              계좌번호·주민등록번호는 화면에 마스킹되어 표시되며, 서버에 저장하지 않습니다. 업로드한 대화는 이 세션이 끝나면 삭제됩니다.
            </p>

            <button className="btn primary big" disabled={!canAnalyze} onClick={analyze}>
              분석하기
            </button>
            <p className="hint">지금 상대와 통화 중이라면, 먼저 끊고 확인하세요.</p>
          </section>

          <CallPanel calls={prepCalls} title="API 호출 기록 (세션 준비·업로드)" compact />
          <p className="muted small footnote">예시 문장과 데모 파일은 모두 합성 데이터입니다. 이 서비스는 외부 기관으로 아무것도 자동 전송하지 않습니다.</p>
        </main>
      )}
    </div>
  );
}
