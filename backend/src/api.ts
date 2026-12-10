// src/api.ts — /api/* 라우트 (계약: CLAUDE_1 1.3 — 키 이름을 바꾸지 않는다)
import { rm } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import { randomBytes } from "node:crypto";
import { closeSession, currentMode, ensureSession } from "./autorag.ts";
import { attach, cleanup, createJob, getJob, lastResult } from "./jobs.ts";
import { runPipeline } from "./pipeline.ts";
import { decodeText } from "./encoding.ts";
import { installLazykatok, LAZYKATOK_VERSION, lazykatokStatus, openPermissionSettings, platformTag, rooms, transcript } from "./lazykatok.ts";
import { AnalyzeInput, LazykatokImportInput } from "./schemas.ts";
import { channelOf, fixFilename, MAX_BODY_CHARS, saveUpload } from "./uploads.ts";
import { collectCalls } from "./trace.ts";
import { countCorpusDocs } from "./corpusInfo.ts";

export const SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function badRequest(reply: FastifyReply, code: string, status = 400) {
  return reply.code(status).send({ code });
}

export async function registerRoutes(app: FastifyInstance) {
  app.get("/api/health", async () => {
    const lk = await lazykatokStatus();
    return {
      ok: true,
      autorag_mode: currentMode(),
      corpus_docs: await countCorpusDocs(),
      qwen: process.env.QWEN_API_KEY ? "configured" : "not_configured",
      qwen_model: process.env.QWEN_MODEL || "qwen4-max",
      platform: platformTag(),
      lazykatok_available: lk.available,
      lazykatok_reason: lk.reason,
      // Apple Silicon Mac인데 아직 없으면 버튼으로 설치할 수 있다
      lazykatok_installable: lk.reason === "lazykatok_not_installed",
      lazykatok_version: LAZYKATOK_VERSION,
    };
  });

  app.post("/api/session", async (req, reply) => {
    const sid = (req.body as { session_id?: string } | undefined)?.session_id ?? "";
    if (!SESSION_ID.test(sid) || sid === "_warmup") return badRequest(reply, "bad_session_id");
    const { result: r, calls } = await collectCalls(() => ensureSession(sid));
    return { session_id: sid, docs: r.docs, indexed: r.indexed, mode: r.mode, calls };
  });

  app.delete("/api/session/:sid", async (req, reply) => {
    const { sid } = req.params as { sid: string };
    if (!SESSION_ID.test(sid) || sid === "_warmup") return badRequest(reply, "bad_session_id");
    closeSession(sid); // 상주 MCP 서버를 먼저 내려야 폴더가 잠기지 않는다
    await rm(path.join(process.cwd(), "sessions", sid), { recursive: true, force: true }).catch(() => {});
    return { deleted: true };
  });

  app.post("/api/upload", async (req, reply) => {
    let sid = "";
    let filename = "";
    let buf: Buffer | null = null;
    try {
      for await (const part of req.parts()) {
        if (part.type === "file") {
          filename = fixFilename(part.filename);
          buf = await part.toBuffer(); // limits.fileSize 초과 시 예외(413)
        } else if (part.fieldname === "session_id") {
          sid = String(part.value);
        }
      }
    } catch (e) {
      if ((e as { code?: string }).code === "FST_REQ_FILE_TOO_LARGE") return badRequest(reply, "upload_too_large", 413);
      throw e;
    }
    if (!SESSION_ID.test(sid)) return badRequest(reply, "bad_session_id");
    if (!buf || !filename) return badRequest(reply, "no_file");
    if (!/\.(txt|eml)$/i.test(filename)) return badRequest(reply, "unsupported_type", 415);
    const decoded = decodeText(buf);
    if (!decoded) return badRequest(reply, "upload_bad_encoding");
    const { result: saved, calls } = await collectCalls(async () => {
      await ensureSession(sid);
      return saveUpload(sid, filename, decoded.text, channelOf(filename));
    });
    req.log.info({ file_id: saved.file_id, chars: saved.chars, encoding: decoded.encoding }, "upload saved");
    return { ...saved, calls };
  });

  app.post("/api/analyze", async (req, reply) => {
    const parsed = AnalyzeInput.safeParse(req.body);
    if (!parsed.success || !SESSION_ID.test(parsed.data.session_id)) return badRequest(reply, "bad_request");
    const { session_id, messages, attachments, options } = parsed.data;
    const msgs = messages.filter((m) => m.text.trim());
    if (msgs.length === 0 && attachments.length === 0) return badRequest(reply, "empty_input");
    await ensureSession(session_id);
    cleanup();
    const job = createJob("j_" + randomBytes(3).toString("hex"));
    void runPipeline(job, session_id, msgs, attachments, options);
    const kst = new Date(Date.now() + 9 * 3_600_000).toISOString().replace(/\.\d+Z$/, "+09:00");
    return { job_id: job.id, session_id, accepted_at: kst };
  });

  // SSE — 버퍼를 처음부터 재생(늦게 접속해도 유실 없음). reply.hijack() + reply.raw로 직렬화를 피한다.
  app.get("/api/stream/:jobId", async (req, reply) => {
    const job = getJob((req.params as { jobId: string }).jobId);
    if (!job) return badRequest(reply, "job_not_found", 404);
    reply.hijack();
    const origin = req.headers.origin;
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      ...(origin && /^http:\/\/(localhost|127\.0\.0\.1):5173$/.test(origin) ? { "Access-Control-Allow-Origin": origin } : {}),
    });
    reply.raw.write(": connected\n\n");
    const ping = setInterval(() => reply.raw.write(": ping\n\n"), 15_000);
    const detach = attach(job, {
      write: (chunk) => reply.raw.write(chunk),
      end: () => {
        clearInterval(ping);
        reply.raw.end();
      },
    });
    req.raw.on("close", () => {
      clearInterval(ping);
      detach();
    });
  });

  app.get("/api/result/:jobId", async (req, reply) => {
    const job = getJob((req.params as { jobId: string }).jobId);
    if (!job) return badRequest(reply, "job_not_found", 404);
    const r = lastResult(job);
    if (!r) return reply.code(202).send({ status: "running" });
    return r;
  });

  // ── (선택) lazykatok — Apple Silicon macOS 전용. 없으면 install로 backend/.tools/bin에 받는다 ──
  const lkError = (reply: FastifyReply, e: unknown) => {
    const err = e as { code?: string; killed?: boolean; detail?: string };
    if (err.killed) return badRequest(reply, "lazykatok_timeout", 504);
    if (err.code === "lazykatok_permission" || err.code === "lazykatok_source_failed")
      return reply.code(409).send({ code: err.code, detail: err.detail });
    if (err.code === "lazykatok_empty_range" || err.code === "lazykatok_chat_not_found") return badRequest(reply, err.code);
    throw e;
  };

  app.post("/api/lazykatok/install", async (_req, reply) => {
    try {
      return await installLazykatok();
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === "not_macos_arm64") return badRequest(reply, code, 501);
      if (code?.startsWith("lazykatok_")) {
        console.error("[lazykatok] install failed:", (e as Error).message);
        return badRequest(reply, code, 502);
      }
      throw e;
    }
  });

  app.post("/api/lazykatok/permissions", async (_req, reply) => {
    const lk = await lazykatokStatus();
    if (!lk.available) return reply.code(501).send({ code: "lazykatok_unavailable", reason: lk.reason });
    await openPermissionSettings();
    return { opened: true };
  });

  app.post("/api/lazykatok/rooms", async (_req, reply) => {
    const lk = await lazykatokStatus();
    if (!lk.available) return reply.code(501).send({ code: "lazykatok_unavailable", reason: lk.reason });
    try {
      return await rooms();
    } catch (e) {
      return lkError(reply, e);
    }
  });

  app.post("/api/lazykatok/import", async (req, reply) => {
    const lk = await lazykatokStatus();
    if (!lk.available) return reply.code(501).send({ code: "lazykatok_unavailable", reason: lk.reason });
    const parsed = LazykatokImportInput.safeParse(req.body);
    if (!parsed.success || !SESSION_ID.test(parsed.data.session_id)) return badRequest(reply, "bad_request");
    const { session_id, chat_id } = parsed.data;
    // 기간은 최대 30일(1·3·7·30일 중 고른다). 그보다 이르거나 이상한 값이면 30일로 자른다 — 너무 크면 가져오기·분석이 시간 초과
    const floor = Date.now() - 30 * 86_400_000;
    const asked = Date.parse(parsed.data.since ?? new Date(Date.now() - 7 * 86_400_000).toISOString());
    const since = new Date(Number.isNaN(asked) ? floor : Math.max(asked, floor)).toISOString();
    try {
      const t = await transcript(chat_id, since, MAX_BODY_CHARS);
      await ensureSession(session_id);
      const saved = await saveUpload(session_id, `lazykatok_${chat_id}.txt`, t.text, "kakao", { waitRefresh: false });
      return { ...saved, messages: t.messages, total_messages: t.total_messages, truncated: t.messages < t.total_messages };
    } catch (e) {
      return lkError(reply, e);
    }
  });
}
