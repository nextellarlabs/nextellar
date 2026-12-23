/**
 * @jest-environment jsdom
 */
import { render } from '@testing-library/react';
import { screen } from '@testing-library/dom';
import '@testing-library/jest-dom';
import type { ComponentProps } from 'react';
import { axe, toHaveNoViolations } from 'jest-axe';
import { I18nProvider } from '../contexts/I18nProvider';
import SorobanFeeBreakdown from '../components/SorobanFeeBreakdown';

expect.extend(toHaveNoViolations);

const simulation = {
  result: 3,
  minResourceFee: '48213',
  baseFee: '100',
  latestLedger: 1284561,
  instructions: 72_000_000,
  memoryBytes: 18_000_000,
  footprint: { readOnly: 3, readWrite: 2 },
};

function renderBreakdown(props: Partial<ComponentProps<typeof SorobanFeeBreakdown>> = {}) {
  return render(
    <I18nProvider>
      <SorobanFeeBreakdown simulation={simulation} {...props} />
    </I18nProvider>,
  );
}

describe('SorobanFeeBreakdown', () => {
  it('renders simulation fee, resource usage, footprint, and ledger', () => {
    renderBreakdown();

    expect(screen.getByRole('heading', { name: 'Soroban resource fee' })).toBeInTheDocument();
    expect(screen.getByText('48213 stroops')).toBeInTheDocument();
    expect(screen.getByText('72,000,000')).toBeInTheDocument();
    expect(screen.getByText('3 entries')).toBeInTheDocument();
    expect(screen.getByText('1284561')).toBeInTheDocument();
  });

  it('flags usage at or above the near-limit threshold', () => {
    renderBreakdown({
      simulation: {
        ...simulation,
        instructions: 92_000_000,
        footprint: { readOnly: 88, readWrite: 91 },
      },
    });

    expect(screen.getByRole('alert')).toHaveTextContent('Near resource limit');
    expect(screen.getByTestId('soroban-read-write-meter')).toBeInTheDocument();
  });

  it('renders loading and error states accessibly', () => {
    const loading = renderBreakdown({ loading: true, simulation: undefined });
    expect(screen.getByRole('status')).toBeInTheDocument();
    loading.unmount();

    renderBreakdown({ error: new Error('Host error'), simulation: undefined });
    expect(screen.getByRole('alert')).toHaveTextContent('Failed to simulate transaction');
  });

  it('has no axe accessibility violations', async () => {
    const { container } = renderBreakdown();
    expect(await axe(container)).toHaveNoViolations();
  });
});
