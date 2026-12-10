/**
 * urlCheck.ts — 비접촉(no-touch) 링크 검사 (Node 24+ / TypeScript)
 *
 * 경계(해커톤 규칙):
 * - 1단계(정적): 외부 통신 0. 항상 실행. 본문에서 URL을 뽑아 도메인·경로만 본다.
 * - 2단계(네트워크): HEAD 요청만. redirect: "manual" + 최대 3홉, 총 2초.
 *   GET으로 본문·파일을 절대 받지 않는다(응답 body를 읽는 코드가 없다).
 *   예약 도메인(.example 등)·사설 IP는 요청조차 하지 않는다.
 * - 네트워크가 막혔거나 실패하면 1단계 결과만으로 정상 진행한다(폴백, 라벨을 올리지 않는다).
 *
 * 의존성: node:net 만. (표준 라이브러리)
 */
import { isIP } from "node:net";

export type UrlLevel = "RED" | "AMBER" | "NONE";

export interface UrlFinding {
  url: string;
  host: string;
  level: UrlLevel;
  code: string;
  reason: string;
  stage: 1 | 2;
  final_host: string | null;
  status: number | null;
}

export interface UrlReport {
  urls: string[];
  findings: UrlFinding[];
  network_attempted: number;
  network_skipped: number;
  warnings: string[];
}

// ── 1. 화이트리스트 (예시 — 12/10에 팀이 확정) ───────────────────────────────
// 정부 전용 대역: 이 아래는 공식으로 본다.
export const OFFICIAL_SUFFIXES = [
  "go.kr",
  "gov.kr", // 정부24(www.gov.kr) — go.kr 아래가 아니라 따로 넣는다(12/9)
  "korea.kr",
  "fss.or.kr",
  "police.go.kr",
  "law.go.kr",
  "nts.go.kr",
  "pipc.go.kr",
  "kisa.or.kr",
  "counterscam112.go.kr",
] as const;
// or.kr은 정부 전용이 아니므로 '공식 대역'으로만 두고 라벨 근거로 쓰지 않는다.
export const OFFICIAL_BANDS = ["or.kr"] as const;
// 주요 시중은행(예시). 실제 도메인만 넣는다.
export const OFFICIAL_BANKS = [
  "kbstar.com",
  "shinhan.com",
  "wooribank.com",
  "hanabank.com",
  "ibk.co.kr",
  "nhbank.com",
  "kakaobank.com",
  "kbank.co.kr",
] as const;
export const OFFICIAL_DOMAINS: readonly string[] = [...OFFICIAL_SUFFIXES, ...OFFICIAL_BANKS];

// 사칭 철자 비교에 쓰는 기관·은행 이름(도메인의 두 번째 레벨)
const BRANDS = [
  "fss", "police", "korea", "kisa", "law", "nts", "pipc", "counterscam",
  "kbstar", "shinhan", "wooribank", "hanabank", "ibk", "nhbank", "kakaobank", "kbank",
];

// [12/10] 친구·팀 대화에 늘 오가는 일반 서비스. 공식 기관은 아니지만 '처음 보는 주소'도 아니다.
// 여기 있는 주소는 경고하지 않는다(설치 파일·IP·사칭 도메인 검사는 이보다 먼저 한다).
// 서비스 자체 단축 주소(youtu.be, naver.me, kko.to, forms.gle, *.app.goo.gl)도 넣는다.
export const KNOWN_SERVICES = [
  "google.com", "googleusercontent.com", "googleapis.com", "youtube.com", "youtu.be", "forms.gle", "app.goo.gl", "gmail.com",
  "naver.com", "naver.me", "kakao.com", "kko.to", "daum.net", "tistory.com", "kakaocorp.com",
  "github.com", "github.io", "githubusercontent.com", "gitlab.com", "notion.so", "notion.site", "figma.com", "slack.com",
  "discord.gg", "discord.com", "zoom.us", "instagram.com", "facebook.com", "x.com", "twitter.com",
  "threads.net", "linkedin.com", "coupang.com", "11st.co.kr", "gmarket.co.kr", "musinsa.com",
  "baemin.com", "apple.com", "microsoft.com", "wikipedia.org", "namu.wiki", "velog.io", "medium.com",
  "openai.com", "chatgpt.com", "claude.ai", "anthropic.com", "huggingface.co", "alibabacloud.com",
] as const;
// 서비스 이름을 끼워 넣은 가짜 주소(naver-secure.xyz 등)를 잡는 데 쓴다. 짧거나 흔한 단어는 뺀다.
const SERVICE_BRANDS = ["naver", "kakao", "google", "youtube", "coupang", "instagram", "github", "discord", "apple", "microsoft"];

const SHORTENERS = new Set([
  "bit.ly", "han.gl", "t.co", "tinyurl.com", "goo.gl", "me2.do", "url.kr",
  "vo.la", "buly.kr", "is.gd", "ow.ly", "cutt.ly", "rebrand.ly", "t.ly", "lnk.to",
]);

const EXEC_EXT = [
  ".apk", ".exe", ".msi", ".scr", ".bat", ".cmd", ".jar",
  ".dmg", ".pkg", ".vbs", ".js", ".jse", ".wsf",
];

const INSTALL_WORDS = ["download", "install", "setup", "update", "apk"];
const RESERVED_TLDS = [".example", ".test", ".invalid", ".localhost"];
const SECOND_LEVEL = new Set(["or", "go", "co", "ac", "ne", "re", "pe", "mil", "edu"]);

const ATTACHMENT_TYPES = [
  "application/vnd.android.package-archive",
  "application/x-msdownload",
  "application/x-msdos-program",
];
const SOFT_OCTET = "application/octet-stream";

/** 한 메시지에서 검사할 URL 상한(시간·남용 방지) */
export const MAX_URLS = 5;

const LEVEL_RANK: Record<UrlLevel, number> = { NONE: 0, AMBER: 1, RED: 2 };

// ── 2. 1단계: 정적 검사 ────────────────────────────────────────────────────
// JS 정규식에는 인라인 (?i) 플래그가 없어 'i' 플래그로 같은 효과를 낸다.
const URL_PATTERN = String.raw`\bhttps?:\/\/[^\s<>()[\]"'{}|\\^\u0060]+`;
const TRAIL = ".,;:!?、。·…'\"]}»”’";

/** 본문에서 http(s) URL만 뽑는다. 끝에 붙은 문장부호는 떼어낸다. */
export function extractUrls(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of (text ?? "").matchAll(new RegExp(URL_PATTERN, "gi"))) {
    let url = m[0];
    while (url.length > 0 && TRAIL.includes(url.slice(-1))) url = url.slice(0, -1);
    if (url && !seen.has(url)) {
      seen.add(url);
      out.push(url);
    }
  }
  return out;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return "";
  }
}

/** 아주 거친 등록 도메인. 공개 접미사 목록은 쓰지 않고, kr 2단계 접미사만 안다. */
export function registrable(host: string): string {
  const labels = host.split(".");
  if (labels.length >= 3 && SECOND_LEVEL.has(labels[labels.length - 2])) {
    return labels.slice(-3).join(".");
  }
  return labels.length >= 2 ? labels.slice(-2).join(".") : host;
}

function under(host: string, domain: string): boolean {
  return host === domain || host.endsWith("." + domain);
}

export function isOfficial(host: string): boolean {
  return OFFICIAL_DOMAINS.some((d) => under(host, d));
}

export function isKnownService(host: string): boolean {
  return KNOWN_SERVICES.some((d) => under(host, d));
}

export function isOfficialBand(host: string): boolean {
  return OFFICIAL_BANDS.some((b) => under(host, b));
}

export function isIpLiteral(host: string): boolean {
  return isIP(host) !== 0;
}

function isPrivateIp(host: string): boolean {
  const family = isIP(host);
  if (family === 4) {
    const [a, b] = host.split(".").map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (family === 6) {
    const h = host.toLowerCase();
    if (h === "::1" || h === "::") return true;
    if (h.startsWith("fc") || h.startsWith("fd")) return true; // fc00::/7
    if (/^fe[89ab]/.test(h)) return true; // fe80::/10
    return false;
  }
  return false;
}

/** 네트워크 2단계를 건너뛸 호스트(.example 등 문서용, 사설·루프백 IP). */
export function isReserved(host: string): boolean {
  if (!host) return true;
  if (host === "localhost" || RESERVED_TLDS.some((t) => host.endsWith(t))) return true;
  // gaonbank.example.account-check.example 처럼 중간 레이블에 .example
  const inner = host.split(".").slice(-3, -1);
  if (inner.includes("example")) return true;
  return isPrivateIp(host);
}

/** 레벤슈타인 거리 ≤ 1 (치환·삽입·삭제, 인접 전치 포함). */
export function editDistanceLe1(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) {
    const diff: number[] = [];
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff.push(i);
    if (diff.length === 1) return true;
    return (
      diff.length === 2 &&
      diff[1] === diff[0] + 1 &&
      a[diff[0]] === b[diff[1]] &&
      a[diff[1]] === b[diff[0]]
    );
  }
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  let i = 0;
  while (i < short.length && short[i] === long[i]) i++;
  return short.slice(i) === long.slice(i + 1);
}

/** 공식 기관·은행을 흉내 낸 호스트면 사유 문자열, 아니면 null. */
export function lookalike(host: string): string | null {
  if (isOfficial(host)) return null;
  // (a) 공식 도메인이 호스트 문자열 안에 끼어 있음: fss.or.kr.evil.com
  for (const d of OFFICIAL_DOMAINS) {
    if (host.includes(d)) return `공식 도메인(${d})이 주소 중간에 끼어 있습니다`;
  }
  // (b) 유사 철자: fsss.or.kr, kbstrar.com
  const reg = registrable(host);
  for (const d of OFFICIAL_DOMAINS) {
    if (d.length >= 4 && editDistanceLe1(reg, d)) return `공식 도메인(${d})과 철자가 1글자 다릅니다`;
  }
  // (c) 하이픈 변형: kb-star.com
  const flat = host.replaceAll("-", "");
  for (const d of OFFICIAL_DOMAINS) {
    if (!d.includes("-") && flat !== host && under(flat, d)) {
      return `공식 도메인(${d})에 하이픈을 넣은 변형입니다`;
    }
  }
  // (d) 이름은 같고 최상위만 다른 변형: fss.or.com, police.go.com
  const sld = reg.split(".")[0];
  for (const brand of BRANDS) {
    if (sld === brand && !isOfficial(host)) return `'${brand}' 이름을 다른 도메인(${reg})에서 썼습니다`;
    if (brand.length >= 4 && editDistanceLe1(sld, brand)) {
      return `'${brand}'와 철자가 비슷한 도메인(${reg})입니다`;
    }
  }
  return null;
}

function finding(
  url: string,
  host: string,
  level: UrlLevel,
  code: string,
  reason: string,
  stage: 1 | 2,
  finalHost: string | null = null,
  status: number | null = null,
): UrlFinding {
  return { url, host, level, code, reason, stage, final_host: finalHost, status };
}

/** 1단계 — 외부 통신 없이 URL 하나를 본다. 가장 심각한 것 하나만 돌려준다. */
export function checkStatic(url: string): UrlFinding | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = hostOf(url);
  if (!["http:", "https:"].includes(u.protocol) || !host) return null;

  const path = (u.pathname || "").toLowerCase();
  const query = (u.search || "").replace(/^\?/, "").toLowerCase();
  const whole = path + "?" + query;

  // 0) 주소에 공식 도메인을 넣고 실제 호스트를 속이는 수법: https://fss.or.kr@evil.example/
  const user = (u.username || "").toLowerCase();
  if (user && (isOfficial(user) || OFFICIAL_DOMAINS.some((d) => user.includes(d)))) {
    return finding(url, host, "RED", "userinfo_trick", "주소 앞부분에 공식 도메인을 넣어 실제 접속지를 가립니다", 1);
  }

  // 1) IP 직결
  if (isIpLiteral(host)) {
    return finding(url, host, "RED", "ip_literal", "IP 주소로 직접 접속하는 주소입니다(기관·은행은 쓰지 않습니다)", 1);
  }

  // 2) 사칭 유사 도메인
  const why = lookalike(host);
  if (why) return finding(url, host, "RED", "lookalike_official", why, 1);

  // 3) 실행파일 직접 링크
  for (const ext of EXEC_EXT) {
    if (path.endsWith(ext) || whole.includes(ext + "?")) {
      return finding(url, host, "RED", "executable_link", `설치·실행 파일(${ext})을 바로 받게 하는 링크입니다`, 1);
    }
  }

  // 3-1) 잘 알려진 서비스 — 경고하지 않는다(서비스 자체 단축 주소 포함)
  if (isKnownService(host)) {
    return finding(url, host, "NONE", "known_service", "많이 쓰는 일반 서비스 주소입니다", 1);
  }

  // 3-2) 서비스 이름을 넣은 다른 주소(naver-secure.xyz 등)
  const brand = SERVICE_BRANDS.find((b) => host.includes(b));
  if (brand && !isOfficial(host)) {
    return finding(url, host, "AMBER", "service_lookalike", `'${brand}' 이름을 넣었지만 실제 서비스 주소가 아닙니다`, 1);
  }

  // 4) 단축 URL
  if (SHORTENERS.has(registrable(host)) || SHORTENERS.has(host)) {
    return finding(url, host, "AMBER", "short_url", "단축 URL이라 최종 목적지를 알 수 없습니다", 1);
  }

  // 5) 퓨니코드(비ASCII) 호스트
  if (host.includes("xn--")) {
    return finding(url, host, "AMBER", "punycode_host", "비ASCII 문자를 쓴 도메인이라 표시와 실제 주소가 다를 수 있습니다", 1);
  }

  // 6) 설치 유도 경로
  if (INSTALL_WORDS.some((w) => whole.includes(w))) {
    return finding(url, host, "AMBER", "install_path", "앱 설치·다운로드를 유도하는 경로가 들어 있습니다", 1);
  }

  // 7) 공식 대역(or.kr) — NONE이되 "기관 공식 도메인"은 아니다
  if (!isOfficial(host)) {
    if (isOfficialBand(host)) {
      return finding(url, host, "NONE", "official_band", "정부 대역(or.kr)이지만 기관별 공식 도메인은 확인되지 않았습니다", 1);
    }
    return finding(url, host, "AMBER", "unofficial_domain", "공식 도메인 목록에 없는 외부 주소입니다", 1);
  }

  // 8) 공식 도메인
  return finding(url, host, "NONE", "official_domain", "공식 도메인 목록에 있는 주소입니다", 1);
}

// ── 3. 2단계: 네트워크 메타데이터 (HEAD만) ──────────────────────────────────
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

function headerMap(h: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  h.forEach((v, k) => {
    out[k.toLowerCase()] = v;
  });
  return out;
}

/** 응답 메타데이터만 보고 판단한다(순수 함수 — 테스트용). */
export function judgeResponse(
  origHost: string,
  status: number,
  headers: Record<string, string>,
  finalHost: string,
  hops: number,
): UrlFinding | null {
  // ① 자동 다운로드 유도 헤더
  const ctype = (headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  const disp = (headers["content-disposition"] ?? "").toLowerCase();
  if (ATTACHMENT_TYPES.some((t) => ctype.includes(t))) {
    return finding("", finalHost, "RED", "attachment_header", "접속하면 설치 파일이 자동으로 내려받아지는 응답입니다", 2, finalHost, status);
  }
  if (disp.includes("attachment")) {
    return finding("", finalHost, "RED", "attachment_header", "접속하면 파일이 자동으로 내려받아지는 응답입니다", 2, finalHost, status);
  }
  if (ctype === SOFT_OCTET) {
    return finding("", finalHost, "AMBER", "attachment_header", "파일로 내려받게 하는 응답입니다(형식 확인 필요)", 2, finalHost, status);
  }

  // ② 리다이렉트로 공식 도메인을 벗어남
  if (finalHost && finalHost !== origHost) {
    const origOfficial = isOfficial(origHost);
    const finalOfficial = isOfficial(finalHost);
    if (origOfficial && !finalOfficial) {
      return finding("", finalHost, "RED", "redirect_offsite", `공식 주소인 줄 알았는데 ${finalHost}로 넘겨보냅니다`, 2, finalHost, status);
    }
    if (!finalOfficial && !isKnownService(finalHost)) {
      return finding("", finalHost, "AMBER", "redirect_offsite", `다른 주소(${finalHost})로 넘겨보냅니다`, 2, finalHost, status);
    }
  }
  return null;
}

export interface NetworkOptions {
  timeoutMs?: number;
  maxHops?: number;
}

/** HEAD 한 번. 응답의 body는 읽지 않는다(HEAD라 body가 없다). */
async function headOnce(url: string, timeoutMs: number): Promise<{ status: number; headers: Record<string, string> }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "HEAD",
      redirect: "manual",
      signal: controller.signal,
      headers: {
        "User-Agent": "jeoldaero-urlcheck/0.2 (hackathon; HEAD only)",
        Accept: "*/*",
      },
    });
    // body를 읽는 코드가 없다. res.body는 소비하지 않고 그대로 버린다.
    return { status: res.status, headers: headerMap(res.headers) };
  } finally {
    clearTimeout(timer);
  }
}

/** 2단계 — HEAD로 헤더만 본다. 본문은 절대 받지 않는다. */
export async function checkNetwork(url: string, opts: NetworkOptions = {}): Promise<UrlFinding | null> {
  const timeoutMs = opts.timeoutMs ?? 2000;
  const maxHops = opts.maxHops ?? 3;
  const host = hostOf(url);
  if (!host || isReserved(host)) return null;
  let port: string;
  try {
    port = new URL(url).port;
  } catch {
    return null;
  }
  if (!["", "80", "443"].includes(port)) return null;

  const deadline = Date.now() + timeoutMs;
  let cur = url;
  let hops = 0;
  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return finding(url, host, "NONE", "unreachable", "2초 안에 응답이 없어 정적 검사만 반영했습니다", 2);
    }
    let res: { status: number; headers: Record<string, string> };
    try {
      res = await headOnce(cur, Math.min(2000, remaining));
    } catch {
      return finding(url, host, "NONE", "unreachable", "네트워크 검사를 마치지 못해 정적 검사만 반영했습니다", 2);
    }

    const location = res.headers["location"];
    if (REDIRECTS.has(res.status) && location && hops < maxHops) {
      let next: string;
      try {
        next = new URL(location, cur).toString();
      } catch {
        return finding(url, host, "AMBER", "redirect_offsite", "웹 주소가 아닌 곳으로 넘겨보냅니다", 2, null, res.status);
      }
      if (!/^https?:\/\//i.test(next)) {
        return finding(url, host, "AMBER", "redirect_offsite", "웹 주소가 아닌 곳으로 넘겨보냅니다", 2, null, res.status);
      }
      const nextHost = hostOf(next);
      if (isReserved(nextHost)) {
        return finding(url, host, "NONE", "unreachable", "넘겨받은 주소가 예약 도메인이라 더 확인하지 않았습니다", 2, nextHost, res.status);
      }
      cur = next;
      hops += 1;
      continue;
    }
    if (REDIRECTS.has(res.status) && location) {
      return finding(url, host, "AMBER", "redirect_offsite", "짧은 시간에 계속 다른 주소로 넘겨보냅니다", 2, hostOf(cur), res.status);
    }

    const f = judgeResponse(host, res.status, res.headers, hostOf(cur), hops);
    if (f) f.url = url;
    return f;
  }
}

// ── 4. 본문 전체 검사 ─────────────────────────────────────────────────────
export interface CheckOptions extends NetworkOptions {
  network?: boolean;
  maxUrls?: number;
}

/** 메시지 본문 하나를 검사한다. 네트워크 실패·차단은 라벨을 올리지 않는다. */
export async function checkText(text: string, opts: CheckOptions = {}): Promise<UrlReport> {
  const network = opts.network ?? true;
  const maxUrls = opts.maxUrls ?? MAX_URLS;
  const report: UrlReport = {
    urls: [],
    findings: [],
    network_attempted: 0,
    network_skipped: 0,
    warnings: [],
  };

  let urls = extractUrls(text);
  if (urls.length > maxUrls) {
    report.warnings.push(`url_limit:${urls.length - maxUrls}`);
    urls = urls.slice(0, maxUrls);
  }
  report.urls = urls;

  for (const url of urls) {
    const host = hostOf(url);
    const staticFinding = checkStatic(url);
    if (staticFinding) report.findings.push(staticFinding);
    if (!network) continue;
    if (isReserved(host)) {
      report.network_skipped += 1;
      continue;
    }
    if (staticFinding && (staticFinding.level === "RED" || staticFinding.level === "NONE")) {
      // RED는 접촉하지 않고(위험), 공식 도메인은 부를 이유가 없다(남용·지연 방지)
      report.network_skipped += 1;
      continue;
    }
    report.network_attempted += 1;
    const net = await checkNetwork(url, { timeoutMs: opts.timeoutMs, maxHops: opts.maxHops });
    if (net) {
      if (net.level === "NONE") report.warnings.push(net.code);
      else report.findings.push(net);
    }
  }

  if (report.network_skipped) report.warnings.push(`url_network_skipped:${report.network_skipped}`);
  return report;
}

export function maxLevel(report: UrlReport): UrlLevel {
  let level: UrlLevel = "NONE";
  for (const f of report.findings) {
    if (LEVEL_RANK[f.level] > LEVEL_RANK[level]) level = f.level;
  }
  return level;
}

/** 규칙 엔진이 쓰는 부분 — NONE(공식 확인)은 제외. */
export function ruleHits(report: UrlReport | null | undefined): UrlFinding[] {
  if (!report) return [];
  return report.findings.filter((f) => f.level === "RED" || f.level === "AMBER");
}

/** 결과 카드에 붙는 모양(있을 때만). */
export function reportToJson(report: UrlReport) {
  return {
    max_level: maxLevel(report),
    findings: report.findings.map((f) => ({ ...f })),
    network_attempted: report.network_attempted,
    network_skipped: report.network_skipped,
    warnings: report.warnings,
  };
}
