import { execa } from "execa";
import path from "path";
import fs from "fs-extra";
import pc from "picocolors";
import ora from "ora";
import { printWarning } from "./feedback.js";

export const SUPPORTED_PACKAGE_MANAGERS = [
  "npm",
  "yarn",
  "pnpm",
  "bun",
] as const;

export type PackageManager = (typeof SUPPORTED_PACKAGE_MANAGERS)[number];

/**
 * Normalizes and validates a package manager name.
 * Trims surrounding whitespace, normalizes case, and throws a descriptive
 * error listing supported values when the input is not supported.
 */
export function validatePackageManager(value: string): PackageManager {
  const normalized = value.trim().toLowerCase();
  if ((SUPPORTED_PACKAGE_MANAGERS as readonly string[]).includes(normalized)) {
    return normalized as PackageManager;
  }
  throw new Error(
    `Unsupported package manager "${value}". Supported package managers: ${SUPPORTED_PACKAGE_MANAGERS.join(", ")}.`,
  );
}

export interface InstallOptions {
  cwd: string;
  packageManager?: PackageManager;
  timeout?: number;
  skipInstall?: boolean;
  captureOutput?: boolean; // For testing
}

export interface InstallResult {
  success: boolean;
  packageManager: string;
  error?: string;
  logPath?: string;
}

/**
 * Detects the appropriate package manager to use based on:
 * 1. Explicit packageManager option
 * 2. npm_config_user_agent environment variable
 * 3. Presence of lockfiles in the project directory
 * 4. Fallback to npm
 */
export function detectPackageManager(
  cwd: string,
  packageManager?: string,
): PackageManager {
  // 1. Explicit flag takes precedence
  if (packageManager !== undefined) {
    return validatePackageManager(packageManager);
  }

  // 2. Check npm_config_user_agent (set by package managers when running scripts)
  const userAgent = process.env.npm_config_user_agent;
  if (userAgent) {
    if (userAgent.includes("bun")) return "bun";
    if (userAgent.includes("yarn")) return "yarn";
    if (userAgent.includes("pnpm")) return "pnpm";
    if (userAgent.includes("npm")) return "npm";
  }

  // 3. Check for lockfiles
  if (fs.existsSync(path.join(cwd, "bun.lockb"))) return "bun";
  if (fs.existsSync(path.join(cwd, "bun.lock"))) return "bun";
  if (fs.existsSync(path.join(cwd, "pnpm-lock.yaml"))) return "pnpm";
  if (fs.existsSync(path.join(cwd, "yarn.lock"))) return "yarn";
  if (fs.existsSync(path.join(cwd, "package-lock.json"))) return "npm";

  // 4. Default to npm
  return "npm";
}

/**
 * Returns the install command and arguments for the given package manager
 */
export function getInstallCommand(
  packageManager: PackageManager,
): [string, string[]] {
  switch (packageManager) {
    case "npm":
      return ["npm", ["install", "--no-audit", "--no-fund"]];
    case "yarn":
      return ["yarn", ["install", "--non-interactive"]];
    case "pnpm":
      return ["pnpm", ["install", "--no-frozen-lockfile"]];
    case "bun":
      return ["bun", ["install"]];
    default:
      return ["npm", ["install", "--no-audit", "--no-fund"]];
  }
}

/**
 * Returns the add-package command and arguments for the given package manager
 */
export function getAddCommand(
  packageManager: PackageManager,
  packages: string[],
): [string, string[]] {
  switch (packageManager) {
    case "npm":
      return ["npm", ["install", "--no-audit", "--no-fund", ...packages]];
    case "yarn":
      return ["yarn", ["add", "--non-interactive", ...packages]];
    case "pnpm":
      return ["pnpm", ["add", ...packages]];
    case "bun":
      return ["bun", ["add", ...packages]];
  }
}

/**
 * Common network/registry failure signatures worth calling out explicitly
 * rather than leaving the user to decode a raw npm/yarn/pnpm stack trace
 * (#673). Matched against the install error's message.
 */
const NETWORK_ERROR_HINTS: Array<{ pattern: RegExp; hint: string }> = [
  {
    pattern: /ENOTFOUND/,
    hint: "DNS lookup failed — check your internet connection, or that the configured registry URL is correct.",
  },
  {
    pattern: /ETIMEDOUT/,
    hint: "The request timed out — check your internet connection, or try again on a more stable network.",
  },
  {
    pattern: /EAI_AGAIN/,
    hint: "Temporary DNS resolution failure — check your internet connection and try again.",
  },
  {
    pattern: /\b403\b|Forbidden/,
    hint: "Received a 403 Forbidden from the registry — check your registry authentication, or that you're not behind a proxy blocking the request.",
  },
  {
    pattern: /proxy/i,
    hint: "A proxy may be interfering with the request — check your package manager's proxy configuration (e.g. `npm config get proxy`).",
  },
];

/**
 * Returns a targeted, human hint for a known network/registry failure
 * pattern in `errorMessage`, or undefined if nothing matched.
 */
export function networkErrorHint(
  errorMessage: string | undefined,
): string | undefined {
  if (!errorMessage) return undefined;
  return NETWORK_ERROR_HINTS.find(({ pattern }) => pattern.test(errorMessage))
    ?.hint;
}

/**
 * Formats the manual recovery command for a failed dependency installation.
 * Paths are relative to the caller's current directory and quoted when needed.
 */
export function formatInstallRemediation(
  cwd: string,
  packageManager: string,
): string {
  // Forward slashes work for cd in every shell, including on Windows.
  const relativeDir =
    path.relative(process.cwd(), cwd).split(path.sep).join("/") || ".";
  const quotedDir = relativeDir.includes(" ")
    ? JSON.stringify(relativeDir)
    : relativeDir;
  return "cd " + quotedDir + "\n" + packageManager + " install";
}

/**
 * Runs package manager installation in the specified directory
 * Streams output to console and handles errors gracefully
 */
export async function runInstall(
  options: InstallOptions,
): Promise<InstallResult> {
  const {
    cwd,
    timeout = 20 * 60 * 1000,
    skipInstall = false,
    captureOutput = false,
  } = options;

  if (skipInstall) {
    return { success: true, packageManager: "skipped" };
  }

  const packageManager = detectPackageManager(cwd, options.packageManager);
  const [command, args] = getInstallCommand(packageManager);

  const spinner = ora({
    text: `Installing dependencies with ${pc.cyan(packageManager)}...`,
    color: "magenta",
    spinner: "dots",
  }).start();

  const stdio = captureOutput ? "pipe" : "ignore"; // Use ignore to keep spinner visible

  try {
    await execa(command, args, {
      cwd,
      stdio,
      shell: true,
      timeout,
    });

    spinner.succeed(
      pc.green(
        `Dependencies installed successfully with ${pc.bold(packageManager)}`,
      ),
    );
    return { success: true, packageManager };
  } catch (error: any) {
    spinner.fail(pc.red(`Installation failed with ${pc.bold(packageManager)}`));
    const errorMessage = error.message || "Installation failed";

    // Save detailed error log
    const logPath = await saveInstallLog(cwd, error, packageManager);

    // Keep this command identical to the scaffold-level install failure guidance.
    console.error("\n🔧 To resolve this issue:");
    console.error(
      formatInstallRemediation(cwd, packageManager)
        .split("\n")
        .map((line) => "   " + line)
        .join("\n"),
    );

    const hint = networkErrorHint(errorMessage);
    if (hint) {
      console.error(`\n💡 ${hint}`);
    }

    if (logPath) {
      console.error(
        `\n📝 Full error log saved to: ${path.relative(process.cwd(), logPath)}`,
      );
    }

    return {
      success: false,
      packageManager,
      error: errorMessage,
      logPath,
    };
  }
}

/**
 * Saves installation error log to .nextellar/install.log
 */
async function saveInstallLog(
  cwd: string,
  error: any,
  packageManager: string,
): Promise<string | undefined> {
  try {
    const nextellarDir = path.join(cwd, ".nextellar");
    await fs.ensureDir(nextellarDir);

    const logPath = path.join(nextellarDir, "install.log");
    const timestamp = new Date().toISOString();

    const logContent = [
      `Nextellar Installation Error Log`,
      `Timestamp: ${timestamp}`,
      `Package Manager: ${packageManager}`,
      `Working Directory: ${cwd}`,
      ``,
      `Error Details:`,
      error.message || "Unknown error",
      ``,
      `Stack Trace:`,
      error.stack || "No stack trace available",
      ``,
      `Stdout:`,
      error.stdout || "No stdout captured",
      ``,
      `Stderr:`,
      error.stderr || "No stderr captured",
    ].join("\n");

    await fs.writeFile(logPath, logContent, "utf8");
    return logPath;
  } catch (logError: any) {
    printWarning(`Could not save error log: ${logError?.message || logError}`);
    return undefined;
  }
}
