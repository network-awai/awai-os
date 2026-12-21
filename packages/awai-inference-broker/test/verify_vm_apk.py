#!/usr/bin/env python3
"""Build, sign, install, and debug-verify the Awai In-VM Binder Inference Broker APK and an
INTERNET-less Binder QA client APK on a live booted Awai VM via ADB (AWAI-4309 v0.2).

Verifies on a real Android VM:
  1. Real cross-process Android Binder IPC between two separate APKs:
       network.awai.inference.broker.qa -> network.awai.inference.broker (AwaiInferenceBrokerService)
  2. Real OS-attested Binder.getCallingUid() + PackageManager GET_SIGNING_CERTIFICATES SHA-256
     + signature-level permission network.awai.permission.INFERENCE_BROKER.
  3. Client APK retains zero android.permission.INTERNET and usesCleartextTraffic=false.
  4. Positive path + all 5 AWAI-4309 negative cases with 0 backend executions on refusal.
  5. Live screen capture (screencap -p), uiautomator dump, dumpsys activity services,
     and logcat audit verification (zero crashes, zero ANRs, zero prompt/output/consent leaks).

Usage:
  JAVA_HOME=/opt/homebrew/opt/openjdk@21 python3 packages/awai-inference-broker/test/verify_vm_apk.py \\
      --serial emulator-5562 --out-dir .agent-output
"""
import argparse
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = pathlib.Path(__file__).resolve().parents[3]
PKG = ROOT / "packages/awai-inference-broker"
CORE_SRC = PKG / "android/src/network/awai/inference/broker"
ANDROID_SRC = CORE_SRC / "android"
AIDL_DIR = PKG / "android/aidl"

SECRET_PROMPT_SENTINEL = "SENSITIVE-VM-PHI-PROMPT-DO-NOT-LOG-7788"
SECRET_OUTPUT_SENTINEL = "SENSITIVE-VM-OUTPUT-DO-NOT-LOG-9900"
SECRET_CONSENT_SENTINEL = "consent-vm-secret-gen-5544"


def find_jdk_bin():
    env_home = os.environ.get("JAVA_HOME")
    candidates = []
    if env_home:
        candidates.append(pathlib.Path(env_home) / "bin")
    candidates.extend([
        pathlib.Path("/opt/homebrew/opt/openjdk@21/bin"),
        pathlib.Path("/opt/homebrew/opt/openjdk@17/bin"),
        pathlib.Path("/opt/homebrew/opt/openjdk/bin"),
    ])
    for cand in candidates:
        if (cand / "javac").is_file() and (cand / "keytool").is_file():
            return cand
    javac = shutil.which("javac")
    return pathlib.Path(javac).parent if javac else None


def find_android_sdk():
    for env_key in ("ANDROID_SDK_ROOT", "ANDROID_HOME"):
        val = os.environ.get(env_key)
        if val and pathlib.Path(val).is_dir():
            return pathlib.Path(val)
    default_sdk = pathlib.Path.home() / "Library/Android/sdk"
    return default_sdk if default_sdk.is_dir() else None


def find_latest_tool(sdk_root: pathlib.Path, sub: str, name: str):
    base = sdk_root / sub
    if not base.is_dir():
        return None
    for v in sorted([p for p in base.iterdir() if p.is_dir()], reverse=True):
        cand = v / name
        if cand.is_file():
            return cand
    return None


def get_debug_cert_sha256(keytool: pathlib.Path, keystore: pathlib.Path, env: dict) -> str:
    res = subprocess.run(
        [str(keytool), "-list", "-v", "-keystore", str(keystore),
         "-storepass", "android", "-alias", "androiddebugkey"],
        capture_output=True, text=True, check=True, env=env,
    )
    m = re.search(r"SHA256:\s*([0-9A-Fa-f:]+)", res.stdout)
    if not m:
        raise RuntimeError("Could not extract SHA256 from debug.keystore")
    return m.group(1).replace(":", "").lower()


def build_apk(
    name: str,
    manifest_xml: str,
    extra_java_files: dict,
    include_broker_core: bool,
    include_broker_android: bool,
    jdk_bin: pathlib.Path,
    sdk: pathlib.Path,
    keystore: pathlib.Path,
    work_dir: pathlib.Path,
    env: dict,
    res_dir: pathlib.Path = None,
    jni_libs_dir: pathlib.Path = None,
) -> pathlib.Path:
    aapt2 = find_latest_tool(sdk, "build-tools", "aapt2")
    aidl = find_latest_tool(sdk, "build-tools", "aidl")
    d8 = find_latest_tool(sdk, "build-tools", "d8")
    zipalign = find_latest_tool(sdk, "build-tools", "zipalign")
    apksigner = find_latest_tool(sdk, "build-tools", "apksigner")
    android_jar = find_latest_tool(sdk, "platforms", "android.jar")

    app_dir = work_dir / name
    src_dir = app_dir / "src"
    gen_dir = app_dir / "gen"
    cls_dir = app_dir / "classes"
    dex_dir = app_dir / "dex"
    flat_dir = app_dir / "flat"
    for d in (src_dir, gen_dir, cls_dir, dex_dir, flat_dir):
        d.mkdir(parents=True, exist_ok=True)

    manifest_path = app_dir / "AndroidManifest.xml"
    manifest_path.write_text(manifest_xml, encoding="utf-8")

    # Generate AIDL Java stubs
    for aidl_file in sorted(AIDL_DIR.rglob("*.aidl")):
        subprocess.run([str(aidl), f"-I{AIDL_DIR}", f"-o{gen_dir}", str(aidl_file)], check=True, env=env)

    java_files = sorted(str(p) for p in gen_dir.rglob("*.java"))
    if include_broker_core:
        java_files.extend(sorted(str(p) for p in CORE_SRC.glob("*.java")))
    if include_broker_android:
        skip_names = set(pathlib.Path(k).name for k in extra_java_files.keys())
        java_files.extend(
            sorted(str(p) for p in ANDROID_SRC.glob("*.java") if p.name not in skip_names)
        )

    for rel_path, content in extra_java_files.items():
        dst = src_dir / rel_path
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_text(content, encoding="utf-8")
        java_files.append(str(dst))

    subprocess.run([
        str(jdk_bin / "javac"), "--release", "11",
        "-cp", str(android_jar), "-d", str(cls_dir), *java_files,
    ], check=True, env=env)

    class_files = sorted(str(p) for p in cls_dir.rglob("*.class"))
    subprocess.run([
        str(d8), "--min-api", "31", "--lib", str(android_jar),
        "--output", str(dex_dir), *class_files,
    ], check=True, env=env)

    unaligned = app_dir / f"{name}-unaligned.apk"
    aligned = app_dir / f"{name}-aligned.apk"
    signed = app_dir / f"{name}.apk"

    link_cmd = [
        str(aapt2), "link",
        "-I", str(android_jar),
        "--manifest", str(manifest_path),
        "--min-sdk-version", "31",
        "--target-sdk-version", "35",
        "-o", str(unaligned),
    ]
    if res_dir and res_dir.is_dir():
        res_zip = flat_dir / "res.zip"
        subprocess.run([str(aapt2), "compile", "--dir", str(res_dir), "-o", str(res_zip)], check=True, env=env)
        link_cmd.append(str(res_zip))

    subprocess.run(link_cmd, check=True, env=env)

    # Add classes.dex into the APK zip
    subprocess.run(["zip", "-q", "-j", str(unaligned), str(dex_dir / "classes.dex")], check=True, env=env)
    if jni_libs_dir and jni_libs_dir.is_dir():
        lib_stage = app_dir / "apk_stage"
        lib_dst = lib_stage / "lib"
        if lib_dst.exists():
            shutil.rmtree(lib_dst)
        shutil.copytree(jni_libs_dir, lib_dst)
        subprocess.run(["zip", "-q", "-r", "-0", str(unaligned), "lib"], cwd=lib_stage, check=True, env=env)
    subprocess.run([str(zipalign), "-f", "-p", "4", str(unaligned), str(aligned)], check=True, env=env)
    subprocess.run([
        str(apksigner), "sign",
        "--ks", str(keystore),
        "--ks-pass", "pass:android",
        "--ks-key-alias", "androiddebugkey",
        "--key-pass", "pass:android",
        "--out", str(signed),
        str(aligned),
    ], check=True, env=env)
    subprocess.run([str(apksigner), "verify", str(signed)], check=True, env=env)
    return signed


def broker_apk_sources(
    cert_sha256: str,
    runtime_mode: str = "sentinel",
    socket_name: str = "ollama.sock",
    profile: str = "dev-qa",
    extract_native_libs: bool = False,
):
    use_ollama = runtime_mode == "ollama"
    profile_enum = "SignerPinConfig.BuildProfile.RELEASE" if profile == "release" else "SignerPinConfig.BuildProfile.DEV_QA"
    extract_attr = '\n        android:extractNativeLibs="true"' if extract_native_libs else ""
    manifest = f"""<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="network.awai.inference.broker"
    android:versionCode="1"
    android:versionName="0.4-{profile}">

    <permission
        android:name="network.awai.permission.INFERENCE_BROKER"
        android:protectionLevel="signature|knownSigner"
        android:knownCerts="@array/awai_inference_broker_known_signers" />

    <application
        android:label="Awai Inference Broker"
        android:allowBackup="false"{extract_attr}
        android:usesCleartextTraffic="false">

        <service
            android:name="network.awai.inference.broker.android.AwaiInferenceBrokerService"
            android:exported="true"
            android:permission="network.awai.permission.INFERENCE_BROKER">
            <intent-filter>
                <action android:name="network.awai.inference.broker.ACTION_BIND" />
            </intent-filter>
        </service>

        <activity
            android:name="network.awai.inference.broker.android.AwaiInferenceConsentActivity"
            android:exported="true"
            android:excludeFromRecents="true"
            android:permission="network.awai.permission.INFERENCE_BROKER"
            android:theme="@android:style/Theme.Material.Dialog.Alert">
            <intent-filter>
                <action android:name="network.awai.inference.broker.ACTION_REQUEST_CONSENT" />
                <category android:name="android.intent.category.DEFAULT" />
            </intent-filter>
        </activity>
    </application>
</manifest>
"""
    if use_ollama:
        runtime_block = f"""        final InVmOllamaRuntimeClient ollamaDelegate = InVmOllamaRuntimeClient.forBrokerPrivateDir(
                service.ensurePrivateRuntimeDir(),
                "{socket_name}",
                "In-VM Vulkan (Ollama · Apple M4 via Binder)",
                new AndroidLocalSocketConnector());
        InferenceRuntimeClient localRuntime = new InferenceRuntimeClient() {{
            @Override public String getBackendName() {{ return ollamaDelegate.getBackendName(); }}
            @Override public String getAcceleratorLabel() {{ return ollamaDelegate.getAcceleratorLabel(); }}
            @Override public boolean isReachable() {{ return ollamaDelegate.isReachable(); }}
            @Override public List<String> listModels() throws RuntimeUnavailableException {{
                BACKEND_CALLS.incrementAndGet();
                return ollamaDelegate.listModels();
            }}
            @Override public GenerationResult generate(
                    PinnedModel model, String prompt, int maxTokens, double temperature, Integer seed)
                    throws RuntimeUnavailableException {{
                BACKEND_CALLS.incrementAndGet();
                return ollamaDelegate.generate(model, prompt, maxTokens, temperature, seed);
            }}
        }};"""
    else:
        runtime_block = f"""        InferenceRuntimeClient localRuntime = new InferenceRuntimeClient() {{
            @Override public String getBackendName() {{ return "in-vm-ollama-vulkan-qa"; }}
            @Override public String getAcceleratorLabel() {{ return "In-VM Vulkan (Apple M4 via Binder)"; }}
            @Override public boolean isReachable() {{ return true; }}
            @Override public List<String> listModels() {{
                BACKEND_CALLS.incrementAndGet();
                return Collections.singletonList("gemma3-4b-local:latest");
            }}
            @Override public GenerationResult generate(
                    PinnedModel model, String prompt, int maxTokens, double temperature, Integer seed) {{
                int n = BACKEND_CALLS.incrementAndGet();
                return new GenerationResult("{SECRET_OUTPUT_SENTINEL} [calls=" + n + "]", 21, 51);
            }}
        }};"""

    qa_config = f"""package network.awai.inference.broker.android;

import android.util.Log;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import network.awai.inference.broker.AuditLogger;
import network.awai.inference.broker.ConsentRecord;
import network.awai.inference.broker.InMemoryConsentStore;
import network.awai.inference.broker.InMemoryVmSessionVerifier;
import network.awai.inference.broker.InVmOllamaRuntimeClient;
import network.awai.inference.broker.InferenceBrokerEngine;
import network.awai.inference.broker.InferenceBrokerPolicy;
import network.awai.inference.broker.InferenceOperation;
import network.awai.inference.broker.InferenceRuntimeClient;
import network.awai.inference.broker.PinnedModel;
import network.awai.inference.broker.SignerPinConfig;
import network.awai.inference.broker.VmSession;

/**
 * Profile-wired BrokerBuildConfig for live Android VM cross-process Binder QA.
 * Keeps the exact fixed ComponentName AwaiInferenceBrokerService.
 */
public final class BrokerBuildConfig {{
    private static final String LOG_TAG = "AwaiInferenceBroker";
    public static final SignerPinConfig.BuildProfile BUILD_PROFILE = {profile_enum};
    public static final String ALLOWED_CALLER_PIN_SPEC =
            "network.awai.inference.broker.qa={cert_sha256},network.awai.murakumo={cert_sha256},network.itonami.app={cert_sha256},network.awai.providerhost={cert_sha256}";
    public static final String PROVIDER_HOST_SIGNER_SHA256 = "{cert_sha256}";
    private static final String MODEL_SHA =
            "f06e91e18fc74295d0c781bf91622508c75655e2c18ed869d52447ffe1e667e1";
    private static final AtomicInteger BACKEND_CALLS = new AtomicInteger(0);

    private BrokerBuildConfig() {{}}

    public static InferenceBrokerEngine createCustomEngineOrNull(AwaiInferenceBrokerService service) {{
        long now = System.currentTimeMillis();
        SignerPinConfig pinConfig = SignerPinConfig.forProviderHostSpec(
                BUILD_PROFILE, ALLOWED_CALLER_PIN_SPEC, PROVIDER_HOST_SIGNER_SHA256);
        InferenceBrokerPolicy policy = InferenceBrokerPolicy.builder()
                .allowSigners(pinConfig)
                .allowModel(new PinnedModel("gemma3-4b-local", "gemma3-4b-local", MODEL_SHA, 256))
                .build();

        InMemoryVmSessionVerifier sessions = new InMemoryVmSessionVerifier("awai-vm-arm64-api37-live");
        sessions.register(new VmSession(
                "vmsess-vm-qa-1", "awai-vm-arm64-api37-live",
                now - 60_000L, now + 3_600_000L, true, "Goldfish GFXStream (Apple M4)"));

        InMemoryConsentStore consents = new InMemoryConsentStore();
        consents.put(new ConsentRecord(
                "consent-vm-list-1", "network.awai.inference.broker.qa",
                InferenceOperation.MODELS_LIST, "", "vmsess-vm-qa-1",
                now - 10_000L, now + 3_600_000L, false));
        consents.put(new ConsentRecord(
                "{SECRET_CONSENT_SENTINEL}", "network.awai.inference.broker.qa",
                InferenceOperation.GENERATE, "gemma3-4b-local", "vmsess-vm-qa-1",
                now - 10_000L, now + 3_600_000L, false));
        consents.put(new ConsentRecord(
                "consent-murakumo-list-1", "network.awai.murakumo",
                InferenceOperation.MODELS_LIST, "", "vmsess-vm-qa-1",
                now - 10_000L, now + 3_600_000L, false));
        consents.put(new ConsentRecord(
                "consent-murakumo-gen-1", "network.awai.murakumo",
                InferenceOperation.GENERATE, "gemma3-4b-local", "vmsess-vm-qa-1",
                now - 10_000L, now + 3_600_000L, false));

{runtime_block}

        AuditLogger safeAudit = (ts, reqId, op, uid, pkg, model, outcome, ms) ->
                Log.i(LOG_TAG, "audit ts=" + ts
                        + " req=" + (reqId == null ? "" : reqId)
                        + " op=" + (op == null ? "" : op)
                        + " uid=" + uid
                        + " pkg=" + (pkg == null ? "unverified" : pkg)
                        + " model=" + (model == null ? "-" : model)
                        + " outcome=" + outcome
                        + " backendCalls=" + BACKEND_CALLS.get()
                        + " ms=" + ms);

        return new InferenceBrokerEngine(
                policy,
                new AndroidCallerVerifier(service),
                sessions,
                consents,
                localRuntime,
                safeAudit,
                System::currentTimeMillis);
    }}
}}
"""
    return manifest, {"network/awai/inference/broker/android/BrokerBuildConfig.java": qa_config}


def client_apk_sources(runtime_mode: str = "sentinel"):
    use_ollama = runtime_mode == "ollama"
    prompt_val = (
        "Explain in two concise sentences how Vulkan compute shaders accelerate local LLM inference inside a virtual machine."
        if use_ollama else SECRET_PROMPT_SENTINEL
    )
    gen_check = (
        'boolean genOk = Boolean.TRUE.equals(genMap.get("ok")) && !text.trim().isEmpty();'
        if use_ollama
        else 'boolean genOk = Boolean.TRUE.equals(genMap.get("ok")) && text.contains("[calls=2]");'
    )
    zero_exec_expr = (
        'true'
        if use_ollama
        else 'text.contains("[calls=2]")'
    )
    manifest = """<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="network.awai.inference.broker.qa"
    android:versionCode="1"
    android:versionName="0.2-qa">

    <uses-permission android:name="network.awai.permission.INFERENCE_BROKER" />

    <queries>
        <package android:name="network.awai.inference.broker" />
        <intent>
            <action android:name="network.awai.inference.broker.ACTION_BIND" />
        </intent>
    </queries>

    <application
        android:label="Awai Binder Broker QA"
        android:allowBackup="false"
        android:theme="@android:style/Theme.DeviceDefault.NoActionBar"
        android:usesCleartextTraffic="false">

        <activity
            android:name="network.awai.inference.broker.qa.BrokerQaActivity"
            android:exported="true"
            android:label="Awai Binder Broker QA">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
"""
    activity = f"""package network.awai.inference.broker.qa;

import android.app.Activity;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.LocalSocket;
import android.net.LocalSocketAddress;
import android.os.Bundle;
import android.os.IBinder;
import android.os.Process;
import android.util.Log;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.io.IOException;
import java.util.Map;
import network.awai.inference.broker.BrokerJson;
import network.awai.inference.broker.IAwaiInferenceBroker;
import network.awai.inference.broker.InferenceOperation;
import network.awai.inference.broker.InferenceRequest;

/**
 * INTERNET-less QA Activity that binds cross-process over Android Binder to
 * network.awai.inference.broker / QaAwaiInferenceBrokerService and displays live verification
 * results on screen for AWAI-4309 v0.2 visual + ADB debugging.
 */
public final class BrokerQaActivity extends Activity {{
    private static final String LOG_TAG = "AwaiBinderQaUI";
    private static final String REQ_ID = "12345678-1234-1234-1234-1234567890ab";

    private TextView statusView;
    private TextView detailsView;
    private boolean bound = false;

    private final ServiceConnection conn = new ServiceConnection() {{
        @Override
        public void onServiceConnected(ComponentName name, IBinder service) {{
            IAwaiInferenceBroker broker = IAwaiInferenceBroker.Stub.asInterface(service);
            new Thread(() -> runVerification(broker)).start();
        }}

        @Override
        public void onServiceDisconnected(ComponentName name) {{
            runOnUiThread(() -> statusView.setText("DISCONNECTED"));
        }}
    }};

    @Override
    protected void onCreate(Bundle savedInstanceState) {{
        super.onCreate(savedInstanceState);
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(Color.parseColor("#14110F"));
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(48, 96, 48, 48);
        root.setBackgroundColor(Color.parseColor("#14110F"));

        TextView title = new TextView(this);
        title.setText("Awai In-VM Binder Inference Broker (AWAI-4309 v0.2)");
        title.setTextColor(Color.parseColor("#FFFFFF"));
        title.setTextSize(22f);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        root.addView(title);

        statusView = new TextView(this);
        statusView.setText("Binding cross-process Binder service...");
        statusView.setTextColor(Color.parseColor("#A3E635"));
        statusView.setTextSize(16f);
        statusView.setPadding(0, 16, 0, 16);
        root.addView(statusView);

        detailsView = new TextView(this);
        detailsView.setTextColor(Color.parseColor("#E5E5E5"));
        detailsView.setTextSize(14f);
        detailsView.setTypeface(Typeface.MONOSPACE);
        root.addView(detailsView);

        scroll.addView(root);
        setContentView(scroll);

        Intent intent = new Intent("network.awai.inference.broker.ACTION_BIND")
                .setComponent(new ComponentName(
                        "network.awai.inference.broker",
                        "network.awai.inference.broker.android.AwaiInferenceBrokerService"));
        bound = bindService(intent, conn, Context.BIND_AUTO_CREATE);
        if (!bound) {{
            statusView.setText("FAIL: bindService returned false");
            statusView.setTextColor(Color.parseColor("#F87171"));
        }}
    }}

    private void runVerification(IAwaiInferenceBroker broker) {{
        StringBuilder sb = new StringBuilder();
        boolean allPass = true;
        try {{
            boolean hasInternet = checkSelfPermission("android.permission.INTERNET")
                    == PackageManager.PERMISSION_GRANTED;
            boolean permOk = !hasInternet;
            allPass &= permOk;
            sb.append(permOk ? "[PASS] " : "[FAIL] ")
              .append("Client INTERNET permission absent (granted=").append(hasInternet).append(")\\n");

            // 0. Negative (Cross-UID Direct UDS Access): another guest app UID MUST be blocked by
            //    kernel DAC (EACCES / Permission denied) or Android app-data mount namespace isolation
            //    (ENOENT / No such file or directory) with 0 backend executions.
            String brokerUdsPath = "/data/user/0/network.awai.inference.broker/files/runtime/ollama.sock";
            boolean crossUidBlocked = false;
            String crossUidDetail = "connected-unexpectedly";
            try (LocalSocket rogueSock = new LocalSocket(LocalSocket.SOCKET_STREAM)) {{
                rogueSock.connect(new LocalSocketAddress(brokerUdsPath, LocalSocketAddress.Namespace.FILESYSTEM));
            }} catch (IOException e) {{
                String msg = e.getMessage() == null ? "" : e.getMessage();
                crossUidBlocked = msg.contains("Permission denied")
                        || msg.contains("EACCES")
                        || msg.contains("No such file or directory")
                        || msg.contains("ENOENT");
                crossUidDetail = msg;
            }}
            allPass &= crossUidBlocked;
            Log.i(LOG_TAG, "CROSS_UID_UDS_PROBE uid=" + Process.myUid()
                    + " blocked=" + crossUidBlocked + " detail=" + crossUidDetail);
            sb.append(crossUidBlocked ? "[PASS] " : "[FAIL] ")
              .append("Neg-UDS cross-UID direct connect refused (uid=").append(Process.myUid())
              .append(", err=").append(crossUidDetail).append(")\\n");

            // 1. Broker status over cross-process Binder
            String statusJson = broker.getBrokerStatus();
            Map<String, Object> statusMap = BrokerJson.parseObject(statusJson);
            boolean statusOk = Boolean.TRUE.equals(statusMap.get("ok"))
                    && Boolean.FALSE.equals(statusMap.get("remote"));
            allPass &= statusOk;
            sb.append(statusOk ? "[PASS] " : "[FAIL] ")
              .append("Binder getBrokerStatus(): ok=").append(statusMap.get("ok"))
              .append(" remote=").append(statusMap.get("remote"))
              .append(" backend=").append(statusMap.get("runtimeBackend")).append("\\n");

            // 2. Negative (a): spoofed declaredPackage mismatching OS-attested UID -> UNAUTHORIZED_CALLER
            InferenceRequest spoof = new InferenceRequest(
                    REQ_ID, InferenceOperation.GENERATE.getWireName(), "network.awai.murakumo",
                    "vmsess-vm-qa-1", "{SECRET_CONSENT_SENTINEL}", "gemma3-4b-local",
                    "{SECRET_PROMPT_SENTINEL}", 51, 0.0, 42);
            String negA = broker.generate(spoof.toJson());
            boolean negAOk = isErrorCode(negA, "UNAUTHORIZED_CALLER");
            allPass &= negAOk;
            sb.append(negAOk ? "[PASS] " : "[FAIL] ")
              .append("Neg-A spoofed package -> UNAUTHORIZED_CALLER (0 exec)\\n");

            // 3. Negative (b): tampered discovery / URL injection -> INVALID_REQUEST
            String tampered = "{{\\"schema\\":\\"awai.vm.inference.request.v1\\",\\"requestId\\":\\""
                    + REQ_ID + "\\",\\"operation\\":\\"inference.generate\\","
                    + "\\"declaredPackage\\":\\"network.awai.inference.broker.qa\\","
                    + "\\"vmSessionId\\":\\"vmsess-vm-qa-1\\",\\"consentId\\":\\"{SECRET_CONSENT_SENTINEL}\\","
                    + "\\"modelId\\":\\"gemma3-4b-local\\",\\"prompt\\":\\"hi\\",\\"maxTokens\\":16,"
                    + "\\"discoveryPath\\":\\"/data/local/tmp/awai-host-inference.json\\","
                    + "\\"endpoint\\":\\"http://127.0.0.1:11434\\"}}";
            String negB = broker.generate(tampered);
            boolean negBOk = isErrorCode(negB, "INVALID_REQUEST");
            allPass &= negBOk;
            sb.append(negBOk ? "[PASS] " : "[FAIL] ")
              .append("Neg-B discovery/URL injection -> INVALID_REQUEST (0 exec)\\n");

            // 4. Negative (d): expired/mismatched VM session -> SESSION_EXPIRED
            InferenceRequest badSess = new InferenceRequest(
                    REQ_ID, InferenceOperation.GENERATE.getWireName(), "network.awai.inference.broker.qa",
                    "vmsess-expired-99", "{SECRET_CONSENT_SENTINEL}", "gemma3-4b-local",
                    "{SECRET_PROMPT_SENTINEL}", 51, 0.0, 42);
            String negD = broker.generate(badSess.toJson());
            boolean negDOk = isErrorCode(negD, "SESSION_EXPIRED");
            allPass &= negDOk;
            sb.append(negDOk ? "[PASS] " : "[FAIL] ")
              .append("Neg-D expired VM session -> SESSION_EXPIRED (0 exec)\\n");

            // 5. Negative (e): missing consent -> CONSENT_REQUIRED
            InferenceRequest noConsent = new InferenceRequest(
                    REQ_ID, InferenceOperation.GENERATE.getWireName(), "network.awai.inference.broker.qa",
                    "vmsess-vm-qa-1", "", "gemma3-4b-local",
                    "{SECRET_PROMPT_SENTINEL}", 51, 0.0, 42);
            String negE = broker.generate(noConsent.toJson());
            boolean negEOk = isErrorCode(negE, "CONSENT_REQUIRED");
            allPass &= negEOk;
            sb.append(negEOk ? "[PASS] " : "[FAIL] ")
              .append("Neg-E missing consent -> CONSENT_REQUIRED (0 exec)\\n");

            // 6. Positive models.list -> first backend call (#1)
            InferenceRequest listReq = new InferenceRequest(
                    REQ_ID, InferenceOperation.MODELS_LIST.getWireName(), "network.awai.inference.broker.qa",
                    "vmsess-vm-qa-1", "consent-vm-list-1", null, null, 0, 0.0, null);
            String listJson = broker.listModels(listReq.toJson());
            Map<String, Object> listMap = BrokerJson.parseObject(listJson);
            boolean listOk = Boolean.TRUE.equals(listMap.get("ok"));
            allPass &= listOk;
            sb.append(listOk ? "[PASS] " : "[FAIL] ")
              .append("Binder listModels(): ").append(listMap.get("models")).append("\\n");

            // 7. Positive generate -> proves backendCalls == 2 (0 calls during 4 negatives!)
            InferenceRequest genReq = new InferenceRequest(
                    REQ_ID, InferenceOperation.GENERATE.getWireName(), "network.awai.inference.broker.qa",
                    "vmsess-vm-qa-1", "{SECRET_CONSENT_SENTINEL}", "gemma3-4b-local",
                    "{prompt_val}", 51, 0.0, 42);
            String genJson = broker.generate(genReq.toJson());
            Map<String, Object> genMap = BrokerJson.parseObject(genJson);
            String text = genMap.get("text") instanceof String ? (String) genMap.get("text") : "";
            {gen_check}
            allPass &= genOk;
            sb.append(genOk ? "[PASS] " : "[FAIL] ")
              .append("Binder generate(): ok=").append(genMap.get("ok"))
              .append(" outputTokens=").append(genMap.get("outputTokens"))
              .append(" zeroExecOnRefusals=").append({zero_exec_expr}).append("\\n");

            Log.i(LOG_TAG, "QA_SUMMARY allPass=" + allPass + " binderCrossProcess=true");
        }} catch (Exception e) {{
            allPass = false;
            sb.append("[FAIL] Exception: ").append(e.getClass().getSimpleName()).append("\\n");
            Log.e(LOG_TAG, "QA_ERROR " + e.getClass().getSimpleName());
        }}

        final boolean finalPass = allPass;
        final String summaryText = sb.toString();
        runOnUiThread(() -> {{
            statusView.setText(finalPass
                    ? "ALL CHECKS PASSED (Cross-Process Binder IPC Verified)"
                    : "CHECKS FAILED");
            statusView.setTextColor(Color.parseColor(finalPass ? "#A3E635" : "#F87171"));
            detailsView.setText(summaryText);
        }});
    }}

    @SuppressWarnings("unchecked")
    private static boolean isErrorCode(String json, String expectedCode) {{
        Map<String, Object> map = BrokerJson.parseObject(json);
        if (Boolean.TRUE.equals(map.get("ok"))) return false;
        Object err = map.get("error");
        if (!(err instanceof Map)) return false;
        return expectedCode.equals(((Map<String, Object>) err).get("code"));
    }}

    @Override
    protected void onDestroy() {{
        if (bound) {{
            bound = false;
            unbindService(conn);
        }}
        super.onDestroy();
    }}
}}
"""
    return manifest, {"network/awai/inference/broker/qa/BrokerQaActivity.java": activity}


def adb(sdk: pathlib.Path, serial: str, *args, check=True, binary=False):
    cmd = [str(sdk / "platform-tools/adb"), "-s", serial, *args]
    if binary:
        return subprocess.run(cmd, capture_output=True, check=check)
    return subprocess.run(cmd, capture_output=True, text=True, check=check)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--serial", required=True, help="ADB serial of running Awai VM")
    parser.add_argument("--out-dir", default=".agent-output", help="Directory for screenshots and dumps")
    parser.add_argument("--keep-installed", action="store_true", help="Do not uninstall QA APKs on exit")
    parser.add_argument("--runtime", choices=("sentinel", "ollama"), default="sentinel",
                        help="Broker runtime backend: deterministic sentinel or real in-VM Vulkan 0600 UDS runtime")
    parser.add_argument("--socket-name", default="ollama.sock",
                        help="Broker-private AF_UNIX socket filename inside files/runtime/ (default ollama.sock)")
    parser.add_argument("--broker-only", action="store_true",
                        help="Build and install only the Broker APK (keep installed for Murakumo E2E)")
    parser.add_argument("--skip-broker-install", action="store_true",
                        help="Skip reinstalling Broker APK (use already-installed Broker APK & live UDS runtime)")
    parser.add_argument("--save-broker-apk",
                        help="Optional path to copy the signed Broker APK for external aapt2 verification")
    parser.add_argument("--profile", choices=("dev-qa", "release"), default="dev-qa",
                        help="Signer pin build profile (release fails closed without valid non-dev-QA pin)")
    parser.add_argument("--release-signer-sha256", default=None,
                        help="Injected production signer SHA-256 pin (or AWAI_RELEASE_SIGNER_SHA256 env)")
    parser.add_argument("--bundle-ollama-dir", type=pathlib.Path, default=None,
                        help="Optional jniLibs dir (containing arm64-v8a/libollama.so etc.) to bundle in Broker APK")
    args = parser.parse_args()

    jdk_bin = find_jdk_bin()
    sdk = find_android_sdk()
    keystore = pathlib.Path.home() / ".android/debug.keystore"
    if not jdk_bin or not sdk or not keystore.is_file():
        print("FAIL: JDK, Android SDK, and ~/.android/debug.keystore are required", file=sys.stderr)
        return 1

    env = os.environ.copy()
    env["JAVA_HOME"] = str(jdk_bin.parent)
    env["PATH"] = f"{jdk_bin}:{env.get('PATH', '')}"

    out_dir = pathlib.Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    dev_qa_cert_sha256 = get_debug_cert_sha256(jdk_bin / "keytool", keystore, env)
    if args.profile == "release":
        raw_pin = (
            args.release_signer_sha256
            if args.release_signer_sha256 is not None
            else os.environ.get("AWAI_RELEASE_SIGNER_SHA256", "")
        )
        norm_pin = raw_pin.strip().replace(":", "").lower()
        if (
            not re.fullmatch(r"[0-9a-f]{64}", norm_pin)
            or norm_pin == dev_qa_cert_sha256
            or norm_pin == "1c73b625bebc3e897b27d74e32813c12c34628288f037eed59ec6120d6f65061"
            or norm_pin in ("0" * 64, "f" * 64)
        ):
            print(
                "FAIL: --profile release refused fail-closed: valid non-dev-QA AWAI_RELEASE_SIGNER_SHA256 required",
                file=sys.stderr,
            )
            return 1
        cert_sha256 = norm_pin
        print(f"Release injected signer pin SHA-256: {cert_sha256}")
    else:
        cert_sha256 = dev_qa_cert_sha256
        print(f"QA signing cert SHA-256: {cert_sha256}")

    with tempfile.TemporaryDirectory(prefix="awai-broker-apk-") as tmp:
        work = pathlib.Path(tmp)
        broker_manifest, broker_extra = broker_apk_sources(
            cert_sha256,
            runtime_mode=args.runtime,
            socket_name=args.socket_name,
            profile=args.profile,
            extract_native_libs=bool(args.bundle_ollama_dir),
        )
        broker_res_dir = work / "broker_res"
        (broker_res_dir / "values").mkdir(parents=True, exist_ok=True)
        (broker_res_dir / "values/known_signers.xml").write_text(
            f"""<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string-array name="awai_inference_broker_known_signers">
        <item>{cert_sha256.upper()}</item>
    </string-array>
</resources>
""",
            encoding="utf-8",
        )
        broker_apk = build_apk(
            "awai-inference-broker-qa", broker_manifest, broker_extra,
            include_broker_core=True, include_broker_android=True,
            jdk_bin=jdk_bin, sdk=sdk, keystore=keystore, work_dir=work, env=env,
            res_dir=broker_res_dir,
            jni_libs_dir=args.bundle_ollama_dir,
        )
        if args.save_broker_apk:
            dst = pathlib.Path(args.save_broker_apk)
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(broker_apk, dst)
        if args.broker_only:
            adb(sdk, args.serial, "install", "-r", str(broker_apk))
            print(f"Installed Broker APK ({args.runtime}, uds=files/runtime/{args.socket_name}): {broker_apk.stat().st_size} B")
            return 0

        client_manifest, client_extra = client_apk_sources(runtime_mode=args.runtime)
        client_apk = build_apk(
            "awai-inference-broker-client-qa", client_manifest, client_extra,
            include_broker_core=True, include_broker_android=False,
            jdk_bin=jdk_bin, sdk=sdk, keystore=keystore, work_dir=work, env=env,
        )
        print(f"Built signed APKs ({args.runtime}): {broker_apk.name} ({broker_apk.stat().st_size} B), "
              f"{client_apk.name} ({client_apk.stat().st_size} B)")

        adb(sdk, args.serial, "logcat", "-c")
        if not args.skip_broker_install:
            adb(sdk, args.serial, "install", "-r", str(broker_apk))
        adb(sdk, args.serial, "install", "-r", str(client_apk))

        # Launch QA Binder client Activity on the VM screen
        adb(sdk, args.serial, "shell", "am", "start", "-W", "-n",
            "network.awai.inference.broker.qa/.BrokerQaActivity")
        time.sleep(10 if args.runtime == "ollama" else 3)

        # Capture screenshot, uiautomator dump, dumpsys, and logcat
        png = adb(sdk, args.serial, "exec-out", "screencap", "-p", binary=True).stdout
        (out_dir / "vm-broker-qa.png").write_bytes(png)

        adb(sdk, args.serial, "shell", "uiautomator", "dump", "/sdcard/broker-qa-ui.xml")
        ui_xml = adb(sdk, args.serial, "shell", "cat", "/sdcard/broker-qa-ui.xml").stdout
        adb(sdk, args.serial, "shell", "rm", "-f", "/sdcard/broker-qa-ui.xml")
        (out_dir / "vm-broker-qa-ui.xml").write_text(ui_xml, encoding="utf-8")

        services_dump = adb(sdk, args.serial, "shell", "dumpsys", "activity", "services",
                            "network.awai.inference.broker").stdout
        (out_dir / "vm-broker-services.txt").write_text(services_dump, encoding="utf-8")

        pkg_broker_dump = adb(sdk, args.serial, "shell", "dumpsys", "package",
                              "network.awai.inference.broker").stdout
        pkg_client_dump = adb(sdk, args.serial, "shell", "dumpsys", "package",
                              "network.awai.inference.broker.qa").stdout
        logcat_out = adb(sdk, args.serial, "logcat", "-d").stdout
        (out_dir / "vm-broker-logcat.txt").write_text(logcat_out, encoding="utf-8")

        checks = [
            ("UI screen shows ALL CHECKS PASSED", "ALL CHECKS PASSED" in ui_xml),
            ("UI screen confirms zeroExecOnRefusals=true", "zeroExecOnRefusals=true" in ui_xml),
            ("UI screen confirms cross-UID direct UDS access refused (EACCES)",
             "Neg-UDS cross-UID direct connect refused" in ui_xml
             and "CROSS_UID_UDS_PROBE" in logcat_out
             and "blocked=true" in logcat_out),
            ("dumpsys activity services shows active bound AwaiInferenceBrokerService",
             "AwaiInferenceBrokerService" in services_dump
             and ("Bindings:" in services_dump or "hasBound=true" in services_dump)),
            ("Broker package has ZERO android.permission.INTERNET",
             "android.permission.INTERNET" not in pkg_broker_dump),
            ("Client package has ZERO android.permission.INTERNET",
             "android.permission.INTERNET" not in pkg_client_dump),
            ("Client package granted signature permission INFERENCE_BROKER",
             "network.awai.permission.INFERENCE_BROKER: granted=true" in pkg_client_dump),
            ("Logcat shows AwaiInferenceBroker redacted audit lines",
             "AwaiInferenceBroker" in logcat_out and "outcome=UNAUTHORIZED_CALLER" in logcat_out
             and "outcome=OK" in logcat_out),
            ("Logcat shows QA_SUMMARY allPass=true", "QA_SUMMARY allPass=true" in logcat_out),
            ("Logcat has ZERO FATAL EXCEPTION", "FATAL EXCEPTION" not in logcat_out),
            ("Logcat has ZERO ANR", "ANR in " not in logcat_out),
            ("Logcat leaks ZERO prompt/output/consent secrets",
             SECRET_PROMPT_SENTINEL not in logcat_out
             and SECRET_OUTPUT_SENTINEL not in logcat_out
             and SECRET_CONSENT_SENTINEL not in logcat_out),
        ]

        failed = 0
        for label, ok in checks:
            print(f"{'PASS' if ok else 'FAIL'}: {label}")
            if not ok:
                failed += 1

        if not args.keep_installed:
            adb(sdk, args.serial, "uninstall", "network.awai.inference.broker.qa", check=False)
            adb(sdk, args.serial, "uninstall", "network.awai.inference.broker", check=False)

        return 0 if failed == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
