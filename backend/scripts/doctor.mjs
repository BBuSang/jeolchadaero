// npm run doctor — 팀원 PC 설정 점검 (Node 버전이 낮아도 돌도록 순수 JS로 쓴다)
// 필수 항목이 하나라도 실패하면 exit 1. 키 값은 출력하지 않는다.
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..");
const ALLOWED = ["qwen4-max", "qwen3.8-max", "qwen3.8-flash", "qwen3.7-plus", "glm-5.4", "glm-5.3", "glm-5.3-prime", "kimi-k3", "deepseek-v4-pro", "deepseek-v4.1-flash"];
let failed = 0;
const ok = (m) => console.log(`  ✓ ${m}`);
const bad = (m, fix) => {
  failed += 1;
  console.log(`  ✗ ${m}${fix ? `\n      → ${fix}` : ""}`);
};
const warn = (m) => console.log(`  ! ${m}`);

console.log("[필수]");
const major = Number(process.versions.node.split(".")[0]);
major >= 24 ? ok(`Node.js ${process.version}`) : bad(`Node.js ${process.version} (24 이상 필요)`, "nvm install 24 && nvm use 24  (또는 fnm use 24)");

const bin = path.dirname(process.execPath);
const env = loadEnv(path.join(ROOT, ".env"));
const cli =
  (env.AUTORAG_CLI && existsSync(env.AUTORAG_CLI) && env.AUTORAG_CLI) ||
  [path.join(bin, "node_modules", "@autorag", "librarian", "dist", "cli", "index.js"), path.join(bin, "..", "lib", "node_modules", "@autorag", "librarian", "dist", "cli", "index.js")].find(existsSync);
if (!cli) bad("AutoRAG CLI(@autorag/librarian) 없음", "npm i -g @autorag/librarian  (Node 24로 전환한 뒤)");
else {
  try {
    const v = execFileSync(process.execPath, [cli, "--version"], { encoding: "utf8", timeout: 60_000, env: { ...process.env, AUTORAG_NO_UPDATE_CHECK: "1" } }).trim();
    ok(`AutoRAG CLI ${v.split("\n").pop()}`);
  } catch (e) {
    bad(`AutoRAG CLI 실행 실패: ${String(e.message).slice(0, 120)}`, "npm i -g @autorag/librarian 재설치");
  }
  const mcp = path.join(path.dirname(path.dirname(cli)), "mcp", "index.js");
  existsSync(mcp) ? ok("AutoRAG MCP 서버(autorag-mcp) 있음") : warn("autorag-mcp 없음 — CLI 모드로 동작(검색이 느림)");
}

if (!existsSync(path.join(ROOT, ".env"))) bad("backend/.env 없음", "cp .env.example .env 후 QWEN_API_KEY 입력");
else {
  env.QWEN_API_KEY ? ok("QWEN_API_KEY 설정됨") : bad("QWEN_API_KEY 비어 있음", "backend/.env에 키 입력");
  const model = env.QWEN_MODEL || "qwen3.7-plus";
  ALLOWED.includes(model) ? ok(`QWEN_MODEL=${model} (한도 확보 모델)`) : warn(`QWEN_MODEL=${model} — 한도 확보 목록 밖. 몰리면 막힐 수 있음`);
  for (const m of (env.QWEN_FALLBACK_MODELS || "").split(",").map((x) => x.trim()).filter(Boolean))
    if (!ALLOWED.includes(m)) warn(`대체 모델 ${m} — 한도 확보 목록 밖`);
}
existsSync(path.join(ROOT, "node_modules")) ? ok("backend 의존성 설치됨") : bad("backend/node_modules 없음", "cd backend && npm install");
existsSync(path.join(ROOT, "..", "frontend", "node_modules")) ? ok("frontend 의존성 설치됨") : bad("frontend/node_modules 없음", "cd frontend && npm install");

console.log("[참고]");
const minsync = process.platform === "win32" ? "minsync.exe" : "minsync";
existsSync(path.join(ROOT, ".tools", "bin", minsync))
  ? ok("minsync 캐시 있음(backend/.tools/bin)")
  : warn("minsync 캐시 없음 — 첫 세션 색인 때 내려받는다(수백 MB, 와이파이에 따라 수 분). 미리 한 번 npm run dev로 받아 두세요");
const plat = `${process.platform}-${os.arch()}`;
console.log(`  · 플랫폼 ${plat}${plat === "darwin-arm64" ? " (lazykatok 카톡 불러오기 사용 가능 기기)" : ""}`);

console.log(failed ? `\n필수 ${failed}개 실패` : "\n모두 통과 — cd backend && npm run dev, cd frontend && npm run dev");
process.exit(failed ? 1 : 0);

function loadEnv(file) {
  const out = {};
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}
