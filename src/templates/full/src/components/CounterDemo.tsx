'use client';

import { useState, useEffect } from 'react';
import {
  useSorobanContract,
  isValidContractId,
} from '@/hooks/useSorobanContract';
import { CounterClient, CONTRACTS } from '@/lib/contracts';

export interface ContractSetupHintProps {
  contractName?: string;
  envVar?: string;
  contractId: string;
  reason?: string;
}

export function ContractSetupHint({
  contractName = 'Counter',
  envVar = 'NEXT_PUBLIC_COUNTER_CONTRACT_ID',
  contractId,
  reason,
}: ContractSetupHintProps) {
  return (
    <div className="flex flex-col items-center justify-center min-h-screen bg-gradient-to-br from-blue-50 to-indigo-100 dark:from-gray-900 dark:to-indigo-950 p-4">
      <div
        className="bg-white dark:bg-gray-800 rounded-lg shadow-lg p-8 max-w-md w-full"
        role="status"
      >
        <h1 className="text-3xl font-bold text-center mb-2 text-gray-900 dark:text-white">
          {contractName} Contract Demo
        </h1>
        <p className="text-center text-gray-600 dark:text-gray-400 mb-6">
          Contract not configured yet
        </p>

        <div className="mb-6 p-4 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg">
          <p className="text-sm font-medium text-amber-900 dark:text-amber-200 mb-2">
            Deploy your Soroban contract and set{' '}
            <code className="font-mono text-xs bg-amber-100 dark:bg-amber-900/40 px-1 py-0.5 rounded">
              {envVar}
            </code>{' '}
            in <code className="font-mono text-xs">.env.local</code>.
          </p>
          {reason && (
            <p className="text-xs text-amber-800 dark:text-amber-300 mt-2">
              {reason}
            </p>
          )}
        </div>

        <ol className="text-sm text-gray-700 dark:text-gray-300 space-y-2 list-decimal list-inside mb-6">
          <li>
            Build and deploy with{' '}
            <code className="font-mono text-xs bg-gray-100 dark:bg-gray-900 px-1.5 py-0.5 rounded">
              stellar contract deploy
            </code>
          </li>
          <li>
            Add{' '}
            <code className="font-mono text-xs bg-gray-100 dark:bg-gray-900 px-1.5 py-0.5 rounded">
              {envVar}=C...
            </code>{' '}
            to <code className="font-mono text-xs">.env.local</code>
          </li>
          <li>Restart the development server</li>
        </ol>

        <div className="pt-4 border-t border-gray-200 dark:border-gray-700">
          <p className="text-xs text-gray-600 dark:text-gray-400 mb-2">
            Current Contract ID:
          </p>
          <p className="text-xs font-mono text-gray-700 dark:text-gray-300 break-all bg-gray-50 dark:bg-gray-900 p-2 rounded">
            {contractId || '(empty)'}
          </p>
        </div>
      </div>
    </div>
  );
}

export interface CounterDemoProps {
  contractId?: string;
}

export default function CounterDemo({
  contractId = CONTRACTS.COUNTER,
}: CounterDemoProps = {}) {
  const [count, setCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [initialized, setInitialized] = useState(false);

  const contract = useSorobanContract({
    contractId,
    network: 'TESTNET',
  });

  const contractConfigured =
    isValidContractId(contractId) && contract.isConfigured !== false;

  const client = new CounterClient(contract);

  // Load current counter value on mount when a valid contract ID is configured
  useEffect(() => {
    if (!contractConfigured) {
      return;
    }

    const loadCount = async () => {
      try {
        setLoading(true);
        const currentCount = await client.getCount();
        setCount(currentCount);
        setInitialized(true);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load counter');
      } finally {
        setLoading(false);
      }
    };

    loadCount();
  }, [contractConfigured]);

  if (!contractConfigured) {
    return (
      <ContractSetupHint
        contractName="Counter"
        envVar="NEXT_PUBLIC_COUNTER_CONTRACT_ID"
        contractId={contractId}
        reason={contract.error?.message}
      />
    );
  }

  // Fetch current count
  const fetchCount = async () => {
    try {
      setLoading(true);
      const currentCount = await client.getCount();
      setCount(currentCount);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch count');
    } finally {
      setLoading(false);
    }
  };

  const handleIncrement = async () => {
    try {
      setLoading(true);
      const newValue = await client.increment();
      setCount(newValue);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to increment');
    } finally {
      setLoading(false);
    }
  };

  const handleDecrement = async () => {
    try {
      setLoading(true);
      const newValue = await client.decrement();
      setCount(newValue);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to decrement');
    } finally {
      setLoading(false);
    }
  };

  const handleAdd = async () => {
    try {
      setLoading(true);
      const newValue = await client.add({ amount: 10 });
      setCount(newValue);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add');
    } finally {
      setLoading(false);
    }
  };

  const handleReset = async () => {
    try {
      setLoading(true);
      await client.reset();
      setCount(0);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reset');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex flex-col items-center justify-center min-h-screen bg-gradient-to-br from-blue-50 to-indigo-100 dark:from-gray-900 dark:to-indigo-950 p-4">
      <div className="bg-white dark:bg-gray-800 rounded-lg shadow-lg p-8 max-w-md w-full">
        <h1 className="text-3xl font-bold text-center mb-2 text-gray-900 dark:text-white">
          Counter Contract Demo
        </h1>
        <p className="text-center text-gray-600 dark:text-gray-400 mb-8">
          Interact with a Soroban smart contract on Stellar
        </p>

        {/* Status */}
        {!initialized && (
          <div className="mb-6 p-3 bg-blue-50 dark:bg-blue-900/20 rounded-lg" role="status">
            <p className="text-sm text-blue-700 dark:text-blue-300">
              Loading contract state... Please make sure your contract is deployed and initialized.
            </p>
          </div>
        )}

        {error && (
          <div className="mb-6 p-3 bg-red-50 dark:bg-red-900/20 rounded-lg" role="alert">
            <p className="text-sm text-red-700 dark:text-red-300">{error}</p>
          </div>
        )}

        {/* Counter Display */}
        <div className="mb-8">
          <div className="bg-gradient-to-r from-blue-700 to-indigo-800 rounded-lg p-8 text-center">
            <p className="text-white text-sm mb-2" id="counter-demo-label">Current Count</p>
            <p
              className="text-5xl font-bold text-white"
              role="status"
              aria-live="polite"
              aria-labelledby="counter-demo-label"
            >
              {count !== null ? count : '—'}
            </p>
          </div>
        </div>

        {/* Button Grid */}
        <div className="grid grid-cols-2 gap-3 mb-4">
          <button
            onClick={handleDecrement}
            disabled={loading || count === null}
            aria-label="Decrement count"
            aria-busy={loading}
            className="px-4 py-3 bg-red-700 hover:bg-red-800 disabled:bg-gray-300 dark:disabled:bg-gray-700 text-white font-medium rounded-lg transition-colors disabled:cursor-not-allowed"
          >
            {loading ? '...' : '−'}
          </button>
          <button
            onClick={handleIncrement}
            disabled={loading || count === null}
            aria-label="Increment count"
            aria-busy={loading}
            className="px-4 py-3 bg-green-700 hover:bg-green-800 disabled:bg-gray-300 dark:disabled:bg-gray-700 text-white font-medium rounded-lg transition-colors disabled:cursor-not-allowed"
          >
            {loading ? '...' : '+'}
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3 mb-4">
          <button
            onClick={handleAdd}
            disabled={loading || count === null}
            aria-label="Add 10 to count"
            aria-busy={loading}
            className="px-4 py-3 bg-blue-700 hover:bg-blue-800 disabled:bg-gray-300 dark:disabled:bg-gray-700 text-white font-medium rounded-lg transition-colors disabled:cursor-not-allowed text-sm"
          >
            {loading ? '...' : '+10'}
          </button>
          <button
            onClick={handleReset}
            disabled={loading || count === null}
            aria-busy={loading}
            className="px-4 py-3 bg-orange-700 hover:bg-orange-800 disabled:bg-gray-300 dark:disabled:bg-gray-700 text-white font-medium rounded-lg transition-colors disabled:cursor-not-allowed"
          >
            {loading ? '...' : 'Reset'}
          </button>
        </div>

        <button
          onClick={fetchCount}
          disabled={loading || count === null}
          aria-busy={loading}
          className="w-full px-4 py-3 bg-indigo-700 hover:bg-indigo-800 disabled:bg-gray-300 dark:disabled:bg-gray-700 text-white font-medium rounded-lg transition-colors disabled:cursor-not-allowed"
        >
          {loading ? 'Loading...' : 'Refresh Count'}
        </button>

        {/* Info */}
        <div className="mt-8 pt-6 border-t border-gray-200 dark:border-gray-700">
          <p className="text-xs text-gray-600 dark:text-gray-400 mb-3">
            Contract ID:
          </p>
          <p className="text-xs font-mono text-gray-700 dark:text-gray-300 break-all bg-gray-50 dark:bg-gray-900 p-2 rounded">
            {contractId}
          </p>
        </div>
      </div>
    </div>
  );
}
