import java.security.MessageDigest

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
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
val releaseKeystorePath = System.getenv("LEVIX_KEYSTORE_FILE")
val hasCustomKeystore = !releaseKeystorePath.isNullOrBlank() && File(releaseKeystorePath!!).isFile
val debugKeystore = File(System.getProperty("user.home"), ".android/debug.keystore")
val plusProductId = providers.gradleProperty("levixPlusProductId").orNull
    ?.takeIf { it.matches(Regex("^[a-z0-9][a-z0-9._]{0,63}$")) } ?: ""

android {
    namespace = "net.leviro.levix"
    compileSdk = 36
    buildFeatures {
        buildConfig = true
    }

    defaultConfig {
        applicationId = "net.leviro.levix"
        minSdk = 29
        targetSdk = 36
        // 92 is above every code that exists or is reserved: 87 is the highest
        // known published on Google Play (Play Console was not reachable when
        // this was chosen, so the number is unverified against Play), 90 is
        // v5.1.0, 91 is the Play build of 5.1.0, and 93 and 94 stay free for the
        // Play build and the forward-versioned rollback of this release. Android
        // refuses an install whose versionCode is lower, and a rollback has to be
        // installable (docs/plans/v6/evidence/release-5.2.0-rollback.md).
        versionCode = 92
        versionName = "5.2.0"
        buildConfigField("String", "PLUS_PRODUCT_ID", "\"$plusProductId\"")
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
    // every ABI (Google Play generates per-device APKs from it).
    splits {
        abi {
            isEnable = true
            reset()
            include(*levixAbis.toTypedArray())
            isUniversalApk = false
        }
    }

    sourceSets {
        getByName("main") {
            jniLibs.srcDirs("src/main/jniLibs", nodeRuntimeRoot)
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
            if (providers.gradleProperty("levixIsolatedDebug").orNull == "true") {
                applicationIdSuffix = ".dev"
                resValue("string", "app_name", "Levix QA")
            }
        }
        release {
            isMinifyEnabled = true
            // AGP 8.10.x can produce multiple shrunk resource outputs with ABI splits
            // when bundling (issue 402800800). Keep DEX optimization enabled;
            // resource shrinking is independent and can be revisited separately.
            isShrinkResources = false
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

// Play Billing 9.1.0 ships Kotlin 2.3 metadata; Kotlin 2.3 drops the android.kotlinOptions block.
kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

// Publish-friendly artifact names:
//   levix-android-arm64.apk  (arm64-v8a)
//   levix-android-armv7.apk  (armeabi-v7a)
android.applicationVariants.configureEach {
    outputs.all {
        val output = this as com.android.build.gradle.internal.api.BaseVariantOutputImpl
        val abi = output.getFilter(com.android.build.OutputFile.ABI)
        val baseName = when (abi) {
            "arm64-v8a" -> "levix-android-arm64"
            "armeabi-v7a" -> "levix-android-armv7"
            else -> "levix-android"
        }
        output.outputFileName = "$baseName.apk"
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
// has something to sign with when no upload keystore is configured.
tasks.register("ensureDebugKeystore") {
    outputs.file(debugKeystore)
    doLast {
        if (!debugKeystore.isFile) {
            debugKeystore.parentFile?.mkdirs()
            exec {
                // The running JVM's own keytool — PATH on the daemon is not
                // guaranteed to carry it.
                val keytool = File(System.getProperty("java.home"), "bin/keytool")
                commandLine(
                    keytool.absolutePath, "-genkey", "-v",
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
        }
    }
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
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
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
