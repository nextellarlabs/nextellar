'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import {
  Horizon,
  Keypair,
  Transaction,
  TransactionBuilder,
  Operation,
  Networks,
} from '@stellar/stellar-sdk';
import { useWalletConfig } from '../contexts';
import { resolveBaseFee } from '../lib/horizon-fees';

export interface UseBumpSequenceOptions {
  horizonUrl?: string;
  network?: 'TESTNET' | 'PUBLIC';
}

export interface BuildBumpSequenceParams {
  publicKey: string;
  targetSequence: string | number | bigint;
}

export interface BumpSequenceParams extends BuildBumpSequenceParams {
  /** Development only: never handle secret keys in production client code. */
  secret: string;
}

export interface BumpSequenceResult {
  success: boolean;
  newSequence?: string;
  hash?: string;
  raw?: unknown;
  error?: string;
}

export interface BumpSequenceState {
  /** Builds an unsigned `bumpSequence` transaction (XDR) for a wallet to sign. */
  buildBumpSequenceXDR: (params: BuildBumpSequenceParams) => Promise<string>;
  /** Submits a wallet-signed transaction built by `buildBumpSequenceXDR`. */
  submitSignedXDR: (signedXdrBase64: string) => Promise<BumpSequenceResult>;
  /** DEVELOPMENT ONLY: builds, signs with a secret key and submits. */
  bumpSequence: (params: BumpSequenceParams) => Promise<BumpSequenceResult>;
  loading: boolean;
  error: Error | null;
}

const DEFAULT_HORIZON_URL = 'https://horizon-testnet.stellar.org';
const DEFAULT_NETWORK = 'TESTNET';

type ResultCodes = { transaction?: string; operations?: string[] };
type SubmitError = {
  message?: string;
  response?: { status?: number; data?: { extras?: { result_codes?: ResultCodes } } };
};

function describeSubmitError(err: unknown): { message: string; raw: unknown } {
  const errorObj = err as SubmitError;
  let message = errorObj?.message || 'Failed to bump account sequence';
  const codes = errorObj?.response?.data?.extras?.result_codes;
  if (codes) {
    message = `Transaction failed - ${codes.transaction || codes.operations?.join(', ') || 'Unknown error'}`;
  } else if (errorObj?.response?.status === 400) {
    message = 'Invalid transaction format or content';
  } else if (errorObj?.response?.status && errorObj.response.status >= 500) {
    message = 'Horizon server error during submission';
  }
  return { message, raw: errorObj?.response?.data };
}

/**
 * Advances an account's sequence number with a `bumpSequence` operation.
 *
 * Production flow: `buildBumpSequenceXDR` -> sign with the wallet ->
 * `submitSignedXDR`. `bumpSequence` signs with a secret key and exists for
 * development and scripts only.
 */
export function useBumpSequence(
  options: UseBumpSequenceOptions = {}
): BumpSequenceState {
  const providerConfig = useWalletConfig();
  const {
    horizonUrl = providerConfig?.horizonUrl ?? DEFAULT_HORIZON_URL,
    network = DEFAULT_NETWORK,
  } = options;

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const serverRef = useRef<Horizon.Server | null>(null);
  const lastHorizonUrlRef = useRef<string>('');

  useEffect(() => {
    if (lastHorizonUrlRef.current !== horizonUrl) {
      try {
        serverRef.current = new Horizon.Server(horizonUrl);
        lastHorizonUrlRef.current = horizonUrl;
      } catch (err) {
        console.error('Failed to initialize Horizon server:', err);
        setError(new Error(`Invalid Horizon URL: ${horizonUrl}`));
      }
    }
  }, [horizonUrl]);

  const getNetworkPassphrase = useCallback((): string => {
    return network === 'PUBLIC' ? Networks.PUBLIC : Networks.TESTNET;
  }, [network]);

  /** Validates the request and builds the unsigned transaction. */
  const prepareBump = useCallback(
    async ({ publicKey, targetSequence }: BuildBumpSequenceParams) => {
      if (!serverRef.current) {
        throw new Error('Horizon server not initialized');
      }
      if (!publicKey || publicKey.length !== 56 || !publicKey.startsWith('G')) {
        throw new Error('Invalid public key format');
      }

      let target: bigint;
      try {
        target = BigInt(targetSequence);
      } catch {
        throw new Error('Invalid target sequence');
      }
      if (target <= 0n) {
        throw new Error('Target sequence must be a positive integer');
      }

      const account = await serverRef.current.loadAccount(publicKey);
      const current = BigInt(account.sequenceNumber());
      if (target <= current) {
        throw new Error('Target sequence must be greater than current sequence');
      }

      const fee = await resolveBaseFee(serverRef.current);
      const builder = new TransactionBuilder(account, {
        fee,
        networkPassphrase: getNetworkPassphrase(),
      });
      builder.addOperation(Operation.bumpSequence({ bumpTo: target.toString() }));
      builder.setTimeout(30);
      return { transaction: builder.build(), target };
    },
    [getNetworkPassphrase]
  );

  const submit = useCallback(
    async (transaction: Transaction, target: bigint | null): Promise<BumpSequenceResult> => {
      if (!serverRef.current) {
        throw new Error('Horizon server not initialized');
      }
      const result = await serverRef.current.submitTransaction(transaction);
      return {
        success: true,
        newSequence: target?.toString(),
        hash: result.hash,
        raw: result,
      };
    },
    []
  );

  const fail = useCallback((err: unknown): BumpSequenceResult => {
    const { message, raw } = describeSubmitError(err);
    setError(new Error(message));
    console.error('Bump sequence failed:', err);
    return { success: false, error: message, raw };
  }, []);

  const buildBumpSequenceXDR = useCallback(
    async (params: BuildBumpSequenceParams): Promise<string> => {
      setLoading(true);
      setError(null);
      try {
        const { transaction } = await prepareBump(params);
        return transaction.toXDR();
      } catch (err) {
        const normalized = err instanceof Error ? err : new Error('Failed to build bump sequence transaction');
        setError(normalized);
        throw normalized;
      } finally {
        setLoading(false);
      }
    },
    [prepareBump]
  );

  const submitSignedXDR = useCallback(
    async (signedXdrBase64: string): Promise<BumpSequenceResult> => {
      setLoading(true);
      setError(null);
      try {
        if (!signedXdrBase64 || typeof signedXdrBase64 !== 'string') {
          throw new Error('Invalid XDR: must be a non-empty string');
        }
        const transaction = new Transaction(signedXdrBase64, getNetworkPassphrase());
        return await submit(transaction, null);
      } catch (err) {
        return fail(err);
      } finally {
        setLoading(false);
      }
    },
    [getNetworkPassphrase, submit, fail]
  );

  const bumpSequence = useCallback(
    async ({ publicKey, targetSequence, secret }: BumpSequenceParams): Promise<BumpSequenceResult> => {
      setLoading(true);
      setError(null);

      try {
        if (!serverRef.current) {
          throw new Error('Horizon server not initialized');
        }
        if (!publicKey || publicKey.length !== 56 || !publicKey.startsWith('G')) {
          throw new Error('Invalid public key format');
        }
        if (!secret || secret.length !== 56 || !secret.startsWith('S')) {
          throw new Error('Invalid secret key format');
        }

        const keypair = Keypair.fromSecret(secret);
        if (keypair.publicKey() !== publicKey) {
          throw new Error('Secret key does not match the provided public key');
        }

        const { transaction, target } = await prepareBump({ publicKey, targetSequence });
        transaction.sign(keypair);
        return await submit(transaction, target);
      } catch (err: unknown) {
        return fail(err);
      } finally {
        setLoading(false);
      }
    },
    [prepareBump, submit, fail]
  );

  return { buildBumpSequenceXDR, submitSignedXDR, bumpSequence, loading, error };
}
