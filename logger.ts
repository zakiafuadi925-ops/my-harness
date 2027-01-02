import fs from "node:fs/promises";
import path from "node:path";

export type RunLogEvent =
  | {
      ts: string;
      run_id: string;
      event: "run_start";
      model: string;
      max_steps: number;
      goal_chars: number;
    }
  | {
      ts: string;
      run_id: string;
      event: "step_start";
      step: number;
      ctx_chars: number;
    }
  | {
      ts: string;
      run_id: string;
      event: "llm_response";
      step: number;
      status: number;
      latency_ms: number;
      tool_calls_count: number;
    }
  | {
      ts: string;
      run_id: string;
      event: "tool_call";
      step: number;
      tool_call_id: string;
      tool: string;
      args_chars: number;
    }
  | {
      ts: string;
      run_id: string;
      event: "tool_result";
      step: number;
      tool_call_id: string;
      tool: string;
      ok: boolean;
      latency_ms: number;
      raw_chars: number;
      sent_chars: number;
      error?: string;
    }
  | {
      ts: string;
      run_id: string;
      event: "run_end";
      steps_used: number;
      total_latency_ms: number;
      ok: boolean;
      error?: string;
    };

export class JsonlRunLogger {
  private readonly filePath: string;
  private queue: Promise<void> = Promise.resolve();

  constructor(
    public readonly runId: string,
    logsDir = path.resolve(process.cwd(), "logs"),
  ) {
    const safeStamp = new Date().toISOString().replace(/[:.]/g, "-");
    this.filePath = path.join(logsDir, `run-${safeStamp}-${runId}.jsonl`);
  }

  async init(): Promise<string> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    return this.filePath;
  }

  log(entry: Omit<RunLogEvent, "ts" | "run_id">): void {
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      run_id: this.runId,
      ...entry,
    });

    // Serialisasi tulis agar urutan baris JSONL tidak saling tumpang tindih
    this.queue = this.queue
      .then(() => fs.appendFile(this.filePath, `${line}\n`, "utf8"))
      .catch((err) => {
        console.error("[logger] gagal menulis JSONL:", err);
      });
  }

  async flush(): Promise<void> {
    await this.queue;
  }
}
