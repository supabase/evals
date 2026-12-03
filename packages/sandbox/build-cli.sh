#!/usr/bin/env bash
set -euo pipefail

checkout=$(cd "${1:?Pass the supabase/cli checkout path}" && pwd -P)
script_dir=$(cd "$(dirname "$0")" && pwd -P)
output="$checkout/apps/cli/dist/eval-linux"
if [[ ! -f "$checkout/apps/cli/package.json" || ! -f "$checkout/apps/cli-go/go.mod" ]]; then
  echo "Expected a supabase/cli checkout at $checkout" >&2
  exit 1
fi

mkdir -p "$(dirname "$output")"
staging=$(mktemp -d "$(dirname "$output")/.eval-linux.XXXXXX")
trap 'rm -rf "$staging"' EXIT

bun_version=$(cat "$checkout/.bun-version")
node_version=$(cat "$checkout/.node-version")
go_version=$(sed -nE 's/^go = "([^"]+)"$/\1/p' "$checkout/mise.toml")
if [[ -z "$go_version" ]]; then
  echo "Expected a Go version in $checkout/mise.toml" >&2
  exit 1
fi
pnpm_package=$(cd "$checkout" && node -p '
  const metadata = require("./package.json");
  (metadata.packageManager ?? `pnpm@${metadata.devEngines.packageManager.version}`).split("+")[0]
')
image=$(docker build --quiet \
  --build-arg "BUN_VERSION=$bun_version" --build-arg "GO_VERSION=$go_version" \
  --build-arg "NODE_VERSION=$node_version" --build-arg "PNPM=$pnpm_package" \
  - < "$script_dir/cli-builder.Dockerfile")
docker run --rm \
  --mount "type=bind,source=$checkout,target=/checkout,readonly" \
  --mount "type=bind,source=$staging,target=/out" \
  "$image" bash -euo pipefail -c '
    mkdir /src
    cd /checkout
    git -c safe.directory=/checkout ls-files --cached --others --exclude-standard --deduplicate -z |
      tar --null --no-recursion --ignore-failed-read -T - -cf - |
      tar -xf - -C /src
    cd /src
    pnpm install --frozen-lockfile
    pnpm --dir apps/cli-go build
    pnpm --dir apps/cli build:go-sidecar
    pnpm --dir apps/cli build:binary
    install -m 0755 apps/cli/dist/supabase apps/cli/dist/supabase-go /out/
  '

mkdir -p "$output"
mv "$staging/supabase" "$staging/supabase-go" "$output/"
echo "CLI build ready at $output"
