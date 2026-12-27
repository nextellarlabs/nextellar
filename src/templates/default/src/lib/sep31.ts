/**
 * SEP-31: Cross-Border Payments API — client helpers for sending cross-border
 * payments through a receiving anchor.
 *
 * https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0031.md
 *
 * Flow:
 *  1. `GET /info` — discover which assets the anchor accepts and what fields
 *     it needs for the sender and receiver.
 *  2. `POST /transactions` — create a transaction; the anchor returns a
 *     Stellar account and memo to send the payment to.
 *  3. Send a Stellar payment to `stellar_account_id` with the `memo`.
 *  4. Poll `GET /transactions/:id` until the transaction reaches a terminal
 *     status (`completed`, `error`, `refunded`).
 *
 * This module only covers the HTTP side. Building and submitting the Stellar
 * payment is the caller's responsibility; `useSep31Send` does it via
 * `useStellarPayment`.
 */

// ── Types ──────────────────────────────────────────────────────────────────────

/** Describes a field that the anchor asks the client to provide. */
export interface Sep31Field {
  description?: string;
  optional?: boolean;
  choices?: string[];
}

/** An asset the anchor accepts for SEP-31 sends. */
export interface Sep31AssetInfo {
  enabled: boolean;
  quotesSupported?: boolean;
  quotesRequired?: boolean;
  minAmount?: number;
  maxAmount?: number;
  feeFixed?: number;
  feePercent?: number;
  /** Fields the sender must supply about the sender (SEP-9 or anchor-specific). */
  senderFields?: Record<string, Sep31Field>;
  /** Fields the sender must supply about the recipient. */
  receiverFields?: Record<string, Sep31Field>;
}

/** Parsed `GET /info` response. */
export interface Sep31Info {
  /** Keyed by asset code. */
  receive: Record<string, Sep31AssetInfo>;
  /** The raw anchor response, for fields not modelled here. */
  raw: Record<string, unknown>;
}

/** Successful `POST /transactions` response. */
export interface Sep31Transaction {
  /** Anchor-assigned transaction id; use with `fetchSep31Transaction`. */
  id: string;
  /** Stellar account to send the payment to. */
  stellarAccountId: string;
  /**
   * Stellar memo type for the payment. `'hash'` memos from the anchor are
   * base64 strings; convert to `Buffer.from(value, 'base64')` before passing
   * to `Memo.hash()`.
   */
  stellarMemoType: 'text' | 'id' | 'hash';
  /** Stellar memo value. */
  stellarMemo: string;
}

/** Statuses defined by SEP-31. */
export type Sep31TransactionStatus =
  | 'pending_sender'
  | 'pending_stellar'
  | 'pending_customer_info_update'
  | 'pending_receiver'
  | 'pending_external'
  | 'completed'
  | 'error'
  | 'refunded'
  | (string & Record<never, never>); // anchor extension values

/** A transaction record from `GET /transactions/:id`. */
export interface Sep31TransactionRecord {
  id: string;
  status: Sep31TransactionStatus;
  statusMessage?: string;
  statusEta?: number;
  amountIn?: string;
  amountInAsset?: string;
  amountOut?: string;
  amountOutAsset?: string;
  amountFee?: string;
  amountFeeAsset?: string;
  stellarAccountId?: string;
  stellarMemo?: string;
  stellarMemoType?: string;
  startedAt?: string;
  completedAt?: string;
  stellarTransactionId?: string;
  externalTransactionId?: string;
  moreInfoUrl?: string;
  refundMemo?: string;
  refundMemoType?: string;
  requiredInfoMessage?: string;
  requiredInfoUpdates?: Record<string, Sep31Field>;
  [key: string]: unknown;
}

/** Terminal statuses — polling should stop when one is reached. */
const TERMINAL_STATUSES = new Set<Sep31TransactionStatus>([
  'completed',
  'error',
  'refunded',
]);

export function isSep31Terminal(status: Sep31TransactionStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}

// ── Errors ────────────────────────────────────────────────────────────────────

export class Sep31Error extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly body?: unknown,
  ) {
    super(message);
    this.name = 'Sep31Error';
  }
}

// ── Request types ─────────────────────────────────────────────────────────────

interface Sep31RequestBase {
  /** The anchor's SEP-31 base URL (resolved from `stellar.toml`'s `DIRECT_PAYMENT_SERVER`). */
  directPaymentServer: string;
  /** SEP-10 JWT. Required by all SEP-31 anchors. */
  authToken: string;
  fetchImpl?: typeof fetch;
}

export interface Sep31InfoRequest extends Sep31RequestBase {
  lang?: string;
}

export interface Sep31PostTransactionRequest extends Sep31RequestBase {
  /** Asset code the sender is sending (e.g. `'USDC'`). */
  assetCode: string;
  /** Asset issuer. */
  assetIssuer: string;
  /** Amount to send. */
  amount: string;
  /** SEP-10 account of the sender, if different from the JWT's account. */
  senderId?: string;
  /** SEP-10 account of the receiver, if the anchor assigns one. */
  receiverId?: string;
  /** Firm SEP-38 quote id, if the anchor requires or supports one. */
  quoteId?: string;
  /** Language for anchor-provided descriptions. */
  lang?: string;
  /** Arbitrary extra fields the anchor requires (from `/info` `sender_fields`/`receiver_fields`). */
  fields?: {
    transaction?: Record<string, string>;
    sender?: Record<string, string>;
    receiver?: Record<string, string>;
  };
}

export interface Sep31GetTransactionRequest extends Sep31RequestBase {
  id: string;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function baseUrl(server: string): string {
  if (!server || !server.trim()) {
    throw new Sep31Error('SEP-31: directPaymentServer is required.');
  }
  return server.trim().replace(/\/+$/, '');
}

async function sep31Fetch(
  url: string,
  init: RequestInit,
  authToken: string,
  fetchImpl: typeof fetch | undefined,
): Promise<{ status: number; ok: boolean; body: unknown }> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${authToken}`);
  if (!headers.has('Accept')) headers.set('Accept', 'application/json');

  const doFetch = fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await doFetch(url, { ...init, headers });
  } catch (err) {
    throw new Sep31Error(
      `SEP-31 request to "${url}" failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const text = await response.text().catch(() => '');
  let body: unknown;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return { status: response.status, ok: response.ok, body };
}

function errorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === 'object') {
    const b = body as Record<string, unknown>;
    if (typeof b['error'] === 'string' && b['error']) return b['error'];
    if (typeof b['message'] === 'string' && b['message']) return b['message'];
  }
  if (typeof body === 'string' && body) return body;
  return fallback;
}

function assertOk(
  res: { status: number; ok: boolean; body: unknown },
  endpoint: string,
): Record<string, unknown> {
  if (!res.ok) {
    throw new Sep31Error(
      `SEP-31 ${endpoint} failed (${res.status}): ${errorMessage(res.body, 'request rejected')}`,
      res.status,
      res.body,
    );
  }
  if (!res.body || typeof res.body !== 'object') {
    throw new Sep31Error(
      `SEP-31 ${endpoint} returned an empty or non-object body.`,
      res.status,
    );
  }
  return res.body as Record<string, unknown>;
}

const num = (v: unknown): number | undefined =>
  typeof v === 'number' ? v : undefined;

function parseField(raw: unknown): Sep31Field {
  if (!raw || typeof raw !== 'object') return {};
  const r = raw as Record<string, unknown>;
  return {
    description: r['description'] as string | undefined,
    optional: r['optional'] as boolean | undefined,
    choices: Array.isArray(r['choices']) ? (r['choices'] as string[]) : undefined,
  };
}

function parseFields(
  raw: unknown,
): Record<string, Sep31Field> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const result: Record<string, Sep31Field> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    result[key] = parseField(value);
  }
  return result;
}

// ── Endpoints ─────────────────────────────────────────────────────────────────

/**
 * Fetches `GET /info` from the receiving anchor.
 *
 * @throws {Sep31Error} on a non-2xx response, network failure, or malformed body.
 */
export async function fetchSep31Info(request: Sep31InfoRequest): Promise<Sep31Info> {
  const params = request.lang ? `?lang=${encodeURIComponent(request.lang)}` : '';
  const url = `${baseUrl(request.directPaymentServer)}/info${params}`;
  const res = await sep31Fetch(url, { method: 'GET' }, request.authToken, request.fetchImpl);
  const raw = assertOk(res, 'GET /info');

  const receive: Record<string, Sep31AssetInfo> = {};
  const rawReceive = (raw['receive'] ?? {}) as Record<string, Record<string, unknown>>;
  for (const [code, value] of Object.entries(rawReceive)) {
    const v = value ?? {};
    receive[code] = {
      enabled: v['enabled'] === true,
      quotesSupported: v['quotes_supported'] as boolean | undefined,
      quotesRequired: v['quotes_required'] as boolean | undefined,
      minAmount: num(v['min_amount']),
      maxAmount: num(v['max_amount']),
      feeFixed: num(v['fee_fixed']),
      feePercent: num(v['fee_percent']),
      senderFields: parseFields(v['sender_sep12_type'] !== undefined
        ? undefined
        : v['fields']
            ? (v['fields'] as Record<string, Record<string, unknown>>)?.sender
            : undefined),
      receiverFields: parseFields(v['sender_sep12_type'] !== undefined
        ? undefined
        : v['fields']
            ? (v['fields'] as Record<string, Record<string, unknown>>)?.receiver
            : undefined),
    };
  }

  return { receive, raw };
}

/**
 * Creates a transaction via `POST /transactions`.
 *
 * Returns the Stellar account and memo the sender should pay.
 *
 * @throws {Sep31Error} on a non-2xx response, network failure, or malformed body.
 */
export async function postSep31Transaction(
  request: Sep31PostTransactionRequest,
): Promise<Sep31Transaction> {
  if (!request.assetCode?.trim()) {
    throw new Sep31Error('postSep31Transaction: assetCode is required.');
  }
  if (!request.assetIssuer?.trim()) {
    throw new Sep31Error('postSep31Transaction: assetIssuer is required.');
  }
  if (!request.amount?.trim()) {
    throw new Sep31Error('postSep31Transaction: amount is required.');
  }

  const url = `${baseUrl(request.directPaymentServer)}/transactions`;
  const payload: Record<string, unknown> = {
    amount: request.amount,
    asset_code: request.assetCode,
    asset_issuer: request.assetIssuer,
  };
  if (request.senderId) payload['sender_id'] = request.senderId;
  if (request.receiverId) payload['receiver_id'] = request.receiverId;
  if (request.quoteId) payload['quote_id'] = request.quoteId;
  if (request.lang) payload['lang'] = request.lang;
  if (request.fields) payload['fields'] = request.fields;

  const res = await sep31Fetch(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    request.authToken,
    request.fetchImpl,
  );
  const raw = assertOk(res, 'POST /transactions');

  const id = raw['id'] as string | undefined;
  const stellarAccountId = raw['stellar_account_id'] as string | undefined;
  const stellarMemoType = (raw['stellar_memo_type'] as string | undefined) ?? 'hash';
  const stellarMemo = raw['stellar_memo'] as string | undefined;

  if (!id) {
    throw new Sep31Error('SEP-31 POST /transactions: response is missing id.', res.status);
  }
  if (!stellarAccountId) {
    throw new Sep31Error(
      'SEP-31 POST /transactions: response is missing stellar_account_id.',
      res.status,
    );
  }
  if (!stellarMemo) {
    throw new Sep31Error(
      'SEP-31 POST /transactions: response is missing stellar_memo.',
      res.status,
    );
  }

  return {
    id,
    stellarAccountId,
    stellarMemoType: stellarMemoType as Sep31Transaction['stellarMemoType'],
    stellarMemo,
  };
}

/**
 * Fetches a transaction's current status via `GET /transactions/:id`.
 *
 * @throws {Sep31Error} on a non-2xx response, network failure, or malformed body.
 */
export async function fetchSep31Transaction(
  request: Sep31GetTransactionRequest,
): Promise<Sep31TransactionRecord> {
  if (!request.id?.trim()) {
    throw new Sep31Error('fetchSep31Transaction: id is required.');
  }

  const url = `${baseUrl(request.directPaymentServer)}/transactions/${encodeURIComponent(request.id)}`;
  const res = await sep31Fetch(url, { method: 'GET' }, request.authToken, request.fetchImpl);
  const raw = assertOk(res, 'GET /transactions/:id');

  const tx = raw['transaction'];
  if (!tx || typeof tx !== 'object') {
    throw new Sep31Error(
      'SEP-31 GET /transactions/:id response is missing the transaction object.',
      res.status,
    );
  }

  const t = tx as Record<string, unknown>;
  return {
    id: t['id'] as string,
    status: t['status'] as Sep31TransactionStatus,
    statusMessage: t['status_message'] as string | undefined,
    statusEta: num(t['status_eta']),
    amountIn: t['amount_in'] as string | undefined,
    amountInAsset: t['amount_in_asset'] as string | undefined,
    amountOut: t['amount_out'] as string | undefined,
    amountOutAsset: t['amount_out_asset'] as string | undefined,
    amountFee: t['amount_fee'] as string | undefined,
    amountFeeAsset: t['amount_fee_asset'] as string | undefined,
    stellarAccountId: t['stellar_account_id'] as string | undefined,
    stellarMemo: t['stellar_memo'] as string | undefined,
    stellarMemoType: t['stellar_memo_type'] as string | undefined,
    startedAt: t['started_at'] as string | undefined,
    completedAt: t['completed_at'] as string | undefined,
    stellarTransactionId: t['stellar_transaction_id'] as string | undefined,
    externalTransactionId: t['external_transaction_id'] as string | undefined,
    moreInfoUrl: t['more_info_url'] as string | undefined,
    refundMemo: t['refund_memo'] as string | undefined,
    refundMemoType: t['refund_memo_type'] as string | undefined,
    requiredInfoMessage: t['required_info_message'] as string | undefined,
    requiredInfoUpdates: t['required_info_updates'] as Record<string, Sep31Field> | undefined,
    ...t,
  };
}
