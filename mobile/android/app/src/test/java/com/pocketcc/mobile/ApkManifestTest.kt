package com.pocketcc.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.IOException

/**
 * 清单校验回归护栏：通道、versionCode、发布件名、摘要与大小必须自洽。
 * 解析层依赖 org.json（Android 运行时），这里只测纯 JVM 的 [ApkManifest.validate]。
 */
class ApkManifestTest {

    private val sha = "ab12cd34" + "0".repeat(56)

    private fun manifest(
        channel: String = "snapshot",
        version: String = "1.0.2",
        versionCode: Int = 10002,
        apk: String = "pocketcc-1.0.2-ab12cd34.apk.bin",
        sha256: String = sha,
        size: Long = 18_000_000L,
    ) = ApkManifest(
        channel = channel,
        version = version,
        versionCode = versionCode,
        apk = apk,
        sha256 = sha256,
        size = size,
    )

    @Test
    fun validSnapshotPasses() {
        assertEquals("snapshot", manifest().validate("snapshot").channel)
    }

    @Test
    fun validReleasePasses() {
        val m = manifest(
            channel = "release",
            version = "1.0.2",
            versionCode = 10002,
            apk = "pocketcc-1.0.2.apk.bin",
        )
        assertEquals("release", m.validate("release").channel)
    }

    @Test
    fun channelMismatchIsRejected() {
        assertThrows(IOException::class.java) { manifest(channel = "release", apk = "pocketcc-1.0.2.apk.bin").validate("snapshot") }
    }

    @Test
    fun versionCodeMustMatchVersion() {
        assertThrows(IOException::class.java) { manifest(versionCode = 10003).validate("snapshot") }
    }

    @Test
    fun malformedVersionIsRejected() {
        assertThrows(IOException::class.java) { manifest(version = "1.0.100").validate("snapshot") }
        assertThrows(IOException::class.java) { manifest(version = "1.2.3.4").validate("snapshot") }
    }

    @Test
    fun shaMustBeSixtyFourLowerHex() {
        assertThrows(IOException::class.java) { manifest(sha256 = "abc").validate("snapshot") }
        assertThrows(IOException::class.java) { manifest(sha256 = sha.uppercase()).validate("snapshot") }
    }

    @Test
    fun sizeMustBePositiveAndBounded() {
        assertThrows(IOException::class.java) { manifest(size = 0).validate("snapshot") }
        assertThrows(IOException::class.java) {
            manifest(size = ApkManifest.MAX_APK_BYTES + 1).validate("snapshot")
        }
    }

    @Test
    fun snapshotApkNameMustCarryDigest() {
        assertThrows(IOException::class.java) {
            manifest(apk = "pocketcc-1.0.2.apk.bin").validate("snapshot")
        }
        assertThrows(IOException::class.java) {
            manifest(apk = "pocketcc-1.0.2-deadbeef.apk.bin").validate("snapshot")
        }
    }

    @Test
    fun releaseApkNameMustNotCarryDigest() {
        assertThrows(IOException::class.java) {
            manifest(
                channel = "release",
                apk = "pocketcc-1.0.2-ab12cd34.apk.bin",
            ).validate("release")
        }
    }
}
