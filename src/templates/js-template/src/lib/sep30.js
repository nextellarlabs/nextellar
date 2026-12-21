/**
 * SEP-30: Account Recovery - client helpers for recovery signer servers.
 *
 * https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0030.md
 *
 * Implements the dApp/client side: discovery via `stellar.toml`, registering
 * an account with a recovery server, and requesting recovery signatures.
 */

import { StellarToml } from '@stellar/stellar-sdk';

function accountUrl(request) {
    // Refuse plain http before a token or identity leaves the machine.
    if (!request.allowHttp && /^http:/i.test(request.serverUrl)) {
        throw new Error(`SEP-30: server URL must use https (got "${request.serverUrl}"). Pass allowHttp: true to disable this check in development.`);
    }
    const base = request.serverUrl.replace(/\/$/, '');
    return `${base}/accounts/${encodeURIComponent(request.accountId)}`;
}

async function sendIdentities(method, request) {
    await sep30Fetch(accountUrl(request), {
        method,
        authToken: request.authToken,
        body: JSON.stringify({ identities: request.identities }),
    });
}

async function sep30Fetch(url, init = {}) {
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
    return await response.json();
}

/**
 * Resolve `RECOVERY_SIGNER` (and optional `SIGNING_KEY`) from `stellar.toml`.
 *
 * @param {string} homeDomain
 * @param {{allowHttp?: boolean}} [opts]
 * @returns {Promise<{serverUrl: string, signingKey?: string}>}
 */
export async function discoverSep30RecoveryServer(homeDomain, opts = {}) {
    const toml = await StellarToml.Resolver.resolve(homeDomain, {
        allowHttp: opts.allowHttp,
    });
    const serverUrl = toml.RECOVERY_SIGNER;
    if (!serverUrl) {
        throw new Error(`discoverSep30RecoveryServer: "${homeDomain}" stellar.toml is missing RECOVERY_SIGNER.`);
    }
    return { serverUrl, signingKey: toml.SIGNING_KEY };
}

/**
 * Register an account's recovery identities (`POST /accounts/{address}`).
 *
 * @param {{serverUrl: string, accountId: string, authToken: string, identities: {role: string, auth_methods: {type: string, value: string}[]}[], allowHttp?: boolean}} request
 * @returns {Promise<void>}
 */
export async function registerSep30Account(request) {
    await sendIdentities('POST', request);
}

/**
 * Replace the identities of a registered account (`PUT /accounts/{address}`).
 *
 * @param {{serverUrl: string, accountId: string, authToken: string, identities: object[], allowHttp?: boolean}} request
 * @returns {Promise<void>}
 */
export async function updateSep30Account(request) {
    await sendIdentities('PUT', request);
}

/**
 * Ask the server to sign a transaction
 * (`POST /accounts/{address}/sign/{signing_address}`).
 *
 * @param {{serverUrl: string, accountId: string, authToken: string, signingAddress: string, transaction: string, allowHttp?: boolean}} request
 * @returns {Promise<{signature: string, network_passphrase: string}>}
 */
export async function signSep30Transaction(request) {
    return sep30Fetch(`${accountUrl(request)}/sign/${encodeURIComponent(request.signingAddress)}`, {
        method: 'POST',
        authToken: request.authToken,
        body: JSON.stringify({ transaction: request.transaction }),
    });
}

/**
 * Recover an account. SEP-30 has no separate recover endpoint: authenticate as
 * a registered identity, then request a signature.
 *
 * @param {Parameters<typeof signSep30Transaction>[0]} request
 */
export async function recoverSep30Account(request) {
    return signSep30Transaction(request);
}
