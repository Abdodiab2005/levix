import com.android.build.api.variant.BuildConfigField
import com.android.build.api.variant.FilterConfiguration
import com.android.build.api.variant.ResValue
import com.android.build.api.variant.impl.VariantOutputImpl
import java.security.MessageDigest

// AGP 9 compiles the Kotlin sources itself (built-in Kotlin): no Kotlin
// Android plugin. jvmTarget follows compileOptions.targetCompatibility (17).
plugins {
    id("com.android.application")
}

val repoRoot = rootProject.projectDir.parentFile
val cacheDir = System.getenv("LEVIX_NODE_CACHE") ?: "${System.getProperty("user.home")}/.cache/levix-android"
val nodeRuntimeRoot = file("$cacheDir/node-runtime")
val nodeRuntimeLicenses = file("$cacheDir/node-runtime-licenses")
val requiredNativeLicenseFiles = listOf(
    "README.md",
    "c-ares-1.34.9-LICENSE.md",
    "icu-78.3-LICENSE",
    "libcxx-llvm-9f872551-LICENSE.TXT",
    "nodejs-24.22.1-LICENSE",
    "openssl-3.6.5-LICENSE.txt",
    "sqlite-3.54.1-LICENSE.md",
    "zlib-1.3.2-LICENSE",
)

// ABIs to package, shared with the fetch script through LEVIX_ANDROID_ABIS
// (default: both). arm64-v8a covers every modern phone; armeabi-v7a covers
// the remaining 32-bit-only devices.
val levixAbis = (System.getenv("LEVIX_ANDROID_ABIS") ?: "arm64-v8a,armeabi-v7a")
    .split(",")
    .map { it.trim() }
    .filter { it.isNotEmpty() }
    .distinct()

val knownAbis = setOf("arm64-v8a", "armeabi-v7a")

// The staged runtime under node-runtime/<abi>/ is only refreshed when someone
// runs fetch-node-android.sh, and jniLibs packages whatever is there — an APK
// once shipped an FFmpeg staged before the recipe gained libwebp, and Sticker
// Studio could not write a sticker. fetch-node-android.sh stamps each runtime
// with the recipes it was built from (runtime_stamp() there); the same stamp is
// recomputed here and a missing or different one fails the build. The file
// name, the inputs and the line format must match RUNTIME_STAMP_FILE /
// RUNTIME_STAMP_INPUTS in the script (tests/android-runtime-stamp.test.mjs).
// termux-packages.lock, node-runtime.lock and node-runtime-archive.py are
// stamp inputs with the scripts: a pin change or an extractor change fails
// the build until the runtime is restaged. The script is deliberately not
// run from here: it downloads and compiles.
val runtimeStampFile = ".levix-stamp"
val runtimeStampInputs = listOf("build-ffmpeg-android.sh", "fetch-node-android.sh", "termux-packages.lock", "node-runtime.lock", "node-runtime-archive.py")
val androidScriptsDir = File(repoRoot, "android/scripts")

// The first 16 hex characters of the file's sha256 — `sha256sum | cut -c1-16`.
fun sha256Prefix(file: File): String =
    MessageDigest.getInstance("SHA-256")
        .digest(file.readBytes())
        .joinToString("") { "%02x".format(it) }
        .take(16)

fun expectedRuntimeStamp(abi: String): List<String> =
    listOf("levix-runtime-stamp 1", "abi $abi") +
        runtimeStampInputs.map { "$it ${sha256Prefix(File(androidScriptsDir, it))}" }

// The sticker encoders the panel needs, as the NUL-terminated names FFmpeg
// registers them under. Catches a binary copied in by hand, which no stamp can.
val requiredFfmpegEncoders = listOf("libwebp", "libwebp_anim")

// Node's process.version is a NUL-delimited C string inside libnode.so.
// Catches a runtime copied in by hand, which no stamp can, and keeps a Node
// other than the pinned 24.x out of the APK.
val supportedNodeMajor = 24
val termuxArch = mapOf("arm64-v8a" to "aarch64", "armeabi-v7a" to "arm")
val termuxPackagesLock = File(androidScriptsDir, "termux-packages.lock")

fun pinnedNodeVersion(arch: String): String {
    if (!termuxPackagesLock.isFile) {
        throw GradleException(
            "Missing $termuxPackagesLock. Official Android builds pin Node $supportedNodeMajor (ADR-001).",
        )
    }
    val row = termuxPackagesLock.readLines()
        .map { it.trim() }
        .filter { it.isNotEmpty() && !it.startsWith("#") }
        .map { it.split(Regex("\\s+")) }
        .firstOrNull { it.size >= 3 && it[0] == arch && it[1] == "nodejs-lts" }
        ?: throw GradleException(
            "No nodejs-lts row for $arch in $termuxPackagesLock. Official Android builds pin Node $supportedNodeMajor (ADR-001).",
        )
    val version = row[2].substringAfter(':').replace(Regex("-\\d+$"), "")
    val major = version.substringBefore('.').toIntOrNull()
    if (major != supportedNodeMajor) {
        throw GradleException(
            "$termuxPackagesLock pins nodejs-lts $version for $arch, not Node $supportedNodeMajor (ADR-001).",
        )
    }
    return version
}

levixAbis.forEach { abi ->
    if (abi !in knownAbis) {
        throw GradleException("Unknown ABI '$abi' in LEVIX_ANDROID_ABIS (supported: $knownAbis)")
    }
    val dir = file("$nodeRuntimeRoot/$abi")
    listOf("libnode.so", "libffmpeg.so").forEach { lib ->
        if (!File(dir, lib).isFile) {
            throw GradleException(
                "Missing $lib for $abi at $dir. Run android/scripts/fetch-node-android.sh first.",
            )
        }
    }

    val refresh = "LEVIX_ANDROID_ABIS=$abi bash android/scripts/fetch-node-android.sh"
    val stamp = File(dir, runtimeStampFile)
    val expected = expectedRuntimeStamp(abi)
    val staged = if (stamp.isFile) stamp.readLines().map { it.trim() }.filter { it.isNotEmpty() } else null
    if (staged != expected) {
        val stale = if (staged == null) {
            listOf("$stamp is missing — staged before runtime stamps existed, by hand, or by an interrupted run")
        } else {
            val have = staged.associate { it.substringBefore(' ') to it.substringAfter(' ', "") }
            expected.mapNotNull { line ->
                val key = line.substringBefore(' ')
                val want = line.substringAfter(' ')
                when (val got = have[key]) {
                    want -> null
                    null -> "$key: not in the staged stamp (repo: $want)"
                    else -> "$key: the stamp says $got, the repository expects $want"
                }
            }.ifEmpty { listOf("$stamp does not match the expected format") }
        }
        throw GradleException(
            "Stale Android runtime for $abi at $dir — it was not staged from the current " +
                "android/scripts/{${runtimeStampInputs.joinToString(",")}}:\n" +
                stale.joinToString("\n") { "  - $it" } +
                "\nRe-stage it from the repository root (Gradle will not run it for you):\n  $refresh",
        )
    }

    val ffmpegBytes = File(dir, "libffmpeg.so").readBytes().toString(Charsets.ISO_8859_1)
    val missingEncoders = requiredFfmpegEncoders.filter { "\u0000$it\u0000" !in ffmpegBytes }
    if (missingEncoders.isNotEmpty()) {
        throw GradleException(
            "Android runtime for $abi has an FFmpeg without the ${missingEncoders.joinToString(", ")} " +
                "encoder(s) at ${File(dir, "libffmpeg.so")} — Sticker Studio cannot write WebP with it. " +
                "Re-stage it from the repository root:\n  $refresh",
        )
    }
    val nodeArch = termuxArch[abi]
    if (nodeArch == null) {
        throw GradleException(
            "No Termux arch for $abi. Official Android builds pin Node $supportedNodeMajor (ADR-001).",
        )
    }
    val nodeVersion = pinnedNodeVersion(nodeArch)
    val nodeBytes = File(dir, "libnode.so").readBytes().toString(Charsets.ISO_8859_1)
    if ("\u0000v$nodeVersion\u0000" !in nodeBytes) {
        throw GradleException(
            "Staged libnode.so for $abi is not Node $nodeVersion pinned in $termuxPackagesLock. " +
                "Re-stage it from the repository root:\n  $refresh",
        )
    }
}

val missingNativeLicenses = requiredNativeLicenseFiles.filter { name ->
    val file = File(nodeRuntimeLicenses, name)
    !file.isFile || file.length() == 0L
}
if (missingNativeLicenses.isNotEmpty()) {
    throw GradleException(
        "Missing native runtime licence file(s) at $nodeRuntimeLicenses: " +
            "${missingNativeLicenses.joinToString(", ")}. " +
            "Re-stage from the repository root:\n  bash android/scripts/fetch-node-android.sh",
    )
}

// Release signing: the upload keystore from the environment when provided
// (what CI uses), otherwise the local debug keystore so a plain
// assembleRelease always yields an installable APK. The same config signs
// the AAB — Google Play rejects unsigned bundles.
// The debug keystore's public key is universally known, so a release-signed
// APK carrying it can be re-signed by anyone and a sideloaded update would
// accept the impostor (security audit F-c88d25c8b7). CI always supplies an
// upload keystore; a local release build must now ask for the debug fallback
// explicitly instead of getting it silently.
val releaseKeystorePath = System.getenv("LEVIX_KEYSTORE_FILE")
val hasCustomKeystore = !releaseKeystorePath.isNullOrBlank() && File(releaseKeystorePath!!).isFile
val allowDebugSigning =
    providers.gradleProperty("levixAllowDebugSigning").orNull == "true" ||
        System.getenv("LEVIX_ALLOW_DEBUG_SIGNING") == "1"
val debugKeystore = File(System.getProperty("user.home"), ".android/debug.keystore")
val plusProductId = providers.gradleProperty("levixPlusProductId").orNull
    ?.takeIf { it.matches(Regex("^[a-z0-9][a-z0-9._]{0,63}$")) } ?: ""
val isolatedDebug = providers.gradleProperty("levixIsolatedDebug").orNull == "true"

// An app bundle never uses ABI splits: Google Play cuts per-device APKs from
// it. AGP also cannot shrink resources for ABI-split APKs and a bundle in one
// build (https://issuetracker.google.com/402800800). So a build that makes a
// bundle turns the splits off, and one Gradle invocation may not make both.
val requestedTasks = gradle.startParameter.taskNames.map { it.substringAfterLast(':') }
val buildsBundle = requestedTasks.any { it.startsWith("bundle") }
if (buildsBundle && requestedTasks.any { it.startsWith("assemble") || it.startsWith("install") }) {
    throw GradleException(
        "Build the per-ABI APKs and the app bundle in separate Gradle invocations " +
            "(for example ./gradlew :app:bundleRelease, then ./gradlew :app:assembleRelease).",
    )
}

// A release APK/AAB must not silently carry the debug signature
// (security audit F-c88d25c8b7): fail unless an upload keystore is
// configured, or the operator explicitly opted into a debug-signed local
// build. Non-release Gradle invocations are untouched.
val buildsRelease = requestedTasks.any {
    it == "assemble" || it == "assembleRelease" || it == "bundleRelease"
}
if (buildsRelease && !hasCustomKeystore) {
    if (!allowDebugSigning) {
        throw GradleException(
            "Refusing to sign a release build with the debug keystore: its public key " +
                "is universally known, so anyone could re-sign the APK and a sideloaded " +
                "update would accept the impostor (security audit F-c88d25c8b7). " +
                "Configure LEVIX_KEYSTORE_FILE (plus LEVIX_KEYSTORE_PASSWORD, " +
                "LEVIX_KEY_ALIAS and LEVIX_KEY_PASSWORD as needed), or opt in to a " +
                "debug-signed local APK with LEVIX_ALLOW_DEBUG_SIGNING=1 or " +
                "-PlevixAllowDebugSigning=true.",
        )
    }
    logger.warn(
        "Levix: release build signing with the DEBUG keystore — local testing only, " +
            "not shippable (security audit F-c88d25c8b7).",
    )
}

android {
    namespace = "net.leviro.levix"
    compileSdk = 36
    buildFeatures {
        buildConfig = true
        // AGP 9 turns resValues off by default; the isolated QA build sets
        // app_name through the variant API below.
        resValues = true
    }

    defaultConfig {
        applicationId = "net.leviro.levix"
        minSdk = 29
        targetSdk = 36
        // Core APK versionCode 105 for v5.2.7; the Google Play combined build
        // uses 106 (levix-plus requires the Play versionCode to be strictly
        // greater than Core's); v5.2.6 shipped Core APK 103 and Google Play 104.
        versionCode = 105
        versionName = "5.2.7"
    }

    // App languages ship whole. enableSplit = false keeps the translations in
    // the base APK, so a language picked in the app or in Android's app
    // settings works with no network download. localeFilters is the AGP 8.10
    // name for this setting: it packs only the four shipped locales
    // (i18n/locales.json) and drops the extra languages that AndroidX and the
    // libraries carry.
    bundle {
        language {
            enableSplit = false
        }
    }
    androidResources {
        localeFilters += listOf("en", "ar", "pt-rBR", "b+es+419")
    }

    // One APK per ABI — each carries only its own Node runtime, so both
    // artifacts stay ~half the size of a universal build. The AAB keeps
    // every ABI (Google Play generates per-device APKs from it), so a bundle
    // build leaves the splits off (buildsBundle above).
    splits {
        abi {
            isEnable = !buildsBundle
            reset()
            include(*levixAbis.toTypedArray())
            isUniversalApk = false
        }
    }

    sourceSets {
        getByName("main") {
            // src/main/jniLibs is already a default directory.
            jniLibs.directories.add(nodeRuntimeRoot.absolutePath)
        }
    }

    packaging {
        jniLibs {
            useLegacyPackaging = true
        }
    }

    signingConfigs {
        create("levixRelease") {
            if (hasCustomKeystore) {
                storeFile = File(releaseKeystorePath!!)
                storePassword = System.getenv("LEVIX_KEYSTORE_PASSWORD") ?: "android"
                keyAlias = System.getenv("LEVIX_KEY_ALIAS") ?: "androiddebugkey"
                keyPassword = System.getenv("LEVIX_KEY_PASSWORD")
                    ?: System.getenv("LEVIX_KEYSTORE_PASSWORD")
                    ?: "android"
            } else {
                storeFile = debugKeystore
                storePassword = "android"
                keyAlias = "androiddebugkey"
                keyPassword = "android"
            }
        }
    }

    buildTypes {
        debug {
            // Opt-in, data-isolated device QA; release identity is unchanged.
            // The "Levix QA" label is set in androidComponents below.
            if (isolatedDebug) {
                applicationIdSuffix = ".dev"
            }
        }
        release {
            isMinifyEnabled = true
            // R8 removes unreferenced resources together with unused code
            // (AGP 9 optimized resource shrinking). The app never looks a
            // resource up by name (no getIdentifier() calls), so every resource
            // it uses is reachable from code or the manifest.
            isShrinkResources = true
            signingConfig = signingConfigs.getByName("levixRelease")
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

}

androidComponents {
    onVariants { variant ->
        variant.buildConfigFields?.put(
            "PLUS_PRODUCT_ID",
            BuildConfigField("String", "\"$plusProductId\"", "Play product id, empty outside Play builds"),
        )
        if (isolatedDebug && variant.buildType == "debug") {
            variant.resValues.put(variant.makeResValueKey("string", "app_name"), ResValue("Levix QA"))
        }
        // Publish-friendly artifact names:
        //   levix-android-arm64.apk  (arm64-v8a)
        //   levix-android-armv7.apk  (armeabi-v7a)
        // outputFileName lives on the implementation type in AGP 9.5.
        variant.outputs.forEach { output ->
            val abi = output.filters
                .firstOrNull { it.filterType == FilterConfiguration.FilterType.ABI }
                ?.identifier
            val baseName = when (abi) {
                "arm64-v8a" -> "levix-android-arm64"
                "armeabi-v7a" -> "levix-android-armv7"
                else -> "levix-android"
            }
            (output as VariantOutputImpl).outputFileName.set("$baseName.apk")
        }
    }
}

tasks.register<Exec>("stageLevixApp") {
    workingDir = repoRoot
    commandLine("bash", "android/scripts/stage-levix-app.sh")
    // versionCode is Int?. A bump must restage: the zip carries levix-build.json,
    // and consent treats +android.<versionCode> as a different release.
    val versionCode = android.defaultConfig.versionCode?.toString()
        ?: throw GradleException("defaultConfig.versionCode is not set")
    environment("LEVIX_ANDROID_VERSION_CODE", versionCode)
    inputs.property("versionCode", versionCode)
    val extensionsDir = System.getenv("LEVIX_EXTENSIONS_DIR")?.trim().orEmpty()
    inputs.property("extensionsDir", extensionsDir)
    if (extensionsDir.isNotEmpty()) {
        environment("LEVIX_EXTENSIONS_DIR", extensionsDir)
        inputs.dir(File(extensionsDir))
    }
    inputs.dir(File(repoRoot, "src"))
    inputs.dir(File(repoRoot, "public"))
    // Config, HTML, public assets and lockfile changes must invalidate the ZIP
    // too: checking only frontend/src can ship an old dashboard from Gradle's
    // up-to-date cache. The build writes public/dashboard outside this tree.
    inputs.files(fileTree(File(repoRoot, "frontend")) {
        exclude("node_modules/**", "*.tsbuildinfo")
    })
    inputs.dir(File(repoRoot, "bin"))
    inputs.file(File(repoRoot, "app.cjs"))
    inputs.file(File(repoRoot, "scheduler.cjs"))
    inputs.file(File(repoRoot, "package.json"))
    inputs.file(File(repoRoot, "package-lock.json"))
    inputs.file(File(repoRoot, "LICENSE"))
    inputs.file(File(repoRoot, "THIRD-PARTY-NOTICES.md"))
    inputs.file(File(repoRoot, "scripts/build-frontend.mjs"))
    inputs.file(File(repoRoot, "android/scripts/stage-levix-app.sh"))
    inputs.file(File(repoRoot, "android/scripts/zip-tree.mjs"))
    inputs.file(File(repoRoot, "android/scripts/check-stage-deps.mjs"))
    inputs.file(File(repoRoot, "android/host-boot.mjs"))
    inputs.dir(nodeRuntimeLicenses)
    outputs.file(file("src/main/assets/levix-app.zip"))
    outputs.file(file("src/main/assets/THIRD-PARTY-NOTICES.md"))
    outputs.dir(file("src/main/assets/native-licenses"))
}

// Creates the debug keystore on demand so the release signing config always
// has something to sign with when no upload keystore is configured. An Exec
// task: Gradle 9 removed Project.exec().
tasks.register<Exec>("ensureDebugKeystore") {
    outputs.file(debugKeystore)
    onlyIf("the debug keystore does not exist yet") { !debugKeystore.isFile }
    doFirst { debugKeystore.parentFile?.mkdirs() }
    // The running JVM's own keytool — PATH on the daemon is not guaranteed
    // to carry it.
    commandLine(
        File(System.getProperty("java.home"), "bin/keytool").absolutePath, "-genkey", "-v",
        "-keystore", debugKeystore.absolutePath,
        "-storepass", "android",
        "-alias", "androiddebugkey",
        "-keypass", "android",
        "-keyalg", "RSA",
        "-keysize", "2048",
        "-validity", "10000",
        "-dname", "CN=Android Debug,O=Android,C=US",
    )
}

tasks.named("preBuild").configure {
    dependsOn("stageLevixApp")
    if (!hasCustomKeystore) {
        dependsOn("ensureDebugKeystore")
    }
}

dependencies {
    implementation("com.android.billingclient:billing-ktx:9.1.0")
    // Play in-app update and review. Pinned, non-ktx: the app never depends on
    // GoogleApiAvailability and never requires Play Services to boot. The
    // channel decision (and whether a flavor is worth adding) waits for the
    // Q-16 dependency/artifact evidence from CI.
    implementation("com.google.android.play:app-update:2.1.0")
    implementation("com.google.android.play:review:2.0.2")
    implementation("androidx.core:core-ktx:1.16.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.14.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.recyclerview:recyclerview:1.3.2")
    implementation("androidx.viewpager2:viewpager2:1.1.0")
    implementation("androidx.documentfile:documentfile:1.0.1")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.lifecycle:lifecycle-viewmodel-ktx:2.8.7")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.9.0")
}
