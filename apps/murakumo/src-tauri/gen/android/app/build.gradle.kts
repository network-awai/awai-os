import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

// Use the same local request presentation as Home without linking any launcher code.
val reviewGenDir = file("build/generated/source/manimaniReview")
val syncManimaniReview = tasks.register<Sync>("syncManimaniReview") {
    from(file("../../../../../../android/home/src"))
    include("network/awai/review/ManimaniReview.java", "network/awai/review/ManimaniTemplates.java")
    into(reviewGenDir)
}

val brokerClientGenDir = file("build/generated/source/brokerClient")
val syncBrokerClientSources = tasks.register<Sync>("syncBrokerClientSources") {
    from(file("../../../../../../packages/awai-inference-broker/android/src"))
    include(
        "network/awai/inference/broker/BrokerJson.java",
        "network/awai/inference/broker/BrokerTrustState.java",
        "network/awai/inference/broker/CallerIdentity.java",
        "network/awai/inference/broker/InferenceError.java",
        "network/awai/inference/broker/InferenceErrorCode.java",
        "network/awai/inference/broker/InferenceOperation.java",
        "network/awai/inference/broker/InferenceRequest.java",
        "network/awai/inference/broker/InferenceResponse.java",
        "network/awai/inference/broker/SignerPinConfig.java",
        "network/awai/inference/broker/SigningCertValidator.java",
        "network/awai/inference/broker/android/AwaiInferenceBrokerClient.java"
    )
    into(brokerClientGenDir)
}

val awaiDevQaSignerSha256 = "1c73b625bebc3e897b27d74e32813c12c34628288f037eed59ec6120d6f65061"
val awaiReleaseSignerSha256Raw = providers.gradleProperty("awaiBrokerSignerSha256")
    .orElse(providers.environmentVariable("AWAI_BROKER_SIGNER_SHA256"))
    .orElse(providers.gradleProperty("awaiReleaseSignerSha256"))
    .orElse(providers.environmentVariable("AWAI_RELEASE_SIGNER_SHA256"))
    .orElse("")
    .get()
    .trim().replace(":", "").lowercase()
val awaiReleaseSignerSha256Regex = Regex("^[0-9a-f]{64}$")
val awaiReleaseSignerPinValid =
    awaiReleaseSignerSha256Regex.matches(awaiReleaseSignerSha256Raw) &&
        awaiReleaseSignerSha256Raw != awaiDevQaSignerSha256 &&
        awaiReleaseSignerSha256Raw != "0".repeat(64) &&
        awaiReleaseSignerSha256Raw != "f".repeat(64)
val awaiReleaseSignerSha256Injected = if (awaiReleaseSignerPinValid) awaiReleaseSignerSha256Raw else ""

val awaiDebugBrokerSignerSha256Raw = providers.gradleProperty("awaiDebugBrokerSignerSha256")
    .orElse(providers.environmentVariable("AWAI_DEBUG_BROKER_SIGNER_SHA256"))
    .orElse(awaiDevQaSignerSha256)
    .get()
    .trim().replace(":", "").lowercase()
val awaiDebugBrokerSignerSha256Injected =
    if (awaiReleaseSignerSha256Regex.matches(awaiDebugBrokerSignerSha256Raw) &&
        awaiDebugBrokerSignerSha256Raw != "0".repeat(64) &&
        awaiDebugBrokerSignerSha256Raw != "f".repeat(64)
    ) awaiDebugBrokerSignerSha256Raw else ""

abstract class VerifyReleaseBrokerSignerPinTask : DefaultTask() {
    @get:Input
    abstract val pinValid: Property<Boolean>

    @TaskAction
    fun verify() {
        if (!pinValid.get()) {
            throw GradleException(
                "AWAI_BROKER_SIGNER_SHA256 (-PawaiBrokerSignerSha256) or AWAI_RELEASE_SIGNER_SHA256 (-PawaiReleaseSignerSha256) must be a valid 64-hex independent Broker publisher certificate SHA-256 (empty, malformed, placeholder, and dev-QA debug pins are refused fail-closed for release builds)."
            )
        }
    }
}

val verifyReleaseBrokerSignerPin = tasks.register<VerifyReleaseBrokerSignerPinTask>("verifyReleaseBrokerSignerPin") {
    pinValid.set(awaiReleaseSignerPinValid)
}

android {
    compileSdk = 37
    ndkVersion = "27.0.12077973"
    namespace = "network.awai.murakumo"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "network.awai.murakumo"
        minSdk = 35
        targetSdk = 37
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")
    }
    sourceSets.getByName("main").java.srcDir("../../../../../../packages/awai-system-bars/android")
    sourceSets.getByName("main").aidl.srcDir("../../../../../../packages/awai-inference-broker/android/aidl")
    sourceSets.getByName("main").java.srcDir(brokerClientGenDir)
    sourceSets.getByName("main").java.srcDir(reviewGenDir)
    buildTypes {
        getByName("debug") {
            manifestPlaceholders["usesCleartextTraffic"] = "false"
            buildConfigField("String", "AWAI_BROKER_BUILD_PROFILE", "\"dev-qa\"")
            buildConfigField("String", "AWAI_BROKER_SIGNER_SHA256", "\"$awaiDebugBrokerSignerSha256Injected\"")
            isDebuggable = true
            isJniDebuggable = false
            isMinifyEnabled = false

        }
        getByName("release") {
            buildConfigField("String", "AWAI_BROKER_BUILD_PROFILE", "\"release\"")
            buildConfigField("String", "AWAI_BROKER_SIGNER_SHA256", "\"$awaiReleaseSignerSha256Injected\"")
            optimization {
               enable = true
            }
            proguardFiles(
                *fileTree(".") {
                  include("**/*.pro")
                  exclude("build/**")
                }.files.toTypedArray()
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
    buildFeatures {
        buildConfig = true
        aidl = true
    }
    // The text engine's libraries are already stripped by scripts/build-native.py and pinned by
    // SHA-256 in native-pins.json. Package them unchanged, so the APK carries the pinned bytes
    // (scripts/verify-native-pins.py --apk).
    packaging {
        jniLibs {
            keepDebugSymbols += listOf("**/libawai_llama.so", "**/libllama.so", "**/libggml.so", "**/libggml-base.so", "**/libggml-cpu.so", "**/libggml-cpu-fast.so", "**/libc++_shared.so")
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

tasks.matching { it.name.startsWith("compile") && (it.name.endsWith("JavaWithJavac") || it.name.endsWith("Kotlin")) }.configureEach {
    dependsOn(syncBrokerClientSources, syncManimaniReview)
}
tasks.matching { it.name.contains("Release") && (it.name.startsWith("compile") || it.name.startsWith("assemble") || it.name.startsWith("bundle")) }.configureEach {
    dependsOn(verifyReleaseBrokerSignerPin)
}

apply(from = file("tauri.build.gradle.kts"))
