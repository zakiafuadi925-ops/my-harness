import fs from "node:fs/promises";
import path from "node:path";
import { AgentHarness } from "./harness.js";

const SANDBOX_ROOT = path.resolve(process.cwd(), "sandbox");
const MAX_FILE_BYTES = 64 * 1024; // 64 KB batas baca per file

function createReadFileTool(sandboxRoot: string) {
  return {
    name: "read_file",
    description:
      "Read a UTF-8 text file strictly inside the sandbox directory.",
    parameters: {
      type: "object",
      properties: {
        relative_path: {
          type: "string",
          description: "Relative path inside sandbox, e.g. 'catatan.txt'",
        },
      },
      required: ["relative_path"],
      additionalProperties: false,
    },
    execute: async (args: Record<string, unknown>): Promise<string> => {
      const rel = args.relative_path;
      if (typeof rel !== "string" || rel.trim() === "") {
        throw new Error("relative_path must be a non-empty string");
      }
      if (path.isAbsolute(rel)) {
        throw new Error("Absolute paths are forbidden");
      }

      const resolvedRoot = await fs.realpath(sandboxRoot);
      const candidate = path.resolve(resolvedRoot, rel);

      // Cegah path traversal (../..)
      const insideRoot =
        candidate === resolvedRoot ||
        candidate.startsWith(resolvedRoot + path.sep);
      if (!insideRoot) {
        throw new Error("Path escapes sandbox boundary");
      }

      // Cegah symlink di dalam sandbox menunjuk ke luar sandbox
      const realTarget = await fs.realpath(candidate);
      const realInsideRoot =
        realTarget === resolvedRoot ||
        realTarget.startsWith(resolvedRoot + path.sep);
      if (!realInsideRoot) {
        throw new Error("Symlink escapes sandbox boundary");
      }

      const stat = await fs.stat(realTarget);
      if (!stat.isFile()) {
        throw new Error("Target is not a regular file");
      }
      if (stat.size > MAX_FILE_BYTES) {
        throw new Error(`File exceeds ${MAX_FILE_BYTES} bytes limit`);
      }

      return fs.readFile(realTarget, "utf8");
    },
  };
}

async function main() {
  await fs.mkdir(SANDBOX_ROOT, { recursive: true });

  const baseUrl = process.env.ROUTER_BASE_URL ?? "http://127.0.0.1:4000/v1";
  const apiKey = process.env.ROUTER_API_KEY ?? "local-9router";
  const model = process.env.ROUTER_MODEL ?? "free-default";

  const harness = new AgentHarness({
    baseUrl,
    apiKey,
    model,
    maxSteps: 4,
    maxToolOutputChars: 3_000,
    maxContextChars: 20_000,
  });

  harness.registerTool(createReadFileTool(SANDBOX_ROOT));

  const goal =
    "Baca file catatan.txt di sandbox lalu rangkum isinya dalam 2 kalimat.";
  const answer = await harness.run(goal);

  console.log("\n=== FINAL ANSWER ===");
  console.log(answer);
}

main().catch((err) => {
  console.error("FATAL:", err);
  process.exit(1);
});
