#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

apk=${1:-android/app/build/outputs/apk/release/app-release.apk}
if [[ -n ${ANDROID_HOME:-} ]]; then
  export PATH="$ANDROID_HOME/build-tools/37.0.0:$PATH"
fi

# Updates must use the same certificate as the published 1.0.3 APK.
cert=40fbc1cced0a19bca62cb3bedca40c0bd6ad95530709fd8c572cc7f6bbb41b9e
signing=$(apksigner verify --print-certs "$apk")
[[ "$signing" == *"certificate SHA-256 digest: $cert"* ]] || {
  echo "Sertifikat APK berbeda dari kunci rilis ClandevAgent." >&2
  exit 1
}
zipalign -c -P 16 4 "$apk"

manifest=$(aapt2 dump xmltree "$apk" --file AndroidManifest.xml)
if grep -Eq 'android:(testOnly|debuggable)\([^)]*\)=true|android:extractNativeLibs\([^)]*\)=false' <<< "$manifest"; then
  echo "Cek build release dan useLegacyPackaging di konfigurasi Expo." >&2
  exit 1
fi
if ! grep -Eq 'android:usesCleartextTraffic\([^)]*\)=false' <<< "$manifest"; then
  echo "APK rilis harus menolak HTTP tanpa TLS." >&2
  exit 1
fi
if ! unzip -p "$apk" assets/index.android.bundle | grep -aF 'https://agent-api.clandev.id/api/v1' >/dev/null; then
  echo "URL API produksi tidak ditemukan di bundle APK." >&2
  exit 1
fi

metadata=$(aapt2 dump badging "$apk")
package=$(node -p 'require("./app.json").expo.android.package')
version=$(node -p 'require("./app.json").expo.version')
code=$(node -p 'require("./app.json").expo.android.versionCode')
[[ "$metadata" == *"package: name='$package' versionCode='$code' versionName='$version'"* ]] || {
  echo "Package atau versi APK tidak sesuai dengan app.json." >&2
  exit 1
}
abis=$(grep '^native-code:' <<< "$metadata" || true)
for abi in arm64-v8a armeabi-v7a; do
  [[ "$abis" == *"'$abi'"* ]] || { echo "ABI $abi tidak ada di APK." >&2; exit 1; }
done

echo "$package $version ($code) $abis"
sha256sum "$apk"
