# 개발 환경 요구 사항 (팀원 공유용)

이 문서대로 맞추면 누구 PC에서든 같은 화면이 나옵니다. 마지막에 `npm run doctor`로 한 번에 점검합니다.

## 1. 버전

| 항목 | 버전 | 확인 명령 | 비고 |
|---|---|---|---|
| **Node.js** | **24 이상** (검증: 24.23.0) | `node -v` | `@autorag/librarian`이 Node 24를 요구합니다. 저장소 루트의 `.nvmrc`·`.node-version`이 24입니다 |
| npm | Node 24에 포함된 것 (검증: 11.21) | `npm -v` | |
| **AutoRAG** | `@autorag/librarian` **2.16.3 이상**, 전역 설치 | `autorag --version` | `autorag`(CLI)와 `autorag-mcp`(MCP 서버)가 함께 설치됩니다 |
| Git | 아무 최신 버전 | `git --version` | |
| OS | Windows 10/11 · macOS · Linux | | 카톡 불러오기(lazykatok)만 Apple Silicon Mac 전용(선택) |

npm 패키지 버전은 `backend/package-lock.json`, `frontend/package-lock.json`에 고정되어 있습니다(`npm install`이면 같은 버전이 깔립니다).

| 백엔드 주요 패키지 | 프론트 주요 패키지 |
|---|---|
| fastify 5 · @fastify/multipart · @fastify/cors · zod 4 · js-yaml · openai(Qwen 호환) · dotenv · tsx · typescript 5.9 | react 18 · react-dom 18 · vite 6 · @vitejs/plugin-react · typescript 5.9 |

## 2. 설치 순서

### ① Node 24로 전환

```bash
# nvm (macOS/Linux)            # nvm-windows                 # fnm (Windows/macOS)
nvm install 24 && nvm use 24    nvm install 24 && nvm use 24   fnm install 24 && fnm use 24
```

> **주의**: AutoRAG는 "지금 쓰는 Node" 아래에 전역 설치됩니다. Node 버전을 바꾼 뒤에 설치하세요.
> 백엔드도 **같은 Node 24로 실행**해야 AutoRAG CLI를 찾습니다(다르면 `.env`의 `AUTORAG_CLI`에 경로를 적습니다).

### ② AutoRAG 설치

```bash
npm i -g @autorag/librarian
autorag --version            # 2.16.3 이상
```

### ③ 저장소와 의존성

```bash
git clone https://github.com/BBuSang/jeolchadaero.git
cd jeolchadaero
cd backend  && npm install && cp .env.example .env && cd ..
cd frontend && npm install && cd ..
```

### ④ `backend/.env` 채우기

| 이름 | 값 |
|---|---|
| `QWEN_API_KEY` | 팀 공용 DashScope 키 (**커밋 금지** — `.env`는 `.gitignore`에 있습니다. 키는 메신저로 따로 받으세요) |
| `QWEN_BASE_URL` | `https://dashscope-intl.aliyuncs.com/compatible-mode/v1` (그대로) |
| `QWEN_MODEL` | `qwen3.7-plus` (그대로) |
| `QWEN_FALLBACK_MODELS` | `qwen3.8-flash,qwen3.8-max` — 기본 모델이 한도 초과(429)면 순서대로 넘어갑니다 |

**사용 가능한 모델** — 해커톤에서 호출 한도를 늘려 둔 모델만 쓰세요. 그 밖의 모델은 사람이 몰리면 막힐 수 있습니다.

| 종류 | 모델 |
|---|---|
| 텍스트 | `qwen4-max`, `qwen3.8-max`, `qwen3.8-flash`, `qwen3.7-plus`, `glm-5.4`, `glm-5.3`, `glm-5.3-prime`, `kimi-k3`, `deepseek-v4-pro`, `deepseek-v4.1-flash` |
| 임베딩 | `text-embedding-v4`, `qwen3.7-text-embedding` (현재 검색은 BM25라 임베딩을 쓰지 않습니다) |

### ⑤ 점검

```bash
cd backend
npm run doctor     # Node·AutoRAG·MCP·.env·모델·의존성 점검 (키 값은 출력하지 않음)
npm run smoke      # Qwen 실제 호출 1회 → {"ok":true} … qwen3.7-plus
npm test           # 단위 테스트 53건
```

## 3. 실행

터미널 두 개:

```bash
cd backend  && npm run dev     # :8000 — 로그에 autorag_mode=mcp 가 찍히면 준비 완료
cd frontend && npm run dev     # :5173 — 브라우저로 http://localhost:5173
```

- 백엔드는 시작할 때 지식팩을 한 번 색인하느라 **30초 안팎** 뒤에 포트를 엽니다. 그동안 화면은 "백엔드 연결 안 됨"이었다가 3초마다 다시 확인해 저절로 붙습니다.
- 처음 실행하는 PC는 AutoRAG가 색인 엔진(minsync, 수백 MB)을 내려받습니다. **해커톤 와이파이에서 처음 받지 말고 미리 한 번 실행**해 두세요. 받은 파일은 `backend/.tools/bin`에 캐시됩니다.

## 4. 자주 막히는 곳

| 증상 | 원인 · 해결 |
|---|---|
| `npm i -g @autorag/librarian`이 engines 오류 | Node 22 이하. ①부터 다시 |
| 헤더 배지가 "근거 검색 꺼짐" | AutoRAG CLI를 못 찾음 → `npm run doctor`. 백엔드를 다른 Node로 띄웠다면 `.env`에 `AUTORAG_CLI=<…>/@autorag/librarian/dist/cli/index.js` |
| 로그에 `mcp initialize timeout` | PC가 바쁠 때(다른 AutoRAG 앱의 색인 동기화 등). 해당 세션만 근거 없이 가고 다음 세션은 다시 시도합니다. 계속되면 다른 AutoRAG 앱을 닫고 재시작, 또는 `.env`에 `AUTORAG_MCP_MODE=off`(CLI 모드) |
| `Qwen 키·리전 확인 필요(401)` | 키와 `QWEN_BASE_URL` 리전이 다름 |
| `Qwen 호출 한도 초과` | 기본·대체 모델이 모두 429. `QWEN_FALLBACK_MODELS`에 위 목록의 다른 모델을 추가 |
| Windows에서 minsync 설치가 `Cannot connect to C:` | Git Bash의 tar가 먼저 잡힘 — 서버가 System32를 PATH 앞에 두도록 처리되어 있습니다. PowerShell에서 실행하면 확실합니다 |
| 포트 충돌 | 8000·5173을 쓰는 다른 프로그램 종료. 백엔드 포트는 `.env`의 `PORT` |
