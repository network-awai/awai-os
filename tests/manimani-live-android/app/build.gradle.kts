import com.android.build.api.variant.HasUnitTest
import com.android.build.api.variant.Variant

plugins { id("com.android.application") }

// AWAI-4477 Cuttlefish harness. Builds the repository sources unchanged (no checked-in copies):
// itonami ScreenNavigationService + ScreenHierarchyPolicy and the awai-speech VAD / barge-in monitor.
val repo: File = rootDir.resolve("../..").canonicalFile
val itonamiMain = repo.resolve("apps/itonami/src-tauri/gen/android/app/src/main/java")
val itonamiTest = repo.resolve("apps/itonami/src-tauri/gen/android/app/src/test/java")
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

fun repoSources(name: String, files: List<File>) = tasks.register<RepoSources>(name) {
    sourceFiles.from(files)
    roots.set(listOf(itonamiMain, itonamiTest, speech).map { it.path })
    out.set(layout.buildDirectory.dir("repo-sources/$name"))
}

val mainSources = repoSources("mainRepoSources", listOf(
    itonamiMain.resolve("network/itonami/app/ScreenHierarchyPolicy.kt"),
    itonamiMain.resolve("network/itonami/app/ScreenNavigationService.kt"),
    speech.resolve("network/awai/speech/VoiceActivity.kt"),
    speech.resolve("network/awai/speech/BargeInMonitor.kt"),
))
val testSources = repoSources("testRepoSources", listOf(
    itonamiTest.resolve("network/itonami/app/ScreenHierarchyPolicyTest.kt"),
    itonamiTest.resolve("network/awai/speech/VoiceActivityDetectorTest.kt"),
))

android {
    namespace = "network.awai.live4477"
    compileSdk = 37
    defaultConfig { applicationId = "network.awai.live4477.harness"; minSdk = 35; targetSdk = 37; versionCode = 1; versionName = "4477" }
    testOptions { unitTests.isReturnDefaultValues = true }
}

androidComponents {
    onVariants { v: Variant ->
        v.sources.kotlin?.addGeneratedSourceDirectory(mainSources, RepoSources::out)
        (v as? HasUnitTest)?.unitTest?.sources?.kotlin?.addGeneratedSourceDirectory(testSources, RepoSources::out)
    }
}

dependencies { testImplementation("junit:junit:4.13.2"); testImplementation("org.json:json:20240303") }
