import fs from "node:fs/promises";
import path from "node:path";
import { AgentHarness } from "./harness.js";
import crypto from "node:crypto";
import { JsonlRunLogger } from "./logger.js";
import {
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MAX_LIST_ENTRIES,
  listSandboxDir,
  readSandboxFile,
} from "./sandbox.js";

const SANDBOX_ROOT = path.resolve(process.cwd(), "sandbox");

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
    execute: async (args: Record<string, unknown>): Promise<string> =>
      readSandboxFile(sandboxRoot, args.relative_path, DEFAULT_MAX_FILE_BYTES),
  };
}

function createListDirTool(sandboxRoot: string) {
  return {
    name: "list_dir",
    description:
      "List files and subdirectories inside ./sandbox (read-only). Defaults to sandbox root.",
    parameters: {
      type: "object",
      properties: {
        relative_path: {
          type: "string",
          description: "Optional relative path inside ./sandbox (default: '.')",
        },
      },
      additionalProperties: false,
    },
    execute: async (args: Record<string, unknown>): Promise<string> => {
      const { header, entries, totalCount } = await listSandboxDir(
        sandboxRoot,
        args.relative_path,
        DEFAULT_MAX_LIST_ENTRIES,
      );
      const suffix =
        totalCount > DEFAULT_MAX_LIST_ENTRIES
          ? `\n...(${totalCount - DEFAULT_MAX_LIST_ENTRIES} more entries truncated)`
          : "";
      return `${header}\n${entries.join("\n") || "(empty)"}${suffix}`;
    },
  };
}

function isSubPath(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

async function resolveSafeSandboxTarget(
  rawRelPath: unknown,
  allowEmpty = false,
): Promise<string> {
  const relInput = typeof rawRelPath === "string" ? rawRelPath.trim() : "";
  if (!relInput && !allowEmpty) {
    throw new Error("relative_path is required");
  }
  if (relInput.includes("\0")) {
    throw new Error("Null bytes are not allowed in path");
  }
  if (path.isAbsolute(relInput)) {
    throw new Error("Absolute paths are not allowed");
  }

  const sandboxReal = await fs.realpath(SANDBOX_ROOT);
  const candidate = path.resolve(sandboxReal, relInput || ".");

  if (!isSubPath(sandboxReal, candidate)) {
    throw new Error("Path escapes sandbox root");
  }

  const targetReal = await fs.realpath(candidate);
  if (!isSubPath(sandboxReal, targetReal)) {
    throw new Error("Resolved symlink escapes sandbox root");
  }

  return targetReal;
}

async function main() {
  await fs.mkdir(SANDBOX_ROOT, { recursive: true });

  const baseUrl = process.env.ROUTER_BASE_URL ?? "http://localhost:3000/v1";
  const apiKey = process.env.ROUTER_API_KEY ?? "local-9router";
  const model = process.env.ROUTER_MODEL ?? "Kurisu";

  const runId = crypto.randomUUID().slice(0, 8);
  const logger = new JsonlRunLogger(runId);
  const logFile = await logger.init();

  const harness = new AgentHarness({
    baseUrl,
    apiKey,
    model,
    maxSteps: 4,
    maxToolOutputChars: 3_000,
    maxContextChars: 20_000,
    logger,
  });

  harness.registerTool(createReadFileTool(SANDBOX_ROOT));
  harness.registerTool(createListDirTool(SANDBOX_ROOT));

  const goal =
    process.argv.slice(2).join(" ").trim() ||
    "Gunakan list_dir untuk melihat isi ./sandbox, lalu baca catatan.txt dan ringkas isinya.";

  try {
    const answer = await harness.run(goal);
    console.log("\n=== FINAL ANSWER ===\n" + answer);
  } finally {
    await logger.flush();
    console.error(`[log] ${logFile}`); // stderr, tidak mengotori stdout utama
  }
}

main().catch((err) => {
  console.error("FATAL:", err);
  process.exit(1);
});
