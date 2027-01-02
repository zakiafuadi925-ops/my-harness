import fs from "node:fs/promises";
import path from "node:path";

export const DEFAULT_MAX_FILE_BYTES = 64 * 1024; // 64 KB
export const DEFAULT_MAX_LIST_ENTRIES = 200;

export function isSubPath(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export async function resolveSafeSandboxTarget(
  sandboxRoot: string,
  rawRelPath: unknown,
  allowEmpty = false,
): Promise<{ sandboxReal: string; targetReal: string }> {
  const relInput = typeof rawRelPath === "string" ? rawRelPath.trim() : "";
  if (!relInput && !allowEmpty) {
    throw new Error("relative_path must be a non-empty string");
  }
  if (relInput.includes("\0")) {
    throw new Error("Null bytes are not allowed in path");
  }
  if (path.isAbsolute(relInput)) {
    throw new Error("Absolute paths are not allowed");
  }

  const sandboxReal = await fs.realpath(sandboxRoot);
  const candidate = path.resolve(sandboxReal, relInput || ".");

  if (!isSubPath(sandboxReal, candidate)) {
    throw new Error("Path escapes sandbox root");
  }

  const targetReal = await fs.realpath(candidate);
  if (!isSubPath(sandboxReal, targetReal)) {
    throw new Error("Resolved symlink escapes sandbox root");
  }

  return { sandboxReal, targetReal };
}

export async function readSandboxFile(
  sandboxRoot: string,
  rawRelPath: unknown,
  maxFileBytes = DEFAULT_MAX_FILE_BYTES,
): Promise<string> {
  const { targetReal } = await resolveSafeSandboxTarget(
    sandboxRoot,
    rawRelPath,
    false,
  );
  const stat = await fs.stat(targetReal);
  if (!stat.isFile()) {
    throw new Error("Target is not a regular file");
  }
  if (stat.size > maxFileBytes) {
    throw new Error(`File exceeds ${maxFileBytes} bytes limit`);
  }
  return fs.readFile(targetReal, "utf8");
}

export async function listSandboxDir(
  sandboxRoot: string,
  rawRelPath: unknown,
  maxEntries = DEFAULT_MAX_LIST_ENTRIES,
): Promise<{ header: string; entries: string[]; totalCount: number }> {
  const { sandboxReal, targetReal } = await resolveSafeSandboxTarget(
    sandboxRoot,
    rawRelPath,
    true,
  );
  const stat = await fs.stat(targetReal);
  if (!stat.isDirectory()) {
    throw new Error("Target is not a directory");
  }

  const dirents = await fs.readdir(targetReal, { withFileTypes: true });
  const sorted = dirents
    .sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    })
    .slice(0, maxEntries);

  const entries = sorted.map((entry) => {
    if (entry.isDirectory()) return `[DIR]  ${entry.name}/`;
    if (entry.isSymbolicLink()) return `[LINK] ${entry.name}`;
    return `[FILE] ${entry.name}`;
  });

  const relDir = path.relative(sandboxReal, targetReal) || ".";
  return {
    header: `dir: ${relDir}`,
    entries,
    totalCount: dirents.length,
  };
}
