ARG BUN_VERSION
ARG GO_VERSION
ARG NODE_VERSION
FROM oven/bun:${BUN_VERSION} AS bun
FROM golang:${GO_VERSION}-bookworm AS go
FROM node:${NODE_VERSION}-bookworm

COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
COPY --from=go /usr/local/go /usr/local/go
ENV PATH="/usr/local/go/bin:${PATH}"
ENV CI=true HUSKY=0 CGO_ENABLED=0

ARG PNPM
RUN npm install --global "$PNPM"
