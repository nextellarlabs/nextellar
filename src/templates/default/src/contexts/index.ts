/**
 * Re-export wallet context for easy imports
 */
export { WalletProvider, useWallet, useWalletConfig, isUnsignedFeeBumpResult } from './WalletProvider';
export type { Balance, PaymentOptions, UnsignedFeeBumpResult, WalletOption } from './WalletProvider';

/**
 * Re-export theme context for easy imports
 */
export { ThemeProvider, useTheme } from './ThemeProvider';
export type { Theme } from './ThemeProvider';

/**
 * Re-export i18n context for the default layout and its components.
 */
export { I18nProvider, useTranslation, locales } from './I18nProvider';
export type { Locale, Messages } from './I18nProvider';

/**
 * Re-export network health context (Horizon + Soroban RPC reachability).
 */
export { NetworkStatusProvider } from './NetworkStatusProvider';
export type { NetworkStatusProviderProps } from './NetworkStatusProvider';
export { useNetworkStatus, useNetworkPaused } from './NetworkStatusContext';
export type { NetworkStatus, ServiceStatus, NetworkStatusState } from './NetworkStatusContext';
