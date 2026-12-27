const connections = [
  "'self'",
  "https://horizon-testnet.stellar.org",
  "https://horizon.stellar.org",
  "https://soroban-testnet.stellar.org",
  "https://soroban.stellar.org",
  "https://relay.walletconnect.com",
  "https://relay.walletconnect.org",
  "wss://relay.walletconnect.com",
  "wss://relay.walletconnect.org",
  "wss:",
  "chrome-extension:",
  "moz-extension:",
];

// Only serialize concrete origins. Never interpolate raw env values, paths,
// credentials or provider API keys into a response header.
function origin(value) {
  if (!value || !/^https?:\/\/[^/]/i.test(value) || /[\s\\;*]/.test(value)) {
    return;
  }
  try {
    const url = new URL(value);
    if (url.username || url.password || !/^[a-z0-9._-]+$/i.test(url.hostname)) {
      return;
    }
    return url.origin;
  } catch {
    return;
  }
}

module.exports = function securityHeaders(env = process.env) {
  // connect.ledger.com: the Ledger adapter / connect-kit may load an iframe
  // from Ledger's official origin while connecting (#1262).
  const anchors = new Set(["'self'", "https://connect.ledger.com"]);
  const connect = new Set(connections);
  for (const entry of (env.CSP_ANCHOR_ORIGINS || "").split(",")) {
    const source = origin(entry.trim());
    if (source) {
      anchors.add(source);
      connect.add(source);
    }
  }

  // Custom networks may be selected in the browser after the build.
  for (const entry of [
    env.NEXT_PUBLIC_HORIZON_URL,
    env.NEXT_PUBLIC_SOROBAN_URL,
    ...(env.CSP_NETWORK_ORIGINS || "").split(","),
  ]) {
    const source = origin(entry?.trim());
    if (source) connect.add(source);
  }

  const policy = [
    "default-src 'self'",
    // Next.js hydration scripts require inline execution without a nonce.
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    `connect-src ${[...connect].join(" ")}`,
    `frame-src ${[...anchors].join(" ")}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");

  return [
    { key: "Content-Security-Policy", value: policy },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  ];
};
