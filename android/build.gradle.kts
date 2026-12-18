buildscript {
    repositories {
        google()
        mavenCentral()
    }
    dependencies {
        // AGP 9 compiles Kotlin itself (built-in Kotlin) and bundles KGP 2.2.10.
        // Play Billing 9.1.0 ships Kotlin 2.3 metadata, so the classpath pins
        // the newer KGP that built-in Kotlin then uses.
        classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.3.21")
    }
}

plugins {
    // AGP 9.5 needs Gradle 9.6.0 or newer (the wrapper) and JDK 17, and
    // supports compileSdk up to API 37.
    id("com.android.application") version "9.5.3" apply false
}
