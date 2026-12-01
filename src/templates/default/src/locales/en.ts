/**
 * Example English locale — the reference shape every other locale must
 * match (see `I18nProvider`'s `locales` registry). Add a new locale by
 * copying this file, translating every value, and keeping every key.
 */
export const en = {
  common: {
    connect: 'Connect Wallet',
    disconnect: 'Disconnect',
    loading: 'Loading…',
    cancel: 'Cancel',
    confirm: 'Confirm',
    copy: 'Copy',
    copied: 'Copied',
  },
  assetPicker: {
    label: 'Asset',
    list: 'Available assets',
    native: 'Native asset',
    issuer: 'Issuer: {issuer}',
    noResults: 'No matching assets',
  },
  nav: {
    home: 'Home',
    dashboard: 'Dashboard',
    settings: 'Settings',
  },
  wallet: {
    notConnected: 'No wallet connected',
    connected: 'Connected as {address}',
    network: 'Network: {network}',
    balance: 'Balance: {amount} {asset}',
  },
  home: {
    title: 'Welcome to Nextellar',
    subtitle: 'A scaffold for building on Stellar.',
  },
  toast: {
    notifications: 'Transaction notifications',
    success: 'Transaction confirmed',
    error: 'Transaction failed',
    viewInExplorer: 'View in explorer',
    dismiss: 'Dismiss',
  },
} as const;
