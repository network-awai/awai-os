// Placeholder; the Tauri mobile build links this directory as the plugin
// Android project. Copy AwaiBridgeProvider.kt into the app's gen/android
// source set (see README) when the Gradle module is wired per app.
plugins {
    id("com.android.library")
    kotlin("android")
}

android {
    namespace = "network.awai.bridge"
    compileSdk = 36
    defaultConfig {
        minSdk = 26
    }
}
