#!/usr/bin/env node
import { Command } from "commander";
import path from "path";
import { fileURLToPath } from "url";
import fs from "fs-extra";
import pc from "picocolors";
import gradient from "gradient-string";
import ora from "ora";
import { scaffold } from "../src/lib/scaffold.js";
import { upgrade } from "../src/lib/upgrade.js";
import {
  parseSizeThreshold,
  runDeploy,
  type BundleProgress,
} from "../src/lib/deploy.js";
import { runClean } from "../src/lib/clean.js";
import { runConfig, type ConfigAction } from "../src/lib/config-cmd.js";
import {
  displaySuccess,
  NEXTELLAR_LOGO,
  printError,
} from "../src/lib/feedback.js";
import {
  detectPackageManager,
  validatePackageManager,
  type PackageManager,
} from "../src/lib/install.js";
import { runInteractivePrompts } from "../src/lib/prompts.js";
import { validateProjectName } from "../src/lib/validate.js";
import {
  TEMPLATE_LIST,
  isValidTemplate,
  getTemplate,
  JS_TEMPLATE_LIST,
  templateForcesContracts,
} from "../src/lib/templates.js";
import {
  flushTelemetry,
  getTelemetryStatus,
  isTelemetryDisabledByEnv,
  maybeShowTelemetryNotice,
  setTelemetryEnabled,
  getTelemetryConfigPath,
} from "../src/lib/telemetry.js";
import { setVerbose, logVerboseError } from "../src/lib/verbose.js";
import { maybeNotifyUpdate } from "../src/lib/updateNotifier.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// (doctor subcommand is registered later after `program` is created)

// Find package.json regardless of whether we are in src/bin or dist/bin
const findPkg = () => {
  const paths = [
    path.join(__dirname, "../package.json"),
    path.join(__dirname, "../../package.json"),
  ];
  for (const p of paths) {
    if (fs.existsSync(p)) {
      return fs.readJsonSync(p);
    }
  }
  return { version: "0.0.0" }; // Fallback
};

const pkg = findPkg();

const exitWithTelemetry = async (code: number): Promise<never> => {
  await flushTelemetry();
  process.exit(code);
};

const program = new Command();

// Register a dedicated `doctor` subcommand so Commander handles `--json`.
program
  .command("doctor")
  .description("Run environment diagnostics")
  .option("--json", "output results as JSON for CI integration")
  .option("--fix", "offer to auto-fix safe/optional check failures")
  .option(
    "--horizon-url <url>",
    "Horizon endpoint to check (default: from .nextellar/config.json or testnet)",
  )
  .option(
    "--soroban-url <url>",
    "Soroban RPC endpoint to check (default: from .nextellar/config.json or testnet)",
  )
  .action(
    async (cmdOpts: { json?: boolean; fix?: boolean }, command: Command) => {
      // The root program also defines --horizon-url/--soroban-url (scaffolding),
      // which shadow the subcommand's own flags. Read the merged values.
      const merged = command.optsWithGlobals();
      try {
        const { runDoctor } = await import("../src/lib/doctor.js");
        const exitCode = await runDoctor({
          json: !!cmdOpts.json,
          fix: !!cmdOpts.fix,
          horizonUrl: merged.horizonUrl,
          sorobanUrl: merged.sorobanUrl,
        });
        await exitWithTelemetry(exitCode);
      } catch (err: any) {
        printError(`Failed to run doctor: ${err?.message || err}`);
        await exitWithTelemetry(1);
      }
    },
  );

// Status subcommand: nextellar status [--json]
program
  .command("status")
  .description("Show project health, installed features, and template drift")
  .option("--json", "output results as JSON for CI integration")
  .action(async (cmdOpts: { json?: boolean }) => {
    try {
      const { runStatus } = await import("../src/lib/status.js");
      process.exitCode = await runStatus({ json: !!cmdOpts.json });
      await flushTelemetry();
    } catch (err: any) {
      printError(`Failed to run status: ${err?.message || err}`);
      process.exitCode = 1;
      await flushTelemetry();
    }
  });

// Templates subcommand: nextellar templates [name] [--json]
//
// The template name is a positional argument here, not a --template option:
// the root program already declares its own --template <name> (for
// scaffolding), and Commander does not route a same-named option down into
// a subcommand's own option of the same name when the root program defines
// it too — the subcommand would silently always see it as undefined.
program
  .command("templates")
  .description(
    "Preview each template's file tree and description without scaffolding",
  )
  .argument("[name]", "preview only this template")
  .option("--json", "output the preview data as JSON")
  .action(async (name: string | undefined, cmdOpts: { json?: boolean }) => {
    try {
      const { runTemplatePreview } = await import("../src/lib/preview.js");
      const exitCode = await runTemplatePreview({
        template: name,
        json: !!cmdOpts.json,
      });
      await exitWithTelemetry(exitCode);
    } catch (err: any) {
      printError(`Failed to preview templates: ${err?.message || err}`);
      await exitWithTelemetry(1);
    }
  });

// Init subcommand: revisit/reconfigure an existing project's
// .nextellar/config.json (network, wallets) without re-scaffolding.
program
  .command("init")
  .description("Interactively reconfigure network and wallet settings")
  .option("-d, --defaults", "skip prompts and keep/apply defaults", false)
  .action(async (cmdOpts: { defaults?: boolean }) => {
    try {
      const { runInit } = await import("../src/lib/init.js");
      const result = await runInit({ defaults: !!cmdOpts.defaults });
      if (result) {
        console.log(pc.green(`✔️  Updated ${result.configPath}`));
      }
      await exitWithTelemetry(0);
    } catch (err: any) {
      printError(`Failed to run init: ${err?.message || err}`);
      await exitWithTelemetry(1);
    }
  });

// Add subcommand: nextellar add <feature> | nextellar add --list
program
  .command("add [feature] [name]")
  .description(
    "Add a Stellar feature to an existing Next.js project (or `add wallet-adapter <name>` for a custom wallet adapter)",
  )
  .option("--list", "show all available features")
  .option("--force", "overwrite existing files")
  .option("--skip-install", "skip installing npm dependencies")
  .option("--package-manager <manager>", "npm, yarn, pnpm, or bun")
  .option(
    "--dry-run",
    "simulate feature addition without writing files or installing packages",
  )
  .option("--verbose", "print additional diagnostic output on failure")
  .option("--debug", "alias for --verbose")
  .action(
    async (
      feature: string | undefined,
      name: string | undefined,
      cmdOpts: {
        list?: boolean;
        force?: boolean;
        skipInstall?: boolean;
        packageManager?: string;
        dryRun?: boolean;
        verbose?: boolean;
        debug?: boolean;
      },
    ) => {
      setVerbose(!!(cmdOpts.verbose || cmdOpts.debug));
      try {
        const { runAdd } = await import("../src/lib/add.js");
        const { listFeatures } = await import("../src/lib/features.js");
        if (cmdOpts.list) {
          const list = listFeatures();
          const width = Math.max(...list.map((f) => f.id.length)) + 2;
          const groups: { title: string; kind: string }[] = [
            { title: "Hooks & providers:", kind: "hook" },
            { title: "UI components:", kind: "component" },
          ];
          console.log(pc.bold("Available features:\n"));
          groups.forEach(({ title, kind }) => {
            const items = list.filter((f) => f.kind === kind);
            if (items.length === 0) return;
            console.log(pc.bold(title));
            items.forEach(({ id, description }) => {
              console.log(
                `  ${pc.cyan(id.padEnd(width))} ${pc.dim(description)}`,
              );
            });
            console.log("");
          });
          return;
        }
        if (!feature || feature.trim() === "") {
          printError(
            "Please specify a feature. Use " +
              pc.cyan("nextellar add --list") +
              " to see options.",
          );
          return await exitWithTelemetry(1);
        }
        const rootOpts = program.opts();
        const rawPackageManager =
          cmdOpts.packageManager !== undefined
            ? cmdOpts.packageManager
            : (rootOpts.packageManager as string | undefined);
        const skipInstall = !!(cmdOpts.skipInstall || rootOpts.skipInstall);
        const force = !!(cmdOpts.force || rootOpts.force);
        const normalizedPackageManager =
          rawPackageManager !== undefined
            ? validatePackageManager(rawPackageManager)
            : undefined;
        if (feature.trim().toLowerCase() === "wallet-adapter") {
          if (!name || name.trim() === "") {
            printError(
              "Please specify a name: " +
                pc.cyan("nextellar add wallet-adapter <name>"),
            );
            return await exitWithTelemetry(1);
          }
          const { runAddWalletAdapter } =
            await import("../src/lib/add-wallet-adapter.js");
          const adapterResult = await runAddWalletAdapter(name, {
            force,
            dryRun: cmdOpts.dryRun,
          });
          if (!adapterResult.success) {
            printError(
              adapterResult.message ?? "Failed to add wallet adapter.",
            );
            await exitWithTelemetry(1);
          }
          return;
        }
        const result = await runAdd(feature, {
          force,
          skipInstall,
          packageManager: normalizedPackageManager,
          dryRun: cmdOpts.dryRun,
        });
        if (!result.success) {
          printError(result.message ?? "Add failed.");
          await exitWithTelemetry(1);
        }
      } catch (err: any) {
        printError(`Add failed: ${err?.message || err}`);
        logVerboseError(err);
        await exitWithTelemetry(1);
      } finally {
        await flushTelemetry();
      }
    },
  );

// Add-contract subcommand: nextellar add-contract <name> [--kind hello|counter] [--dry-run]
program
  .command("add-contract <name>")
  .description(
    "Scaffold a new Soroban contract, register it in the Cargo workspace, and generate bindings, hooks, and docs",
  )
  .option(
    "-k, --kind <kind>",
    "contract starter template (hello, counter)",
    "hello",
  )
  .option(
    "--dry-run",
    "simulate contract addition without writing files",
    false,
  )
  .option("--verbose", "print additional diagnostic output on failure")
  .option("--debug", "alias for --verbose")
  .action(
    async (
      name: string,
      cmdOpts: {
        kind?: string;
        dryRun?: boolean;
        verbose?: boolean;
        debug?: boolean;
      },
    ) => {
      setVerbose(!!(cmdOpts.verbose || cmdOpts.debug));
      try {
        const { runAddContract } = await import("../src/lib/add-contract.js");
        const result = await runAddContract(name, {
          template: cmdOpts.kind as "hello" | "counter" | undefined,
          dryRun: !!cmdOpts.dryRun,
        });
        if (!result.success) {
          printError(result.message ?? "Failed to add contract.");
          await exitWithTelemetry(1);
        }
      } catch (err: any) {
        printError(`Add contract failed: ${err?.message || err}`);
        logVerboseError(err);
        await exitWithTelemetry(1);
      } finally {
        await flushTelemetry();
      }
    },
  );

program
  .command("telemetry <action>")
  .description("Manage anonymous telemetry settings")
  .action(async (action: string) => {
    try {
      const normalized = action.toLowerCase();

      if (normalized === "status") {
        const status = await getTelemetryStatus();
        console.log(`Telemetry is ${status}.`);
        console.log(`Config: ${getTelemetryConfigPath()}`);
        if (isTelemetryDisabledByEnv()) {
          console.log(
            "NEXTELLAR_TELEMETRY_DISABLED is set, so telemetry is forced off for this environment.",
          );
        }
        return;
      }

      if (normalized === "disable") {
        await setTelemetryEnabled(false);
        console.log("Telemetry disabled.");
        console.log(`Saved to: ${getTelemetryConfigPath()}`);
        return;
      }

      if (normalized === "enable") {
        await setTelemetryEnabled(true);
        console.log("Telemetry enabled.");
        console.log(`Saved to: ${getTelemetryConfigPath()}`);
        return;
      }

      console.error(
        `Unknown telemetry action "${action}". Use: status, enable, disable.`,
      );
      await exitWithTelemetry(1);
    } catch (err: any) {
      printError(`Telemetry command failed: ${err?.message || err}`);
      await exitWithTelemetry(1);
    } finally {
      await flushTelemetry();
    }
  });

program
  .command("upgrade")
  .description(
    "Upgrade an existing Nextellar project to the latest template files",
  )
  .option("--dry-run", "Show what would change without applying it", false)
  .option("--check", "Dry preview with changelog display", false)
  .option(
    "--diff",
    "Print a full file-by-file diff against the latest template without applying changes",
    false,
  )
  .option("--yes", "Apply changes without prompting", false)
  .option(
    "--force-overwrite",
    "Allow overwriting files with local modifications",
    false,
  )
  .option(
    "-i, --interactive",
    "Review each changed file individually (apply/skip/quit)",
    false,
  )
  .option("--verbose", "print additional diagnostic output on failure")
  .option("--debug", "alias for --verbose")
  .action(async (options, command) => {
    setVerbose(!!(options.verbose || options.debug));
    // The root program also defines --yes (scaffolding alias), which shadows
    // the subcommand's own --yes on the plain options object. Read the merged
    // value so `upgrade --yes` and `upgrade --interactive --yes` behave.
    const merged = command.optsWithGlobals();
    try {
      await upgrade({
        dryRun: options.dryRun,
        yes: !!merged.yes,
        check: options.check,
        diff: options.diff,
        forceOverwrite: options.forceOverwrite,
        interactive: options.interactive,
      });
    } catch (err: any) {
      printError(err.message);
      logVerboseError(err);
      await exitWithTelemetry(1);
    } finally {
      await flushTelemetry();
    }
  });

program
  .command("deploy")
  .description("Validate and prepare a deployment bundle for Nextellar Cloud")
  .option(
    "--dry-run",
    "validate and show what would be deployed without bundling",
  )
  .option(
    "--size-threshold <bytes>",
    "bundle size threshold in bytes or with a suffix such as 50MB (default: 50MB)",
    "52428800",
  )
  .option(
    "--fail-on-size",
    "exit non-zero when the bundle exceeds --size-threshold",
  )
  .option(
    "--include-env",
    "include .env and .env.* files in the deployment bundle (unsafe; secret scanning still runs)",
  )
  .option("--verbose", "print additional diagnostic output on failure")
  .option("--debug", "alias for --verbose")
  .action(
    async (cmdOpts: {
      dryRun?: boolean;
      sizeThreshold?: string;
      failOnSize?: boolean;
      includeEnv?: boolean;
      verbose?: boolean;
      debug?: boolean;
    }) => {
      setVerbose(!!(cmdOpts.verbose || cmdOpts.debug));
      const spinner = cmdOpts.dryRun
        ? undefined
        : ora({
            text: "Packing deployment bundle...",
            color: "magenta",
            spinner: "dots",
          }).start();

      const formatBytes = (bytes: number): string => {
        if (bytes === 0) return "0 B";
        const units = ["B", "KB", "MB", "GB"];
        const exponent = Math.min(
          Math.floor(Math.log(bytes) / Math.log(1024)),
          units.length - 1,
        );
        const value = bytes / 1024 ** exponent;
        return `${value.toFixed(exponent === 0 ? 0 : 1)} ${units[exponent]}`;
      };

      try {
        const sizeThreshold = cmdOpts.sizeThreshold
          ? parseSizeThreshold(cmdOpts.sizeThreshold)
          : undefined;
        await runDeploy({
          cwd: process.cwd(),
          dryRun: !!cmdOpts.dryRun,
          sizeThreshold,
          failOnSize: !!cmdOpts.failOnSize,
          includeEnv: !!cmdOpts.includeEnv,
          onProgress: spinner
            ? (progress: BundleProgress) => {
                const pct =
                  progress.totalBytes > 0
                    ? Math.round(
                        (progress.bytesPacked / progress.totalBytes) * 100,
                      )
                    : 0;
                spinner.text = `Packing deployment bundle... ${pct}% (${progress.filesPacked}/${progress.totalFiles} files, ${formatBytes(progress.bytesPacked)}/${formatBytes(progress.totalBytes)})`;
              }
            : undefined,
        });
        spinner?.succeed(pc.green("Deployment bundle packed"));
      } catch (err: any) {
        spinner?.fail(pc.red("Failed to pack deployment bundle"));
        printError(err?.message || String(err));
        logVerboseError(err);
        await exitWithTelemetry(1);
      } finally {
        await flushTelemetry();
      }
    },
  );

program
  .command("clean")
  .description("Remove .nextellar/build artifacts")
  .option("--deploy", "also remove .nextellar/deploy bundles")
  .action(async (cmdOpts: { deploy?: boolean }) => {
    try {
      await runClean({ cwd: process.cwd(), deploy: !!cmdOpts.deploy });
    } catch (err: any) {
      console.error(`\n❌ Error: ${err?.message || err}`);
      logVerboseError(err);
      await exitWithTelemetry(1);
    } finally {
      await flushTelemetry();
    }
  });

const contractsCmd = program
  .command("contracts")
  .description("Manage and interact with Soroban contracts using Stellar CLI");

contractsCmd
  .command("build")
  .description("Build Soroban smart contracts")
  .option("--cwd <dir>", "Project directory")
  .action(async (opts: { cwd?: string }) => {
    try {
      const { runContractsBuild } = await import("../src/lib/contracts-cli.js");
      await runContractsBuild(opts);
    } catch (err: any) {
      console.error(`\n❌ Error: ${err?.message || err}`);
      logVerboseError(err);
      await exitWithTelemetry(1);
    } finally {
      await flushTelemetry();
    }
  });

contractsCmd
  .command("deploy")
  .description("Deploy a Soroban smart contract and record ID to .env.local")
  .option("--wasm <path>", "Path to contract WASM file")
  .option("--network <network>", "Network to deploy to")
  .option("--source <identity>", "Identity or key to sign deployment")
  .option("--env-var <name>", "Environment variable name to save ID to")
  .option("--cwd <dir>", "Project directory")
  .action(
    async (opts: {
      wasm?: string;
      network?: string;
      source?: string;
      envVar?: string;
      cwd?: string;
    }) => {
      try {
        const { runContractsDeploy } =
          await import("../src/lib/contracts-cli.js");
        await runContractsDeploy(opts);
      } catch (err: any) {
        console.error(`\n❌ Error: ${err?.message || err}`);
        logVerboseError(err);
        await exitWithTelemetry(1);
      } finally {
        await flushTelemetry();
      }
    },
  );

contractsCmd
  .command("invoke")
  .description("Invoke a deployed Soroban contract function")
  .requiredOption("--id <contract-id>", "Contract ID")
  .requiredOption("--fn <function-name>", "Function to invoke")
  .option("--network <network>", "Network")
  .option("--source <identity>", "Identity or key to sign invocation")
  .option("--cwd <dir>", "Project directory")
  .argument("[args...]", "Function arguments")
  .action(
    async (
      args: string[],
      opts: {
        id: string;
        fn: string;
        network?: string;
        source?: string;
        cwd?: string;
      },
    ) => {
      try {
        const { runContractsInvoke } =
          await import("../src/lib/contracts-cli.js");
        await runContractsInvoke({
          ...opts,
          args,
        });
      } catch (err: any) {
        console.error(`\n❌ Error: ${err?.message || err}`);
        logVerboseError(err);
        await exitWithTelemetry(1);
      } finally {
        await flushTelemetry();
      }
    },
  );

program
  .command("config <action> [key] [value]")
  .description(
    "Read or edit .nextellar/config.json (get <key>, set <key> <value>, list)",
  )
  .option("--json", "print machine-readable JSON", false)
  .action(
    async (
      action: string,
      key: string | undefined,
      value: string | undefined,
      opts: { json?: boolean },
    ) => {
      try {
        if (!["get", "set", "list"].includes(action)) {
          throw new Error(
            `Unknown config action "${action}". Use get, set or list.`,
          );
        }
        if (action !== "list" && !key) {
          throw new Error(
            `A key is required: nextellar config ${action} <key>`,
          );
        }
        await runConfig({
          cwd: process.cwd(),
          action: action as ConfigAction,
          key,
          value,
          json: opts.json,
        });
      } catch (err: any) {
        if (opts.json) {
          console.log(JSON.stringify({ error: err?.message || String(err) }));
        } else {
          console.error(`\n❌ Error: ${err?.message || err}`);
        }
        logVerboseError(err);
        await exitWithTelemetry(1);
      } finally {
        await flushTelemetry();
      }
    },
  );

program
  .name("nextellar")
  .description("CLI to scaffold a Next.js + Stellar starter")
  .version(pkg.version, "-v, --version", "output the current version")
  .argument("<project-name>", "name of the new Nextellar project")
  .option("-t, --typescript", "generate a TypeScript project (default)", true)
  .option("-j, --javascript", "generate a JavaScript project")
  .option("--template <name>", `project template to use (${TEMPLATE_LIST})`)
  .option("--horizon-url <url>", "custom Horizon endpoint")
  .option("--soroban-url <url>", "custom Soroban RPC endpoint")
  .option(
    "-w, --wallets <list>",
    "comma-separated wallet adapters (freighter, xbull)",
    "",
  )
  .option("-d, --defaults", "skip prompts and use defaults", false)
  .option(
    "-y, --yes",
    "alias for --defaults: skip prompts and use defaults",
    false,
  )
  .option(
    "--skip-install",
    "skip dependency installation after scaffolding",
    false,
  )
  .option(
    "--package-manager <manager>",
    "choose package manager (npm, yarn, pnpm, bun)",
  )
  .option(
    "-c, --with-contracts",
    "scaffold Soroban smart contracts alongside the frontend",
    false,
  )
  .option(
    "--with-devcontainer",
    "add a Dev Container setup with a local Stellar network",
    false,
  )
  .option(
    "--with-pwa",
    "add a PWA manifest, icons, offline shell and service worker",
    false,
  )
  .option("--force", "overwrite existing directory", false)
  .option(
    "--workspace",
    "scaffold into the nearest existing npm/yarn/pnpm/bun workspace (monorepo) root",
    false,
  )
  .option(
    "--workspace-root <dir>",
    "workspace root to scaffold into (implies --workspace)",
  )
  .option(
    "--no-git",
    "skip initializing a git repository in the new project (defaults to on)",
  )
  .option(
    "--git-init",
    "explicitly initialize a git repository in the new project",
    false,
  )
  .option(
    "--install-timeout <ms>",
    "timeout in ms for package install (default: 1200000 / 20 minutes)",
    "1200000",
  )
  .option("--no-telemetry", "disable telemetry for this invocation")
  .option("--verbose", "print additional diagnostic output on failure")
  .option("--debug", "alias for --verbose");

program.action(async (projectName, options) => {
  setVerbose(!!(options.verbose || options.debug));
  // --yes is an alias for --defaults; normalize once so every downstream
  // check only has to look at options.defaults.
  options.defaults = options.defaults || options.yes;

  const template = options.template || "default";
  const useTs = options.typescript && !options.javascript;
  const withContracts =
    options.withContracts ||
    template === "defi" ||
    templateForcesContracts(template);

  const hasArg = (longFlag: string, shortFlag?: string) => {
    const argv = process.argv;
    return (
      argv.includes(longFlag) || (shortFlag ? argv.includes(shortFlag) : false)
    );
  };

  const splitWallets = (value: unknown): string[] => {
    if (typeof value !== "string") return [];
    return value
      .split(",")
      .map((w) => w.trim())
      .filter(Boolean);
  };

  if (!isValidTemplate(template)) {
    printError(
      `Unknown template "${template}". Available templates: ${TEMPLATE_LIST}.`,
    );
    return await exitWithTelemetry(1);
  }

  // A known template can still lack a JavaScript variant. Report that
  // separately from an unknown name so the message names the templates
  // that do have one.
  if (!useTs && !getTemplate(template)?.jsDir) {
    printError(
      `Template "${template}" is not available for JavaScript yet. ` +
        `Templates with a JavaScript variant: ${JS_TEMPLATE_LIST}.`,
    );
    return await exitWithTelemetry(1);
  }

  // Clear console and show welcome banner
  if (process.stdout.isTTY) {
    process.stdout.write("\x1Bc");
    console.log(gradient(["#FFFFFF", "#000000"])(NEXTELLAR_LOGO));
    console.log(
      `\n  ${pc.bold(pc.white("Nextellar CLI"))} ${pc.dim(`v${pkg.version}`)}`,
    );
    console.log(`  ${pc.dim("Modern Next.js + Stellar toolkit")}\n`);
    console.log(`  ${pc.magenta("◆")} Project: ${pc.cyan(projectName)}`);
    console.log(
      `  ${pc.magenta("◆")} Type:    ${pc.cyan(useTs ? "TypeScript" : "JavaScript")}`,
    );
    console.log(`  ${pc.magenta("◆")} Template: ${pc.cyan(template)}`);
    console.log(
      `  ${pc.magenta("◆")} Contracts: ${pc.cyan(withContracts ? "Yes" : "No")}`,
    );
    console.log(
      `  ${pc.magenta("◆")} PWA:       ${pc.cyan(options.withPwa ? "Yes" : "No")}\n`,
    );
  }

  const shouldPrompt =
    !options.defaults &&
    process.stdout.isTTY &&
    process.stdin.isTTY &&
    !process.env.CI;

  const defaultWallets = ["freighter", "albedo", "lobstr"];
  const walletsFlagProvided = hasArg("--wallets", "-w");
  const networkFlagProvided =
    hasArg("--horizon-url") || hasArg("--soroban-url");
  // Workspace mode (#1117): the workspace's own package manager is used, so
  // never prompt for one.
  const workspaceMode: boolean | string = options.workspaceRoot
    ? String(options.workspaceRoot)
    : !!options.workspace;
  const packageManagerFlagProvided =
    hasArg("--package-manager") || !!workspaceMode;
  const skipInstallFlagProvided = hasArg("--skip-install");

  // Validate project name against npm package naming rules early (non-interactive path).
  // The interactive prompt path performs its own inline validation via prompts.ts.
  if (!shouldPrompt) {
    try {
      validateProjectName(projectName);
    } catch (err: any) {
      printError(err.message);
      return await exitWithTelemetry(1);
    }
  }

  let finalProjectName: string = projectName;
  let finalHorizonUrl: string | undefined = options.horizonUrl;
  let finalSorobanUrl: string | undefined = options.sorobanUrl;
  let finalWallets: string[] = walletsFlagProvided
    ? splitWallets(options.wallets)
    : [];
  let finalPackageManager: PackageManager | undefined;
  if (options.packageManager !== undefined) {
    try {
      finalPackageManager = validatePackageManager(options.packageManager);
    } catch (err: any) {
      printError(err.message);
      return await exitWithTelemetry(1);
    }
  }
  let finalSkipInstall: boolean = options.skipInstall;

  if (shouldPrompt) {
    const promptResult = await runInteractivePrompts({
      initialProjectName: projectName,
      cwd: process.cwd(),
      defaultWallets,
      packageManagerFromFlag: finalPackageManager,
      networkFlagProvided,
      walletsFlagProvided,
      packageManagerFlagProvided,
      skipInstallFlagProvided,
    });

    if (!promptResult) {
      return await exitWithTelemetry(0);
    }

    finalProjectName = promptResult.projectName;
    if (!networkFlagProvided) {
      finalHorizonUrl = promptResult.horizonUrl;
      finalSorobanUrl = promptResult.sorobanUrl;
    }
    if (!walletsFlagProvided) {
      finalWallets = promptResult.wallets ?? defaultWallets;
    }
    if (!packageManagerFlagProvided) {
      finalPackageManager = promptResult.packageManager;
    }
    if (!skipInstallFlagProvided) {
      finalSkipInstall = !!promptResult.skipInstall;
    }
  } else {
    finalWallets = walletsFlagProvided ? finalWallets : defaultWallets;
  }

  // Non-interactive runs (--yes/--defaults, or any run where prompting was
  // skipped) never showed the user what was about to be scaffolded until
  // after the fact — the banner above only prints in a TTY and only shows
  // the pre-prompt options, not what actually got resolved. Print a summary
  // of the final, resolved options before any files are written, regardless
  // of TTY/interactivity, so --yes/--defaults runs get the same visibility
  // an interactive run gets from the prompts themselves.
  if (!shouldPrompt) {
    console.log(pc.bold("\nScaffolding with the following options:"));
    console.log(`  Project:         ${pc.cyan(finalProjectName)}`);
    console.log(
      `  Language:        ${pc.cyan(useTs ? "TypeScript" : "JavaScript")}`,
    );
    console.log(`  Template:        ${pc.cyan(template)}`);
    console.log(`  Contracts:       ${pc.cyan(withContracts ? "Yes" : "No")}`);
    console.log(
      `  PWA:             ${pc.cyan(options.withPwa ? "Yes" : "No")}`,
    );
    console.log(
      `  Wallets:         ${pc.cyan(finalWallets.length > 0 ? finalWallets.join(", ") : "none")}`,
    );
    if (finalHorizonUrl) {
      console.log(`  Horizon URL:     ${pc.cyan(finalHorizonUrl)}`);
    }
    if (finalSorobanUrl) {
      console.log(`  Soroban URL:     ${pc.cyan(finalSorobanUrl)}`);
    }
    console.log(
      `  Package manager: ${pc.cyan(finalPackageManager || "auto-detect")}`,
    );
    console.log(
      `  Skip install:    ${pc.cyan(finalSkipInstall ? "Yes" : "No")}\n`,
    );
  }

  const MIN_INSTALL_TIMEOUT_MS = 5_000;
  const MAX_INSTALL_TIMEOUT_MS = 3_600_000;
  const rawInstallTimeout = String(options.installTimeout).trim();
  const installTimeoutMs = Number(rawInstallTimeout);
  if (
    !Number.isFinite(installTimeoutMs) ||
    !Number.isInteger(installTimeoutMs) ||
    installTimeoutMs < MIN_INSTALL_TIMEOUT_MS ||
    installTimeoutMs > MAX_INSTALL_TIMEOUT_MS
  ) {
    console.error(
      `Invalid --install-timeout value: "${rawInstallTimeout}". Must be a positive integer of milliseconds between ${MIN_INSTALL_TIMEOUT_MS} and ${MAX_INSTALL_TIMEOUT_MS}.`,
    );
    return await exitWithTelemetry(1);
  }

  try {
    await maybeShowTelemetryNotice({
      noTelemetryFlag: options.telemetry === false,
    });
    await maybeNotifyUpdate({
      currentVersion: pkg.version,
      noTelemetryFlag: options.telemetry === false,
    });

    const result = await scaffold({
      appName: finalProjectName,
      useTs,
      template,
      withContracts,
      withDevcontainer: options.withDevcontainer,
      withPwa: options.withPwa,
      horizonUrl: finalHorizonUrl,
      sorobanUrl: finalSorobanUrl,
      wallets: finalWallets,
      defaults: options.defaults,
      skipInstall: finalSkipInstall,
      packageManager: finalPackageManager,
      installTimeout: installTimeoutMs,
      telemetryEnabled: options.telemetry,
      cliVersion: pkg.version,
      force: options.force,
      git: options.git !== false,
      workspace: workspaceMode || undefined,
    });

    if (result?.workspace) {
      console.log(
        `  Workspace:       ${pc.cyan(result.workspace.root)} (${result.workspace.packageManager}${result.workspace.turbo ? ", Turborepo" : ""})`,
      );
      console.log(
        `  App path:        ${pc.cyan(result.workspace.relativeDir)}\n`,
      );
    }

    const pkgManager =
      result?.packageManager ??
      detectPackageManager(
        path.join(process.cwd(), finalProjectName),
        finalPackageManager,
      );

    await displaySuccess(
      result?.workspace
        ? path.relative(process.cwd(), result.targetDir) || "."
        : finalProjectName,
      pkgManager,
      finalSkipInstall,
    );
  } catch (err: any) {
    printError(err.message);
    logVerboseError(err);
    await exitWithTelemetry(1);
  } finally {
    await flushTelemetry();
  }
});

program.parse(process.argv);
