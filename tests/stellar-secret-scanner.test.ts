import { execFileSync } from "node:child_process";
import fs from "fs-extra";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "@jest/globals";
import { Keypair, StrKey } from "@stellar/stellar-base";
import {
  isPathIgnored,
  isValidStellarSecretSeed,
  loadStellarSecretAllowlist,
  parseGitUnifiedDiffAddedLines,
  redactStellarSeed,
  scanDiffForStellarSecrets,
  scanTextForStellarSecrets,
} from "../scripts/lib/stellar-secret-scanner.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");

const ALLOWLIST_PATH = path.join(
  ROOT,
  "scripts",
  "stellar-secret-allowlist.json",
);
const UNALLOWLISTED_FIXTURE = path.join(
  ROOT,
  "tests",
  "fixtures",
  "stellar-secret-detector",
  "unallowlisted-seed.fixture.txt",
);
const ALLOWLISTED_FIXTURE = path.join(
  ROOT,
  "tests",
  "fixtures",
  "stellar-secret-detector",
  "allowlisted-example.fixture.txt",
);

describe("Stellar secret seed StrKey detector (#1433)", () => {
  it("matches @stellar/stellar-base StrKey.isValidEd25519SecretSeed on valid seeds and false positives", () => {
    for (let i = 0; i < 25; i++) {
      const kp = Keypair.random();
      const secret = kp.secret();
      const pub = kp.publicKey();

      expect(isValidStellarSecretSeed(secret)).toBe(
        StrKey.isValidEd25519SecretSeed(secret),
      );
      expect(isValidStellarSecretSeed(secret)).toBe(true);
      expect(isValidStellarSecretSeed(pub)).toBe(false);

      // Flip the last character to corrupt the CRC16-XModem checksum
      const flippedLast = secret.endsWith("A")
        ? `${secret.slice(0, -1)}B`
        : `${secret.slice(0, -1)}A`;
      expect(isValidStellarSecretSeed(flippedLast)).toBe(
        StrKey.isValidEd25519SecretSeed(flippedLast),
      );
      expect(isValidStellarSecretSeed(flippedLast)).toBe(false);
    }

    // Wrong length, lowercase, non-Base32 digits (0, 1, 8, 9), and non-S prefixes
    expect(isValidStellarSecretSeed("")).toBe(false);
    expect(isValidStellarSecretSeed("S" + "A".repeat(54))).toBe(false);
    expect(isValidStellarSecretSeed("S" + "A".repeat(56))).toBe(false);
    expect(
      isValidStellarSecretSeed(
        "sbbeeqscijbeeqscijbeeqscijbeeqscijbeeqscijbeeqscijbee5bq",
      ),
    ).toBe(false);
    expect(
      isValidStellarSecretSeed(
        "SDEV0000000000000000000000000000000000000000000000000000",
      ),
    ).toBe(false);

    // Payload encoded with wrong StrKey version byte that still starts with 'S'
    // ('S' in Base32 is 18 = 0b10010, so second char 'Z' sets low bits of version byte != 0x90)
    const wrongVersion = "SZ" + "A".repeat(54);
    expect(isValidStellarSecretSeed(wrongVersion)).toBe(false);
  });

  it("extracts valid seeds across common config formats while filtering bad checksums and 57+ char tokens", () => {
    const realSeed = Keypair.fromRawEd25519Seed(
      Buffer.alloc(32, 0x11),
    ).secret();
    const badChecksum = `${realSeed.slice(0, 54)}${realSeed.endsWith("AA") ? "BB" : "AA"}`;
    const embeddedInLongerToken = `${realSeed}A`;

    const sample = [
      `STELLAR_SECRET=${realSeed}`,
      `const fake = "${badChecksum}";`,
      `const longer = "${embeddedInLongerToken}";`,
      `{"signer": "${realSeed}"}`,
    ].join("\n");

    const findings = scanTextForStellarSecrets(sample, "src/config.ts");
    expect(findings).toHaveLength(2);
    expect(findings[0]).toEqual({
      file: "src/config.ts",
      line: 1,
      column: 16,
      redacted: redactStellarSeed(realSeed),
    });
    expect(findings[1].line).toBe(4);
    expect(findings[0].redacted).not.toContain(realSeed.slice(6, 50));
  });

  it("enforces the documented example allowlist and rejects malformed allowlist files", () => {
    const allowlist = loadStellarSecretAllowlist(ALLOWLIST_PATH);
    expect(allowlist.allowedSeeds.size).toBeGreaterThanOrEqual(1);
    expect(
      isPathIgnored(
        "tests/fixtures/stellar-secret-detector/unallowlisted-seed.fixture.txt",
        allowlist.ignoredPaths,
      ),
    ).toBe(true);

    // Direct fixture scan (ignoring path exclusions) must catch the synthetic seed
    // and ignore both the bad-checksum control line and the allowlisted SEP-0005 seed.
    const unallowlistedFindings = scanTextForStellarSecrets(
      fs.readFileSync(UNALLOWLISTED_FIXTURE, "utf8"),
      "tests/fixtures/stellar-secret-detector/unallowlisted-seed.fixture.txt",
      {
        allowedSeeds: allowlist.allowedSeeds,
        ignoredPaths: allowlist.ignoredPaths,
        respectIgnoredPaths: false,
      },
    );
    expect(unallowlistedFindings).toHaveLength(1);
    expect(unallowlistedFindings[0].line).toBe(4);

    const allowlistedFindings = scanTextForStellarSecrets(
      fs.readFileSync(ALLOWLISTED_FIXTURE, "utf8"),
      "tests/fixtures/stellar-secret-detector/allowlisted-example.fixture.txt",
      {
        allowedSeeds: allowlist.allowedSeeds,
        ignoredPaths: allowlist.ignoredPaths,
        respectIgnoredPaths: false,
      },
    );
    expect(allowlistedFindings).toEqual([]);

    // Malformed allowlist failure modes
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "stellar-allowlist-"));
    try {
      const badJsonPath = path.join(tmpDir, "bad.json");
      fs.writeFileSync(badJsonPath, "{broken", "utf8");
      expect(() => loadStellarSecretAllowlist(badJsonPath)).toThrow(
        /Failed to parse/,
      );

      const badSeedPath = path.join(tmpDir, "bad-seed.json");
      fs.writeJsonSync(badSeedPath, {
        allowedSeeds: [{ seed: "SINVALID", reason: "bad" }],
      });
      expect(() => loadStellarSecretAllowlist(badSeedPath)).toThrow(
        /invalid Stellar secret seed/,
      );

      const missingReasonPath = path.join(tmpDir, "no-reason.json");
      const validSeed = Keypair.random().secret();
      fs.writeJsonSync(missingReasonPath, {
        allowedSeeds: [{ seed: validSeed, reason: "   " }],
      });
      expect(() => loadStellarSecretAllowlist(missingReasonPath)).toThrow(
        /non-empty reason/,
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("parses unified git diffs accurately and flags only added lines", () => {
    const leaked = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 0x24)).secret();
    const removedOnly = Keypair.fromRawEd25519Seed(
      Buffer.alloc(32, 0x35),
    ).secret();

    const diff = [
      "diff --git a/src/server.ts b/src/server.ts",
      "index 1111111..2222222 100644",
      "--- a/src/server.ts",
      "+++ b/src/server.ts",
      "@@ -10,1 +10,2 @@",
      `-const oldSeed = "${removedOnly}";`,
      '+const safe = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";',
      `+const newSeed = "${leaked}";`,
    ].join("\n");

    const parsed = parseGitUnifiedDiffAddedLines(diff);
    expect(parsed).toHaveLength(2);
    expect(parsed[1].line).toBe(11);

    const findings = scanDiffForStellarSecrets(diff);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      file: "src/server.ts",
      line: 11,
      redacted: redactStellarSeed(leaked),
    });
  });

  it("executes scripts/scan-stellar-secrets.mjs CLI across fixture, allowlist, and clean repo modes", () => {
    const scriptPath = path.join(ROOT, "scripts", "scan-stellar-secrets.mjs");

    // 1. --expect-findings succeeds on the un-allowlisted synthetic seed fixture
    const expectedOut = execFileSync(
      process.execPath,
      [
        scriptPath,
        "--files",
        UNALLOWLISTED_FIXTURE,
        "--no-path-ignore",
        "--expect-findings",
      ],
      { cwd: ROOT, encoding: "utf8" },
    );
    expect(expectedOut).toContain("Verified Stellar secret seed detector");

    // 2. Without --expect-findings, scanning the un-allowlisted fixture exits non-zero and redacts the seed
    let caughtError: any = null;
    try {
      execFileSync(
        process.execPath,
        [scriptPath, "--files", UNALLOWLISTED_FIXTURE, "--no-path-ignore"],
        { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
      );
    } catch (err) {
      caughtError = err;
    }
    expect(caughtError).not.toBeNull();
    expect(caughtError.status).toBe(1);
    const syntheticFixtureSeed = Keypair.fromRawEd25519Seed(
      Buffer.alloc(32, 0x42),
    ).secret();
    expect(String(caughtError.stderr)).toContain("SBBE...E5BQ");
    expect(String(caughtError.stderr)).not.toContain(syntheticFixtureSeed);

    // 3. Scanning the allowlisted SEP-0005 fixture exits 0
    const allowOut = execFileSync(
      process.execPath,
      [scriptPath, "--files", ALLOWLISTED_FIXTURE, "--no-path-ignore"],
      { cwd: ROOT, encoding: "utf8" },
    );
    expect(allowOut).toContain("No un-allowlisted Stellar secret seeds");
  });
});

describe("secret-scanning.yml and SECURITY.md wiring (#1433)", () => {
  const workflowPath = path.join(
    ROOT,
    ".github",
    "workflows",
    "secret-scanning.yml",
  );
  const securityMdPath = path.join(ROOT, "SECURITY.md");

  it("runs secret-scanning.yml on pull requests as well as pushes to main and develop", () => {
    const yaml = fs.readFileSync(workflowPath, "utf8");

    expect(yaml).toMatch(/push:\s*\r?\n\s*branches:\s*\[main,\s*develop\]/);
    expect(yaml).toMatch(
      /pull_request:\s*\r?\n\s*branches:\s*\[main,\s*develop\]/,
    );
    expect(yaml).toContain("trufflesecurity/trufflehog@");
    expect(yaml).toContain("node scripts/scan-stellar-secrets.mjs");
    expect(yaml).toContain("unallowlisted-seed.fixture.txt");
  });

  it("updates SECURITY.md so it no longer falsely claims git-secrets is enabled", () => {
    const securityMd = fs.readFileSync(securityMdPath, "utf8");

    expect(securityMd).not.toContain("git-secrets enabled");
    expect(securityMd).toContain("scan-stellar-secrets.mjs");
    expect(securityMd).toContain("stellar-secret-allowlist.json");
    expect(securityMd).toContain("`develop`");
  });
});
