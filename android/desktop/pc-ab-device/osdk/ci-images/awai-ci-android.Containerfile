# awai-ci-android:20261224 — awai-ci-node24 (JDK 21) plus the Android SDK, the NDK and Rust, for debug APKs (AWAI-3834).
# Built on gad: node awai-repo-ci.mts image-build --image awai-ci-android:20261224
# "android-sdk" is gad's installed SDK, passed as a build context; its packages and accepted licence are copied, not downloaded.
FROM awai-ci-node24:20261216
COPY --from=android-sdk licenses /opt/android-sdk/licenses
COPY --from=android-sdk platforms/android-36 /opt/android-sdk/platforms/android-36
# gad's complete Android 37.0 package sits in android-37.0-3; its android-37.0 has no package.xml and Gradle rejects it.
COPY --from=android-sdk platforms/android-37.0-3 /opt/android-sdk/platforms/android-37.0
COPY --from=android-sdk build-tools/36.0.0 /opt/android-sdk/build-tools/36.0.0
COPY --from=android-sdk ndk/27.0.12077973 /opt/android-sdk/ndk/27.0.12077973
ENV RUSTUP_HOME=/opt/rustup PATH=/opt/cargo/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends build-essential \
 && rm -rf /var/lib/apt/lists/* \
 && curl -fsSL --proto =https -o /tmp/rustup-init https://static.rust-lang.org/rustup/archive/1.28.2/x86_64-unknown-linux-gnu/rustup-init \
 && echo "20a06e644b0d9bd2fbdbfd52d42540bdde820ea7df86e92e533c073da0cdd43c  /tmp/rustup-init" | sha256sum -c - \
 && chmod +x /tmp/rustup-init \
 && CARGO_HOME=/opt/cargo /tmp/rustup-init -y --no-modify-path --profile minimal --default-toolchain 1.95.0 --target aarch64-linux-android,armv7-linux-androideabi,i686-linux-android,x86_64-linux-android \
 && rm /tmp/rustup-init && chmod -R a+rX /opt/rustup /opt/cargo
# Downloads of the install phase (Gradle, crates) go to the job's own store, which the steps without network read.
ENV ANDROID_HOME=/opt/android-sdk NDK_HOME=/opt/android-sdk/ndk/27.0.12077973 GRADLE_USER_HOME=/awai-store/gradle CARGO_HOME=/awai-store/cargo
# Java reads its home from /etc/passwd, which is read-only in a job; HOME is the job's own.
ENV ANDROID_USER_HOME=/home/ci/.android JAVA_TOOL_OPTIONS=-Duser.home=/home/ci
RUN grep -q "27.0.12077973" "$NDK_HOME/source.properties" && java -version 2>&1 | grep -q '"21' && rustc --version | grep -q "1.95.0" && test -f "$ANDROID_HOME/platforms/android-37.0/package.xml" && /opt/android-sdk/build-tools/36.0.0/aapt2 version
