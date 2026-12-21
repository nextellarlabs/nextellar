import { StrKey } from "@stellar/stellar-sdk";

export const PLACEHOLDER_CONTRACT_ID = "C_REPLACE_WITH_YOUR_CONTRACT_ID";

/**
 * Validates that a string is a well-formed Soroban contract ID
 * (a StrKey-encoded contract address, e.g. "C...", 56 characters).
 */
export function isValidContractId(contractId: string): boolean {
  if (
    !contractId ||
    typeof contractId !== "string" ||
    contractId.trim().length === 0
  ) {
    return false;
  }
  return StrKey.isValidContract(contractId.trim());
}

/**
 * Validates a Soroban contract ID and throws a descriptive error if invalid.
 * Matches the CLI's `validateContractId` semantics.
 */
export function validateContractId(contractId: string): void {
  if (!isValidContractId(contractId)) {
    throw new Error(
      `Invalid Soroban contract ID: "${contractId}". Must be a valid StrKey-encoded contract address (56 characters, starting with "C").`,
    );
  }
}

/**
 * Returns true when the given contract ID is missing, blank, or still set to
 * the scaffold placeholder (`C_REPLACE_WITH_YOUR_CONTRACT_ID`).
 */
export function isPlaceholderContractId(
  contractId: string | undefined | null,
): boolean {
  if (!contractId || typeof contractId !== "string") {
    return true;
  }
  const trimmed = contractId.trim();
  return trimmed.length === 0 || trimmed === PLACEHOLDER_CONTRACT_ID;
}

/**
 * Deployed Soroban Contract IDs.
 * Replace these placeholders with your actual deployed contract IDs (e.g., from `stellar contract deploy`).
 */
export const CONTRACTS = {
  HELLO_WORLD:
    process.env.NEXT_PUBLIC_HELLO_WORLD_CONTRACT_ID || PLACEHOLDER_CONTRACT_ID,
  COUNTER:
    process.env.NEXT_PUBLIC_COUNTER_CONTRACT_ID || PLACEHOLDER_CONTRACT_ID,
  TOKEN: process.env.NEXT_PUBLIC_TOKEN_CONTRACT_ID || PLACEHOLDER_CONTRACT_ID,
  ESCROW:
    process.env.NEXT_PUBLIC_ESCROW_CONTRACT_ID || PLACEHOLDER_CONTRACT_ID,
};

export type ContractKey = keyof typeof CONTRACTS;

export const CONTRACT_ENV_VARS: Record<ContractKey, string> = {
  HELLO_WORLD: "NEXT_PUBLIC_HELLO_WORLD_CONTRACT_ID",
  COUNTER: "NEXT_PUBLIC_COUNTER_CONTRACT_ID",
  TOKEN: "NEXT_PUBLIC_TOKEN_CONTRACT_ID",
  ESCROW: "NEXT_PUBLIC_ESCROW_CONTRACT_ID",
};

export type ContractConfigState =
  | {
      configured: true;
      contractId: string;
      envVar?: string;
      isPlaceholder: false;
      reason: null;
    }
  | {
      configured: false;
      contractId: null;
      rawContractId: string;
      envVar?: string;
      isPlaceholder: boolean;
      reason: string;
    };

/**
 * Inspects a raw contract ID with `validateContractId` semantics and returns a
 * structured configured/unconfigured state instead of throwing during render.
 */
export function inspectContractId(
  contractId: string,
  envVar?: string,
): ContractConfigState {
  try {
    validateContractId(contractId);
    return {
      configured: true,
      contractId: contractId.trim(),
      envVar,
      isPlaceholder: false,
      reason: null,
    };
  } catch (err) {
    const placeholder = isPlaceholderContractId(contractId);
    const reason =
      placeholder && envVar
        ? `${envVar} is not set — using the unset placeholder`
        : err instanceof Error
          ? err.message
          : `Invalid Soroban contract ID: "${contractId}"`;
    return {
      configured: false,
      contractId: null,
      rawContractId: typeof contractId === "string" ? contractId : "",
      envVar,
      isPlaceholder: placeholder,
      reason,
    };
  }
}

/**
 * Resolves the configuration state for a named entry in `CONTRACTS` using
 * `validateContractId` semantics without throwing. Callers can guard render
 * paths with `config.configured` and display a setup hint when unconfigured.
 */
export function getContractConfig(
  key: ContractKey,
  overrideId?: string,
): ContractConfigState {
  const raw = overrideId !== undefined ? overrideId : CONTRACTS[key];
  return inspectContractId(raw, CONTRACT_ENV_VARS[key]);
}

/**
 * Validates every entry in `CONTRACTS`, throwing a clear error that names the
 * offending env var (rather than letting a placeholder/invalid contract ID
 * silently flow into a transaction and fail deep inside the Stellar SDK).
 * Call this once at app bootstrap (e.g. in a root layout or provider) once
 * you've deployed your contracts and set their env vars.
 */
export function validateContracts(): void {
  const entries = Object.entries(CONTRACT_ENV_VARS) as Array<
    [ContractKey, string]
  >;

  for (const [key, envVar] of entries) {
    const contractId = CONTRACTS[key];
    if (!isValidContractId(contractId)) {
      const reason =
        contractId === PLACEHOLDER_CONTRACT_ID
          ? `${envVar} is not set — using the unset placeholder`
          : `${envVar} is set to an invalid value`;
      throw new Error(
        `Invalid Soroban contract ID for ${key}: "${contractId}" (${reason}). Deploy your contract and set ${envVar} in .env.local to a valid StrKey-encoded contract address.`,
      );
    }
  }
}

/**
 * Contract bindings generated from spec files
 * Use these typed clients with useSorobanContract hook for type-safe contract interactions
 *
 * @example
 * ```tsx
 * import { useSorobanContract } from '@/hooks/useSorobanContract';
 * import { HelloWorldClient, CounterClient, TokenClient, getContractConfig } from '@/lib/contracts';
 *
 * function MyComponent() {
 *   const config = getContractConfig('COUNTER');
 *   const contract = useSorobanContract({
 *     contractId: config.configured ? config.contractId : '',
 *     network: 'TESTNET',
 *   });
 *
 *   if (!config.configured) {
 *     return <p>Configure {config.envVar} in .env.local</p>;
 *   }
 *
 *   const client = new CounterClient(contract);
 *   const count = await client.getCount();
 * }
 * ```
 */
export { HelloWorldClient } from "../bindings/HelloWorld";
export { CounterClient, CounterErrors } from "../bindings/Counter";
export { TokenClient, TokenErrors } from "../bindings/Token";
export { EscrowClient } from "../bindings/Escrow";
export type { EscrowInitializeArgs, EscrowStatus } from "../bindings/Escrow";
