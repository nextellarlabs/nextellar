FROM mcr.microsoft.com/devcontainers/javascript-node:1-20-bullseye

# Native libraries needed to compile stellar-cli from source.
RUN apt-get update \n  && apt-get install -y --no-install-recommends libdbus-1-dev libudev-dev pkg-config \n  && rm -rf /var/lib/apt/lists/*
