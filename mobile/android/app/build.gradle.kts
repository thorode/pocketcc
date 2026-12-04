import groovy.json.JsonSlurper
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// 版本号单一真相源：仓库根 package.json（与扩展/远程体同号）。
// versionCode = MAJOR*10000 + MINOR*100 + PATCH，保证 1.0.1 → 1.0.2 单调递增。
val appVersionName =
    (JsonSlurper().parse(File(rootProject.projectDir, "../../package.json")) as Map<*, *>)["version"]
        as String
val versionParts = appVersionName.split(".").map { it.toIntOrNull() ?: 0 }
val appVersionCode = versionParts.getOrElse(0) { 0 } * 10000 +
    versionParts.getOrElse(1) { 0 } * 100 +
    versionParts.getOrElse(2) { 0 }

// 正式签名：mobile/android/keystore.properties（gitignored，可用 scripts/init-release-key.mjs 生成）。
// 缺失时 release 回退 debug 签名，保证内部自用包仍可直接出；对外发布前必须补齐。
val keystorePropsFile = File(rootProject.projectDir, "keystore.properties")
val keystoreProps = Properties().apply {
    if (keystorePropsFile.exists()) keystorePropsFile.inputStream().use { load(it) }
}
val releaseStoreFile = keystoreProps.getProperty("storeFile")?.takeIf { it.isNotBlank() }?.let {
    val f = File(it)
    if (f.isAbsolute) f else File(rootProject.projectDir, it)
}
val releaseStorePassword = keystoreProps.getProperty("storePassword")?.takeIf { it.isNotBlank() }
val releaseKeyAlias = keystoreProps.getProperty("keyAlias")?.takeIf { it.isNotBlank() }
val hasReleaseKey = releaseStoreFile?.exists() == true &&
    releaseStorePassword != null && releaseKeyAlias != null

android {
    namespace = "com.pocketcc.mobile"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.pocketcc.mobile"
        minSdk = 26
        targetSdk = 35
        versionCode = appVersionCode
        versionName = appVersionName
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    signingConfigs {
        if (hasReleaseKey && releaseStoreFile != null && releaseStorePassword != null && releaseKeyAlias != null) {
            create("release") {
                storeFile = releaseStoreFile
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = keystoreProps.getProperty("keyPassword") ?: releaseStorePassword
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            if (hasReleaseKey) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }
}

dependencies {
    // addDocumentStartJavaScript（document_start 注入）
    implementation("androidx.webkit:webkit:1.12.1")
    // ContextCompat.startForegroundService
    implementation("androidx.core:core-ktx:1.13.1")

    // 纯 JVM 单测（凭证解析等）
    testImplementation("junit:junit:4.13.2")
}
