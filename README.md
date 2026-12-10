# 절차대로

> 요구하는 행동을 공식 절차와 내 기록에 비추어 봅니다.
> Build with Qwen AutoRAG Hackathon 2026

사칭하는 기관명과 수법은 계속 바뀌지만, **공식 절차와 내 기록은 바뀌지 않습니다.**
그래서 "알려진 사기와 닮았나"가 아니라 **"이 요구가 정상 절차에 있는가"**를 봅니다.

---

## 1. 해결할 문제

- 보이스피싱·스미싱 메시지는 기관명·말투·수법이 매달 바뀝니다. "사기 문장 데이터"와 닮았는지 보는 방식은 새 수법이 나오면 바로 놓칩니다.
- 하지만 **수사기관은 문자로 안전계좌 이체를 요구하지 않고**, **출석 요구는 일시·장소를 협의한다**(검사와 사법경찰관의 상호협력과 일반적 수사준칙 제19조)처럼 공식 절차는 바뀌지 않습니다. 지인의 계좌번호·거래처 청구 계좌처럼 **내 과거 기록**도 바뀌지 않습니다.
- 절차대로는 받은 문자·카톡·메일에서 **상대가 요구하는 행동**(송금·앱 설치·링크 접속·출석·비밀유지…)만 뽑아,
  ① 공식 절차 문서, ② 금감원·경찰청 공식 경보 문구, ③ 내 과거 기록과 대조하고, 그 근거 원문을 `[eN]`으로 붙여 보여 줍니다.
- 결과는 4가지뿐입니다: **명백한 위험 신호(RED) / 추가 확인 필요(AMBER) / 위험 신호 없음(NORMAL) / 판단 불가(UNDECIDABLE)**.
  "안전합니다"라고 말하지 않고, 상대가 준 번호 대신 112·1394·1332 같은 **독립 확인 경로**를 안내합니다.
- 메시지 속 링크는 **열지 않습니다**. 주소를 공식 도메인·일반 서비스 목록과 대조하고, 필요할 때만 본문 없이 헤더(HEAD)로 리다이렉트만 확인합니다.
  AI가 링크에 미리 들어가 보지 않습니다 — 접속 자체가 사기범에게 "반응하는 번호"라는 신호가 되고, 악성앱이 내려올 수 있기 때문입니다.

## 2. 사용 모델 · 기술

| 구분 | 무엇 | 어디에 |
|---|---|---|
| **LLM** | **Qwen** (`qwen4-max`, 한도 초과 시 `qwen3.8-max` → `qwen3.7-plus` 대체 · Alibaba Cloud DashScope OpenAI 호환 API) | 1단계 요구 행동 **구조화 추출**(JSON Schema 출력), 4단계 **근거 안에서만 설명** 작성 — `backend/src/qwen.ts` |
| **검색** | **AutoRAG** (`@autorag/librarian` 2.16 — AutoRAG Lite 색인 + `autorag-mcp` MCP 서버) | 2단계 근거 검색, 업로드 파일 색인 — `backend/src/autorag.ts`, `backend/src/autoragMcp.ts` |
| 판정 | 규칙 엔진 (`data/rules.yaml`, R1~R12 · A1~A8 · M1~M4 · U1·U2) | 3단계 — LLM이 판정하지 않고 규칙이 판정합니다 — `backend/src/rules.ts` · 추출 보정 `backend/src/guards.ts` |
| 카톡 가져오기 | [lazykatok](https://github.com/changeroa/lazykatok) CLI (Apple Silicon Mac 전용, 선택 기능) | 카톡 방을 고르고 기간(1/3/7/30일)을 정해 대화를 바로 가져옵니다 — `backend/src/lazykatok.ts` · `frontend/src/LazykatokPanel.tsx` |
| 백엔드 | Node.js 24 · TypeScript · Fastify 5 · zod · SSE | `backend/` |
| 프론트 | React 18 · Vite · TypeScript (라이브러리 추가 없음) | `frontend/` |

## 3. AutoRAG agent 사용 위치

AutoRAG는 **세션마다 격리된 작업 공간**(`backend/sessions/{session_id}`)에서 돌고, 백엔드는 `autorag-mcp` 서버를 **세션별로 상주**시킨 뒤
MCP(JSON-RPC over stdio)로 도구를 호출합니다. CLI는 MCP가 실패할 때의 폴백입니다.

| 시점 | AutoRAG 호출 | 코드 |
|---|---|---|
| 세션 시작 (`POST /api/session`) | `autorag lite init` → `autorag-mcp` 기동(`initialize`, `tools/list`) → **`autorag.refresh`** (지식팩 16문서 색인) | `autorag.ts` `ensureSession()` · `autoragMcp.ts` `connect()` |
| 파일 업로드 (`POST /api/upload`) | 카톡 `.txt`·메일 `.eml`을 세션 폴더에 저장 → **`autorag.refresh`** (내 기록으로 색인) | `uploads.ts` `saveUpload()` → `autorag.ts` `refresh()` |
| 분석 2단계 (`POST /api/analyze`) | 요구 행동별 질의로 **`autorag.search`** (BM25, topK) → 근거 `[e1]…[eN]` | `pipeline.ts` → `autorag.ts` `search()` |
| 분석 3단계 | 발동한 규칙이 요구하는 공식 문서 절을 근거에 강제 포함(`method: "forced"`, "규칙 출처") | `autorag.ts` `forceSection()` |
| 폴백 | MCP가 안 되면 `autorag lite retrieve --json`, 그것도 안 되면 `mode=off`(근거 없이 규칙만) | `autorag.ts` `cliRetrieve()` |

지식팩(`backend/corpus/`)은 공식 출처에서 확인한 원문 발췌(수사준칙 제19조, 금융위 보이스피싱 10계명, 금감원 소비자경보 22건·경찰청·통합대응단 공식 문구, KOTRA 결제계좌 변경 확인 절차, 은행·지자체 공지, 기관 확인 경로)와
합성 개인 기록(정상 가족·지인 대화, 은행·거래처 메일)입니다.
공식 문서 원본(PDF·웹 공지)은 `data/원문_*/`에 두고, 근거 카드에 보일 문장만 md로 옮겼습니다. 인용문은 원문과 띄어쓰기만 다르고 글자는 같습니다(`npm test`의 `corpus.test.ts`가 규칙 인용을 원문 md와 대조).

## 4. Qwen API · AutoRAG 호출을 화면에서 보기

분석 화면의 **「API 호출 기록」** 버튼을 누르면 오른쪽 패널의 「API 기록」 탭에 모든 호출이 실시간으로 쌓입니다(SSE `call` 이벤트).
이 패널은 처음부터 켜져 있고, 오른쪽 위 ⚙ 설정의 「API 호출 기록 보기」로 끄고 켤 수 있습니다(브라우저에 기억).

```
Qwen API  extract             qwen4-max    · format=json_schema · 토큰 812→164   3.21s
AutoRAG   MCP autorag.search  query="수사기관 안전계좌 이체 요구" → 6건            0.31s
AutoRAG   MCP autorag.search  query="…"                                           0.28s
Qwen API  explain             qwen4-max    · format=json_schema                   4.02s
```

- 각 줄을 누르면 **요청**(엔드포인트·모델·response_format·MCP 도구 이름·질의·topK)과 **응답 요약**(request_id·토큰 수·결과 수·상위 문서)이 펼쳐집니다.
- 입력 화면에는 세션 준비·업로드 때의 호출(`MCP initialize`, `MCP autorag.refresh`)이 보입니다.
- 서버 콘솔에도 `[call] qwen extract 3210ms`, `[call] autorag MCP autorag.search 310ms`가 찍힙니다.
- 원문 메시지 본문은 호출 기록에 싣지 않습니다(길이만 기록).

## 5. 실행 방법

### 준비물

> 팀원 PC 설정은 **[REQUIREMENTS.md](REQUIREMENTS.md)** 를 따르고 `cd backend && npm run doctor`로 점검합니다.

- **Node.js 24 이상** (`@autorag/librarian`의 요구 사항, `.nvmrc`)
- AutoRAG 전역 설치: `npm i -g @autorag/librarian`
- Qwen API 키 (DashScope, 키를 만든 리전과 같은 `QWEN_BASE_URL`)

### 백엔드 (포트 8000)

```bash
cd backend
npm install
cp .env.example .env        # QWEN_API_KEY 입력
npm run smoke               # Qwen 연결 확인 (선택)
npm run dev
```

시작 로그에 `autorag_mode=mcp`가 찍히면 준비 완료입니다(첫 기동은 색인 때문에 30초 안팎).

### 프론트엔드 (포트 5173)

```bash
cd frontend
npm install
npm run dev
```

브라우저에서 http://localhost:5173 → 「🔴 사기 예시」 → 「분석하기」.
업로드 시연용 파일은 `backend/demo/`에 있습니다(카톡 `.txt` 2개, 메일 `.eml` 3개, 모두 합성).

### 환경 변수 (`backend/.env`)

| 이름 | 설명 |
|---|---|
| `QWEN_API_KEY` | **필수** DashScope 키 |
| `QWEN_BASE_URL` | 기본 `https://dashscope-intl.aliyuncs.com/compatible-mode/v1` |
| `QWEN_MODEL` | 기본 `qwen4-max` |
| `QWEN_FALLBACK_MODELS` | 기본 `qwen3.8-max,qwen3.7-plus` — 한도 초과(429) 때 순서대로 대체 (해커톤 한도 확보 모델만) |
| `AUTORAG_CLI` | (선택) `autorag` CLI 경로. 비우면 node 옆 전역 설치를 찾습니다 |
| `AUTORAG_MCP_MODE` | (선택) `off`면 MCP 대신 CLI만 사용 |
| `URL_CHECK_NETWORK` | (선택) `0`이면 링크 검사에서 네트워크(HEAD)를 쓰지 않습니다 |
| `QWEN_TIMEOUT_MS` | (선택) Qwen 호출 한 번의 제한, 기본 120000(2분) — 큰 카톡 대화용으로 넉넉히 |
| `JOB_TIMEOUT_MS` | (선택) 분석 한 건 전체 제한, 기본 300000(5분) |
| `LAZYKATOK_BIN` | (선택) 이미 설치한 lazykatok 경로(Mac) |

### 테스트 · 평가

```bash
cd backend
npm run typecheck
npm test                                   # 단위 테스트 113건(링크 검사·추출 보정·규칙·근거 대조)
npx tsx eval/run_eval.ts --mode qwen       # Qwen 단독 (AutoRAG 끔)
npx tsx eval/run_eval.ts --mode qwen+rag   # Qwen + AutoRAG
npx tsx eval/run_eval.ts --report          # eval/results/report.md
```

평가셋은 라벨링된 109건(RED 38 / AMBER 27 / NORMAL 44)입니다. 리포트는 라벨 정확도, 규칙 재현율, 출처 인용 정확도,
**근거 제시율**(RED·AMBER 판정 중 근거를 댄 비율)을 Qwen 단독과 Qwen + AutoRAG로 나란히 보여 줍니다.

### 최근 결과 (2026-12-10, qwen4-max · Qwen + AutoRAG)

| 측정 | 결과 |
|---|---|
| 평가셋 109건 라벨 정확도 | **105 / 109 (96.3%)** |
| 출처 인용 정확도 · 근거 제시율 | 100% · 100% |
| 팀 QA 200건에서 놓쳤던 사기 15건 재현 | 15건 모두 경고(RED·AMBER) |
| 새 규칙 오탐 확인용 정상 메시지 9건 | 9건 모두 NORMAL |
| 실제 단톡방 1,350줄(사기 없음) 통째 분석 | NORMAL (16~20초) — 같은 대화에 사기 메시지를 섞으면 RED |

검색 방식 비교(103건): BM25 단독 93.2% · BM25 + 임베딩(text-embedding-v4) 92.2% · BM25 + SPLADE 90.3%.
판정은 규칙이 내리므로 방식 간 차이는 모두 Qwen 응답 시간 초과였고, 색인이 가장 빠른 BM25 단독을 씁니다.

아직 못 잡는 수법: 해외결제 승인 미끼 문자, 새 카톡 계정 지인의 송금 요구, 투자 리딩방 초대(입금 요구 전 단계).

## 6. 분석 파이프라인

```
입력(문자·카톡·메일, .txt/.eml 업로드)
 → 0·1 유형 분류 · 요구 행동 추출      Qwen (JSON Schema, source_span 검증, 코드 보정)
                                       1.5만 자가 넘는 카톡은 나눠서 병렬 추출 후 합침
 → 2   근거 검색                       AutoRAG MCP autorag.search → [eN]
 → 2.5 링크 검사                       비접촉: 공식 도메인 대조 → 필요할 때만 HEAD
 → 3   규칙 대조                       rules.yaml → RED / AMBER / NORMAL / 판단 불가
                                       3천 자가 넘는 대화는 요구 문장 앞뒤 400자만 키워드 조건에 씀
 → 4   판정·설명                       Qwen, 주어진 근거 안에서만 + 인용 검증
 → 결과 카드 (분류 · 근거 · 독립 확인 방법 · 이 번호로는 확인하지 마세요)
```

화면은 결과를 기다리지 않고 SSE 이벤트(`stage` → `extraction` → `evidence` → `verdict` → `result` → `done`, 그리고 `call`)를 받는 즉시 그립니다.
판정 배너는 설명보다 먼저 뜹니다.

## 7. 지키는 것

- "안전합니다"라고 말하지 않습니다. 위험 신호가 없을 때도 "안전을 보증하지 않습니다"를 함께 씁니다.
- 계좌번호·주민등록번호는 화면에서 마스킹합니다. 업로드한 대화는 세션이 끝나면(탭을 닫거나 60분 뒤) 삭제합니다.
- 메시지 속 링크를 열거나 클릭할 수 있게 만들지 않습니다. 상대가 준 번호를 "확인용"으로 안내하지 않습니다.
- 외부 기관으로 아무것도 자동 전송하지 않습니다.
- 예시 문장·데모 파일·개인 기록은 모두 합성 데이터입니다.

## 8. 폴더 구조

```
backend/
  src/        main·api(라우트·SSE) · pipeline(0~4단계) · qwen · guards(추출 보정) · autorag · autoragMcp · rules · urlCheck · uploads · eml · masking · trace · lazykatok
  data/       rules.yaml · extraction_schema.json
  corpus/     지식팩 (공식 절차 5 · 공식 경보·공지 5 · 합성 개인 기록 6)
  demo/       업로드 시연용 합성 파일
  eval/       eval_cases.jsonl(109건) · run_eval.ts(--mode qwen|qwen+rag · --only · --cases · --report)
  test/       urlCheck · guards · newrules · corpus(규칙 인용↔원문 대조) · explain · chunk · lazykatok 단위 테스트
frontend/
  src/        App(입력) · AnalysisView(분석 화면) · CallPanel(API 호출 기록) · LazykatokPanel(카톡 가져오기) · useAnalysis(SSE 상태) · styles.css
```
