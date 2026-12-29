// Reviewed CI images for awai-repo-ci.mts: the allowlist, per-job selection, build contexts,
// and the one Android debug key, made inside an image (AWAI-3834, AWAI-4839).

import { GAD_HOST, q } from "./awai-pr-ci.mts";

/** Reviewed CI images; definitions live in ./ci-images/<name>.Containerfile and are built on gad by `image-build`. */
export const ALLOWED_IMAGE_RE = /^awai-ci-(?:node24|clj24|native|android|rust):\d{8}$/;
/** Extra build contexts on gad, by image: read-only host directories an image copies from. */
export const IMAGE_BUILD_CONTEXTS: Readonly<Record<string, string>> = { "awai-ci-android": "--build-context android-sdk=/home/gad/android-sdk" };
/**
 * One debug key for all Android jobs. Gradle makes a new one in every fresh home, and then two builds of one commit differ in
 * their signature only. It is Android's public debug key by name and password, made on gad once; it signs no release.
 */
export const DEBUG_KEYSTORE = "/home/gad/awai-ci-debug-key/debug.keystore";
export const isAndroidImage = (image: string) => image.startsWith("awai-ci-android:");

/** The gad command that makes DEBUG_KEYSTORE when it is missing; of two at once, the first file stays. */
export function debugKeyCommand(image: string): string {
  const dir = DEBUG_KEYSTORE.slice(0, DEBUG_KEYSTORE.lastIndexOf("/"));
  const make = "keytool -genkeypair -keystore /k/$0 -storetype PKCS12 -alias androiddebugkey -storepass android -keypass android -keyalg RSA -keysize 2048 -validity 10950 -dname 'CN=Android Debug,O=Android,C=US'";
  return `test -s ${q(DEBUG_KEYSTORE)} || { mkdir -p ${q(dir)} && docker run --rm --network none --user ${GAD_HOST.user} --cap-drop ALL --volume ${q(`${dir}:/k:rw`)} ${q(image)} bash -c ${q(make)} new.$$ && mv -n ${q(dir)}/new.$$ ${q(DEBUG_KEYSTORE)}; }`;
}

/** Image one job runs: its own when it names a reviewed one (AWAI-4839), else the spec image. */
export function jobImage(spec: { image: string }, job: { image?: string }): string {
  return job.image ?? spec.image;
}

/** Every image the jobs will run, each once: checked before the first job starts. */
export function runImages(spec: { image: string }, jobs: Array<{ image?: string }>): string[] {
  return [...new Set(jobs.map((job) => jobImage(spec, job)))];
}
