import { Agent } from "undici";
import type { JsonlRunLogger } from "./logger.js";

export type ToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

export type Message =
  | {
      role: "system" | "user" | "assistant";
      content: string | null;
      tool_calls?: ToolCall[];
    }
  | { role: "tool"; tool_call_id: string; content: string };

export type ToolSpec = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  execute: (args: Record<string, unknown>) => Promise<string>;
};

export type HarnessConfig = {
  baseUrl: string; // contoh: http://localhost:3000/v1
  apiKey: string; // key 9Router
  model: string; // nama alias/combo di 9Router
  maxSteps?: number;
  maxToolOutputChars?: number;
  maxContextChars?: number;
  timeoutMs?: number;
  logger?: JsonlRunLogger;
};

const routerDispatcher = new Agent({
  headersTimeout: 120_000,
  bodyTimeout: 120_000,
});

type AssistantMessage = Extract<Message, { role: "assistant" }>;

type RouterCallResult = {
  message: AssistantMessage;
  status: number;
};
export class AgentHarness {
  private tools = new Map<string, ToolSpec>();

  constructor(private config: HarnessConfig) {}

  registerTool(tool: ToolSpec) {
    this.tools.set(tool.name, tool);
  }

  private approxChars(messages: Message[]): number {
    return messages.reduce((sum, m) => sum + JSON.stringify(m).length, 0);
  }

  private trimOldToolOutputs(messages: Message[]): void {
    const limit = this.config.maxContextChars ?? 20_000;
    if (this.approxChars(messages) <= limit) return;

    for (let i = 1; i < messages.length - 2; i++) {
      const msg = messages[i];
      if (msg.role === "tool" && msg.content.length > 400) {
        msg.content = `${msg.content.slice(0, 400)}\n...[trimmed for context budget]`;
      }
      if (this.approxChars(messages) <= limit) break;
    }
  }

  private parseSseToMessage(rawText: string): AssistantMessage {
    let content = "";
    const callsByIndex = new Map<number, ToolCall>();

    for (const line of rawText.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const data = trimmed.slice(5).trim();
      if (!data || data === "[DONE]") continue;

      let chunk: {
        choices?: Array<{
          delta?: {
            content?: string | null;
            tool_calls?: Array<{
              index?: number;
              id?: string;
              type?: "function";
              function?: { name?: string; arguments?: string };
            }>;
          };
        }>;
      };

      try {
        chunk = JSON.parse(data);
      } catch {
        continue;
      }

      const delta = chunk.choices?.[0]?.delta;
      if (!delta) continue;

      if (typeof delta.content === "string") {
        content += delta.content;
      }

      for (const tc of delta.tool_calls ?? []) {
        const idx = tc.index ?? 0;
        const existing = callsByIndex.get(idx) ?? {
          id: tc.id ?? `call_${idx}`,
          type: "function" as const,
          function: { name: "", arguments: "" },
        };
        if (tc.id) existing.id = tc.id;
        if (tc.function?.name) existing.function.name += tc.function.name;
        if (tc.function?.arguments)
          existing.function.arguments += tc.function.arguments;
        callsByIndex.set(idx, existing);
      }
    }

    const toolCalls = [...callsByIndex.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => v);

    return {
      role: "assistant",
      content: content || null,
      ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
    };
  }

  private async call9Router(messages: Message[]): Promise<RouterCallResult> {
    const url = `${this.config.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const tools = [...this.tools.values()].map((t) => ({
      type: "function",
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));

    const started = Date.now();
    const timeoutMs = this.config.timeoutMs ?? 120_000;

    const res = await fetch(url, {
      method: "POST",
      dispatcher: routerDispatcher,
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.config.apiKey}`,
      },
      body: JSON.stringify({
        model: this.config.model,
        messages,
        tools,
        tool_choice: tools.length > 0 ? "auto" : undefined,
        stream: false,
      }),
    } as RequestInit & { dispatcher?: Agent });

    const rawText = await res.text();
    const elapsedMs = Date.now() - started;
    console.log(`  <- 9Router HTTP ${res.status} in ${elapsedMs}ms`);

    if (!res.ok) {
      throw new Error(`9Router HTTP ${res.status}: ${rawText.slice(0, 500)}`);
    }

    const trimmed = rawText.trimStart();
    if (
      trimmed.startsWith("data:") ||
      res.headers.get("content-type")?.includes("text/event-stream")
    ) {
      return {
        message: this.parseSseToMessage(rawText),
        status: res.status,
      };
    }

    const json = JSON.parse(rawText) as {
      choices?: Array<{ message?: AssistantMessage }>;
    };
    const message = json.choices?.[0]?.message;
    if (!message) throw new Error("9Router returned empty choices[0].message");
    return { message, status: res.status };
  }

  async run(
    goal: string,
    systemPrompt = "Be concise. Use tools when needed. Verify before answering.",
  ): Promise<string> {
    const messages: Message[] = [
      { role: "system", content: systemPrompt },
      { role: "user", content: goal },
    ];

    const maxSteps = this.config.maxSteps ?? 4;
    const maxOutputChars = this.config.maxToolOutputChars ?? 3_000;

    const logger = this.config.logger;
    const runStartedAt = performance.now();
    let stepsUsed = 0;

    logger?.log({
      event: "run_start",
      model: this.config.model,
      max_steps: maxSteps,
      goal_chars: goal.length,
    });

    try {
      for (let step = 1; step <= maxSteps; step++) {
        stepsUsed = step;
        this.trimOldToolOutputs(messages);
        const charsBefore = this.approxChars(messages);

        console.log(
          `[step ${step}/${maxSteps}] model=${this.config.model} ctx_chars=${charsBefore}`,
        );
        logger?.log({
          event: "step_start",
          step,
          ctx_chars: charsBefore,
        });

        const llmStart = performance.now();
        const llmRes = await this.call9Router(messages);
        const llmLatencyMs = Math.round(performance.now() - llmStart);
        const assistantMsg = llmRes.message;
        messages.push(assistantMsg);

        const calls = assistantMsg.tool_calls ?? [];
        logger?.log({
          event: "llm_response",
          step,
          status: llmRes.status,
          latency_ms: llmLatencyMs,
          tool_calls_count: calls.length,
        });

        if (calls.length === 0) {
          logger?.log({
            event: "run_end",
            steps_used: stepsUsed,
            total_latency_ms: Math.round(performance.now() - runStartedAt),
            ok: true,
          });
          return assistantMsg.content ?? "";
        }

        for (const call of calls) {
          const fnName = call.function?.name ?? "";
          const rawArgs = call.function?.arguments ?? "{}";
          console.log(
            `  -> tool_call id=${call.id} name=${fnName} args=${rawArgs}`,
          );
          logger?.log({
            event: "tool_call",
            step,
            tool_call_id: call.id,
            tool: fnName,
            args_chars: rawArgs.length,
          });

          const spec = this.tools.get(fnName);
          if (!spec) {
            const errMsg = `Tool "${fnName}" is not registered.`;
            logger?.log({
              event: "tool_result",
              step,
              tool_call_id: call.id,
              tool: fnName,
              ok: false,
              latency_ms: 0,
              raw_chars: 0,
              sent_chars: 0,
              error: errMsg,
            });
            messages.push({
              role: "tool",
              tool_call_id: call.id,
              content: `ERROR: ${errMsg}`,
            });
            continue;
          }

          let parsedArgs: Record<string, unknown>;
          try {
            const parsed = JSON.parse(rawArgs);
            if (
              !parsed ||
              typeof parsed !== "object" ||
              Array.isArray(parsed)
            ) {
              throw new Error("Arguments must be a JSON object");
            }
            parsedArgs = parsed as Record<string, unknown>;
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : String(err);
            logger?.log({
              event: "tool_result",
              step,
              tool_call_id: call.id,
              tool: fnName,
              ok: false,
              latency_ms: 0,
              raw_chars: rawArgs.length,
              sent_chars: 0,
              error: `Invalid JSON arguments (${errMsg})`,
            });
            messages.push({
              role: "tool",
              tool_call_id: call.id,
              content: `ERROR: Invalid JSON arguments (${errMsg})`,
            });
            continue;
          }

          const toolStart = performance.now();
          try {
            const rawOutput = await spec.execute(parsedArgs);
            const toolLatencyMs = Math.round(performance.now() - toolStart);
            const clipped =
              rawOutput.length > maxOutputChars
                ? `${rawOutput.slice(0, maxOutputChars)}\n...[truncated]`
                : rawOutput;

            console.log(
              `  <- tool_result chars=${rawOutput.length} (sent=${clipped.length})`,
            );
            logger?.log({
              event: "tool_result",
              step,
              tool_call_id: call.id,
              tool: fnName,
              ok: true,
              latency_ms: toolLatencyMs,
              raw_chars: rawOutput.length,
              sent_chars: clipped.length,
            });
            messages.push({
              role: "tool",
              tool_call_id: call.id,
              content: clipped,
            });
          } catch (err) {
            const toolLatencyMs = Math.round(performance.now() - toolStart);
            const msg = err instanceof Error ? err.message : String(err);
            console.warn(`  <- tool_error: ${msg}`);
            logger?.log({
              event: "tool_result",
              step,
              tool_call_id: call.id,
              tool: fnName,
              ok: false,
              latency_ms: toolLatencyMs,
              raw_chars: 0,
              sent_chars: 0,
              error: msg,
            });
            messages.push({
              role: "tool",
              tool_call_id: call.id,
              content: `TOOL_ERROR: ${msg}`,
            });
          }
        }
      }

      logger?.log({
        event: "run_end",
        steps_used: stepsUsed,
        total_latency_ms: Math.round(performance.now() - runStartedAt),
        ok: false,
        error: "Reached maxSteps without a final response.",
      });
      return "STOPPED: Reached maxSteps without a final response.";
    } catch (err) {
      logger?.log({
        event: "run_end",
        steps_used: stepsUsed,
        total_latency_ms: Math.round(performance.now() - runStartedAt),
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    } finally {
      await logger?.flush();
    }
  }
}
