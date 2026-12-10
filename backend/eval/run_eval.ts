// eval/run_eval.ts — 103건 평가 러너 (CLAUDE_2 7장)
//   npx tsx eval/run_eval.ts --mode qwen     --base-url http://localhost:8000 --out eval/results/qwen.jsonl
//   npx tsx eval/run_eval.ts --mode qwen+rag --base-url http://localhost:8000 --out eval/results/qwen_rag.jsonl
//   npx tsx eval/run_eval.ts --report        --out eval/results/report.md
// 옵션: --only RED-01,AMB-01 (일부만) · --limit N · --cases 다른.jsonl
// 실패(타임아웃·500)는 predicted_label="ERROR"로 기록하고 계속 간다. 새 패키지 없음.
import { mkdirSync, readFileSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
import path from "node:path";

interface Case {
  id: string;
  channel: "sms" | "kakao" | "email";
  text: string;
  expected_label: string;
  expected_rules: string[];
}

interface Row {
  id: string;
  expected_label: string;
  predicted_label: string;
  expected_rules: string[];
  triggered_rules: string[];
  rule_recall: number | null;
  evidence_count: number;
  citation_total: number;
  citation_invalid: number;
  latency_ms: number;
  warnings: string[];
}

const argv = process.argv.slice(2);
const arg = (k: string) => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : undefined;
};
const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const RESULTS = path.join(HERE, "results");

function loadCases(): Case[] {
  const rows = readFileSync(arg("--cases") ?? path.join(HERE, "eval_cases.jsonl"), "utf8") // --cases: 다른 케이스 파일(QA용)
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Case);
  const only = arg("--only")?.split(",");
  const limit = Number(arg("--limit") ?? 0);
  const picked = only ? rows.filter((r) => only.includes(r.id)) : rows;
  return limit > 0 ? picked.slice(0, limit) : picked;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function post<T>(base: string, p: string, body: unknown): Promise<T> {
  const r = await fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${p} ${r.status} ${await r.text().catch(() => "")}`.slice(0, 200));
  return (await r.json()) as T;
}

interface Card {
  verdict: { label: string };
  triggered_rules: { id: string; citations: string[] }[];
  explanations: { citations: string[] }[];
  evidence: { e: number }[];
  meta: { warnings: string[]; elapsed_ms: number };
}

function score(c: Case, card: Card, latency: number): Row {
  const fired = card.triggered_rules.map((r) => r.id);
  const exp = c.expected_rules ?? [];
  const eSet = new Set(card.evidence.map((e) => e.e));
  const cites = [...card.triggered_rules.flatMap((r) => r.citations), ...card.explanations.flatMap((x) => x.citations)];
  const dangling = cites.filter((x) => !eSet.has(Number(String(x).replace(/\D/g, "")))).length;
  const unverified = card.meta.warnings
    .map((w) => /^quote_unverified:(\d+)/.exec(w)?.[1])
    .filter(Boolean)
    .reduce((a, n) => a + Number(n), 0);
  return {
    id: c.id,
    expected_label: c.expected_label,
    predicted_label: card.verdict.label,
    expected_rules: exp,
    triggered_rules: fired,
    rule_recall: exp.length ? exp.filter((r) => fired.includes(r)).length / exp.length : null,
    evidence_count: card.evidence.length,
    citation_total: cites.length,
    citation_invalid: dangling + unverified,
    latency_ms: latency,
    warnings: card.meta.warnings,
  };
}

async function run(mode: "qwen" | "qwen+rag", base: string, out: string) {
  const cases = loadCases();
  const sid = `eval_${mode === "qwen" ? "q" : "qr"}_${Date.now().toString(36)}`;
  console.log(`[eval] mode=${mode} cases=${cases.length} session=${sid}`);
  await post(base, "/api/session", { session_id: sid });
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, "");
  for (const [i, c] of cases.entries()) {
    const t0 = Date.now();
    let row: Row;
    try {
      const { job_id } = await post<{ job_id: string }>(base, "/api/analyze", {
        session_id: sid,
        messages: [{ channel: c.channel, text: c.text }],
        options: { skip_autorag: mode === "qwen" },
      });
      let card: Card | null = null;
      while (!card && Date.now() - t0 < Number(process.env.EVAL_WAIT_MS ?? 330_000)) {
        await sleep(1000);
        const r = await fetch(`${base}/api/result/${job_id}`);
        if (r.status === 200) {
          const body = (await r.json()) as Partial<Card>;
          if (body.verdict) card = body as Card;
        } else if (r.status !== 202) throw new Error(`result ${r.status}`);
      }
      if (!card) throw new Error("timeout");
      row = score(c, card, Date.now() - t0);
    } catch (e) {
      row = {
        id: c.id,
        expected_label: c.expected_label,
        predicted_label: "ERROR",
        expected_rules: c.expected_rules ?? [],
        triggered_rules: [],
        rule_recall: (c.expected_rules ?? []).length ? 0 : null,
        evidence_count: 0,
        citation_total: 0,
        citation_invalid: 0,
        latency_ms: Date.now() - t0,
        warnings: [String((e as Error).message ?? e)],
      };
    }
    appendFileSync(out, JSON.stringify(row) + "\n");
    const ok = row.predicted_label === row.expected_label ? "✓" : "✗";
    console.log(`${String(i + 1).padStart(3)}/${cases.length} ${ok} ${row.id} ${row.expected_label}→${row.predicted_label} [${row.triggered_rules.join(" ")}] ${row.latency_ms}ms`);
  }
  await fetch(`${base}/api/session/${sid}`, { method: "DELETE" }).catch(() => {});
  console.log(`[eval] wrote ${out}`);
}

/* ---------------- 리포트 ---------------- */
function load(file: string): Row[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Row);
}

function stats(rows: Row[]) {
  const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}% (${a}/${b})` : "—");
  const by = (l: string) => rows.filter((r) => r.expected_label === l);
  const hit = (rs: Row[]) => rs.filter((r) => r.predicted_label === r.expected_label).length;
  const recalls = rows.map((r) => r.rule_recall).filter((x): x is number => x != null);
  const flagged = rows.filter((r) => r.predicted_label === "RED" || r.predicted_label === "AMBER");
  const citeTotal = rows.reduce((a, r) => a + r.citation_total, 0);
  const citeBad = rows.reduce((a, r) => a + r.citation_invalid, 0);
  const normals = by("NORMAL");
  return {
    acc: pct(hit(rows), rows.length),
    red: pct(hit(by("RED")), by("RED").length),
    amber: pct(hit(by("AMBER")), by("AMBER").length),
    normal: pct(hit(normals), normals.length),
    fp: `${normals.filter((r) => r.predicted_label === "RED").length}건`,
    recall: recalls.length ? `${((100 * recalls.reduce((a, b) => a + b, 0)) / recalls.length).toFixed(1)}%` : "—",
    cite: citeTotal ? pct(citeTotal - citeBad, citeTotal) : "— (근거 없음)",
    evid: pct(flagged.filter((r) => r.evidence_count > 0).length, flagged.length),
    lat: rows.length ? `${(rows.reduce((a, r) => a + r.latency_ms, 0) / rows.length / 1000).toFixed(1)}초` : "—",
    err: `${rows.filter((r) => r.predicted_label === "ERROR").length}`,
    n: rows.length,
  };
}

function report(out: string) {
  const q = load(path.join(RESULTS, "qwen.jsonl"));
  const qr = load(path.join(RESULTS, "qwen_rag.jsonl"));
  const a = stats(q);
  const b = stats(qr);
  const line = (name: string, k: keyof ReturnType<typeof stats>) => `| ${name} | ${a[k]} | ${b[k]} |`;
  const wrong = (rows: Row[]) =>
    rows
      .filter((r) => r.predicted_label !== r.expected_label)
      .map((r) => {
        const missing = r.expected_rules.filter((x) => !r.triggered_rules.includes(x));
        const why =
          r.predicted_label === "ERROR"
            ? r.warnings[0] ?? "오류"
            : missing.length
              ? `기대 규칙 ${missing.join(",")} 미발동`
              : r.triggered_rules.length
                ? `추가 발동 ${r.triggered_rules.join(",")}`
                : "규칙 미발동";
        return `| ${r.id} | ${r.expected_label} | ${r.predicted_label} | ${r.triggered_rules.join(" ") || "—"} | ${why} |`;
      })
      .join("\n") || "| — | | | | 오분류 없음 |";
  const md = `# 평가 리포트 — Qwen 단독 vs Qwen + AutoRAG

생성: ${new Date().toISOString()} · 단독 ${a.n}건 · +AutoRAG ${b.n}건

| 지표 | Qwen 단독 | Qwen + AutoRAG |
|---|---|---|
${line("라벨 정확도", "acc")}
${line("RED 재현율", "red")}
${line("AMBER 재현율", "amber")}
${line("NORMAL 정확도", "normal")}
${line("NORMAL → RED 오탐", "fp")}
${line("규칙 재현율(rule_recall 평균)", "recall")}
${line("출처 인용 정확도", "cite")}
${line("근거 제시율(RED·AMBER 중 근거 있음)", "evid")}
${line("평균 지연", "lat")}
${line("ERROR", "err")}

## 오분류 — Qwen 단독
| id | 정답 | 예측 | 발동 규칙 | 왜 틀렸나 |
|---|---|---|---|---|
${wrong(q)}

## 오분류 — Qwen + AutoRAG
| id | 정답 | 예측 | 발동 규칙 | 왜 틀렸나 |
|---|---|---|---|---|
${wrong(qr)}
`;
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, md);
  console.log(md);
}

const base = (arg("--base-url") ?? "http://localhost:8000").replace(/\/$/, "");
if (argv.includes("--report")) {
  report(arg("--out") ?? path.join(RESULTS, "report.md"));
} else {
  const mode = arg("--mode");
  if (mode !== "qwen" && mode !== "qwen+rag") {
    console.error("--mode qwen | qwen+rag 또는 --report");
    process.exit(2);
  }
  await run(mode, base, arg("--out") ?? path.join(RESULTS, mode === "qwen" ? "qwen.jsonl" : "qwen_rag.jsonl"));
}
