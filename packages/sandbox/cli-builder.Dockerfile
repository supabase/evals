ARG BUN_VERSION
# Revisions before supabase/cli#6609 also build the Go binary; later ones don't pin Go.
ARG GO_IMAGE=scratch
ARG NODE_VERSION
FROM oven/bun:${BUN_VERSION} AS bun
FROM ${GO_IMAGE} AS go
FROM node:${NODE_VERSION}-bookworm AS node

COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
ENV CI=true HUSKY=0 CGO_ENABLED=0

ARG PNPM
RUN npm install --global "$PNPM"

FROM node AS node-go
COPY --from=go /usr/local/go /usr/local/go
ENV PATH="/usr/local/go/bin:${PATH}"
