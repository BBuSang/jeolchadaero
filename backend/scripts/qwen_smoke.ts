// npx tsx --env-file=.env scripts/qwen_smoke.ts  (= npm run smoke) — Qwen 키·리전·모델이 맞는지 한 줄로 확인
import OpenAI from "openai";
const c = new OpenAI({ baseURL: process.env.QWEN_BASE_URL!, apiKey: process.env.QWEN_API_KEY! });
const t = Date.now();
const r = await c.chat.completions.create({
  model: process.env.QWEN_MODEL ?? "qwen3.7-plus",
  messages: [{ role: "user", content: 'JSON으로 {"ok":true} 만 출력해' }],
  response_format: { type: "json_object" },
  temperature: 0,
  ...({ enable_thinking: false } as object),
});
console.log(r.choices[0]?.message?.content, `${Date.now() - t}ms`, r.model);
