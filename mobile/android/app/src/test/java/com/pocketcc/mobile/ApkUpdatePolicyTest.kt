package com.pocketcc.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * APK 更新判据回归护栏：守住 release / snapshot 的发布身份分叉与 versionCode 闸门。
 * 纯 JVM 逻辑，不依赖 Android 运行时。
 */
class ApkUpdatePolicyTest {

    private val shaA = "aa".repeat(32)
    private val shaB = "bb".repeat(32)

    private fun remote(channel: String, version: String, code: Int, sha: String) = ApkManifest(
        channel = channel,
        version = version,
        versionCode = code,
        apk = ApkUpdatePolicy.expectedApkName(channel, version, sha),
        sha256 = sha,
        size = 18_000_000L,
    )

    @Test
    fun releaseOnlyComparesVersionCode() {
        assertTrue(ApkUpdatePolicy.shouldUpdate(10001, shaA, remote("release", "1.0.2", 10002, shaB)))
        assertFalse(ApkUpdatePolicy.shouldUpdate(10002, shaA, remote("release", "1.0.2", 10002, shaB)))
        assertFalse(ApkUpdatePolicy.shouldUpdate(10002, shaA, remote("release", "1.0.1", 10001, shaB)))
    }

    @Test
    fun releaseSameVersionDifferentApkIsNotDelivered() {
        // release 身份只有版本号：同号换包不算新发布，发布侧必须抬号。
        assertFalse(ApkUpdatePolicy.shouldUpdate(10001, shaA, remote("release", "1.0.1", 10001, shaB)))
    }

    @Test
    fun snapshotSameVersionDifferentApkIsNewRelease() {
        assertTrue(ApkUpdatePolicy.shouldUpdate(10001, shaA, remote("snapshot", "1.0.1", 10001, shaB)))
    }

    @Test
    fun snapshotSameApkIsIdempotent() {
        assertFalse(ApkUpdatePolicy.shouldUpdate(10001, shaA, remote("snapshot", "1.0.1", 10001, shaA)))
        assertFalse(ApkUpdatePolicy.shouldUpdate(10001, shaA.uppercase(), remote("snapshot", "1.0.1", 10001, shaA)))
    }

    @Test
    fun snapshotMissingLocalDigestFallsBackToVersionCode() {
        // 本机摘要取不到时不猜：同号按「同版」处理，等下一次能算出来再说。
        assertFalse(ApkUpdatePolicy.shouldUpdate(10001, null, remote("snapshot", "1.0.1", 10001, shaB)))
        assertFalse(ApkUpdatePolicy.shouldUpdate(10001, "", remote("snapshot", "1.0.1", 10001, shaB)))
    }

    @Test
    fun higherVersionCodeWinsOnSnapshot() {
        assertTrue(ApkUpdatePolicy.shouldUpdate(10001, shaA, remote("snapshot", "1.0.2", 10002, shaB)))
    }

    @Test
    fun lowerVersionCodeNeverInstalls() {
        // 系统禁止降级，判据先一步挡住。
        assertFalse(ApkUpdatePolicy.shouldUpdate(10002, shaA, remote("snapshot", "1.0.1", 10001, shaB)))
        assertFalse(ApkUpdatePolicy.shouldUpdate(10002, shaA, remote("release", "1.0.1", 10001, shaB)))
    }

    @Test
    fun identityCarriesDigestOnlyForSnapshot() {
        assertEquals("1.0.1", ApkUpdatePolicy.identity("release", "1.0.1", shaA))
        assertEquals("1.0.1@aaaaaaaa", ApkUpdatePolicy.identity("snapshot", "1.0.1", shaA))
        assertEquals("1.0.1@aaaaaaaa", ApkUpdatePolicy.identity("snapshot", "1.0.1", shaA.uppercase()))
    }

    @Test
    fun versionCodeMatchesThreeSegmentFormula() {
        assertEquals(10001, ApkUpdatePolicy.versionCodeOf("1.0.1"))
        assertEquals(10200, ApkUpdatePolicy.versionCodeOf("1.2"))
        assertEquals(10000, ApkUpdatePolicy.versionCodeOf("1"))
        assertEquals(10099, ApkUpdatePolicy.versionCodeOf("1.0.99"))
        assertEquals(10100, ApkUpdatePolicy.versionCodeOf("1.1.0"))
    }

    @Test
    fun versionCodeRejectsOutOfRangeOrMalformed() {
        assertNull(ApkUpdatePolicy.versionCodeOf("1.0.100"))
        assertNull(ApkUpdatePolicy.versionCodeOf("1.2.3.4"))
        assertNull(ApkUpdatePolicy.versionCodeOf("1.x"))
        assertNull(ApkUpdatePolicy.versionCodeOf(""))
    }

    @Test
    fun expectedApkNameBindsDigestWithBinSuffix() {
        assertEquals("pocketcc-1.0.1-aaaaaaaa.apk.bin", ApkUpdatePolicy.expectedApkName("snapshot", "1.0.1", shaA))
        assertEquals("pocketcc-1.0.1.apk.bin", ApkUpdatePolicy.expectedApkName("release", "1.0.1", shaA))
    }
}
