import type { Meta, StoryObj } from '@storybook/react';
import { I18nProvider } from '../contexts/I18nProvider';
import SorobanFeeBreakdown from './SorobanFeeBreakdown';

const POPULATED = {
  result: 3,
  minResourceFee: '48213',
  baseFee: '100',
  latestLedger: 1284561,
  instructions: 72_000_000,
  memoryBytes: 18_000_000,
  footprint: { readOnly: 3, readWrite: 2 },
  resourceUsage: {
    instructions: 72_000_000,
    memoryBytes: 18_000_000,
    readOnlyEntries: 3,
    readWriteEntries: 2,
  },
};

const meta = {
  title: 'Components/SorobanFeeBreakdown',
  component: SorobanFeeBreakdown,
  parameters: { layout: 'centered' },
  tags: ['autodocs'],
  decorators: [(Story) => <I18nProvider><div className="w-96"><Story /></div></I18nProvider>],
} satisfies Meta<typeof SorobanFeeBreakdown>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Populated: Story = { args: { simulation: POPULATED } };

export const NearLimit: Story = {
  args: {
    simulation: {
      ...POPULATED,
      instructions: 92_000_000,
      memoryBytes: 38_000_000,
      footprint: { readOnly: 88, readWrite: 91 },
    },
  },
};

export const Loading: Story = { args: { loading: true } };

export const ErrorState: Story = { args: { error: new Error('Simulation failed: host error') } };

export const Empty: Story = { args: {} };
