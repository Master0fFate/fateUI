set -euo pipefail

api="repos/$GITHUB_REPOSITORY/releases"
draft="$RUNNER_TEMP/finale-draft.json"
gh api "$api/472747930" > "$draft"
jq -e '.id == 472747930 and .draft == true and .prerelease == false and .tag_name == "v2.6.0" and .name == "V2.6.0 - Y26 Finale" and (.assets | length) == 9 and all(.assets[]; .state == "uploaded")' "$draft"
pins="$RUNNER_TEMP/original-draft-assets"
cat > "$pins" <<'ASSETS'
Fate-UI-2.6.0-Linux-x64.AppImage 846919711 323181175 sha256:452b22b9619ff3f005860c81d53a64dc0ae319bbf32c6bc6dedc4ec6f436f308
Fate-UI-2.6.0-Linux-x64.deb 846919706 247662716 sha256:d95c01d4238ed3e46cf3018fd206e49bce3ec81977cc48909ef9b918a4e204b1
Fate-UI-2.6.0-Windows-x64-Setup.exe 846919707 308984797 sha256:edccadb9ecf6c81b2b9b6aa8a337eda212d3d9a1c4ef3060dc340fdc98ae9d6c
Fate-UI-2.6.0-Windows-x64.exe 846919705 308984797 sha256:edccadb9ecf6c81b2b9b6aa8a337eda212d3d9a1c4ef3060dc340fdc98ae9d6c
Fate-UI-2.6.0-macOS-arm64.dmg 846919710 286051826 sha256:529ee01156d44346883c02655a80ff57876e9835f0de389d38d181823cad62e9
Fate-UI-2.6.0-macOS-arm64.pkg 846920465 286405889 sha256:6cd225908236325e8593fd6ca6455c1f6be56596d73bdbe24f8c7923ccbe64e2
Fate-UI-2.6.0-macOS-x64.dmg 846920619 289976654 sha256:75f13e3c093313efe3acd07ffbd1587889d18623b21e5f3c1e600cb649efd64a
Fate-UI-2.6.0-macOS-x64.pkg 846920630 290461114 sha256:7283586e9d6d164f7bb8a69718845eb73636a9bfb798272f8d828db22bec050e
SHA256SUMS 846920663 771 sha256:92b809da4148728f77fa6203e748ebdc0004168cecbe2d4d2cf64e908a04d352
ASSETS
jq -r '.assets | sort_by(.name)[] | "\(.name) \(.id) \(.size) \(.digest)"' "$draft" > "$RUNNER_TEMP/current-draft-assets"
diff -u "$pins" "$RUNNER_TEMP/current-draft-assets"
while read -r name _ size digest; do
  test "$(stat -c %s "artifacts/$name")" = "$size"
  printf '%s  %s\n' "${digest#sha256:}" "artifacts/$name" | sha256sum --strict -c -
done < "$pins"
gh api -H 'Accept: application/octet-stream' "$api/assets/846920663" > "$RUNNER_TEMP/draft-SHA256SUMS"
cmp artifacts/SHA256SUMS "$RUNNER_TEMP/draft-SHA256SUMS"
