#!/usr/bin/env bash
set -euo pipefail
[[ ${RUNNER_ENVIRONMENT:-} == github-hosted && $GITHUB_ACTIONS == true && $(uname -sm) == 'Linux x86_64' ]]
docker version --format 'Docker {{.Server.Version}} {{.Server.Os}} {{.Server.Arch}}'
docker compose version
[[ $(docker version --format '{{.Server.Version}}' | cut -d. -f1) -ge 28 ]]
grep '^FROM node:' Dockerfile
grep 'image: postgres:' compose.selfhost.yaml
printf 'head '; git rev-parse HEAD
mkdir "$RUNNER_TEMP/candidate"
packaging/source.sh | tee >(sha256sum >&2) | tar -xf - -C "$RUNNER_TEMP/candidate"
cd "$RUNNER_TEMP/candidate"
[[ ! -e .git && ! -e checks.local.mk ]]
find . -type f -printf '%P\n' | LC_ALL=C sort | diff -u packaging/source.txt -
find . -type f | wc -l
npm ci --ignore-scripts --no-audit --no-fund
node packaging/notices.mjs > "$RUNNER_TEMP/notices.txt"
node --input-type=module - "$RUNNER_TEMP/notices.txt" <<'JS'
import { readFileSync } from 'node:fs'
const inventory = readFileSync(process.argv[2],'utf8').replace(/[ \t\r]+$/gm,'').trimEnd()+'\n'
if (inventory !== readFileSync('docs/notices.txt','utf8')) throw Error('Review the extracted Linux package notices')
JS
make check
./node_modules/.bin/playwright install --only-shell chromium
export COMPOSE_PROJECT_NAME=fddemo-$GITHUB_RUN_ID FD_CAPTURE=1
docker compose config -q
marker=$(node -p 'require("node:crypto").randomBytes(32).toString("hex")')
for file in app/.env.production apps/hosted/.env .npmrc; do printf '%s\n' "$marker" > "$file"; done
# Export exactly what COPY can see, not a reconstruction of ignore semantics.
printf 'FROM scratch\nCOPY . /\n' | docker build -f - --output "type=local,dest=$RUNNER_TEMP/context" .
if grep -rFq "$marker" "$RUNNER_TEMP/context"; then exit 1; fi
find "$RUNNER_TEMP/context" -type f -printf '%P\n' | LC_ALL=C sort | diff -u <(sed -n 's/^!//p' .dockerignore | sed 's/\[\[\]/[/g' | LC_ALL=C sort) -
echo 'Build context matches exact allowlist'
node tools/browser.mjs --compose
node packaging/verify.mjs
images=("$COMPOSE_PROJECT_NAME-demo" "fdhost-$UID-local-web" "fdhost-$UID-local-operator")
docker image save -o "$RUNNER_TEMP/images.tar" "${images[@]}"
python3 packaging/layers.py "$RUNNER_TEMP/images.tar"
rm "$RUNNER_TEMP/images.tar"
