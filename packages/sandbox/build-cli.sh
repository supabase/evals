#!/usr/bin/env bash
set -euo pipefail

checkout_path=${1:-$(node --env-file-if-exists=.env -p 'process.env.SUPABASE_CLI_REPO_PATH?.trim() || "../cli"')}
checkout=$(cd "$checkout_path" && pwd -P)
script_dir=$(cd "$(dirname "$0")" && pwd -P)
output="$checkout/apps/cli/dist/eval-linux"
if [[ ! -f "$checkout/apps/cli/package.json" ]]; then
  echo "Expected a supabase/cli checkout at $checkout" >&2
  exit 1
fi

mkdir -p "$(dirname "$output")"
staging=$(mktemp -d "$(dirname "$output")/.eval-linux.XXXXXX")
trap 'rm -rf "$staging"' EXIT

bun_version=$(cat "$checkout/.bun-version")
node_version=$(cat "$checkout/.node-version")
# Revisions before supabase/cli#6609 also ship the Go binary.
builder_args=(--target node)
binaries=(supabase)
if [[ -f "$checkout/apps/cli-go/go.mod" ]]; then
  go_version=$(sed -nE 's/^go = "([^"]+)"$/\1/p' "$checkout/mise.toml")
  if [[ -z "$go_version" ]]; then
    echo "Expected a Go version in $checkout/mise.toml" >&2
    exit 1
  fi
  builder_args=(--target node-go --build-arg "GO_IMAGE=golang:$go_version-bookworm")
  binaries+=(supabase-go)
fi
pnpm_package=$(cd "$checkout" && node -p '
  const metadata = require("./package.json");
  (metadata.packageManager ?? `pnpm@${metadata.devEngines.packageManager.version}`).split("+")[0]
')
image=$(docker build --quiet "${builder_args[@]}" \
  --build-arg "BUN_VERSION=$bun_version" \
  --build-arg "NODE_VERSION=$node_version" --build-arg "PNPM=$pnpm_package" \
  - < "$script_dir/cli-builder.Dockerfile")

# Separate caches by toolchain and architecture.
cache_volume="supabase-evals-cli-${image#sha256:}"

docker run --rm \
  --mount "type=bind,source=$checkout,target=/checkout,readonly" \
  --mount "type=bind,source=$staging,target=/out" \
  --mount "type=volume,source=$cache_volume,target=/cache" \
  --env GOCACHE=/cache/go-build \
  --env GOMODCACHE=/cache/go-mod \
  "$image" bash -euo pipefail -c '
    binaries=("$@")
    mkdir /src
    cd /checkout
    git -c safe.directory=/checkout ls-files --cached --others --exclude-standard --deduplicate -z |
      tar --null --no-recursion --ignore-failed-read -T - -cf - |
      tar -xf - -C /src
    cd /src

    pnpm config set --global store-dir /cache/pnpm
    pnpm config set --global cache-dir /cache/pnpm-metadata
    pnpm install --frozen-lockfile

    pnpm exec turbo run supabase#build --cache-dir /cache/turbo
    for binary in "${binaries[@]}"; do install -m 0755 "apps/cli/dist/$binary" /out/; done
  ' bash "${binaries[@]}"

mkdir -p "$output"
# A supabase-go left by an older revision's build would otherwise be installed too.
rm -f "$output/supabase-go"
mv "${binaries[@]/#/$staging/}" "$output/"
echo "CLI build ready at $output"
