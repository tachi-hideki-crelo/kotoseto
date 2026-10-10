package dev.crelo.kotoseto.glance

import android.content.pm.PackageManager
import org.junit.Assert.assertEquals
import org.junit.Test

class AppUpdateSigningFlagsTest {
  @Suppress("DEPRECATION")
  @Test fun usesSigningMetadataSupportedByTheInstalledAndroidVersion() {
    assertEquals(PackageManager.GET_SIGNATURES, signingFlags(24))
    assertEquals(PackageManager.GET_SIGNATURES, signingFlags(27))
    assertEquals(PackageManager.GET_SIGNING_CERTIFICATES, signingFlags(28))
    assertEquals(PackageManager.GET_SIGNING_CERTIFICATES, signingFlags(35))
  }
}
