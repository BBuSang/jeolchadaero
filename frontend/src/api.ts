import type { CallTrace, Health, LkRoom, Message, ResultCard } from "./types.ts";

const BASE: string = import.meta.env.VITE_API_BASE ?? "";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    public detail?: string,
  ) {
    super(code);
  }
}

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { code?: string; detail?: string };
    throw new ApiError(res.status, body.code ?? `http_${res.status}`, body.detail);
  }
  return (await res.json()) as T;
}

export const api = {
  health: () => fetch(`${BASE}/api/health`).then((r) => json<Health>(r)),
  session: (session_id: string) =>
    fetch(`${BASE}/api/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_id }),
    }).then((r) => json<{ session_id: string; docs: number; indexed: boolean; mode: string; calls?: CallTrace[] }>(r)),
  upload: (session_id: string, file: File) => {
    const fd = new FormData();
    fd.append("session_id", session_id);
    fd.append("file", file, file.name);
    return fetch(`${BASE}/api/upload`, { method: "POST", body: fd }).then((r) =>
      json<{ file_id: string; filename: string; channel: string; chars: number; refresh: { status: string; mode: string; docs: number }; calls?: CallTrace[] }>(r),
    );
  },
  analyze: (session_id: string, messages: Message[], attachments: string[]) =>
    fetch(`${BASE}/api/analyze`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_id, messages, attachments, options: { skip_autorag: false } }),
    }).then((r) => json<{ job_id: string; session_id: string; accepted_at: string }>(r)),
  result: async (job_id: string): Promise<ResultCard | null> => {
    const r = await fetch(`${BASE}/api/result/${job_id}`);
    if (r.status !== 200) return null;
    const body = (await r.json()) as Partial<ResultCard>;
    return body.verdict ? (body as ResultCard) : null; // 202 {status:"running"}를 결과로 착각하지 않는다
  },
  streamUrl: (job_id: string) => `${BASE}/api/stream/${job_id}`,
  // (선택) lazykatok — Apple Silicon Mac
  lkInstall: () => fetch(`${BASE}/api/lazykatok/install`, { method: "POST" }).then((r) => json<{ installed: boolean; version: string; path: string }>(r)),
  lkPermissions: () => fetch(`${BASE}/api/lazykatok/permissions`, { method: "POST" }).then((r) => json<{ opened: boolean }>(r)),
  lkRooms: () => fetch(`${BASE}/api/lazykatok/rooms`, { method: "POST" }).then((r) => json<{ rooms: LkRoom[]; synced: boolean; took_ms: number }>(r)),
  lkImport: (session_id: string, chat_id: string, since: string) =>
    fetch(`${BASE}/api/lazykatok/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_id, chat_id, since }),
    }).then((r) =>
      json<{ file_id: string; filename: string; chars: number; messages: number; total_messages?: number; truncated?: boolean; refresh: { status: string; mode: string; docs: number }; calls?: CallTrace[] }>(r),
    ),
  deleteSession: (sid: string) => fetch(`${BASE}/api/session/${sid}`, { method: "DELETE", keepalive: true }),
};
