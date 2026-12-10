// src/jobs.ts — job 이벤트 버퍼 + SSE 재생 (1.3의 "버퍼링 필수")
type Client = { write: (chunk: string) => void; end: () => void };

export interface JobEvent {
  // extraction·verdict: 12/9 스트리밍 UI(1.3). call: Qwen API·AutoRAG 호출 기록(화면의 「API 호출 기록」 패널, 선택 이벤트)
  event: "stage" | "extraction" | "evidence" | "verdict" | "call" | "result" | "error" | "done";
  data: unknown;
}

export interface Job {
  id: string;
  events: JobEvent[];
  clients: Set<Client>;
  finished: boolean;
  createdAt: number;
}

const jobs = new Map<string, Job>();

export function createJob(id: string): Job {
  const job: Job = { id, events: [], clients: new Set(), finished: false, createdAt: Date.now() };
  jobs.set(id, job);
  return job;
}

export function getJob(id: string): Job | undefined {
  return jobs.get(id);
}

export function emit(job: Job, event: JobEvent["event"], data: unknown): void {
  const e: JobEvent = { event, data };
  job.events.push(e);
  const chunk = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of job.clients) c.write(chunk);
  if (event === "done") {
    job.finished = true;
    for (const c of job.clients) c.end(); // done 뒤에는 스트림을 닫는다(EventSource 재연결 방지는 프론트 close())
    job.clients.clear();
  }
}

/** 늦게 접속한 클라이언트에게 처음부터 다시 흘려보낸다(이벤트 유실 방지). */
export function attach(job: Job, client: Client): () => void {
  for (const e of job.events) client.write(`event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`);
  if (job.finished) {
    client.end();
    return () => {};
  }
  job.clients.add(client);
  return () => job.clients.delete(client);
}

export function cleanup(maxAgeMs = 60 * 60 * 1000): void {
  const now = Date.now();
  for (const [id, job] of jobs) if (now - job.createdAt > maxAgeMs) jobs.delete(id);
}

export function lastResult(job: Job): unknown {
  for (let i = job.events.length - 1; i >= 0; i -= 1) if (job.events[i].event === "result") return job.events[i].data;
  return undefined;
}
