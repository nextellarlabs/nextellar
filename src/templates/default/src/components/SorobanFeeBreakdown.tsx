'use client';

import { useEffect, useMemo, useState } from 'react';
import { useMessageText } from '../contexts/I18nProvider';
import {
  useSorobanContract,
  type TypedArg,
  type SimulateContractCallResult,
  type SorobanFootprint,
  type SorobanResourceUsage,
} from '../hooks/useSorobanContract';

export interface SorobanResourceLimits {
  instructions?: number;
  memoryBytes?: number;
  readOnlyEntries?: number;
  readWriteEntries?: number;
}

export interface SorobanFeeBreakdownProps {
  contractId?: string;
  functionName?: string;
  name?: string;
  args?: TypedArg[];
  simulation?: SimulateContractCallResult;
  simulationResult?: SimulateContractCallResult;
  preview?: SimulateContractCallResult;
  loading?: boolean;
  error?: Error | null;
  nearLimitThreshold?: number;
  limits?: SorobanResourceLimits;
  className?: string;
}

const DEFAULT_LIMITS: Required<SorobanResourceLimits> = {
  instructions: 100_000_000,
  memoryBytes: 40 * 1024 * 1024,
  readOnlyEntries: 100,
  readWriteEntries: 100,
};

function finiteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function stroopsToXlm(value: string | number | undefined): string {
  const parsed = finiteNumber(value);
  if (parsed === undefined) return '0.0000000';
  return (parsed / 10_000_000).toFixed(7);
}

export default function SorobanFeeBreakdown({
  contractId,
  functionName,
  name,
  args = [],
  simulation,
  simulationResult,
  preview,
  loading: loadingProp,
  error: errorProp,
  nearLimitThreshold = 80,
  limits,
  className = '',
}: SorobanFeeBreakdownProps) {
  const t = useMessageText();
  const hook = useSorobanContract({ contractId: contractId ?? '' });
  const [autoSimulation, setAutoSimulation] = useState<SimulateContractCallResult>();
  const callName = functionName ?? name;

  useEffect(() => {
    if (simulation || simulationResult || preview || !contractId || !callName) return;
    if (autoSimulation) return;
    let cancelled = false;
    void hook.simulateContractCall(callName, args).then((result) => {
      if (!cancelled) setAutoSimulation(result);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [callName, contractId, hook.simulateContractCall, preview, simulation, simulationResult]);

  const current = simulation ?? simulationResult ?? preview ?? autoSimulation;
  const loading = loadingProp ?? (current ? false : hook.loading);
  const error = errorProp ?? (current ? null : hook.error);

  const normalized = useMemo(() => {
    if (!current) return undefined;
    const resource = current.resourceUsage as Partial<SorobanResourceUsage> | undefined;
    const rawFootprint = current.footprint as (Partial<SorobanFootprint> & {
      readOnlyEntries?: number;
      readWriteEntries?: number;
    }) | undefined;
    const cpuInsns = (current as unknown as { cpuInsns?: unknown }).cpuInsns;
    const instructions = finiteNumber(current.instructions)
      ?? finiteNumber(cpuInsns)
      ?? finiteNumber(resource?.instructions)
      ?? 0;
    const memoryBytes = finiteNumber(current.memoryBytes)
      ?? finiteNumber(resource?.memoryBytes)
      ?? 0;
    const readOnlyEntries = finiteNumber(rawFootprint?.readOnly)
      ?? finiteNumber(rawFootprint?.readOnlyEntries)
      ?? finiteNumber(resource?.readOnlyEntries)
      ?? 0;
    const readWriteEntries = finiteNumber(rawFootprint?.readWrite)
      ?? finiteNumber(rawFootprint?.readWriteEntries)
      ?? finiteNumber(resource?.readWriteEntries)
      ?? 0;
    return { instructions, memoryBytes, readOnlyEntries, readWriteEntries };
  }, [current]);

  const resourceLimits = { ...DEFAULT_LIMITS, ...limits };
  const percentages = normalized ? {
    instructions: resourceLimits.instructions > 0 ? normalized.instructions / resourceLimits.instructions * 100 : 0,
    memoryBytes: resourceLimits.memoryBytes > 0 ? normalized.memoryBytes / resourceLimits.memoryBytes * 100 : 0,
    readOnlyEntries: resourceLimits.readOnlyEntries > 0 ? normalized.readOnlyEntries / resourceLimits.readOnlyEntries * 100 : 0,
    readWriteEntries: resourceLimits.readWriteEntries > 0 ? normalized.readWriteEntries / resourceLimits.readWriteEntries * 100 : 0,
  } : undefined;

  const nearLimit = percentages ? Object.values(percentages).some((value) => value >= nearLimitThreshold) : false;

  if (loading) {
    return (
      <section role="status" aria-live="polite" aria-label={t('sorobanFeeBreakdown.loading')} className={`rounded-xl border border-gray-200 p-4 text-sm dark:border-gray-700 ${className}`.trim()}>
        <div className="flex items-center gap-2">
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-gray-300 border-t-blue-600" aria-hidden="true" />
          <span>{t('sorobanFeeBreakdown.loading')}</span>
        </div>
      </section>
    );
  }

  if (error) {
    return (
      <section role="alert" className={`rounded-xl border border-red-200 bg-red-50 p-4 text-red-800 dark:border-red-800/40 dark:bg-red-900/20 dark:text-red-300 ${className}`.trim()}>
        <h3 className="text-sm font-semibold">{t('sorobanFeeBreakdown.loadError')}</h3>
        <p className="mt-1 text-sm">{error.message}</p>
      </section>
    );
  }

  if (!current || !normalized) {
    return (
      <section aria-label={t('sorobanFeeBreakdown.regionLabel')} className={`rounded-xl border border-gray-200 p-4 text-sm text-gray-600 dark:border-gray-700 dark:text-gray-300 ${className}`.trim()}>
        {t('sorobanFeeBreakdown.unavailable')}
      </section>
    );
  }

  const resourceFee = finiteNumber(current.minResourceFee) ?? 0;
  const baseFee = finiteNumber(current.baseFee) ?? 100;
  const totalFee = resourceFee + baseFee;

  const meter = (value: number, label: string, testId: string) => (
    <div>
      <div className="mb-1 flex justify-between gap-3">
        <span>{label}</span>
        <span className="font-mono">{testId === 'instructions' ? normalized.instructions.toLocaleString() : testId === 'memory' ? t('sorobanFeeBreakdown.bytes', { amount: normalized.memoryBytes }) : testId === 'read-only' ? t('sorobanFeeBreakdown.entries', { count: normalized.readOnlyEntries }) : t('sorobanFeeBreakdown.entries', { count: normalized.readWriteEntries })}</span>
      </div>
      <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round(value))} className="h-2 overflow-hidden rounded-full bg-gray-200 dark:bg-gray-700">
        <div data-testid={`soroban-${testId}-meter`} className={`h-full rounded-full ${value >= nearLimitThreshold ? 'bg-amber-500' : 'bg-blue-600'}`} style={{ width: `${Math.min(100, value)}%` }} />
      </div>
    </div>
  );

  return (
    <section aria-label={t('sorobanFeeBreakdown.regionLabel')} className={`rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-900 ${className}`.trim()}>
      <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">{t('sorobanFeeBreakdown.title')}</h3>

      {nearLimit && (
        <div role="alert" data-testid="soroban-near-limit" className="mt-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-amber-900 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-200">
          <p className="text-sm font-semibold">{t('sorobanFeeBreakdown.nearLimit')}</p>
          <p className="mt-0.5 text-xs">{t('sorobanFeeBreakdown.nearLimitDescription')}</p>
        </div>
      )}

      <dl className="mt-3 space-y-2 text-sm">
        <div className="flex justify-between gap-3"><dt className="text-gray-600 dark:text-gray-400">{t('sorobanFeeBreakdown.resourceFee')}</dt><dd className="text-right font-mono"><span>{t('sorobanFeeBreakdown.stroops', { amount: resourceFee })}</span><span className="block text-xs text-gray-500 dark:text-gray-400">{t('sorobanFeeBreakdown.xlm', { amount: stroopsToXlm(resourceFee) })}</span></dd></div>
        <div className="flex justify-between gap-3"><dt className="text-gray-600 dark:text-gray-400">{t('sorobanFeeBreakdown.baseFee')}</dt><dd className="font-mono">{t('sorobanFeeBreakdown.stroops', { amount: baseFee })}</dd></div>
        <div className="flex justify-between gap-3 border-t border-gray-200 pt-2 font-semibold dark:border-gray-700"><dt>{t('sorobanFeeBreakdown.totalFee')}</dt><dd className="text-right font-mono"><span>{t('sorobanFeeBreakdown.stroops', { amount: totalFee })}</span><span className="block text-xs font-normal text-gray-500 dark:text-gray-400">{t('sorobanFeeBreakdown.xlm', { amount: stroopsToXlm(totalFee) })}</span></dd></div>
      </dl>

      <div className="mt-4 space-y-3" aria-label={t('sorobanFeeBreakdown.footprint')}>
        {meter(percentages?.instructions ?? 0, t('sorobanFeeBreakdown.instructions'), 'instructions')}
        {meter(percentages?.memoryBytes ?? 0, t('sorobanFeeBreakdown.memory'), 'memory')}
        {meter(percentages?.readOnlyEntries ?? 0, t('sorobanFeeBreakdown.readOnly'), 'read-only')}
        {meter(percentages?.readWriteEntries ?? 0, t('sorobanFeeBreakdown.readWrite'), 'read-write')}
      </div>

      {Number.isFinite(current.latestLedger) && current.latestLedger > 0 && (
        <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">{t('sorobanFeeBreakdown.latestLedger')}: <span className="font-mono">{current.latestLedger}</span></p>
      )}
    </section>
  );
}
