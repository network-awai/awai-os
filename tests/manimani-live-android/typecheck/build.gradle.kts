import com.android.build.api.variant.Variant

plugins { id("com.android.library") }

// Type-checks the edited Tauri plugin sources (ScreenToolsPlugin, SpeechPlugin) against small stubs
// of the Tauri / sherpa-onnx APIs they call. The real Tauri Android project needs generated settings
// and the 49 MB sherpa-onnx AAR; this module needs neither. Compile only: nothing here runs.
val repo: File = rootDir.resolve("../..").canonicalFile
val itonamiMain = repo.resolve("apps/itonami/src-tauri/gen/android/app/src/main/java")
val itonamiRes = repo.resolve("apps/itonami/src-tauri/gen/android/app/src/main/res")
val speech = repo.resolve("packages/awai-speech/android")

abstract class RepoSources : DefaultTask() {
    @get:InputFiles abstract val sourceFiles: ConfigurableFileCollection
    @get:Input abstract val roots: ListProperty<String>
    @get:OutputDirectory abstract val out: DirectoryProperty
    @TaskAction fun copy() {
        val dest = out.get().asFile
        dest.deleteRecursively()
        for (f in sourceFiles.files) {
            val root = roots.get().map(::File).first { f.startsWith(it) }
            val target = dest.resolve(f.relativeTo(root).path)
            target.parentFile.mkdirs()
            f.copyTo(target, overwrite = true)
        }
    }
}

val pluginSources = tasks.register<RepoSources>("pluginRepoSources") {
    sourceFiles.from(
        itonamiMain.resolve("network/itonami/app/ScreenToolsPlugin.kt"),
        itonamiMain.resolve("network/itonami/app/ScreenNavigationService.kt"),
        itonamiMain.resolve("network/itonami/app/ScreenHierarchyPolicy.kt"),
        speech.resolve("network/awai/speech/SpeechPlugin.kt"),
        speech.resolve("network/awai/speech/VoiceActivity.kt"),
        speech.resolve("network/awai/speech/BargeInMonitor.kt"),
    )
    roots.set(listOf(itonamiMain, speech).map { it.path })
    out.set(layout.buildDirectory.dir("repo-sources"))
}

android {
    namespace = "network.itonami.app"
    compileSdk = 37
    defaultConfig { minSdk = 35 }
}

val pluginRes = tasks.register<RepoSources>("pluginRepoRes") {
    sourceFiles.from(itonamiRes.resolve("values/screen_tools.xml"))
    roots.set(listOf(itonamiRes.path))
    out.set(layout.buildDirectory.dir("repo-res"))
}

androidComponents {
    onVariants { v: Variant ->
        v.sources.kotlin?.addGeneratedSourceDirectory(pluginSources, RepoSources::out)
        v.sources.res?.addGeneratedSourceDirectory(pluginRes, RepoSources::out)
    }
}

dependencies { implementation("androidx.appcompat:appcompat:1.7.0") }
