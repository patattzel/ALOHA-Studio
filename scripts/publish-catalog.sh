#!/bin/bash
# GitHub does not trigger a push workflow for an Actions token. Dispatch CI
# explicitly and wait for the check on exactly the commit being promoted.
set -euo pipefail
sha=$(git rev-parse HEAD)
ref="catalog/${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"
git push origin "HEAD:refs/heads/$ref"
trap 'git push origin --delete "$ref" || true' EXIT
gh workflow run ci.yml --ref "$ref"
for _ in {1..90}; do
  result=$(gh run list --workflow ci.yml --branch "$ref" --event workflow_dispatch --commit "$sha" --json conclusion --jq '.[0].conclusion // ""')
  case "$result" in
    success) git push origin HEAD:refs/heads/main; exit 0 ;;
    "") sleep 10 ;;
    *) echo "Catalog check failed ($result)" >&2; exit 1 ;;
  esac
done
echo "Timed out waiting for the catalog validation" >&2
exit 1
