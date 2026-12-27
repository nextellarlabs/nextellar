'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { useWallet } from '../contexts';
import { useTransactionHistory, type OperationItem } from '../hooks/useTransactionHistory';
import { SkeletonList } from './Skeleton';
import EmptyState from './EmptyState';
import CopyButton from './CopyButton';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Receipt,
  AlertCircle,
  RefreshCw,
  Loader2,
  ChevronDown,
  Clock,
  Download,
} from 'lucide-react';

// ── CSV Export Helper ─────────────────────────────────────────────────────────

export function generateTransactionsCSV(items: OperationItem[]): string {
  const headers = ['id', 'type', 'created_at', 'amount', 'asset', 'from', 'to', 'transaction_hash', 'status'];
  const rows = items.map((item) => {
    const op = item as unknown as Record<string, unknown>;
    const amount = typeof op.amount === 'string' ? op.amount : '';
    const assetIssuer = typeof op.asset_issuer === 'string' ? op.asset_issuer : '';
    const asset =
      op.asset_type === 'native'
      || typeof op.asset_code !== 'string'
      || !assetIssuer
      ? getAssetLabel(item)
      : `${op.asset_code}:${assetIssuer}`;
    const from = typeof op.from === 'string' ? op.from : (item.source_account || '');
    const to = typeof op.to === 'string' ? op.to : '';
    const txHash = typeof op.transaction_hash === 'string' ? op.transaction_hash : '';
    const status = getStatus(item).label;

    return [
      item.id,
      item.type,
      item.created_at,
      amount,
      asset,
      from,
      to,
      txHash,
      status,
    ].map((val) => {
      const value = String(val);
      const safeValue = /^[=+\-@]/.test(value) ? `'${value}` : value;
      return `"${safeValue.replace(/"/g, '""')}"`;
    }).join(',');
  });

  return [headers.join(','), ...rows].join('\n');
}

export function exportTransactionsToCSV(items: OperationItem[], filename = 'stellar-transactions.csv') {
  if (typeof window === 'undefined' || items.length === 0) return;
  const csvContent = generateTransactionsCSV(items);
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  link.style.visibility = 'hidden';
  const url = URL.createObjectURL(blob);
  try {
    link.setAttribute('href', url);
    link.setAttribute('download', filename);
    document.body.appendChild(link);
    link.click();
  } finally {
    try {
      if (link.parentNode === document.body) {
        document.body.removeChild(link);
      }
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}


// ── Props ─────────────────────────────────────────────────────────────────────

export interface TransactionListProps {
  /** Number of transactions per page (default: 10). Passed as pageSize to useTransactionHistory. */
  limit?: number;
  /** Whether to fetch payments or operations (default: undefined, which means 'operations' per the hook's default). */
  type?: 'payments' | 'operations';
  /**
   * Only render transactions for this asset. Matches an asset code (e.g.
   * "USDC") case-insensitively against each item's asset, or "XLM" for the
   * native asset (see getAssetLabel). Applied client-side to whatever page
   * of results is already loaded -- it does not change what's fetched from
   * Horizon, so "Load More" still paginates the full, unfiltered history.
   */
  asset?: string;
}

/**
 * Presentational list. Kept separate from the data-fetching container
 * (`TransactionList`) so Storybook can render every state — loading, empty,
 * error, paginated — with injected mock data instead of a live Horizon call.
 */
export interface TransactionListContentProps {
  items: OperationItem[];
  /** True while any fetch is in flight (initial load or "load more"). */
  loading: boolean;
  error: Error | null;
  hasMore: boolean;
  /** Wallet address used to determine sent/received direction. */
  walletAddress: string;
  /** Whether a wallet is currently connected (drives the empty-state copy). */
  connected?: boolean;
  onLoadMore?: () => void;
  onRetry?: () => void;
}

// ── Operation type display ────────────────────────────────────────────────────

const OPERATION_TYPE_LABELS: Record<string, string> = {
  payment: 'Payment',
  create_account: 'Create Account',
  account_merge: 'Account Merge',
  account_deleted: 'Account Deleted',
  allow_trust: 'Allow Trust',
  bump_sequence: 'Bump Sequence',
  begin_sponsoring_future_reserves: 'Begin Sponsoring',
  change_trust: 'Change Trust',
  claim_claimable_balance: 'Claim Balance',
  clawback: 'Clawback',
  clawback_claimable_balance: 'Clawback Balance',
  create_claimable_balance: 'Create Claimable Balance',
  create_passive_sell_offer: 'Passive Sell Offer',
  end_sponsoring_future_reserves: 'End Sponsoring',
  extend_footprint_ttl: 'Extend TTL',
  inflation: 'Inflation',
  invoke_host_function: 'Contract Call',
  manage_buy_offer: 'Buy Offer',
  manage_data: 'Manage Data',
  manage_sell_offer: 'Sell Offer',
  path_payment_strict_receive: 'Path Payment',
  path_payment_strict_send: 'Path Payment',
  revoke_sponsorship: 'Revoke Sponsorship',
  set_options: 'Set Options',
  set_trust_line_flags: 'Set Trust Line Flags',
  liquidity_pool_deposit: 'LP Deposit',
  liquidity_pool_withdraw: 'LP Withdraw',
  restore_footprint: 'Restore Footprint',
  smart_account: 'Smart Account',
  sponsor: 'Sponsor',
  sponsor_future_reserves: 'Sponsor Reserves',
  bump_footprint_expiration: 'Bump Expiration',
};

function formatOperationType(type: string): string {
  return OPERATION_TYPE_LABELS[type]
    || type.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

// ── Address formatting ────────────────────────────────────────────────────────

function truncateAddress(address?: string | null, length = 4): string {
  if (!address) return 'Unknown';
  if (address.length <= length * 2 + 3) return address;
  return `${address.slice(0, length)}...${address.slice(-length)}`;
}

// ── Relative time ─────────────────────────────────────────────────────────────

function relativeTime(isoString?: string): string {
  if (!isoString) return '';

  const now = Date.now();
  const then = new Date(isoString).getTime();

  if (Number.isNaN(then)) return '';

  const diffMs = now - then;

  if (diffMs < 0) return 'just now';

  const seconds = Math.floor(diffMs / 1000);
  if (seconds < 60) return 'just now';

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;

  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;

  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;

  const years = Math.floor(months / 12);
  return `${years}y ago`;
}

// ── Amount & asset formatting ─────────────────────────────────────────────────

function formatAmount(amount?: string): string {
  if (!amount) return '';
  const num = parseFloat(amount);
  if (Number.isNaN(num)) return amount;
  return num.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 7,
  });
}

function getAssetLabel(item: OperationItem): string {
  const op = item as unknown as Record<string, unknown>;
  if (op.asset_type === 'native') return 'XLM';
  if (typeof op.asset_code === 'string') return op.asset_code;
  return 'XLM';
}

// ── Counterparty extraction ───────────────────────────────────────────────────

function getCounterparty(
  item: OperationItem,
  walletAddress: string,
): { address: string | null; isReceived: boolean } {
  const op = item as unknown as Record<string, unknown>;

  // Payment operations have explicit from/to
  if (typeof op.from === 'string' && typeof op.to === 'string') {
    return {
      address: op.to === walletAddress ? (op.from as string) : (op.to as string),
      isReceived: op.to === walletAddress,
    };
  }

  // For non-payment ops, the source_account is the sender
  const sourceAccount = item.source_account;
  return {
    address: sourceAccount,
    isReceived: sourceAccount !== walletAddress,
  };
}

// ── Status indicator ──────────────────────────────────────────────────────────

const TRANSACTION_SUCCESSFUL = 'transaction_successful' as const;

function getStatus(item: OperationItem): { label: string; successful: boolean } {
  const op = item as unknown as Record<string, unknown>;
  if (typeof op[TRANSACTION_SUCCESSFUL] === 'boolean') {
    return {
      label: op[TRANSACTION_SUCCESSFUL] ? 'Success' : 'Failed',
      successful: op[TRANSACTION_SUCCESSFUL] as boolean,
    };
  }
  // If the field isn't present on older Horizon responses, assume success
  return { label: 'Success', successful: true };
}

// ── TransactionRow ────────────────────────────────────────────────────────────

interface TransactionRowProps {
  item: OperationItem;
  walletAddress: string;
}

function TransactionRow({ item, walletAddress }: TransactionRowProps) {
  const { address: counterparty, isReceived } = getCounterparty(item, walletAddress);
  const status = getStatus(item);
  const op = item as unknown as Record<string, unknown>;
  const hasAmount = typeof op.amount === 'string' && op.amount !== '';
  const typeLabel = formatOperationType(item.type);
  const timeLabel = relativeTime(item.created_at);

  return (
    <>
      <div
        className={`flex-shrink-0 w-10 h-10 rounded-full flex items-center justify-center ${
          isReceived
            ? 'bg-green-100 dark:bg-green-900/20 text-green-600 dark:text-green-400'
            : 'bg-red-100 dark:bg-red-900/20 text-red-600 dark:text-red-400'
        }`}
        aria-hidden="true"
      >
        {isReceived ? (
          <ArrowDownLeft className="w-5 h-5" />
        ) : (
          <ArrowUpRight className="w-5 h-5" />
        )}
      </div>

      {/* Type and counterparty */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <p className="font-medium text-gray-900 dark:text-gray-100 text-sm truncate">
            {typeLabel}
          </p>
          {!status.successful && (
            <span className="flex-shrink-0 text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded bg-red-100 dark:bg-red-900/30 text-red-600 dark:text-red-400">
              Failed
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 mt-0.5">
          <p className="text-xs text-gray-600 dark:text-gray-300 font-mono truncate">
            {truncateAddress(counterparty)}
          </p>
          {counterparty && <CopyButton value={counterparty} label="address" size={12} />}
        </div>
      </div>

      {/* Amount and time */}
      <div className="flex-shrink-0 text-right">
        {hasAmount ? (
          <p className={`font-medium text-sm tabular-nums ${
            isReceived
              ? 'text-green-600 dark:text-green-400'
              : 'text-gray-900 dark:text-gray-100'
          }`}>
            {isReceived ? '+' : '-'}
            {formatAmount(op.amount as string)}
            {' '}
            <span className="font-normal text-gray-500 dark:text-gray-300">
              {getAssetLabel(item)}
            </span>
          </p>
        ) : (
          <p className="text-xs text-gray-600 dark:text-gray-300">
            {typeLabel}
          </p>
        )}
        <div className="flex items-center gap-1 justify-end mt-0.5">
          <Clock className="w-3 h-3 text-gray-600 dark:text-gray-300" aria-hidden="true" />
          <time
            dateTime={item.created_at}
            className="text-xs text-gray-600 dark:text-gray-300 tabular-nums"
          >
            {timeLabel}
          </time>
        </div>
      </div>

      {/* Status conveyed non-visually for every row, not only failures. */}
      <span className="sr-only">{status.label}</span>
    </>
  );
}

// ── Presentational list ───────────────────────────────────────────────────────

export function TransactionListContent({
  items,
  loading,
  error,
  hasMore,
  walletAddress,
  connected = false,
  onLoadMore,
  onRetry,
}: TransactionListContentProps) {
  const handleLoadMore = useCallback(() => {
    if (!loading && hasMore) onLoadMore?.();
  }, [loading, hasMore, onLoadMore]);

  // ── Initial loading state ────────────────────────────────────
  if (loading && items.length === 0) {
    return <SkeletonList rows={4} label="Loading transaction history" />;
  }

  // ── Error state (no items loaded yet) ─────────────────────────
  if (error && items.length === 0) {
    return (
      <div className="w-full p-10 text-center" role="alert">
        <div className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-red-100 dark:bg-red-900/20 mb-4">
          <AlertCircle className="w-6 h-6 text-red-700 dark:text-red-300" aria-hidden="true" />
        </div>
        <p className="text-gray-600 dark:text-gray-400 text-sm font-medium">
          Failed to load transactions
        </p>
        <p className="text-gray-600 dark:text-gray-300 text-xs mt-1 max-w-xs mx-auto">
          {error.message || 'An unexpected error occurred.'}
        </p>
        <button
          onClick={() => onRetry?.()}
          className="mt-4 inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-full border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-white/5 transition-colors"
        >
          <RefreshCw className="w-4 h-4" aria-hidden="true" />
          Retry
        </button>
      </div>
    );
  }

  // ── Empty state ───────────────────────────────────────────────
  if (!loading && items.length === 0) {
    return (
      <EmptyState
        icon={<Receipt className="w-6 h-6 text-gray-600 dark:text-gray-300" aria-hidden="true" />}
        title={connected ? 'No transactions yet' : 'Connect wallet to view transactions'}
        description={
          connected
            ? 'Your transaction history will appear here'
            : 'Your transactions will appear once your wallet is connected'
        }
      />
    );
  }

  // ── Transaction list ──────────────────────────────────────────
  return (
    <div className="w-full">
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {loading ? 'Loading more transactions.' : !hasMore ? 'All transactions loaded.' : ''}
      </div>
      {/* Error banner (items loaded but fetchNextPage failed) */}
      {error && items.length > 0 && (
        <div
          className="flex items-center gap-2 px-4 py-2 bg-red-50 dark:bg-red-900/10 border-b border-red-100 dark:border-red-900/20"
          role="alert"
        >
          <AlertCircle className="w-4 h-4 text-red-700 dark:text-red-300 flex-shrink-0" aria-hidden="true" />
          <p className="text-xs text-red-600 dark:text-red-400 flex-1">
            {error.message || 'Failed to load more transactions.'}
          </p>
          <button
            onClick={() => onRetry?.()}
            className="text-xs font-medium text-red-600 dark:text-red-400 hover:underline flex-shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* Actions Toolbar */}
      <div className="flex justify-end p-2 border-b border-gray-100 dark:border-gray-800">
        <button
          onClick={() => exportTransactionsToCSV(items)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-md transition-colors"
          aria-label="Export transactions to CSV"
        >
          <Download className="w-3.5 h-3.5" />
          Export CSV
        </button>
      </div>

      {/* Transaction rows */}
      <ul
        className="divide-y divide-gray-100 dark:divide-gray-800"
        aria-label="Transaction history"
      >
        {items.map((item) => {
  const { address: counterparty, isReceived } = getCounterparty(item, walletAddress);
  const status = getStatus(item);
  const op = item as unknown as Record<string, unknown>;
  const hasAmount = typeof op.amount === 'string' && op.amount !== '';
  const typeLabel = formatOperationType(item.type);
  const timeLabel = relativeTime(item.created_at);
  const amountLabel = hasAmount
    ? ` of ${isReceived ? '+' : '-'}${formatAmount(op.amount as string)} ${getAssetLabel(item)}`
    : '';
  const counterpartyLabel = counterparty
    ? ` with ${truncateAddress(counterparty)}`
    : '';

  // Full, non-visual description so screen-reader users get the same
  // information as sighted users — including status, which for successful
  // rows is otherwise only shown as a small colour badge.
  const rowLabel =
    `${isReceived ? 'Received' : 'Sent'} ${typeLabel}${amountLabel}` +
    `${counterpartyLabel} ${timeLabel} — status ${status.label}`;

  return (
            <li key={item.id} aria-label={rowLabel}>
              <div className="flex items-center gap-4 p-4 hover:bg-gray-50 dark:hover:bg-white/5 transition-colors">
                <TransactionRow item={item} walletAddress={walletAddress} />
              </div>
            </li>
          );
        })}
      </ul>

      {/* Pagination */}
      {hasMore && (
        <div className="p-4 border-t border-gray-100 dark:border-gray-800">
          <button
            onClick={handleLoadMore}
            disabled={loading}
            className="w-full inline-flex items-center justify-center gap-2 px-6 py-3 text-sm font-medium rounded-full border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-white/5 disabled:opacity-50 disabled:cursor-not-allowed transition-all hover:scale-[1.02] active:scale-[0.98]"
            aria-label={loading ? 'Loading more transactions' : 'Load more transactions'}
          >
            {loading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                Loading...
              </>
            ) : (
              <>
                <ChevronDown className="w-4 h-4" aria-hidden="true" />
                Load More
              </>
            )}
          </button>
        </div>
      )}
    </div>
  );
}

// ── Data-fetching container ───────────────────────────────────────────────────

export default function TransactionList({
  limit = 10,
  type,
  asset,
}: TransactionListProps) {
  const [mounted, setMounted] = useState(false);
  const { connected, publicKey } = useWallet();

  const {
    items,
    loading,
    error,
    fetchNextPage,
    refresh,
    hasMore,
  } = useTransactionHistory(publicKey, {
    pageSize: limit,
    type,
  });

  // Filtered client-side, against whatever page of results is already
  // loaded -- Horizon's operations/payments builder used by
  // useTransactionHistory has no asset param to filter server-side, and
  // filtering there would also desync hasMore/pagination math, which is
  // computed from the unfiltered page size.
  const filteredItems = useMemo(() => {
    if (!asset) return items;
    return items.filter(
      (item) => getAssetLabel(item).toLowerCase() === asset.toLowerCase(),
    );
  }, [items, asset]);

  // Prevent hydration mismatch in Next.js
  useEffect(() => {
    setMounted(true);
  }, []);

  const handleRetry = useCallback(() => {
    refresh();
  }, [refresh]);

  const handleLoadMore = useCallback(() => {
    if (!loading && hasMore) {
      fetchNextPage();
    }
  }, [loading, hasMore, fetchNextPage]);

  // Guard: not mounted (SSR safety)
  if (!mounted) return null;

  return (
    <TransactionListContent
      items={filteredItems}
      loading={loading}
      error={error}
      hasMore={hasMore}
      walletAddress={publicKey || ''}
      connected={connected}
      onLoadMore={handleLoadMore}
      onRetry={handleRetry}
    />
  );
}
