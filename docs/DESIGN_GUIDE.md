# 디자인 가이드 — kbam.co.kr(RISE ETF) 분석 기반

> 2026-12-10, https://kbam.co.kr/ 메인 화면에서 실제 CSS 변수와 computed style을 뽑아 정리했습니다.
> 숫자 옆 `xN`은 메인 화면에서 해당 값이 쓰인 요소 수입니다(많이 쓰일수록 핵심 값).
> KB 로고·"KBFG Text" 폰트·KB 옐로를 브랜드 정체성으로 쓰는 것은 KB 자산입니다. 여기서는 **구조와 리듬**을 차용하고, 폰트는 Pretendard로 대체합니다.

---

## 1. 디자인 성격 한 줄 요약

**"다크 프리미엄 핀테크"**. 거의 검정에 가까운 배경(#111) 위에 반투명 회색 카드를 겹치고, 포인트 컬러는 옐로 하나만 아껴 씁니다. 글자는 크고 자간을 좁혀 단단하게 보이고, 장식 대신 여백·라운드·블러로 고급스러움을 냅니다.

| 원칙 | 사이트에서 관찰된 근거 |
|---|---|
| 다크 퍼스트 | body 배경 `#111`, 글자 색 1위가 `#fff`(x128) |
| 색은 투명도로 만든다 | 배경 1·2위가 `rgba(59,59,59,.3)`, `rgba(255,255,255,.1)`. 흰색·검정을 3~80% 투명도 단계로 토큰화 |
| 포인트 컬러는 하나 | 옐로 `#ffd338`만 강조에 씀(활성 상태, 순위 칩, 오늘 날짜) |
| 좁은 자간 | 모든 텍스트에 음수 letter-spacing(-0.02em ~ -0.06em) |
| 큰 라운드 | 카드 20px, 칩 4px, 버튼 999px(pill) |
| 빠르고 부드러운 모션 | 0.2s `cubic-bezier(0.33,1,0.68,1)`(easeOutCubic)가 사실상 전부 |

---

## 2. 기반 설정

- `html { font-size: 62.5% }` → **1rem = 10px**. 모든 토큰이 rem으로 정의됨(`2rem` = 20px).
- 레이아웃 폭: 콘텐츠 `max-width: 572px`, 컨테이너 `628px`. 모바일 우선 단일 컬럼이고, 데스크톱에서는 중앙 컬럼 + 우측 AI 사이드 패널 구조.
- GNB 높이 `52px`. 스크롤 내리면 `translateY(-52px)`로 숨김(`--gnb-shift`).

---

## 3. 컬러

### 3.1 중립(그레이스케일)

| 토큰 | 값 | 용도 |
|---|---|---|
| `--bg` | `#111111` | 페이지 배경 |
| `--gray-900` | `#1e1e1e` | 패널·시트 배경 |
| `--gray-800` | `#2f2f2f` | 버튼·입력창 배경(x8) |
| `--gray-700` | `#383838` | 구분선(진한) |
| `--gray-600` | `#888888` | 보조 텍스트(x26), 비활성 |
| `--gray-500` | `#959595` | 라벨·메타 텍스트(x18) |
| `--gray-400` | `#b4b4b4` | 본문 보조(x18) |
| `--gray-300` | `#e5e5e5` | 라이트 영역 보더 |
| `--gray-200` | `#ededed` | 강조 아닌 밝은 텍스트 |
| `--gray-100` | `#f5f5f5` | 라이트 배경 |

### 3.2 투명도 스케일 (가장 많이 쓰이는 방식)

흰색·검정 각각 `0, 3, 5, 10, 15(검정), 20, 30, 40, 50, 60, 70, 80`% 단계.

| 쓰임 | 값 |
|---|---|
| 카드 배경 | `rgba(59,59,59,.3)` (x23) |
| 칩·태그·세그먼트 비활성 배경 | `rgba(255,255,255,.1)` (x23) |
| 호버·눌림 배경 | `rgba(255,255,255,.2)` (x11) |
| 보더(기본) | `1px rgba(255,255,255,.1)` |
| 보더(약) | `1px rgba(255,255,255,.05)` |
| 텍스트 위계 | 100% → 80% → 70% → 60% → 50%(placeholder) |

### 3.3 브랜드·포인트

| 토큰 | 값 | 용도 |
|---|---|---|
| `--accent` | `#ffd338` | 활성·선택·강조 텍스트. 화면에서 5곳 안팎으로만 |
| `--accent-strong` | `#ffbc00` | CI 원색(로고급, 일반 UI에선 안 씀) |
| `--accent-12` | `rgba(255,211,56,.12)` | 순위 칩 배경, 선택 범위 |
| `--accent-10` | `rgba(255,211,56,.10)` | 날짜 범위 선택 |
| `--orange` | `#f46600` | 보조 경고·강조 |
| `--gold` | `#7d6c59` | 프리미엄 장식 |

### 3.4 시맨틱 (금융 관례: 상승=빨강, 하락=파랑)

| 토큰 | 값 |
|---|---|
| `--plus` (상승) | `#ff3c3c` |
| `--minus` (하락) | `#1572ff` (다크 배경 텍스트는 `#3e8bff`) |
| `--success` | `#00d748` |
| 차트 그라데이션 | 선 색 → 같은 색 30%(`4d`) → 0%(`00`), 위에서 아래로 |

카테고리 컬러: 국내주식 `#153b78`, 해외주식 `#1572ff`, 리츠 `#f2b500`, 통화 `#22ba91`. 위험등급 low `#22ba91` / mid-high `#f2b500`.

---

## 4. 타이포그래피

- 디스플레이·헤드라인: "KBFG Text"(전용 서체, x73) → **대체: Pretendard 500/600**
- 본문·UI: **Pretendard**(x168)
- 굵기는 거의 **500(medium)** 이 기본. 700은 숫자·강조 라벨에만. 300 이하는 쓰지 않음.
- 모든 크기에 **음수 자간**. 크게 쓸수록 더 좁힘.

| 역할 | size / weight / line-height / letter-spacing | 비고 |
|---|---|---|
| Display | 40 / 500 / 50(1.25) / -2.4px(-0.06em) | 히어로 |
| H1 | 32 / 500 / 41.6(1.3) / -1.92px(-0.06em) | 섹션 타이틀 2줄 |
| H2 | 28 / 500 / 33.6(1.2) / -1.68px(-0.06em) | |
| H3 | 24 / 500 / 30(1.25) / -1.44px(-0.06em) | 카드 제목 |
| Title | 18 / 700 / 24 / -1.08px | |
| Body L | 16 / 500 / 22~26 / -0.64px(-0.04em) | 가장 흔한 본문(x24) |
| Body L strong | 16 / 700 / 26 / -0.64px | 수치 |
| Body M | 14 / 400 / 20(1.43) / -0.7px(-0.05em) | 설명문(x30) |
| Body M medium | 14 / 500 / 20 / -0.56px | 버튼 라벨 |
| Caption | 12 / 400·500 / 18 / -0.48px(-0.04em) | 메타·날짜(x43) |
| Micro | 11 / 400 / 14(1.27) / -0.55px(-0.05em) | 칩·고지문(x34) |

규칙
- 제목은 2줄로 끊어 쓴다("눈여겨볼 만한 / RISE 투자 콘텐츠예요"). 대화체 "~예요" 톤.
- 숫자는 단위와 같은 줄, 숫자만 700(예: **741**억).

---

## 5. 간격 · 레이아웃

4px 기반이지만 실제로는 **4·8·16** 3개가 압도적입니다.

| 토큰 | 값 | 사용 빈도 |
|---|---|---|
| `--sp-1` | 4px | gap x62 (칩 사이, 아이콘-텍스트) |
| `--sp-1.5` | 6px | gap x20 |
| `--sp-2` | 8px | gap x38 (카드 리스트 간격) |
| `--sp-3` | 12px | gap x13 |
| `--sp-3.5` | 14px | gap x14 |
| `--sp-4` | 16px | gap x28 (블록 사이) |
| `--sp-5` | 20px | 카드 내부 padding(x15) |
| `--sp-6` | 24px | 페이지 좌우 여백 |
| `--sp-10` | 40px | 섹션 상단 |
| `--sp-22` | 88px | 섹션 하단 |

- 페이지 좌우 여백 24px, 섹션 padding `40px 48px 88px`(데스크톱).
- 카드 리스트 세로 간격 8px. 카드끼리 붙여 하나의 덩어리로 보이게 함.

---

## 6. 라운드 · 그림자 · 블러

| 토큰 | 값 | 쓰임 |
|---|---|---|
| `--r-4` | 4px (x24) | 칩·태그 |
| `--r-8` | 8px | 세그먼트 탭, 작은 버튼(30px 높이) |
| `--r-10` | 10px | 입력창 |
| `--r-20` | 20px (x31) | **카드 기본** |
| `--r-pill` | 999px (x33) | pill 버튼, 토글, 검색창 |
| `--r-circle` | 50% | 아이콘 버튼, 아바타 |

- 그림자는 **거의 안 씀**(다크 배경에서 무의미). 라이트 위 플로팅 요소만 `0 .2rem 4.2rem rgba(0,0,0,.1)`, `0 8px 24px rgba(0,0,0,.1)`.
- 깊이는 그림자 대신 **배경 투명도 + `backdrop-filter: blur(24px)`**(GNB, 바텀시트, 팝업).
- 다크에서 떠 있는 느낌이 필요하면 `0 0 8px rgba(255,255,255,.06)` 같은 미세한 발광.

---

## 7. 모션

| 토큰 | 값 | 용도 |
|---|---|---|
| `--dur-fast` | 0.2s | 호버·색·투명도(사실상 전부) |
| `--dur-base` | 0.4s | 패널·시트 등장 |
| `--ease-out` | `cubic-bezier(0.33, 1, 0.68, 1)` | 기본(easeOutCubic) |
| `--ease-out-soft` | `cubic-bezier(0.5, 1, 0.89, 1)` | 큰 이동(easeOutQuad) |

미니차트는 `.2s` 지연 후 그려짐(`--minichart-delay`). 리스트는 순차 등장.

---

## 8. 컴포넌트 명세

### 8.1 카드 (상품 리스트)
```
background: rgba(59,59,59,.3); border-radius: 20px; padding: 20px;
구성: [칩 줄 gap 4] → 제목 H3(24/500) → [라벨 Caption #959595 / 값 Body L] × 2열, 우측 미니차트
```

### 8.2 칩 / 태그
```
height ≈ 18px; padding: 2px 6px; border-radius: 4px;
font: 11~12 / 500; background: rgba(255,255,255,.1); color: #fff(80%)
강조(순위): background: rgba(255,211,56,.12); color: #ffd338
```

### 8.3 세그먼트 탭 (1개월 / 3개월 …)
```
height 30px; padding: 5px 12px; border-radius: 8px; gap 4px
비활성: bg rgba(255,255,255,.1), color #fff
활성:   bg #fff, color #000   ← 옐로가 아니라 흰색 반전
```

### 8.4 상단 토글 (RISE ETF / KB 펀드)
```
컨테이너: pill(999px), bg rgba(255,255,255,.1), padding 4px
선택: bg #fff(또는 회색), color #000, 36px 높이, radius 18px
```

### 8.5 리스트 버튼 ("전체 상품 보기")
```
full-width, bg rgba(59,59,59,.3), radius 20px, padding 16px 24px
좌측 라벨 16/700, 우측 원형 화살표 아이콘(흰 원 + 검정 화살표, 20px)
```

### 8.6 입력창 (AI 질문)
```
pill(999px), bg #1e1e1e, border 1px rgba(255,255,255,.1), height 48px
placeholder: rgba(255,255,255,.5); 우측 원형 전송 버튼(흰 배경, 검정 화살표)
포커스: border-color #ffd338
```

### 8.7 정보 카드 (AI 브리핑)
```
bg transparent; border 1px rgba(255,255,255,.1); radius 20px; padding 20px
제목 16/700 → 본문 14/400 rgba(255,255,255,.8), lh 1.43
```

### 8.8 메타 줄 (기준 시각)
```
시계 아이콘 14px + "2026.12.10 | 12:00 기준" 12/400 #959595
구분자는 1px×8px 세로선 rgba(255,255,255,.2)
```

### 8.9 고지문
```
ⓘ 아이콘 + 11/400 rgba(255,255,255,.6), lh 1.4. 금융·AI 고지는 항상 노출
```

---

## 9. 바로 쓰는 CSS 토큰

`frontend/src/styles.css` 맨 위에 붙여 쓰면 됩니다(1rem=16px 기본값 그대로 두고 px로 정의).

```css
@import url("https://cdn.jsdelivr.net/gh/orioncactus/pretendard/dist/web/variable/pretendardvariable.min.css");

:root {
  /* color — neutral */
  --bg: #111;
  --gray-900: #1e1e1e; --gray-800: #2f2f2f; --gray-700: #383838;
  --gray-600: #888;    --gray-500: #959595; --gray-400: #b4b4b4;
  --gray-300: #e5e5e5; --gray-200: #ededed; --gray-100: #f5f5f5;

  /* color — alpha */
  --white-80: rgba(255,255,255,.8); --white-70: rgba(255,255,255,.7);
  --white-60: rgba(255,255,255,.6); --white-50: rgba(255,255,255,.5);
  --white-20: rgba(255,255,255,.2); --white-10: rgba(255,255,255,.1);
  --white-5:  rgba(255,255,255,.05);
  --surface-card: rgba(59,59,59,.3);

  /* color — accent / semantic */
  --accent: #ffd338; --accent-12: rgba(255,211,56,.12);
  --orange: #f46600;
  --plus: #ff3c3c; --minus: #1572ff; --minus-on-dark: #3e8bff; --success: #00d748;

  /* type */
  --font: "Pretendard Variable", Pretendard, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;

  /* space */
  --sp-1: 4px; --sp-2: 8px; --sp-3: 12px; --sp-4: 16px;
  --sp-5: 20px; --sp-6: 24px; --sp-10: 40px;

  /* radius */
  --r-chip: 4px; --r-sm: 8px; --r-md: 10px; --r-card: 20px; --r-pill: 999px;

  /* motion */
  --ease-out: cubic-bezier(.33,1,.68,1);
  --dur-fast: .2s; --dur-base: .4s;

  /* layout */
  --content-max: 572px; --gnb-h: 52px;
}

body {
  margin: 0; background: var(--bg); color: #fff;
  font: 500 16px/1.4 var(--font); letter-spacing: -0.04em;
  -webkit-font-smoothing: antialiased;
}

.t-display { font-size: 40px; line-height: 1.25; letter-spacing: -0.06em; font-weight: 500; }
.t-h1      { font-size: 32px; line-height: 1.3;  letter-spacing: -0.06em; font-weight: 500; }
.t-h3      { font-size: 24px; line-height: 1.25; letter-spacing: -0.06em; font-weight: 500; }
.t-body    { font-size: 14px; line-height: 1.43; letter-spacing: -0.05em; font-weight: 400; }
.t-caption { font-size: 12px; line-height: 1.5;  letter-spacing: -0.04em; color: var(--gray-500); }

.card { background: var(--surface-card); border-radius: var(--r-card); padding: var(--sp-5); }
.chip { display: inline-flex; padding: 2px 6px; border-radius: var(--r-chip);
        font-size: 11px; font-weight: 500; background: var(--white-10); }
.chip--accent { background: var(--accent-12); color: var(--accent); }
.seg button { height: 30px; padding: 0 12px; border: 0; border-radius: var(--r-sm);
              background: var(--white-10); color: #fff; transition: all var(--dur-fast) var(--ease-out); }
.seg button[aria-pressed="true"] { background: #fff; color: #000; }
```

---

## 10. 하지 말 것

- 옐로를 버튼 배경 전체에 칠하지 않는다. 옐로는 **작은 면적의 신호**(텍스트, 칩, 포커스 링)용.
- 순수 검정 `#000` 배경 금지 → `#111`. 순수 흰 텍스트 남발 금지 → 위계는 투명도로.
- 다크 배경 위 드롭섀도 금지 → 투명도·보더·블러로 층을 구분.
- 자간 0 또는 양수 금지. 300 이하 굵기 금지.
- 상승/하락 색을 장식용으로 쓰지 않는다(빨강·파랑은 등락 의미 전용).
