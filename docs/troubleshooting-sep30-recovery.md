# SEP-30 Recovery Troubleshooting Guide

This guide maps common `useSep30Recovery` / `lib/sep30.ts` failures to their
underlying causes and recommended fixes. SEP-30 recovery requests
(`register`, `recover`, and discovery) all surface failures the same way: as
a thrown `Error`, visible via `useSep30Recovery()`'s `error` field, or
rejected from the hook's `discover`/`register`/`recover` functions directly.

---

## 1. Discovery fails: stellar.toml is missing `RECOVERY_SIGNER`

### Error Message
```text
discoverSep30RecoveryServer: "<domain>" stellar.toml is missing RECOVERY_SIGNER.
```

### Cause
The anchor/issuer's `stellar.toml` either doesn't publish a `RECOVERY_SIGNER`
entry at all, or the `homeDomain` passed to `discover()`/the hook's
`homeDomain` option is wrong (a typo, or the domain for a different anchor
entirely).

### Fix / Resolution
1. Fetch the domain's `stellar.toml` directly
   (`https://<domain>/.well-known/stellar.toml`) and confirm `RECOVERY_SIGNER`
   is present under `[[CURRENCIES]]` or the top-level config, per the anchor's
   documentation.
2. Double-check the domain you're passing — this is the anchor's advertised
   home domain, not the recovery server's own hostname.
3. If the anchor genuinely doesn't support SEP-30, skip discovery and call
   `register`/`recover` with an explicit `serverUrl` instead (see `useSep30Recovery`'s
   `UseSep30RecoveryOptions.serverUrl`), if you already know the server URL
   out of band.

---

## 2. `register`/`recover` rejects before any network call: missing serverUrl or homeDomain

### Error Message
```text
register: serverUrl or hook homeDomain is required
recover: serverUrl or hook homeDomain is required
```

### Cause
Neither an explicit `serverUrl` (passed to the call, or set as the hook's
`UseSep30RecoveryOptions.serverUrl`) nor a `homeDomain` (for discovery) was
provided. The hook has nothing to resolve a server URL from and refuses
rather than silently doing nothing.

### Fix / Resolution
- Pass `serverUrl` directly if you already resolved it (e.g. via a prior
  `discover()` call, or because you know the anchor's recovery server URL).
- Otherwise construct the hook with `{ homeDomain: '<anchor-domain>' }` so it
  can discover the server URL automatically on each call.

---

## 3. Recovery server returns 401 Unauthorized

### Error Message
```text
SEP-30 request failed (401): <server-provided detail>
```

### Cause
The `authToken` passed to `register()` or `recover()` is missing, expired, or
was issued for the wrong party. `register()` needs a token for the account
being registered; `recover()` needs a token obtained by authenticating as one
of its registered recovery identities.

### Fix / Resolution
1. Confirm the SEP-10 challenge was signed by (and the resulting JWT's
   subject matches) the same `accountId` you're registering.
2. Re-run the SEP-10 auth flow if the JWT has expired — most anchors issue
   short-lived tokens (often 24 hours or less).

---

## 4. Recovery server returns 404: account not registered

### Error Message
```text
SEP-30 request failed (404): <server-provided detail>
```

### Cause
`recover()` was called for an `accountId` that was never registered with
this recovery server (or was registered with a different one). SEP-30
recovery servers only have recovery material for accounts that completed
`register()` against them first.

### Fix / Resolution
1. Confirm `register()` previously succeeded for this exact `accountId` and
   `serverUrl` — registration and recovery must target the same server.
2. If the account should be recoverable but isn't, register it. To change the
   identities of an already registered account, use `updateSep30Account`.

---

## 5. Recovery server returns 409: conflict

### Error Message
```text
SEP-30 request failed (409): <server-provided detail>
```

### Cause
Most often `register()` was called for an account the server already knows.

### Fix / Resolution
Use `updateSep30Account` to replace the identities of a registered account,
and check the server-provided detail for anything more specific.

---

## 6. Recovery server returns 403 or 404 on `recover`

### Cause
The `authToken` does not belong to a registered identity, or
`signingAddress` is not one of the signer keys the server returned for this
account.

### Fix / Resolution
1. Authenticate as a registered identity and pass that token to `recover()`.
2. Read `signers` from `GET /accounts/{address}` and pass one of those keys as
   `signingAddress`.

---

## 7. Routes used by `lib/sep30`

| Operation | Function                 | Route                                        |
|-----------|--------------------------|----------------------------------------------|
| Register  | `registerSep30Account`   | `POST /accounts/{address}`                   |
| Update    | `updateSep30Account`     | `PUT /accounts/{address}`                    |
| Sign      | `signSep30Transaction`   | `POST /accounts/{address}/sign/{signer}`     |
| Recover   | `recoverSep30Account`    | same as Sign (SEP-30 has no recover route)   |

---

## 8. `http://` server URL rejected (#1425)

### Error Message
```text
SEP-30: server URL must use https (got "http://…"). Pass allowHttp: true to disable this check in development.
```

### Cause
`lib/sep30.ts` now enforces HTTPS on all server URLs before making any
network request. Calling `registerSep30Account`, `updateSep30Account`,
`recoverSep30Account`, or `signSep30Transaction` with an `http://` URL throws immediately without
sending any data over the network.

### Fix / Resolution
- In production, always use `https://` URLs.
- In development (local test servers, `stellar-local` Docker stack), pass
  `allowHttp: true` in the request options to bypass the check.

---

## 9. URL-encoded account IDs look different in server logs (#1425)

### Symptom
Server access logs show paths like `/accounts/GACCOUNT%2BTEST` instead of
`/accounts/GACCOUNT+TEST`.

### Cause
`lib/sep30.ts` now passes account IDs through `encodeURIComponent` before
inserting them into the URL path. For standard Stellar G-addresses (base32
alphabet: `A–Z`, `2–7`, no special characters) the encoding is a no-op and
the URLs are unchanged. The encoding only fires for account IDs containing
characters with reserved URL meanings — which standard addresses never do.

### Fix / Resolution
No action needed for standard G-addresses. If you are testing with synthetic
account IDs that contain special characters, the percent-encoded form is the
correct and spec-compliant representation.
