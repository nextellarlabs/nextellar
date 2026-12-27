import path from "path";
import fs from "fs-extra";
import pc from "picocolors";

export interface CleanOptions {
  /** Directory to run from; defaults to process.cwd(). */
  cwd?: string;
  /** When true, also remove `.nextellar/deploy` bundles and manifests. */
  deploy?: boolean;
}

export interface CleanResult {
  /** Absolute path to the artifact directory that was targeted. */
  targetDir: string;
  /** Whether the directory existed and was removed. */
  removed: boolean;
}

async function removeDeployDir(cwd: string): Promise<void> {
  const deployDir = path.join(cwd, ".nextellar", "deploy");
  if (await fs.pathExists(deployDir)) {
    await fs.remove(deployDir);
    console.log(pc.green("✔️  Removed .nextellar/deploy"));
  }
}

/**
 * Removes the `.nextellar/build` artifact directory for the current project.
 *
 * By default this never touches source files, `.nextellar/config.json`, or
 * `.nextellar/deploy`. Pass `deploy: true` to also remove deploy bundles.
 * Safe to run when the directory doesn't exist.
 */
export async function runClean(
  options: CleanOptions = {},
): Promise<CleanResult> {
  const cwd = options.cwd || process.cwd();
  const targetDir = path.join(cwd, ".nextellar", "build");

  const exists = await fs.pathExists(targetDir);

  if (!exists) {
    console.log(
      pc.yellow("ℹ️  Nothing to clean — .nextellar/build does not exist."),
    );
    if (options.deploy) await removeDeployDir(cwd);
    return { targetDir, removed: false };
  }

  try {
    await fs.remove(targetDir);
  } catch (err: any) {
    throw new Error(
      `Failed to remove .nextellar/build: ${err?.message || err}`,
    );
  }

  console.log(pc.green("✔️  Removed .nextellar/build"));
  if (options.deploy) await removeDeployDir(cwd);
  return { targetDir, removed: true };
}
