#!/bin/sh
# Put a signed LineageSetupWizard into the RC being staged, as stage-130.sh did for RC 130 and 131.
# Run on the new RC's copy of the target files, before add_img_to_target_files. Signs nothing.
set -eu

usage='usage: stage-setupwizard.sh TARGET_FILES_DIR SIGNED_APK SHA256 TOOLS_BIN'
work=${1:?$usage} apk=${2:?$usage} sha=${3:?$usage} bin=${4:?$usage}
platform=f4387023c0e9c3bac91e0d74ae8b9ee72f9b84a6173011030bfe2aea634ac819
app="$work/SYSTEM/system_ext/priv-app/LineageSetupWizard"
certs="$work/META/apkcerts.txt"

refuse() { printf 'REFUSED %s\n' "$1" >&2; exit 1; }

[ "$(sha256sum < "$apk" | cut -c1-64)" = "$sha" ] || refuse 'the APK is not the one named'
"$bin/apksigner" verify --print-certs "$apk" | grep -q "certificate SHA-256 digest: $platform" ||
    refuse 'the APK is not signed with the platform key'
"$bin/aapt2" dump badging "$apk" | grep -q "^package: name='org.lineageos.setupwizard'" ||
    refuse 'the APK is not Setup Wizard'
"$bin/aapt2" dump xmltree --file AndroidManifest.xml "$apk" | grep -q 'receiver.FactoryResetReceiver"' ||
    refuse 'this Setup Wizard leaves the factory reset open (AWAI-4308)'
[ -f "$app/LineageSetupWizard.apk" ] && [ ! -e "$app.old" ] || refuse 'unexpected target files'
[ "$(grep -c '^name="LineageSetupWizard.apk" ' "$certs")" = 1 ] || refuse 'unexpected apkcerts.txt'

# Replace files, never write through them: the previous RC may share them by hard link. The old oat/ goes too.
sed '/^name="LineageSetupWizard.apk" /s/certificate="[^"]*" private_key="[^"]*"/certificate="PRESIGNED" private_key=""/' \
    "$certs" > "$certs.new"
grep -q '^name="LineageSetupWizard.apk" certificate="PRESIGNED" private_key=""' "$certs.new" || refuse 'unexpected apkcerts.txt'
mv "$app" "$app.old"
mkdir -m 755 "$app"
cp "$apk" "$app/LineageSetupWizard.apk"
chmod 644 "$app/LineageSetupWizard.apk"
rm -r "$app.old"
mv "$certs.new" "$certs"
cmp "$apk" "$app/LineageSetupWizard.apk"
echo SETUPWIZARD_REPLACED
