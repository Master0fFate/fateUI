set -euo pipefail

tag=$1
test "$(git rev-parse HEAD)" = "$(git rev-parse --verify refs/remotes/origin/main)"
node scripts/release-artifacts.mjs validate-tag --tag "$tag"
tag_head=$(git rev-parse --verify "refs/tags/$tag^{commit}")
git merge-base --is-ancestor "$tag_head" HEAD
notes=".github/release-notes/$tag.md"
test -s "$notes"
git diff --exit-code "$tag_head" HEAD -- package.json build/APPVER PRODVER "$notes"

# Only these protected beta tag pushes use the same checksum
# contract as the shipped updater. Promotions and other tags still need a pin.
if [[ ( "$tag" == v3.0.0-beta || "$tag" == v3.0.1-beta || "$tag" == v3.0.2-beta || "$tag" == v3.1.1-beta ) && "${GITHUB_EVENT_NAME:-}" == push &&
      "${GITHUB_REF:-}" == "refs/tags/$tag" && "${GITHUB_REPOSITORY:-}" == Master0fFate/fateUI ]]; then
  test "$tag_head" = "$(git rev-parse HEAD)"
  test "$(node scripts/release-artifacts.mjs metadata --field is-prerelease)" = true
  printf 'checksum_only=true\n' >> "$GITHUB_OUTPUT"
else
  git cat-file -e HEAD:build/update-signing-key.sha256
  test -s build/update-signing-key.sha256
fi
