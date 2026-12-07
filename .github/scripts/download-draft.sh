set -euo pipefail

find artifacts -mindepth 1 -maxdepth 1 -type f -printf '%f\n' | LC_ALL=C sort > "$RUNNER_TEMP/local-assets"
gh release view "$tag" --json assets --jq '.assets[].name' | LC_ALL=C sort > "$RUNNER_TEMP/remote-assets"
diff -u "$RUNNER_TEMP/local-assets" "$RUNNER_TEMP/remote-assets"
mkdir "$RUNNER_TEMP/downloaded-assets"
gh release download "$tag" --dir "$RUNNER_TEMP/downloaded-assets"
while IFS= read -r asset; do cmp "artifacts/$asset" "$RUNNER_TEMP/downloaded-assets/$asset"; done < "$RUNNER_TEMP/local-assets"
(cd "$RUNNER_TEMP/downloaded-assets" && sha256sum --strict -c SHA256SUMS)
