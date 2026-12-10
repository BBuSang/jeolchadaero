// src/main.ts — Fastify 서버. 포트 8000 고정(프론트는 5173 → /api 프록시).
import "dotenv/config";
import Fastify from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import { registerRoutes } from "./api.ts";
import { closeAll, currentMode, ensureSession, resolveMode, seedMinsync, sweepSessions } from "./autorag.ts";
import { lazykatokStatus } from "./lazykatok.ts";
import { pathToFileURL } from "node:url";

export async function buildServer() {
  const app = Fastify({ logger: { redact: ["req.body", "*.text", "*.source_span"] } });
  await app.register(cors, { origin: ["http://localhost:5173", "http://127.0.0.1:5173"], credentials: false });
  await app.register(multipart, { limits: { fileSize: 2 * 1024 * 1024, files: 1 } });
  await registerRoutes(app);
  app.setErrorHandler((err, _req, reply) => {
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    reply.code(status).send({ code: (err as { code?: string }).code ?? "internal_error" });
  });
  return app;
}

const PORT = Number(process.env.PORT ?? 8000);

// [12/9] 예전 식 `file://${process.argv[1]}`는 Windows(C:…)·한글 경로에서 항상 false라 서버가 에러 없이 바로 꺼졌다.
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = await buildServer();
  await resolveMode();
  await lazykatokStatus(); // 시작 시 1회 캐시
  await seedMinsync(); // [12/9] 이미 받아 둔 minsync 재사용(현장에서 388MB를 다시 받지 않게)
  await ensureSession("_warmup", { reset: true }).catch(() => {}); // 첫 클릭 지연 제거
  // [12/9] 세션 정리: 시작 시 1회 + 10분마다 60분 넘게 안 쓴 세션 삭제(프론트의 DELETE가 빠져도 남지 않게)
  await sweepSessions();
  setInterval(() => void sweepSessions(), 10 * 60_000).unref();
  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.on(sig, () => {
      closeAll(); // 세션마다 띄운 autorag-mcp를 함께 내린다
      process.exit(0);
    });
  }
  await app.listen({ port: PORT, host: "0.0.0.0" });
  app.log.info(`autorag_mode=${currentMode()} port=${PORT}`);
}
