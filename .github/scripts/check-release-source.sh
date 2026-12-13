set -euo pipefail

tag=$1
test "$(git rev-parse HEAD)" = "$(git rev-parse --verify refs/remotes/origin/main)"
git cat-file -e HEAD:build/update-signing-key.sha256
test -s build/update-signing-key.sha256
node scripts/release-artifacts.mjs validate-tag --tag "$tag"
tag_head=$(git rev-parse --verify "refs/tags/$tag^{commit}")
git merge-base --is-ancestor "$tag_head" HEAD
notes=".github/release-notes/$tag.md"
test -s "$notes"
git diff --exit-code "$tag_head" HEAD -- package.json build/APPVER PRODVER "$notes"
