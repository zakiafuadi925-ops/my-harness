import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { listSandboxDir, readSandboxFile } from "./sandbox.js";

const SANDBOX_ROOT = path.resolve(process.cwd(), "sandbox");

async function expectReject(label: string, fn: () => Promise<unknown>) {
  try {
    await fn();
    console.error(`[FAIL] ${label} -> seharusnya ditolak, tapi lolos!`);
    process.exitCode = 1;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.log(`[PASS] ${label} -> ditolak (${msg})`);
  }
}

async function run() {
  await fs.mkdir(SANDBOX_ROOT, { recursive: true });

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "harness-sec-"));
  const outsideFile = path.join(tmpDir, "secret.txt");
  await fs.writeFile(outsideFile, "TOP_SECRET", "utf8");

  const symlinkFile = path.join(SANDBOX_ROOT, "escape-file.txt");
  const symlinkDir = path.join(SANDBOX_ROOT, "escape-dir");
  const chainFileHop2 = path.join(SANDBOX_ROOT, "chain-file-hop2.txt");
  const chainFileHop1 = path.join(SANDBOX_ROOT, "chain-file-hop1.txt");
  const chainDirHop2 = path.join(SANDBOX_ROOT, "chain-dir-hop2");
  const chainDirHop1 = path.join(SANDBOX_ROOT, "chain-dir-hop1");

  try {
    await fs.symlink(outsideFile, symlinkFile);
    await fs.symlink(tmpDir, symlinkDir);

    // Rantai symlink file: hop1 -> hop2 -> outsideFile
    await fs.symlink(outsideFile, chainFileHop2);
    await fs.symlink(chainFileHop2, chainFileHop1);

    // Rantai symlink dir: hop1 -> hop2 -> tmpDir
    await fs.symlink(tmpDir, chainDirHop2);
    await fs.symlink(chainDirHop2, chainDirHop1);

    const rootListing = await listSandboxDir(SANDBOX_ROOT, ".");
    console.log(`[PASS] list_dir('.') -> ${rootListing.totalCount} entries`);

    await expectReject("read_file ../package.json", () =>
      readSandboxFile(SANDBOX_ROOT, "../package.json"),
    );
    await expectReject("read_file /etc/passwd", () =>
      readSandboxFile(SANDBOX_ROOT, "/etc/passwd"),
    );
    await expectReject("read_file null byte", () =>
      readSandboxFile(SANDBOX_ROOT, "catatan.txt\0.txt"),
    );
    await expectReject("read_file symlink keluar", () =>
      readSandboxFile(SANDBOX_ROOT, "escape-file.txt"),
    );
    await expectReject("read_file target direktori", () =>
      readSandboxFile(SANDBOX_ROOT, "."),
    );

    await expectReject("list_dir ..", () => listSandboxDir(SANDBOX_ROOT, ".."));
    await expectReject("list_dir /etc", () =>
      listSandboxDir(SANDBOX_ROOT, "/etc"),
    );
    await expectReject("list_dir symlink keluar", () =>
      listSandboxDir(SANDBOX_ROOT, "escape-dir"),
    );
    await expectReject("list_dir target file", () =>
      listSandboxDir(SANDBOX_ROOT, "catatan.txt"),
    );

    await expectReject("read_file symlink berantai keluar", () =>
      readSandboxFile(SANDBOX_ROOT, "chain-file-hop1.txt"),
    );
    await expectReject("list_dir symlink berantai keluar", () =>
      listSandboxDir(SANDBOX_ROOT, "chain-dir-hop1"),
    );
  } finally {
    await fs.rm(chainFileHop1, { force: true });
    await fs.rm(chainFileHop2, { force: true });
    await fs.rm(chainDirHop1, { force: true });
    await fs.rm(chainDirHop2, { force: true });
    await fs.rm(symlinkFile, { force: true });
    await fs.rm(symlinkDir, { force: true });
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

run();
