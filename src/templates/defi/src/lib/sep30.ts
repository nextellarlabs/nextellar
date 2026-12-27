/**
 * SEP-30: Account Recovery — client helpers for recovery signer servers.
 *
 * https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0030.md
 *
 * Implements the dApp/client side: discovery via `stellar.toml` (resolved through `sep1.ts`), registering
 * an account with a recovery server, and requesting recovery signatures.
 *
 * Routes, as defined by SEP-30:
 *   Register:  POST /accounts/{address}          (body: { identities })
 *   Update:    PUT  /accounts/{address}          (body: { identities })
 *   Sign:      POST /accounts/{address}/sign/{signing_address}
 *
 * SEP-30 has no separate "recover" endpoint: to recover, authenticate as one
 * of the registered identities and ask the server to sign the transaction.
 *
 * Account IDs in URL path segments are percent-encoded via
 * `encodeURIComponent` so G-addresses containing special characters are
 * transmitted correctly. The `serverUrl` must use `https:` — an `http:`
 * URL is rejected before any request is made (opt-out via `allowHttp`).
 * Authenticated calls send the SEP-10 / SEP-45 JWT as a Bearer token.
 */

import { fetchStellarToml } from './sep1';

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
   * Recovery identity objects per SEP-30 `POST /accounts/<address>`.
   * Each identity carries a `role` and one or more authentication methods.
   */
  identities: Sep30Identity[];
  /** Allow an `http:` server URL in development/testing (default: false). */
  allowHttp?: boolean;
}

/** A single recovery identity as defined by SEP-30. */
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

/**
 * Recovery is a sign request made with a token obtained by authenticating as
 * one of the account's recovery identities.
 */
export type Sep30RecoverRequest = Sep30SignRequest;

export type Sep30RecoverResponse = Sep30SignResponse;

// ── Internal helpers ──────────────────────────────────────────────────────────

function assertHttps(url: string, allowHttp = false): void {
  if (!allowHttp && /^http:/i.test(url)) {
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
  const toml = await fetchStellarToml(homeDomain, {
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

function accountUrl(serverUrl: string, accountId: string): string {
  return `${serverUrl.replace(/\/$/, '')}/accounts/${encodeURIComponent(accountId)}`;
}

async function sendIdentities(
  method: 'POST' | 'PUT',
  request: Sep30RegisterRequest,
): Promise<void> {
  assertHttps(request.serverUrl, request.allowHttp);
  await sep30Fetch(accountUrl(request.serverUrl, request.accountId), {
    method,
    authToken: request.authToken,
    body: JSON.stringify({ identities: request.identities }),
  });
}

/**
 * Register an account's recovery identities on a SEP-30 server
 * (`POST /accounts/{address}`). Requires a SEP-10 / SEP-45 JWT.
 */
export async function registerSep30Account(
  request: Sep30RegisterRequest,
): Promise<void> {
  await sendIdentities('POST', request);
}

/**
 * Replace the recovery identities of an already registered account
 * (`PUT /accounts/{address}`). Requires a SEP-10 / SEP-45 JWT.
 */
export async function updateSep30Account(
  request: Sep30RegisterRequest,
): Promise<void> {
  await sendIdentities('PUT', request);
}

/**
 * Request a signature on a transaction from the SEP-30 server
 * (`POST /accounts/{address}/sign/{signing_address}`).
 * Requires a SEP-10 / SEP-45 JWT.
 */
export async function signSep30Transaction(
  request: Sep30SignRequest,
): Promise<Sep30SignResponse> {
  assertHttps(request.serverUrl, request.allowHttp);
  return sep30Fetch<Sep30SignResponse>(
    `${accountUrl(request.serverUrl, request.accountId)}/sign/${encodeURIComponent(request.signingAddress)}`,
    {
      method: 'POST',
      authToken: request.authToken,
      body: JSON.stringify({ transaction: request.transaction }),
    },
  );
}

/**
 * Recover an account: get the recovery server's signature on a transaction
 * that replaces the lost key. `authToken` must come from authenticating as
 * one of the registered recovery identities.
 */
export async function recoverSep30Account(
  request: Sep30RecoverRequest,
): Promise<Sep30RecoverResponse> {
  return signSep30Transaction(request);
}
