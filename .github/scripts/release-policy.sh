set -euo pipefail

tag=$1
if [[ "$tag" == v2.6.0 ]]; then
  echo 'Use the dedicated proof-only recovery workflow for v2.6.0.' >&2
  exit 1
fi
gh api --paginate "repos/$GITHUB_REPOSITORY/releases?per_page=100" | jq -se --arg tag "$tag" 'all(.[][]; .tag_name != $tag)'
release_title=$(node scripts/release-artifacts.mjs metadata --field display-version)
expected_prerelease=$(node scripts/release-artifacts.mjs metadata --field is-prerelease)
latest_policy_args=()
if [[ "$expected_prerelease" == false ]]; then
  latest_error="$RUNNER_TEMP/latest-release-error"
  if published_tag=$(gh api "repos/$GITHUB_REPOSITORY/releases/latest" --jq .tag_name 2>"$latest_error"); then
    test -n "$published_tag"
    latest_policy_args=(--published-tag "$published_tag")
  elif ! grep -q 'HTTP 404' "$latest_error"; then
    cat "$latest_error" >&2
    exit 1
  fi
fi
latest_flag=$(node scripts/release-artifacts.mjs latest-policy "${latest_policy_args[@]}")
case "$latest_flag" in
  --latest) expected_latest=true ;;
  --latest=false) expected_latest=false ;;
  *) exit 1 ;;
esac
printf '%s\n' "tag=$tag" "notes=.github/release-notes/$tag.md" "release_title=$release_title" \
  "expected_prerelease=$expected_prerelease" "latest_flag=$latest_flag" "expected_latest=$expected_latest" >> "$GITHUB_ENV"
