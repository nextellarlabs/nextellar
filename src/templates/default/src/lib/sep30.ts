/**
 * SEP-30: Account Recovery — client helpers for recovery signer servers.
 *
 * https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0030.md
 *
 * Implements the dApp/client side: discovery via `stellar.toml`, registering
 * an account with a recovery server, and requesting recovery signatures.
 *
 * Route alignment (#1425):
 *   Register:  PUT  /accounts/{address}         (body: { identities })
 *   Sign:      POST /accounts/{address}/sign/{signing_address}
 *   Recover:   POST /accounts/{address}          (body: { identities })
 *
 * Account IDs in URL path segments are percent-encoded via
 * `encodeURIComponent` so G-addresses containing special characters are
 * transmitted correctly. The `serverUrl` must use `https:` — an `http:`
 * URL is rejected before any request is made (opt-out via `allowHttp`).
 * Authenticated calls send the SEP-10 / SEP-45 JWT as a Bearer token.
 */

import { StellarToml } from '@stellar/stellar-sdk';

export interface Sep30RecoveryServer {
  /** Base URL of the SEP-30 recovery server (from `RECOVERY_SIGNER` in stellar.toml). */
  serverUrl: string;
  /** Optional `SIGNING_KEY` advertised by the recovery domain. */
  signingKey?: string;
}

export interface Sep30RegisterRequest {
  serverUrl: string;
  accountId: string;
  /** Bearer or SEP-10 / SEP-45 JWT authorizing the registration request. */
  authToken: string;
  /**
   * Recovery identity objects per SEP-30 §PUT /accounts/{address}.
   * Each identity carries a `role` and one or more authentication methods.
   */
  identities: Sep30Identity[];
  /** Allow an `http:` server URL in development/testing (default: false). */
  allowHttp?: boolean;
}

/** A single recovery identity as defined by SEP-30 §4.1. */
export interface Sep30Identity {
  role: string;
  auth_methods: Sep30AuthMethod[];
}

/** An authentication method within a recovery identity. */
export interface Sep30AuthMethod {
  type: string;
  value: string;
}

export interface Sep30SignRequest {
  serverUrl: string;
  accountId: string;
  /** The signing address that the recovery server should use. */
  signingAddress: string;
  /** Transaction XDR to sign. */
  transaction: string;
  /** SEP-10 / SEP-45 JWT authorizing the sign request. */
  authToken: string;
  /** Allow an `http:` server URL in development/testing (default: false). */
  allowHttp?: boolean;
}

export interface Sep30SignResponse {
  signature: string;
  network_passphrase: string;
}

export interface Sep30RecoverRequest {
  serverUrl: string;
  accountId: string;
  /**
   * Recovery identity objects per SEP-30 §POST /accounts/{address}.
   * Provides proof-of-ownership for each registered identity.
   */
  identities: Sep30Identity[];
  /** SEP-10 / SEP-45 JWT authorizing the recovery request. */
  authToken: string;
  /** Allow an `http:` server URL in development/testing (default: false). */
  allowHttp?: boolean;
}

export interface Sep30RecoverResponse {
  transaction: string;
  network_passphrase: string;
}

// ── Internal helpers ──────────────────────────────────────────────────────────

function assertHttps(url: string, allowHttp = false): void {
  if (!allowHttp && url.startsWith('http:')) {
    throw new Error(
      `SEP-30: server URL must use https (got "${url}"). Pass allowHttp: true to disable this check in development.`,
    );
  }
}

async function sep30Fetch<T>(
  url: string,
  init: RequestInit & { authToken?: string } = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.authToken) {
    headers.set('Authorization', `Bearer ${init.authToken}`);
  }
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const response = await fetch(url, { ...init, headers });
  if (!response.ok) {
    const detail = await response.text().catch(() => response.statusText);
    throw new Error(`SEP-30 request failed (${response.status}): ${detail}`);
  }
  return (await response.json()) as T;
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Resolve `RECOVERY_SIGNER` (and optional `SIGNING_KEY`) from `stellar.toml`.
 */
export async function discoverSep30RecoveryServer(
  homeDomain: string,
  opts: { allowHttp?: boolean } = {},
): Promise<Sep30RecoveryServer> {
  const toml = await StellarToml.Resolver.resolve(homeDomain, {
    allowHttp: opts.allowHttp,
  });
  const serverUrl = toml.RECOVERY_SIGNER as string | undefined;
  if (!serverUrl) {
    throw new Error(
      `discoverSep30RecoveryServer: "${homeDomain}" stellar.toml is missing RECOVERY_SIGNER.`,
    );
  }
  return { serverUrl, signingKey: toml.SIGNING_KEY };
}

/**
 * Register (or update) an account's recovery identities on a SEP-30 server.
 *
 * Uses `PUT /accounts/{address}` per SEP-30 §4.1.
 * The account address is percent-encoded in the path.
 * Requires `authToken` (SEP-10 / SEP-45 JWT).
 */
export async function registerSep30Account(
  request: Sep30RegisterRequest,
): Promise<void> {
  assertHttps(request.serverUrl, request.allowHttp);
  const base = request.serverUrl.replace(/\/$/, '');
  await sep30Fetch(`${base}/accounts/${encodeURIComponent(request.accountId)}`, {
    method: 'PUT',
    authToken: request.authToken,
    body: JSON.stringify({ identities: request.identities }),
  });
}

/**
 * Request a signature on a transaction from the SEP-30 server.
 *
 * Uses `POST /accounts/{address}/sign/{signing_address}` per SEP-30 §4.3.
 * Both address segments are percent-encoded in the path.
 * Requires `authToken` (SEP-10 / SEP-45 JWT).
 */
export async function signSep30Transaction(
  request: Sep30SignRequest,
): Promise<Sep30SignResponse> {
  assertHttps(request.serverUrl, request.allowHttp);
  const base = request.serverUrl.replace(/\/$/, '');
  return sep30Fetch<Sep30SignResponse>(
    `${base}/accounts/${encodeURIComponent(request.accountId)}/sign/${encodeURIComponent(request.signingAddress)}`,
    {
      method: 'POST',
      authToken: request.authToken,
      body: JSON.stringify({ transaction: request.transaction }),
    },
  );
}

/**
 * Recover an account by submitting authenticated identity proofs to the
 * SEP-30 server.
 *
 * Uses `POST /accounts/{address}` per SEP-30 §4.2.
 * The account address is percent-encoded in the path.
 * Requires `authToken` (SEP-10 / SEP-45 JWT).
 */
export async function recoverSep30Account(
  request: Sep30RecoverRequest,
): Promise<Sep30RecoverResponse> {
  assertHttps(request.serverUrl, request.allowHttp);
  const base = request.serverUrl.replace(/\/$/, '');
  return sep30Fetch<Sep30RecoverResponse>(
    `${base}/accounts/${encodeURIComponent(request.accountId)}`,
    {
      method: 'POST',
      authToken: request.authToken,
      body: JSON.stringify({ identities: request.identities }),
    },
  );
}

