# Local Stellar Docker Compose Guide

This guide describes how to run a local standalone Stellar network (Horizon API + Soroban RPC + Stellar Core) using Docker Compose.

## Prerequisites

- [Docker Desktop](https://www.docker.com/products/docker-desktop/) or Docker Engine + Docker Compose installed.

The compose file is added to your project when you scaffold with `--with-devcontainer`:

```bash
npx nextellar my-app --with-devcontainer
```

Inside the Dev Container, reach the network at `http://stellar-local:8000` rather than `localhost` for server-side code.

## Quick Start

1. Start the local Stellar container stack:

```bash
docker compose -f docker-compose.local-stellar.yml up -d stellar-local
```

2. Verify services are running:

- **Horizon API**: `http://localhost:8000/`
- **Soroban RPC**: `http://localhost:8001/`
- **Stellar Core Health**: `http://localhost:11626/info`

3. Configure your Nextellar application environment variables (`.env.local`):

```ini
NEXT_PUBLIC_HORIZON_URL=http://localhost:8000
NEXT_PUBLIC_SOROBAN_URL=http://localhost:8001
```

`NEXT_PUBLIC_NETWORK` only selects `PUBLIC` versus testnet in the shipped providers. For a local standalone network, also configure the standalone passphrase and endpoints in `src/config/networks.ts` (or pass them to `WalletProvider` directly).

## Stopping & Resetting State

- **Stop services**:
  ```bash
  docker compose -f docker-compose.local-stellar.yml stop
  ```

- **Teardown & wipe data volume**:
  ```bash
  docker compose -f docker-compose.local-stellar.yml down -v
  ```
