set -euo pipefail

run_id=$1
branch=$2
tag=$3
[[ "$run_id" =~ ^[1-9][0-9]*$ ]]
sha=$(git rev-parse --verify "refs/tags/$tag^{commit}")
api="repos/$GITHUB_REPOSITORY/actions"
run="$api/runs/$run_id"
gh api "$run" | jq -e --arg repo "$GITHUB_REPOSITORY" --arg branch "$branch" --arg sha "$sha" --argjson id "$run_id" '
  .id == $id and .repository.full_name == $repo and .head_repository.full_name == $repo and
  .event == "workflow_dispatch" and .path == ".github/workflows/cross-platform.yml" and
  .head_branch == $branch and .head_sha == $sha and .status == "completed" and .conclusion == "success" and .run_attempt == 1'
gh api "$run/attempts/1/jobs?per_page=100" | jq -e '
  def passed($job; $steps): any(.jobs[]; .name == $job and .conclusion == "success" and
    ($steps - [.steps[] | select(.conclusion == "success") | .name] == []));
  passed("Windows x64 / Node 22"; ["Install, upgrade, and smoke Windows installer"]) and
  passed("macOS Apple Silicon / Node 22"; ["Mount and smoke macOS DMG", "Install and smoke macOS PKG"]) and
  passed("macOS Intel / Node 22"; ["Mount and smoke macOS DMG", "Install and smoke macOS PKG"]) and
  passed("Linux x64 / Node 22"; ["Verify packaged spoken transcript", "Run, install, and smoke Linux installers"]) and
  passed("Stage verified installers without publishing"; ["Verify the complete artifact set and checksums"])'

metadata="$RUNNER_TEMP/verified-artifact.json"
gh api "$run/artifacts?per_page=100" | jq -e --argjson run "$run_id" --arg sha "$sha" '
  [.artifacts[] | select(.name == "verified-release-installers")] | select(length == 1) | .[0] |
  select(.workflow_run.id == $run and .workflow_run.head_sha == $sha and
    .expired == false and (.expires_at | fromdateiso8601) > now and
    (.digest | test("^sha256:[0-9a-f]{64}$")) and .size_in_bytes > 0)' > "$metadata"
id=$(jq -r .id "$metadata")
digest=$(jq -r .digest "$metadata")
size=$(jq -r .size_in_bytes "$metadata")
if [[ $# -eq 3 ]]; then
  test "$branch" = main
else
  test $# -eq 6
  test "$id" = "$4"
  test "$digest" = "$5"
  test "$size" = "$6"
fi
jq '{name,id,digest,size_in_bytes,expires_at}' "$metadata"
archive="$RUNNER_TEMP/verified-installers.zip"
gh api "$api/artifacts/$id/zip" > "$archive"
test "$(stat -c %s "$archive")" = "$size"
printf '%s  %s\n' "${digest#sha256:}" "$archive" | sha256sum --strict -c -
export LC_ALL=C
printf '%s\n' "Fate-UI-${tag#v}-"{Linux-x64.{AppImage,deb},Windows-x64{,-Setup}.exe,macOS-{arm64,x64}.{dmg,pkg}} SHA256SUMS | sort > "$RUNNER_TEMP/expected-files"
unzip -Z1 "$archive" | sort > "$RUNNER_TEMP/archive-files"
diff -u "$RUNNER_TEMP/expected-files" "$RUNNER_TEMP/archive-files"
mkdir artifacts
unzip -q "$archive" -d artifacts
rm "$archive"
test "$(find artifacts -maxdepth 1 -type f | wc -l)" -eq 9
mv artifacts/SHA256SUMS "$RUNNER_TEMP/archived-SHA256SUMS"
node scripts/release-artifacts.mjs checksums --source artifacts
cmp "$RUNNER_TEMP/archived-SHA256SUMS" artifacts/SHA256SUMS
(cd artifacts && sha256sum --strict -c SHA256SUMS)
