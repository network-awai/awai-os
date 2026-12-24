#!/usr/bin/env python3
"""Test the pairing protocol on the JVM and build the AWAI-4342 pairing test app (test-only APK) from installed SDK tools; no Gradle.
Output goes to .agent-output/nearby-pair by default. Never installs on a device."""
import argparse, pathlib, shutil, subprocess, zipfile

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent.parent.parent
MANIFEST = '''<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="network.awai.nearbypair" android:versionCode="1" android:versionName="0.0.1">
  <uses-sdk android:minSdkVersion="37" android:targetSdkVersion="37"/>
  <uses-permission android:name="android.permission.INTERNET"/>
  <uses-permission android:name="android.permission.ACCESS_LOCAL_NETWORK"/>
  <application android:label="Awai nearby pairing test" android:testOnly="true" android:allowBackup="false" android:debuggable="true">
    <activity android:name="network.awai.nearbypair.PairActivity" android:exported="true" android:configChanges="orientation|screenSize|keyboard|keyboardHidden|uiMode">
      <intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent-filter>
    </activity>
  </application>
</manifest>
'''

def run(args): subprocess.run([str(a) for a in args], check=True)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--sdk', type=pathlib.Path, default=pathlib.Path.home() / 'Library/Android/sdk')
    ap.add_argument('--java', type=pathlib.Path, default=pathlib.Path('/opt/homebrew/opt/openjdk/bin'))
    ap.add_argument('--out', type=pathlib.Path, default=ROOT / '.agent-output/nearby-pair')
    a = ap.parse_args()
    tools, jar = a.sdk / 'build-tools/36.1.0', a.sdk / 'platforms/android-37.0/android.jar'
    key = pathlib.Path.home() / '.android/debug.keystore'
    out = a.out.resolve(); shutil.rmtree(out, ignore_errors=True)
    classes, dex = out / 'classes', out / 'dex'; classes.mkdir(parents=True); dex.mkdir()
    jvm = out / 'jvm'; jvm.mkdir()
    run([a.java / 'javac', '--release', '17', '-encoding', 'UTF-8', '-d', jvm, HERE / 'src/network/awai/nearbypair/PairSession.java', HERE / 'test/PairSessionTest.java'])
    run([a.java / 'java', '-cp', jvm, 'network.awai.nearbypair.PairSessionTest'])
    (out / 'AndroidManifest.xml').write_text(MANIFEST)
    run([tools / 'aapt2', 'link', '-o', out / 'resources.apk', '--manifest', out / 'AndroidManifest.xml', '-I', jar])
    run([a.java / 'javac', '--release', '17', '-encoding', 'UTF-8', '-cp', jar, '-d', classes, *(HERE / 'src').rglob('*.java')])
    run([tools / 'd8', '--min-api', '37', '--lib', jar, '--output', dex, *classes.rglob('*.class')])
    unsigned = out / 'unsigned.apk'; shutil.copyfile(out / 'resources.apk', unsigned)
    with zipfile.ZipFile(unsigned, 'a', compression=zipfile.ZIP_DEFLATED) as z:
        for f in dex.glob('*.dex'): z.write(f, f.name)
    run([tools / 'zipalign', '-f', '4', unsigned, out / 'aligned.apk'])
    run([tools / 'apksigner', 'sign', '--ks', key, '--ks-key-alias', 'androiddebugkey', '--ks-pass', 'pass:android', '--key-pass', 'pass:android', '--out', out / 'nearby-pair.apk', out / 'aligned.apk'])
    print(out / 'nearby-pair.apk')

if __name__ == '__main__':
    main()
