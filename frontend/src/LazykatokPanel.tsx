// 카톡 방 불러오기 (lazykatok, Apple Silicon Mac 전용)
// 없으면 한 번 묻고 백엔드가 고정 버전을 받아 설치 → 방 목록 → 방을 고르면 업로드처럼 세션에 넣는다.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, ApiError } from "./api.ts";
import type { Health, LkRoom, UploadChip } from "./types.ts";

type Step = "idle" | "confirm" | "installing" | "loading" | "rooms" | "range" | "importing" | "permission";

// 방을 고른 뒤 기간을 고른다. 대화가 길면 가져오기·분석이 오래 걸린다 → 최대 30일(서버도 30일로 자른다)
const RANGES = [
  { days: 1, t: "최근 1일" },
  { days: 3, t: "최근 3일" },
  { days: 7, t: "최근 7일" },
  { days: 30, t: "최근 30일" },
];
// 방 목록 필터(원래 있던 것): 이 기간 안에 대화한 방만 보여 준다
const FILTERS = [
  { days: 7, t: "최근 7일" },
  { days: 30, t: "최근 30일" },
  { days: 90, t: "최근 90일" },
  { days: 0, t: "전체 기간" },
];
/** 기간 시작 시각(ISO). 0이면 전체 기간 */
const sinceOf = (days: number) => (days ? new Date(Date.now() - days * 86_400_000) : new Date(0)).toISOString();

const ERR: Record<string, string> = {
  lazykatok_download_failed: "lazykatok을 받지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.",
  lazykatok_checksum_mismatch: "받은 파일의 체크섬이 맞지 않아 설치하지 않았습니다.",
  lazykatok_install_verify_failed: "설치한 lazykatok이 실행되지 않았습니다.",
  lazykatok_timeout: "카톡 데이터를 읽는 데 시간이 너무 걸립니다. 잠시 뒤 다시 시도해 주세요.",
  lazykatok_empty_range: "고른 기간에 메시지가 없습니다. 기간을 늘려 보세요.",
  lazykatok_chat_not_found: "그 방을 찾지 못했습니다.",
  lazykatok_unavailable: "lazykatok을 쓸 수 없는 상태입니다.",
};

/** 카톡 목록식 시간: 오늘 "오후 3:12", 어제 "어제", 올해 "12월 3일", 그 전 "2025. 12. 3." */
export function kakaoTime(iso: string | null, now = new Date()): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86_400_000);
  if (diff <= 0) return d.toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" });
  if (diff === 1) return "어제";
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}월 ${d.getDate()}일`;
  return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}.`;
}

const AVATAR_COLORS = ["#5b7cfa", "#f08c4a", "#3bb27a", "#d2557a", "#8a63d2", "#2fa3b8", "#c9a227", "#e05d5d"];
const colorOf = (key: string) => {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
};
const initial = (name: string) => Array.from(name.trim().replace(/^[\s\p{P}\p{S}]+/u, ""))[0] ?? "?";

/** 사진 대신 글자 아바타. 그룹방은 이름(쉼표로 이어진 멤버)에서 최대 4명을 작은 원으로 */
function Avatar({ room }: { room: LkRoom }) {
  if (room.chat_type === "group") {
    const members = room.chat_name.split(/,\s*/).filter(Boolean);
    const shown = (members.length > 1 ? members : [room.chat_name]).slice(0, 4);
    if (shown.length > 1)
      return (
        <span className={`lk-av group n${shown.length}`} aria-hidden>
          {shown.map((m, i) => (
            <span key={i} style={{ background: colorOf(m) }}>
              {initial(m)}
            </span>
          ))}
        </span>
      );
  }
  return (
    <span className={`lk-av ${room.chat_type === "group" ? "squircle" : ""}`} style={{ background: colorOf(room.chat_id) }} aria-hidden>
      {initial(room.chat_name)}
    </span>
  );
}

interface Props {
  health: Health | null;
  isMac: boolean;
  ensureSession: () => Promise<string>;
  onHealth: () => void;
  onImported: (chip: UploadChip) => void;
}

export function LazykatokPanel({ health, isMac, ensureSession, onHealth, onImported }: Props) {
  const [step, setStep] = useState<Step>("idle");
  const [rooms, setRooms] = useState<LkRoom[]>([]);
  const [filter, setFilter] = useState("");
  const [kind, setKind] = useState<LkRoom["chat_type"]>("direct");
  const [msg, setMsg] = useState<string | null>(null);
  const [days, setDays] = useState(7); // 방 목록 필터
  const [picked, setPicked] = useState<LkRoom | null>(null); // 기간을 고를 방

  const arm = health?.platform === "macos-arm64";
  const available = health?.lazykatok_available === true;
  const installable = health?.lazykatok_installable === true;
  const enabled = isMac && arm && (available || installable);

  const hint = !health
    ? "백엔드 연결 안 됨"
    : !isMac
      ? "Apple Silicon Mac 전용 기능입니다. 텍스트 붙여넣기나 파일 업로드를 이용해 주세요."
      : !arm
        ? "이 컴퓨터에서는 쓸 수 없습니다(Apple Silicon Mac 전용). 파일 업로드를 이용해 주세요."
        : !available && !installable
          ? "lazykatok이 실행되지 않습니다. 파일 업로드를 이용해 주세요."
          : null;

  const fail = (e: unknown) => {
    const code = e instanceof ApiError ? e.code : "network";
    if (code === "lazykatok_permission" || code === "lazykatok_source_failed") {
      setStep("permission");
      setMsg(e instanceof ApiError && e.detail ? e.detail : null);
      return;
    }
    setMsg(ERR[code] ?? `실패했습니다(${code})`);
    setStep(picked ? "range" : rooms.length ? "rooms" : "idle"); // 기간 고르다 실패하면 다른 기간을 고를 수 있게 그 화면에 남는다
  };

  const loadRooms = async () => {
    setStep("loading");
    setMsg(null);
    try {
      const r = await api.lkRooms();
      setRooms(r.rooms);
      if (!r.rooms.some((x) => x.chat_type === "direct") && r.rooms.length) setKind("group"); // 1:1이 없으면 그룹 탭부터
      setStep("rooms");
      if (!r.rooms.length) setMsg("불러올 수 있는 방이 없습니다.");
    } catch (e) {
      fail(e);
    }
  };

  const install = async () => {
    setStep("installing");
    setMsg(null);
    try {
      await api.lkInstall();
      onHealth();
      await loadRooms();
    } catch (e) {
      fail(e);
    }
  };

  const start = () => {
    setMsg(null);
    if (available && rooms.length) setStep("rooms"); // 한 번 불러온 목록은 다시 동기화하지 않고 바로 연다
    else if (available) void loadRooms();
    else setStep("confirm");
  };

  const importRoom = async (room: LkRoom, days: number) => {
    setStep("importing");
    setMsg(null);
    const key = `lk-${room.chat_id}-${Date.now()}`;
    try {
      const sid = await ensureSession();
      const since = sinceOf(days);
      const r = await api.lkImport(sid, room.chat_id, since);
      const label = RANGES.find((x) => x.days === days)?.t ?? "";
      onImported({
        key,
        file_id: r.file_id,
        filename: r.truncated
          ? `${room.chat_name} (${label} · 최근 ${r.messages.toLocaleString()}건 / 전체 ${r.total_messages?.toLocaleString()}건)`
          : `${room.chat_name} (${label} · ${r.messages.toLocaleString()}건)`,
        chars: r.chars,
        refreshMode: r.refresh?.status === "pending" ? "색인 중" : r.refresh?.status === "ok" ? r.refresh.mode.toUpperCase() : "색인 지연",
      });
      setStep("idle");
      setPicked(null);
      setFilter("");
    } catch (e) {
      fail(e);
    }
  };

  // 필터 기간 안에 메시지가 있는 방만 보여 준다(마지막 메시지가 기간 전이면 불러와도 0건이다)
  const hasSince = (r: LkRoom, since: string) => r.last_at !== null && new Date(r.last_at).toISOString() >= since;
  const inRange = rooms.filter((r) => !days || hasSince(r, sinceOf(days)));
  const filterLabel = FILTERS.find((r) => r.days === days)?.t ?? "";
  const counts = { direct: inRange.filter((r) => r.chat_type === "direct").length, group: inRange.filter((r) => r.chat_type === "group").length };
  const q = filter.trim().toLowerCase();
  const shown = inRange.filter((r) => r.chat_type === kind && (!q || r.chat_name.toLowerCase().includes(q)));

  const open = step !== "idle";
  const busy = step === "installing" || step === "loading" || step === "importing";
  const close = () => {
    if (busy) return; // 설치·동기화·불러오기 중에는 닫지 않는다
    setStep("idle");
    setPicked(null);
    setFilter("");
    setMsg(null);
  };
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeRef.current();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const title =
    step === "confirm" || step === "installing" ? "lazykatok 설치" : step === "permission" ? "권한이 필요합니다" : "카톡 방 불러오기";

  const body = (() => {
    switch (step) {
      case "confirm":
        return (
          <div className="lk-pad">
            <p>
              이 Mac에 lazykatok이 없습니다. <b>lazykatok v{health?.lazykatok_version}</b>을 GitHub 릴리스에서 받아(약 15MB) 체크섬을 확인한 뒤
              프로젝트 폴더(<code>backend/.tools/bin</code>)에 설치합니다.
            </p>
            <div className="lk-actions end">
              <button className="btn" onClick={close}>
                취소
              </button>
              <button className="btn primary" onClick={() => void install()}>
                설치하고 계속
              </button>
            </div>
          </div>
        );
      case "installing":
      case "loading":
        return (
          <div className="lk-pad lk-center">
            <span className="lk-spinner" aria-hidden />
            <p>{step === "installing" ? "lazykatok 설치 중… (처음 한 번만)" : "카톡 대화를 동기화하는 중… 처음에는 시간이 조금 걸립니다."}</p>
          </div>
        );
      case "permission":
        return (
          <div className="lk-pad">
            <p>
              카카오톡 데이터를 읽을 권한이 없습니다. <b>시스템 설정 → 개인정보 보호 및 보안 → 전체 디스크 접근 권한</b>에서{" "}
              <b>백엔드를 실행한 터미널 앱</b>을 허용한 뒤, 터미널을 다시 열어 백엔드를 재시작하세요. 카카오톡 Mac 앱이 설치·로그인되어 있어야 합니다.
            </p>
            {msg && <p className="muted small">상세: {msg}</p>}
            <div className="lk-actions end">
              <button className="btn" onClick={() => void api.lkPermissions().catch(() => {})}>
                권한 설정 열기
              </button>
              <button className="btn primary" onClick={() => void loadRooms()}>
                다시 시도
              </button>
            </div>
          </div>
        );
      case "range":
      case "importing":
        if (!picked) return null;
        return (
          <div className="lk-pad">
            <div className="lk-picked">
              <Avatar room={picked} />
              <span className="lk-main">
                <span className="lk-name">{picked.chat_name}</span>
                <span className="lk-sub">마지막 대화 {kakaoTime(picked.last_at)}</span>
              </span>
            </div>
            <p>
              {step === "importing"
                ? <><span className="lk-spinner sm" aria-hidden />대화를 불러오는 중…</>
                : hasSince(picked, sinceOf(RANGES[RANGES.length - 1].days))
                  ? "어느 기간의 대화를 불러올까요? 기간이 짧을수록 빨리 분석합니다."
                  : "최근 30일 동안 대화가 없어 불러올 수 없습니다."}
            </p>
            <div className="lk-range" role="group" aria-label="불러올 기간">
              {RANGES.map((r) => {
                const empty = !hasSince(picked, sinceOf(r.days)); // 이 기간엔 메시지가 없다
                return (
                  <button
                    key={r.days}
                    className="lk-pill"
                    disabled={step === "importing" || empty}
                    title={empty ? "이 기간에는 대화가 없습니다" : undefined}
                    onClick={() => void importRoom(picked, r.days)}
                  >
                    {r.t}
                  </button>
                );
              })}
            </div>
            <div className="lk-actions">
              <button
                className="btn"
                disabled={step === "importing"}
                onClick={() => {
                  setPicked(null);
                  setMsg(null);
                  setStep("rooms");
                }}
              >
                ← 다른 방 고르기
              </button>
            </div>
          </div>
        );
      default:
        return (
          <>
            <div className="lk-tabs" role="tablist" aria-label="채팅 종류">
              {(
                [
                  ["direct", "1:1 채팅"],
                  ["group", "그룹 채팅"],
                ] as const
              ).map(([k, t]) => (
                <button key={k} role="tab" aria-selected={kind === k} className={`lk-tab ${kind === k ? "on" : ""}`} onClick={() => setKind(k)}>
                  {t} <span className="lk-count">{counts[k]}</span>
                </button>
              ))}
            </div>
            <div className="lk-search">
              <input className="lk-filter" placeholder="🔍 방 이름 검색" value={filter} autoFocus onChange={(e) => setFilter(e.target.value)} />
              <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="기간">
                {FILTERS.map((r) => (
                  <option key={r.days} value={r.days}>
                    {r.t}
                  </option>
                ))}
              </select>
            </div>
            <ul className="lk-rooms">
              {shown.map((r) => (
                <li key={r.chat_id}>
                  <button
                    className="lk-room"
                    title={`${r.chat_name} — 눌러서 기간 고르기`}
                    onClick={() => {
                      setPicked(r);
                      setMsg(null);
                      setStep("range");
                    }}
                  >
                    <Avatar room={r} />
                    <span className="lk-main">
                      <span className="lk-name">{r.chat_name}</span>
                      <span className="lk-sub">{r.last_message ?? ""}</span>
                    </span>
                    <span className="lk-time">{kakaoTime(r.last_at)}</span>
                  </button>
                </li>
              ))}
              {!shown.length && (
                <li className="muted small lk-empty">
                  {q
                    ? `"${filter.trim()}"와 맞는 방이 없습니다`
                    : `${days ? `${filterLabel} 동안 대화한 ` : ""}${kind === "group" ? "그룹 채팅방" : "1:1 채팅방"}이 없습니다`}
                </li>
              )}
            </ul>
            <div className="lk-foot">
              <span className="muted small">
                {days ? `${filterLabel} 동안 대화한 방만 보입니다. ` : ""}방을 누르면 불러올 기간을 고릅니다.
              </span>
            </div>
          </>
        );
    }
  })();

  return (
    <div className="lk">
      <button className="btn" disabled={!enabled} title={hint ?? ""} onClick={start}>
        카톡 방 불러오기 (lazykatok)
      </button>
      {hint && (
        <p className="hint" role="note">
          {hint}
        </p>
      )}
      {!open && msg && (
        <p className="hint" role="alert">
          {msg}
        </p>
      )}

      {open &&
        createPortal(
          <div className="lk-overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
            <div className="lk-modal" role="dialog" aria-modal="true" aria-label={title}>
              <header className="lk-head">
                <h3>{title}</h3>
                <button className="lk-x" onClick={close} disabled={busy} aria-label="닫기">
                  ✕
                </button>
              </header>
              <div key={step} className="lk-step appear">
                {body}
              </div>
              {msg && step !== "permission" && (
                <p className="lk-msg" role="alert">
                  {msg}
                </p>
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
