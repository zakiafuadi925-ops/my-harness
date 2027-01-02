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

  const harness = new AgentHarness({
    baseUrl,
    apiKey,
    model,
    maxSteps: 4,
    maxToolOutputChars: 3_000,
    maxContextChars: 20_000,
  });

  harness.registerTool(createReadFileTool(SANDBOX_ROOT));
  harness.registerTool({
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
    execute: async (args) => {
      const targetDir = await resolveSafeSandboxTarget(
        args.relative_path,
        true,
      );
      const stat = await fs.stat(targetDir);
      if (!stat.isDirectory()) {
        throw new Error("Target is not a directory");
      }

      const entries = await fs.readdir(targetDir, { withFileTypes: true });
      const sorted = entries
        .sort((a, b) => {
          if (a.isDirectory() !== b.isDirectory())
            return a.isDirectory() ? -1 : 1;
          return a.name.localeCompare(b.name);
        })
        .slice(0, 200);

      const lines = sorted.map((entry) => {
        if (entry.isDirectory()) return `[DIR]  ${entry.name}/`;
        if (entry.isSymbolicLink()) return `[LINK] ${entry.name}`;
        return `[FILE] ${entry.name}`;
      });

      const sandboxReal = await fs.realpath(SANDBOX_ROOT);
      const header = `dir: ${path.relative(sandboxReal, targetDir) || "."}`;
      const suffix =
        entries.length > 200
          ? `\n...(${entries.length - 200} more entries truncated)`
          : "";
      return `${header}\n${lines.join("\n") || "(empty)"}${suffix}`;
    },
  });

  const goal =
    process.argv.slice(2).join(" ").trim() ||
    "Gunakan list_dir untuk melihat isi ./sandbox, lalu baca catatan.txt dan ringkas isinya.";

  const answer = await harness.run(goal);
  console.log("\n=== FINAL ANSWER ===\n" + answer);
}

main().catch((err) => {
  console.error("FATAL:", err);
  process.exit(1);
});
