// 手机壳 Gradle 根：单一 app module，无第三方运行时依赖（除 androidx.webkit / core-ktx）。
plugins {
    id("com.android.application") version "8.7.3" apply false
    id("org.jetbrains.kotlin.android") version "2.0.21" apply false
}
