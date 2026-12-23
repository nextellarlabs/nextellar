/**
 * Stellar Ed25519 secret seed detector with SEP-0023 StrKey version-byte and
 * CRC16-XModem checksum validation (#1433).
 *
 * Kept free of third-party runtime dependencies so `.github/workflows/secret-scanning.yml`
 * can execute it directly on Node 20 without waiting for `npm ci`.
 */
import fs from "node:fs";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const BASE32_LOOKUP = new Map([...BASE32_ALPHABET].map((ch, idx) => [ch, idx]));

// SEP-0023 version byte for Ed25519 secret seeds ('S'): 18 << 3 = 144 (0x90).
const ED25519_SECRET_SEED_VERSION_BYTE = 18 << 3;

// Matches standalone 56-character Stellar secret seed candidates without
// matching substrings inside longer Base32 tokens.
export const STELLAR_SECRET_SEED_REGEX =
  /(?<![A-Z2-7])S[A-Z2-7]{55}(?![A-Z2-7])/g;

/**
 * Computes CRC16-XModem (polynomial 0x1021, initial value 0x0000) over `bytes`
 * from index `0` up to `length`.
 *
 * @param {Uint8Array} bytes
 * @param {number} length
 * @returns {number}
 */
export function crc16Xmodem(bytes, length = bytes.length) {
  let crc = 0x0000;
  for (let i = 0; i < length; i++) {
    let code = (crc >>> 8) & 0xff;
    code ^= bytes[i] & 0xff;
    code ^= code >>> 4;
    crc = (crc << 8) & 0xffff;
    crc ^= code;
    code = (code << 5) & 0xffff;
    crc ^= code;
    code = (code << 7) & 0xffff;
    crc ^= code;
  }
  return crc & 0xffff;
}

/**
 * Validates a 56-character Stellar `S...` secret seed candidate against SEP-0023
 * Base32 encoding, version byte (`18 << 3`), and little-endian CRC16-XModem checksum.
 *
 * @param {string} candidate
 * @returns {boolean}
 */
export function isValidStellarSecretSeed(candidate) {
  if (typeof candidate !== "string" || candidate.length !== 56) {
    return false;
  }
  if (candidate[0] !== "S") {
    return false;
  }

  // 56 Base32 characters = 280 bits = 35 bytes (1 version + 32 payload + 2 checksum).
  const decoded = new Uint8Array(35);
  let buffer = 0;
  let bitsLeft = 0;
  let byteIndex = 0;

  for (let i = 0; i < 56; i++) {
    const val = BASE32_LOOKUP.get(candidate[i]);
    if (val === undefined) {
      return false;
    }
    buffer = (buffer << 5) | val;
    bitsLeft += 5;
    if (bitsLeft >= 8) {
      bitsLeft -= 8;
      decoded[byteIndex++] = (buffer >>> bitsLeft) & 0xff;
    }
  }

  if (byteIndex !== 35 || bitsLeft !== 0) {
    return false;
  }

  if (decoded[0] !== ED25519_SECRET_SEED_VERSION_BYTE) {
    return false;
  }

  const expectedChecksum = crc16Xmodem(decoded, 33);
  const actualChecksum = decoded[33] | (decoded[34] << 8);
  return expectedChecksum === actualChecksum;
}

/**
 * Redacts a validated secret seed so logs identify the key prefix/suffix
 * without echoing raw secret material into CI logs.
 *
 * @param {string} seed
 * @returns {string}
 */
export function redactStellarSeed(seed) {
  if (typeof seed !== "string" || seed.length < 12) {
    return "S***REDACTED***";
  }
  return `${seed.slice(0, 4)}...${seed.slice(-4)}`;
}

/**
 * Normalizes a relative file path to POSIX separators without a leading `./`.
 *
 * @param {string} filePath
 * @returns {string}
 */
export function normalizeRepoPath(filePath) {
  return String(filePath || "")
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "");
}

/**
 * Loads and validates the JSON allowlist of documented example keys and
 * excluded fixture paths.
 *
 * @param {string} allowlistPath
 * @returns {{ allowedSeeds: Set<string>, ignoredPaths: string[] }}
 */
export function loadStellarSecretAllowlist(allowlistPath) {
  if (!allowlistPath || !fs.existsSync(allowlistPath)) {
    return { allowedSeeds: new Set(), ignoredPaths: [] };
  }

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(allowlistPath, "utf8"));
  } catch (err) {
    throw new Error(
      `Failed to parse Stellar secret allowlist at ${allowlistPath}: ${err.message}`,
    );
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(
      `Stellar secret allowlist at ${allowlistPath} must be a JSON object.`,
    );
  }

  const allowedSeeds = new Set();
  const entries = parsed.allowedSeeds ?? [];
  if (!Array.isArray(entries)) {
    throw new Error("`allowedSeeds` in allowlist must be an array.");
  }

  for (const entry of entries) {
    const seed = typeof entry === "string" ? entry : entry?.seed;
    const reason =
      typeof entry === "string" ? "documented example" : entry?.reason;
    if (!seed || !isValidStellarSecretSeed(seed)) {
      throw new Error(
        `Allowlist contains an invalid Stellar secret seed entry: ${JSON.stringify(entry)}`,
      );
    }
    if (!reason || typeof reason !== "string" || !reason.trim()) {
      throw new Error(
        `Allowlisted Stellar seed ${redactStellarSeed(seed)} must include a non-empty reason.`,
      );
    }
    allowedSeeds.add(seed);
  }

  const rawIgnored = parsed.ignoredPaths ?? [];
  if (!Array.isArray(rawIgnored)) {
    throw new Error("`ignoredPaths` in allowlist must be an array.");
  }
  const ignoredPaths = rawIgnored
    .map((p) => normalizeRepoPath(p))
    .filter(Boolean);

  return { allowedSeeds, ignoredPaths };
}

/**
 * Checks whether `filePath` matches an exact entry or directory prefix in `ignoredPaths`.
 *
 * @param {string} filePath
 * @param {string[]} ignoredPaths
 * @returns {boolean}
 */
export function isPathIgnored(filePath, ignoredPaths = []) {
  const normalized = normalizeRepoPath(filePath);
  for (const pattern of ignoredPaths) {
    const cleanPattern = normalizeRepoPath(pattern);
    if (!cleanPattern) continue;
    if (cleanPattern.endsWith("/")) {
      if (normalized.startsWith(cleanPattern)) return true;
    } else if (
      normalized === cleanPattern ||
      normalized.startsWith(`${cleanPattern}/`)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Scans a single line of text for non-allowlisted valid Stellar `S...` secret seeds.
 *
 * @param {string} lineText
 * @param {string} filePath
 * @param {number} lineNumber 1-based line number
 * @param {{ allowedSeeds?: Set<string> }} [options]
 */
export function scanLineForStellarSecrets(
  lineText,
  filePath,
  lineNumber,
  options = {},
) {
  const allowedSeeds = options.allowedSeeds || new Set();
  const findings = [];
  const normalizedFile = normalizeRepoPath(filePath);

  STELLAR_SECRET_SEED_REGEX.lastIndex = 0;
  let match;
  while ((match = STELLAR_SECRET_SEED_REGEX.exec(lineText)) !== null) {
    const candidate = match[0];
    if (!isValidStellarSecretSeed(candidate)) {
      continue;
    }
    if (allowedSeeds.has(candidate)) {
      continue;
    }
    findings.push({
      file: normalizedFile,
      line: lineNumber,
      column: match.index + 1,
      redacted: redactStellarSeed(candidate),
    });
  }

  return findings;
}

/**
 * Scans full file contents for non-allowlisted valid Stellar secret seeds.
 *
 * @param {string} text
 * @param {string} filePath
 * @param {{ allowedSeeds?: Set<string>, ignoredPaths?: string[], respectIgnoredPaths?: boolean }} [options]
 */
export function scanTextForStellarSecrets(text, filePath, options = {}) {
  const respectIgnored = options.respectIgnoredPaths !== false;
  if (respectIgnored && isPathIgnored(filePath, options.ignoredPaths || [])) {
    return [];
  }

  const findings = [];
  const lines = String(text ?? "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    findings.push(
      ...scanLineForStellarSecrets(lines[i], filePath, i + 1, options),
    );
  }
  return findings;
}

/**
 * Extracts added (`+`) lines with their target file path and 1-based line numbers
 * from `git diff -U0` or `git log -p -U0` unified diff output.
 *
 * @param {string} diffOutput
 * @returns {Array<{ file: string, line: number, content: string }>}
 */
export function parseGitUnifiedDiffAddedLines(diffOutput) {
  const added = [];
  let currentFile = null;
  let currentNewLine = 0;
  let inHunk = false;

  const lines = String(diffOutput ?? "").split(/\r?\n/);
  for (const rawLine of lines) {
    if (rawLine.startsWith("diff --git ")) {
      currentFile = null;
      inHunk = false;
      continue;
    }

    if (rawLine.startsWith("+++ ")) {
      const target = rawLine.slice(4).trim();
      if (target === "/dev/null") {
        currentFile = null;
      } else {
        currentFile = target.startsWith("b/") ? target.slice(2) : target;
      }
      inHunk = false;
      continue;
    }

    const hunkMatch = rawLine.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunkMatch) {
      currentNewLine = Number(hunkMatch[1]);
      inHunk = Boolean(currentFile);
      continue;
    }

    if (!inHunk || !currentFile) {
      continue;
    }

    if (rawLine.startsWith("+") && !rawLine.startsWith("+++")) {
      added.push({
        file: normalizeRepoPath(currentFile),
        line: currentNewLine,
        content: rawLine.slice(1),
      });
      currentNewLine += 1;
    } else if (rawLine.startsWith("-") && !rawLine.startsWith("---")) {
      // Removed line does not advance new-file line counter.
    } else if (rawLine.startsWith(" ")) {
      currentNewLine += 1;
    }
  }

  return added;
}

/**
 * Scans unified git diff output (`git log -p -U0` / `git diff -U0`) for any
 * newly introduced Stellar secret seeds.
 *
 * @param {string} diffOutput
 * @param {{ allowedSeeds?: Set<string>, ignoredPaths?: string[], respectIgnoredPaths?: boolean }} [options]
 */
export function scanDiffForStellarSecrets(diffOutput, options = {}) {
  const respectIgnored = options.respectIgnoredPaths !== false;
  const ignoredPaths = options.ignoredPaths || [];
  const addedLines = parseGitUnifiedDiffAddedLines(diffOutput);

  const seen = new Set();
  const findings = [];

  for (const entry of addedLines) {
    if (respectIgnored && isPathIgnored(entry.file, ignoredPaths)) {
      continue;
    }
    const lineFindings = scanLineForStellarSecrets(
      entry.content,
      entry.file,
      entry.line,
      options,
    );
    for (const f of lineFindings) {
      const key = `${f.file}:${f.line}:${f.column}:${f.redacted}`;
      if (!seen.has(key)) {
        seen.add(key);
        findings.push(f);
      }
    }
  }

  return findings;
}
