'use client';

import { useCallback, useRef, useEffect, useState } from 'react';
import { 
  Horizon, 
  Keypair, 
  TransactionBuilder, 
  Operation, 
  Networks, 
  Asset,
  Memo,
  Transaction,
  StrKey,
  MuxedAccount
} from '@stellar/stellar-sdk';
import { useWalletConfig } from '../contexts';
import { classifyHorizonError, toThrowableHorizonError } from '../lib/horizon-errors';
import {
  resolveBaseFee,
  type FeePercentile,
} from '../lib/horizon-fees';
import {
  submitTransactionWithTimeoutRecovery,
  type SubmissionStatus,
  type SubmitWithTimeoutOptions,
} from '../lib/horizon-submit';

/**
 * Payment parameters for building transactions
 */
export type PaymentParams = {
  from: string;
  to: string;
  amount: string;
  asset?: 'XLM' | { code: string; issuer: string };
  memo?: string;
  sponsor?: string;
  /** Explicit base fee override in stroops. Bypasses Horizon `fee_stats` when set. */
  fee?: number | string;
  /** Percentile in Horizon `fee_stats.fee_charged` (default `'p70'`). */
  feePercentile?: FeePercentile;
  /** Maximum fee cap in stroops when using Horizon `fee_stats` (default `100_000`). */
  maxFeeStroops?: number | string;
};

/**
 * Payment result structure with success/error handling
 */
export type PaymentResult = {
  success: boolean;
  txHash?: string;
  raw?: unknown;
  error?: string;
  /**
   * Raw Stellar transaction/operation result codes (e.g. "tx_failed",
   * "op_no_destination"), present only on a failed submission where Horizon
   * returned `extras.result_codes`. `error` already folds these into a
   * message; this is here for callers that want the raw codes too (e.g. to
   * branch on a specific failure).
   */
  resultCodes?: { transaction?: string; operations?: string[] };
};


// Default configuration
const DEFAULT_HORIZON_URL = 'https://horizon-testnet.stellar.org';
const DEFAULT_NETWORK = 'TESTNET';

/**
 * Custom React hook for building and submitting Stellar payment transactions
 * 
 * This hook provides utilities for:
 * 1. Building unsigned payment XDRs for external wallet signing
 * 2. Submitting already-signed XDR transactions
 * 3. Development-only signing and submission with a secret key
 * 
 * @param options - Configuration options including Horizon URL and network
 * 
 * @example
 * ```tsx
 * function PaymentComponent() {
 *   const { buildPaymentXDR, submitSignedXDR, signAndSubmitWithSecret } = useStellarPayment({
 *     horizonUrl: 'https://horizon.stellar.org',
 *     network: 'PUBLIC'
 *   });
 *   
 *   const handleBuildPayment = async () => {
 *     const xdr = await buildPaymentXDR({
 *       from: 'GABC123...',
 *       to: 'GDEF456...',
 *       amount: '10.5',
 *       asset: 'XLM',
 *       memo: 'Test payment'
 *     });
 *     // Pass XDR to wallet for signing
 *   };
 *   
 *   const handleSubmitSigned = async (signedXdr: string) => {
 *     const result = await submitSignedXDR(signedXdr);
 *     if (result.success) {
 *       console.log('Transaction hash:', result.txHash);
 *     }
 *   };
 *   
 *   // DEV-ONLY: Direct signing and submission
 *   const handleDevPayment = async () => {
 *     const result = await signAndSubmitWithSecret({
 *       from: 'GABC123...',
 *       to: 'GDEF456...',
 *       amount: '10.5',
 *       secret: 'SABC123...' // Never use in production
 *     });
 *   };
 *   
 *   return <div>Payment controls here</div>;
 * }
 * ```
 */
export function useStellarPayment(
  opts?: {
    horizonUrl?: string;
    network?: 'TESTNET' | 'PUBLIC';
    feePercentile?: FeePercentile;
    maxFeeStroops?: number | string;
    timeoutRecovery?: SubmitWithTimeoutOptions;
  }
): {
  buildPaymentXDR: (params: PaymentParams) => Promise<string>;
  buildFeeBumpPaymentXDR: (params: PaymentParams & { sponsor: string; maxFee?: number | string }) => Promise<string>;
  submitSignedXDR: (signedXdrBase64: string, submitOpts?: SubmitWithTimeoutOptions) => Promise<PaymentResult>;
  signAndSubmitWithSecret: (params: PaymentParams & { secret: string }, submitOpts?: SubmitWithTimeoutOptions) => Promise<PaymentResult>;
  submissionStatus: SubmissionStatus;
  isPendingTimeoutCheck: boolean;
} {
  // Auto-consume provider config as fallback
  const providerConfig = useWalletConfig();
  const { 
    horizonUrl = providerConfig?.horizonUrl ?? DEFAULT_HORIZON_URL, 
    network = DEFAULT_NETWORK,
    feePercentile: defaultFeePercentile,
    maxFeeStroops: defaultMaxFeeStroops,
    timeoutRecovery: defaultTimeoutRecovery,
  } = opts || {};

  const [submissionStatus, setSubmissionStatus] = useState<SubmissionStatus>('idle');
  
  // Refs for persistent instances
  const serverRef = useRef<Horizon.Server | null>(null);
  const lastHorizonUrlRef = useRef<string>('');
  
  // Initialize Horizon server instance when URL changes
  useEffect(() => {
    if (lastHorizonUrlRef.current !== horizonUrl) {
      try {
        serverRef.current = new Horizon.Server(horizonUrl);
        lastHorizonUrlRef.current = horizonUrl;
      } catch (err) {
        console.error('Failed to initialize Horizon server:', err);
        throw new Error(`Invalid Horizon URL: ${horizonUrl}`);
      }
    }
  }, [horizonUrl]);

  /**
   * Get the network passphrase for the configured network
   */
  const getNetworkPassphrase = useCallback((): string => {
    return network === 'PUBLIC' ? Networks.PUBLIC : Networks.TESTNET;
  }, [network]);

  /**
   * Validate Stellar address format (supports G... ed25519 public keys and M... SEP-23 muxed accounts)
   */
  const isValidAddress = useCallback((address: string): boolean => {
    if (!address || typeof address !== 'string') return false;
    if (address.length === 56 && address.startsWith('G')) {
      return typeof StrKey?.isValidEd25519PublicKey === 'function'
        ? StrKey.isValidEd25519PublicKey(address)
        : true;
    }
    if (address.length === 69 && address.startsWith('M')) {
      return typeof StrKey?.isValidMed25519PublicKey === 'function'
        ? StrKey.isValidMed25519PublicKey(address)
        : false;
    }
    return false;
  }, []);

  /**
   * Validate secret key format
   */
  const isValidSecret = useCallback((secret: string): boolean => {
    return secret.length === 56 && secret.startsWith('S');
  }, []);

  /**
   * Validate amount format
   */
  const isValidAmount = useCallback((amount: string): boolean => {
    if (!/^\d+(?:\.\d{1,7})?$/.test(amount)) return false;
    const [whole, fraction = ''] = amount.split('.');
    const stroops = BigInt(whole) * BigInt(10_000_000) + BigInt(fraction.padEnd(7, '0'));
    return stroops > BigInt(0) && stroops <= BigInt('9223372036854775807');
  }, []);

  const isValidAssetCode = useCallback((code: string): boolean => {
    return /^[A-Z0-9]{1,12}$/i.test(code);
  }, []);

  const isValidAssetIssuer = useCallback((issuer: string): boolean => {
    return issuer.length === 56 && issuer.startsWith('G');
  }, []);

  /**
   * Validate payment parameters
   */
  const validatePaymentParams = useCallback((params: PaymentParams): void => {
    if (!isValidAddress(params.from)) {
      throw new Error('Invalid sender address format');
    }
    if (!isValidAddress(params.to)) {
      throw new Error('Invalid recipient address format');
    }
    if (!isValidAmount(params.amount)) {
      throw new Error('Invalid amount: must be positive number within Stellar limits');
    }
    const recipientBase =
      params.to.startsWith('M') && typeof MuxedAccount?.fromAddress === 'function'
        ? (() => {
            try {
              return MuxedAccount.fromAddress(params.to, '0').baseAccount().accountId();
            } catch {
              return params.to;
            }
          })()
        : params.to;

    if (params.from === params.to || params.from === recipientBase) {
      throw new Error('Sender and recipient cannot be the same address');
    }
    if (params.asset && params.asset !== 'XLM') {
      if (!isValidAssetCode(params.asset.code)) {
        throw new Error('Invalid asset code: must be 1-12 alphanumeric characters');
      }
      if (!isValidAssetIssuer(params.asset.issuer)) {
        throw new Error('Invalid asset issuer: must be a valid Stellar public key');
      }
    }
  }, [isValidAddress, isValidAmount, isValidAssetCode, isValidAssetIssuer]);

  /**
   * Build an unsigned payment transaction XDR
   * 
   * @param params - Payment parameters
   * @returns Promise resolving to unsigned XDR string
   */
  const buildPaymentXDR = useCallback(async (params: PaymentParams): Promise<string> => {
    if (!serverRef.current) {
      throw new Error('Horizon server not initialized');
    }

    // Validate inputs
    validatePaymentParams(params);

    try {
      // Load source account
      const account = await serverRef.current.loadAccount(params.from);
      
      // Determine asset
      const asset = params.asset === 'XLM' || !params.asset 
        ? Asset.native() 
        : new Asset(params.asset.code, params.asset.issuer);

      // Resolve surge-aware base fee from Horizon fee_stats (or explicit override)
      const fee = await resolveBaseFee(serverRef.current, {
        fee: params.fee,
        percentile: params.feePercentile ?? defaultFeePercentile,
        maxFeeStroops: params.maxFeeStroops ?? defaultMaxFeeStroops,
      });

      // Build transaction
      const txBuilder = new TransactionBuilder(account, {
        fee,
        networkPassphrase: getNetworkPassphrase(),
      });

      // Add payment operation
      txBuilder.addOperation(
        Operation.payment({
          destination: params.to,
          asset: asset,
          amount: params.amount,
        })
      );

      // Add memo if provided
      if (params.memo) {
        if (params.memo.length > 28) {
          throw new Error('Memo text cannot exceed 28 characters');
        }
        txBuilder.addMemo(Memo.text(params.memo));
      }

      txBuilder.setTimeout(30);
      const transaction = txBuilder.build();

      // Return unsigned XDR
      return transaction.toXDR();
    } catch (err: unknown) {
      const horizonError = classifyHorizonError(err, { context: 'build', accountId: params.from });
      // Re-throw validation and other errors unchanged
      throw toThrowableHorizonError(err, horizonError, 'Failed to build payment transaction');
    }
  }, [serverRef, validatePaymentParams, getNetworkPassphrase, defaultFeePercentile, defaultMaxFeeStroops]);

  /**
   * Submit a signed transaction XDR to the network
   * 
   * @param signedXdrBase64 - Base64-encoded signed transaction XDR
   * @returns Promise resolving to PaymentResult
   */
  const submitSignedXDR = useCallback(async (
    signedXdrBase64: string,
    submitOpts?: SubmitWithTimeoutOptions
  ): Promise<PaymentResult> => {
    if (!serverRef.current) {
      throw new Error('Horizon server not initialized');
    }

    const base64Regex = /^[A-Za-z0-9+/]*={0,2}$/;
    if (
      !signedXdrBase64 || 
      typeof signedXdrBase64 !== 'string' || 
      signedXdrBase64.length <= 50 || 
      !base64Regex.test(signedXdrBase64)
    ) {
      throw new Error('Invalid signed transaction XDR. The wallet may have returned a corrupted response.');
    }

    try {
      // Parse the signed transaction
      const transaction = new Transaction(signedXdrBase64, getNetworkPassphrase());

      const mergedTimeoutOpts: SubmitWithTimeoutOptions = {
        ...defaultTimeoutRecovery,
        ...submitOpts,
        onStatusChange: (nextStatus, info) => {
          setSubmissionStatus(nextStatus);
          defaultTimeoutRecovery?.onStatusChange?.(nextStatus, info);
          submitOpts?.onStatusChange?.(nextStatus, info);
        },
      };

      // Submit to network with Horizon 504 hash-check recovery (#1401)
      const result = await submitTransactionWithTimeoutRecovery(
        serverRef.current,
        transaction,
        mergedTimeoutOpts
      );
      
      return {
        success: true,
        txHash: result.hash,
        raw: result
      };
    } catch (err: unknown) {
      console.error('Transaction submission failed:', err);

      const horizonError = classifyHorizonError(err, {
        context: 'submit',
        fallbackMessage: 'Transaction failed'
      });

      return {
        success: false,
        error: horizonError.userMessage,
        raw: horizonError.raw,
        resultCodes: horizonError.resultCodes
      };
    }
  }, [serverRef, getNetworkPassphrase, defaultTimeoutRecovery]);

  /**
   * **DEVELOPMENT-ONLY**: Sign and submit a payment transaction using a secret key
   * 
   * ⚠️ WARNING: This method is intended for development and testing purposes only.
   * Never use this in production applications. Secret keys should never be handled
   * directly in client-side code in production environments.
   * 
   * @param params - Payment parameters including the secret key
   * @returns Promise resolving to PaymentResult
   * 
   * @example
   * ```tsx
   * // DEV-ONLY: For testing and development
   * const result = await signAndSubmitWithSecret({
   *   from: 'GABC123...',
   *   to: 'GDEF456...',
   *   amount: '10.5',
   *   secret: 'SABC123...',
   *   memo: 'Test payment'
   * });
   * ```
   */
  const signAndSubmitWithSecret = useCallback(async (
    params: PaymentParams & { secret: string },
    submitOpts?: SubmitWithTimeoutOptions
  ): Promise<PaymentResult> => {
    // Validate secret key
    if (!params.secret || !isValidSecret(params.secret)) {
      return {
        success: false,
        error: 'Invalid secret key format'
      };
    }

    try {
      // Verify secret corresponds to the from address
      const keypair = Keypair.fromSecret(params.secret);
      if (keypair.publicKey() !== params.from) {
        return {
          success: false,
          error: 'Secret key does not match sender address'
        };
      }

      // Build unsigned transaction
      const unsignedXdr = await buildPaymentXDR(params);
      
      // Sign transaction
      const transaction = new Transaction(unsignedXdr, getNetworkPassphrase());
      transaction.sign(keypair);
      
      // Submit signed transaction
      const result = await submitSignedXDR(transaction.toXDR(), submitOpts);
      
      return result;
    } catch (err: unknown) {
      console.error('Sign and submit failed:', err);
      return {
        success: false,
        error: err instanceof Error ? err.message : 'Sign and submit operation failed'
      };
    }
  }, [buildPaymentXDR, submitSignedXDR, getNetworkPassphrase, isValidSecret]);

  /**
   * Build a Fee-Bump Transaction wrapping an inner payment transaction
   */
  const buildFeeBumpPaymentXDR = useCallback(async (
    params: PaymentParams & { sponsor: string; maxFee?: number | string }
  ): Promise<string> => {
    if (!serverRef.current) {
      throw new Error('Horizon server not initialized');
    }
    if (!isValidAddress(params.sponsor)) {
      throw new Error('Invalid sponsor public key format');
    }

    const innerTxXdr = await buildPaymentXDR(params);
    const innerTx = new Transaction(innerTxXdr, getNetworkPassphrase());
    const resolvedMaxFee = await resolveBaseFee(serverRef.current, {
      fee: params.maxFee,
      percentile: params.feePercentile ?? defaultFeePercentile,
      maxFeeStroops: params.maxFeeStroops ?? defaultMaxFeeStroops,
    });

    const feeBumpTx = TransactionBuilder.buildFeeBumpTransaction(
      params.sponsor,
      resolvedMaxFee,
      innerTx,
      getNetworkPassphrase()
    );

    return feeBumpTx.toXDR();
  }, [serverRef, isValidAddress, buildPaymentXDR, getNetworkPassphrase, defaultFeePercentile, defaultMaxFeeStroops]);

  return {
    buildPaymentXDR,
    buildFeeBumpPaymentXDR,
    submitSignedXDR,
    signAndSubmitWithSecret,
    submissionStatus,
    isPendingTimeoutCheck: submissionStatus === 'pending_timeout_check',
  };
}
