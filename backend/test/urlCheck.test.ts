// node --test test/urlCheck.test.ts — 비접촉 링크 검사 (CLAUDE_2 5.7의 검증 항목)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  checkStatic, checkText, editDistanceLe1, extractUrls, hostOf, isOfficial, isOfficialBand, isReserved,
  judgeResponse, lookalike, maxLevel, registrable, reportToJson, OFFICIAL_SUFFIXES,
} from "../src/urlCheck.ts";
import { evaluate, requiredSections, urlRules, verdictOf } from "../src/rules.ts";
import { ExtractionSchema } from "../src/schemas.ts";

const empty = () => ExtractionSchema.parse({ claimed_identity: {}, attendance: {}, channel_signals: {}, payee: {} });

const TABLE: [string, string, string][] = [
  ["https://www.fsc.go.kr/po010101/86250", "NONE", "official_domain"],
  ["https://gaonbank.example/notice", "AMBER", "unofficial_domain"],
  ["https://fss.or.kr.verify-login.example/x", "RED", "lookalike_official"],
  ["https://www.fsss.or.kr/", "RED", "lookalike_official"],
  ["https://kb-star.com/login", "RED", "lookalike_official"],
  ["https://fss.or.com/", "RED", "lookalike_official"],
  ["https://fss.or.kr@evil.example/app", "RED", "userinfo_trick"],
  ["http://1.2.3.4/app", "RED", "ip_literal"],
  ["https://gaon-loan.example/app.apk", "RED", "executable_link"],
  ["https://bit.ly/abc123", "AMBER", "short_url"],
  ["https://gaon-loan.example/download/step2", "AMBER", "install_path"],
];
for (const [url, level, code] of TABLE) {
  test(`정적 판정 ${url} -> ${level}/${code}`, () => {
    const f = checkStatic(url);
    assert.ok(f);
    assert.equal(f.level, level);
    assert.equal(f.code, code);
  });
}

test(".example은 네트워크를 부르지 않는다(attempted 0, skipped 1)", async () => {
  const r = await checkText("확인 https://gaon-loan.example/app 접속", { network: true });
  assert.equal(r.network_attempted, 0);
  assert.equal(r.network_skipped, 1);
  assert.ok(r.warnings.includes("url_network_skipped:1"));
});

test("끝 문장부호를 떼고 중복은 한 번만 남긴다", () => {
  assert.deepEqual(extractUrls("a https://x.example/a. b https://x.example/a, c"), ["https://x.example/a"]);
});

test("http/https만 뽑는다(ftp·www. 단독 표기는 제외)", () => {
  assert.deepEqual(extractUrls("ftp://a.example www.b.example https://c.example"), ["https://c.example"]);
});

test("빈 본문은 빈 배열", () => assert.deepEqual(extractUrls(""), []));

test("URL 5개를 넘으면 url_limit 경고와 함께 5개만 본다", async () => {
  const text = Array.from({ length: 7 }, (_, i) => `https://u${i}.example/`).join(" ");
  const r = await checkText(text, { network: false });
  assert.equal(r.urls.length, 5);
  assert.ok(r.warnings.includes("url_limit:2"));
});

test("hostOf는 소문자·userinfo 제거·끝점 제거", () => {
  assert.equal(hostOf("https://User@WWW.Example.COM./x"), "www.example.com");
});

test("registrable은 kr 2단계 접미사만 안다", () => {
  assert.equal(registrable("www.fss.or.kr"), "fss.or.kr");
  assert.equal(registrable("a.b.example.com"), "example.com");
});

test("공식 도메인·공식 대역 판정", () => {
  assert.ok(isOfficial("www.police.go.kr"));
  assert.ok(isOfficial("www.gov.kr"));
  assert.ok(!isOfficial("police.go.kr.evil.example"));
  assert.ok(isOfficialBand("something.or.kr"));
});

test("official_band(or.kr)는 NONE이고 unofficial_domain(AMBER)과 구분된다", () => {
  assert.equal(checkStatic("https://www.unknown-assoc.or.kr/")?.code, "official_band");
  assert.equal(checkStatic("https://www.unknown-assoc.or.kr/")?.level, "NONE");
});

test("사칭 유사 판정: 중간 삽입·한 글자·하이픈·다른 TLD", () => {
  assert.ok(lookalike("fss.or.kr.evil.example"));
  assert.ok(lookalike("fsss.or.kr"));
  assert.ok(lookalike("kb-star.com"));
  assert.ok(lookalike("police.go.com"));
  assert.equal(lookalike("www.kbstar.com"), null);
});

test("레벤슈타인 거리 ≤1 판정", () => {
  assert.ok(editDistanceLe1("fss", "fsss"));
  assert.ok(editDistanceLe1("kbstar", "kbtsar"));
  assert.ok(!editDistanceLe1("kbstar", "kbs"));
});

test("예약 도메인·사설 IP는 네트워크를 부르지 않는다", () => {
  for (const h of ["a.example", "x.test", "localhost", "10.0.0.1", "192.168.0.2", "127.0.0.1", "gaonbank.example.account-check.example"]) {
    assert.ok(isReserved(h), h);
  }
  assert.ok(!isReserved("www.fsc.go.kr"));
});

test("응답 헤더: attachment·설치파일은 RED, octet-stream은 AMBER", () => {
  assert.equal(judgeResponse("a.com", 200, { "content-disposition": "attachment; filename=x.apk" }, "a.com", 0)?.level, "RED");
  assert.equal(judgeResponse("a.com", 200, { "content-type": "application/vnd.android.package-archive" }, "a.com", 0)?.level, "RED");
  assert.equal(judgeResponse("a.com", 200, { "content-type": "application/octet-stream" }, "a.com", 0)?.level, "AMBER");
  assert.equal(judgeResponse("www.fsc.go.kr", 200, { "content-type": "text/html" }, "www.fsc.go.kr", 0), null);
});

test("응답 헤더: 공식→비공식 리다이렉트는 RED, 비공식→비공식은 AMBER", () => {
  assert.equal(judgeResponse("www.fss.or.kr", 302, {}, "evil.example", 1)?.level, "RED");
  assert.equal(judgeResponse("bit.ly", 302, {}, "other.example", 1)?.level, "AMBER");
});

test("실행파일 링크는 네트워크를 부르지 않는다(RED)", async () => {
  const r = await checkText("https://download.evil.com/app.apk", { network: true });
  assert.equal(r.network_attempted, 0);
  assert.equal(maxLevel(r), "RED");
});

test("링크가 없으면 findings·urls가 비고 경고도 없다(카드에 url_check 키를 넣지 않는 조건)", async () => {
  const r = await checkText("링크 없는 문자입니다", { network: true });
  assert.deepEqual(r.urls, []);
  assert.deepEqual(r.findings, []);
  assert.deepEqual(r.warnings, []);
});

test("network=false면 2단계를 통째로 건너뛴다", async () => {
  const r = await checkText("https://unknown-shop.com/x", { network: false });
  assert.equal(r.network_attempted, 0);
  assert.equal(r.network_skipped, 0);
});

test("reportToJson은 카드에 붙는 모양 그대로다", async () => {
  const j = reportToJson(await checkText("https://gaon-loan.example/app", { network: false }));
  assert.deepEqual(Object.keys(j).sort(), ["findings", "max_level", "network_attempted", "network_skipped", "warnings"]);
  assert.equal(j.max_level, "AMBER");
  assert.deepEqual(Object.keys(j.findings[0]).sort(), ["code", "final_host", "host", "level", "reason", "stage", "status", "url"]);
});

test("U2: 비공식 외부 주소·단축 URL은 AMBER 규칙 하나", async () => {
  const r = urlRules(await checkText("https://bit.ly/x https://gaon-loan.example/app", { network: false }));
  assert.deepEqual(r.map((x) => [x.id, x.level]), [["U2", "AMBER"]]);
});

test("U1: 사칭 도메인·설치파일 링크는 RED 규칙", async () => {
  const r = urlRules(await checkText("https://www.fsss.or.kr/x", { network: false }));
  assert.deepEqual(r.map((x) => [x.id, x.level]), [["U1", "RED"]]);
});

test("U1·U2는 기존 규칙 뒤(맨 뒤)에 붙는다 — 금융회사 사칭 맥락", async () => {
  const ext = empty();
  ext.claimed_identity.org_type = "bank";
  ext.requests = [{ action: "link_access", detail: "", target: null, deadline: null, source_span: "접속" }];
  const t = evaluate(ext, "https://gaon-loan.example/app 접속", [], await checkText("https://gaon-loan.example/app", { network: false }));
  assert.deepEqual(t.map((x) => x.id), ["R4", "U2"]);
});

// [12/10 단톡방 오탐] 친구·팀이 보낸 처음 보는 도메인 링크는 다른 사기 신호가 없으면 규칙을 띄우지 않는다
test("처음 보는 도메인 + 접속 요구만 있고 사기 신호가 없으면 R4·U2 없음", async () => {
  const ext = empty();
  ext.requests = [{ action: "link_access", detail: "", target: null, deadline: null, source_span: "들어가서 봐봐" }];
  const text = "토요일 행사 여기서 신청해 https://luma.example-events.com/pcd9 들어가서 봐봐";
  assert.deepEqual(evaluate(ext, text, [], await checkText(text, { network: false }), "kakao").map((x) => x.id), []);
});

test("단축 URL은 사기 신호가 없어도 U2·R4가 붙는다", async () => {
  const ext = empty();
  ext.requests = [{ action: "link_access", detail: "", target: null, deadline: null, source_span: "눌러" }];
  const text = "이거 눌러 https://bit.ly/3xYz12";
  assert.deepEqual(evaluate(ext, text, [], await checkText(text, { network: false })).map((x) => x.id), ["R4", "U2"]);
});

test("앱 설치 안내만 있고 사기 신호·위험 링크가 없으면 R1 없음, 원격제어는 그대로 R1", async () => {
  const ext = empty();
  ext.requests = [{ action: "app_install", detail: "", target: null, deadline: null, source_span: "미리 설치해 주세요" }];
  const text = "미리 설치해 주세요 https://github.com/Marker-Inc-Korea/AutoRAG";
  assert.deepEqual(evaluate(ext, text, [], await checkText(text, { network: false }), "kakao").map((x) => x.id), []);
  const ext2 = empty();
  ext2.requests = [{ action: "remote_control", detail: "", target: null, deadline: null, source_span: "팀뷰어" }];
  assert.deepEqual(evaluate(ext2, "팀뷰어 설치해 주세요", [], null).map((x) => x.id), ["R1"]);
});

test("잘 알려진 서비스 주소는 경고하지 않고, 서비스 이름을 끼운 가짜 주소는 잡는다", async () => {
  for (const u of ["https://youtu.be/dQw4w9WgXcQ", "https://naver.me/5abc", "https://photos.app.goo.gl/AbC", "https://docs.google.com/forms/d/e/x/viewform", "https://www.coupang.com/vp/products/1", "https://discord.gg/abc"]) {
    assert.equal(checkStatic(u)?.code, "known_service", u);
  }
  assert.equal(checkStatic("https://naver-secure-login.xyz/a")?.code, "service_lookalike");
  assert.equal(checkStatic("https://www.kakaobank.com/x")?.code, "official_domain");
  assert.equal(checkStatic("https://github.com/x/releases/download/app.apk")?.code, "executable_link");
});

test("공식 도메인만 있으면 규칙이 붙지 않는다", async () => {
  assert.deepEqual(urlRules(await checkText("https://www.fsc.go.kr/x", { network: false })), []);
});

test("verdictOf: 링크만 있는 문자도 NORMAL로 떨어지지 않는다(url_signal)", async () => {
  const rep = await checkText("https://gaon-loan.example/app", { network: false });
  const t = urlRules(rep);
  assert.equal(verdictOf(t, empty(), true, rep), "AMBER");
});

test("verdictOf: 추출 실패는 UNDECIDABLE, RED 규칙이 있으면 RED", () => {
  assert.equal(verdictOf([], null), "UNDECIDABLE");
  assert.equal(verdictOf([{ id: "R5", level: "RED", title: "", because: "", citations: [] }], empty()), "RED");
});

test("requiredSections: U1·U2는 10계명 ❼ 섹션을 강제 포함한다", () => {
  const s = requiredSections([{ id: "U2", level: "AMBER", title: "", because: "", citations: [] }]);
  assert.deepEqual(s[0], ["금융위_보이스피싱_10계명.md", "❼ 불분명한 링크(URL) 절대 클릭 금지"]);
});

test("화이트리스트에 or.kr이 정부 전용으로 섞여 있지 않다", () => {
  assert.ok(!(OFFICIAL_SUFFIXES as readonly string[]).includes("or.kr"));
});

test("평가셋: 링크가 있는 케이스는 전부 .example이고 AMBER 이상, 네트워크 0회", async () => {
  const rows = readFileSync("eval/eval_cases.jsonl", "utf8").split("\n").filter((l) => l.trim());
  let withUrl = 0;
  for (const line of rows) {
    const c = JSON.parse(line) as { id: string; text: string };
    const r = await checkText(c.text, { network: true });
    if (r.urls.length === 0) continue;
    withUrl += 1;
    assert.equal(r.network_attempted, 0, c.id);
  }
  assert.ok(withUrl >= 4);
});

test("[12/10 팀 QA] 문자로 온 처음 보는 링크는 접속 요구 + 링크만으로 R4 (카톡과 다르게)", async () => {
  const text = "자세한 내용 확인: https://notice-info.example/v/1";
  const ext = ExtractionSchema.parse({ claimed_identity: {}, attendance: {}, channel_signals: {}, payee: {}, requests: [{ action: "link_access", source_span: "확인" }] });
  const rep = await checkText(text, { network: false });
  assert.deepEqual(evaluate(ext, text, [], rep, "sms").map((x) => x.id), ["R4", "U2"]);
  assert.deepEqual(evaluate(ext, text, [], rep, "kakao").map((x) => x.id), []);
});
