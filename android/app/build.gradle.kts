import groovy.json.JsonSlurper
import java.util.Properties

plugins {
    id("com.android.application")
}

// One version for web and app: package.json.
val webRoot = rootProject.projectDir.parentFile
val appVersion = (JsonSlurper().parse(webRoot.resolve("package.json")) as Map<*, *>)["version"] as String
val (major, minor, patch) = appVersion.split(".").map { it.toInt() }

// Your own signing key goes in android/keystore.properties (never committed):
//   storeFile=/path/to/release.jks  storePassword=…  keyAlias=…  keyPassword=…
// Without it the APK is signed with the public test key in this folder: fine for installing it
// yourself, not for publishing.
val signing = Properties().apply {
    val f = rootProject.file("keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}

android {
    namespace = "dev.arksim.simulator"
    compileSdk = 36

    defaultConfig {
        applicationId = "dev.arksim.simulator"
        minSdk = 26
        targetSdk = 36
        versionCode = major * 10000 + minor * 100 + patch
        versionName = appVersion
    }

    signingConfigs {
        create("app") {
            storeFile = signing.getProperty("storeFile")?.let { file(it) } ?: rootProject.file("test.keystore")
            storePassword = signing.getProperty("storePassword") ?: "android"
            keyAlias = signing.getProperty("keyAlias") ?: "arksim-test"
            keyPassword = signing.getProperty("keyPassword") ?: "android"
        }
    }

    buildTypes {
        getByName("debug") { signingConfig = signingConfigs.getByName("app") }
        getByName("release") { signingConfig = signingConfigs.getByName("app") }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures { buildConfig = true }

    sourceSets.getByName("main").assets.srcDir(layout.buildDirectory.dir("web"))
}

// The built site (npm run build) becomes assets/www.
val copyWeb = tasks.register<Sync>("copyWeb") {
    val dist = webRoot.resolve("dist")
    doFirst { check(dist.resolve("index.html").exists()) { "dist/ is missing: run `npm run build` first (or use `npm run android:build`)" } }
    from(dist)
    into(layout.buildDirectory.dir("web/www"))
}
tasks.named("preBuild") { dependsOn(copyWeb) }
