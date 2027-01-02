package net.leviro.levix

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import java.io.File
import java.security.KeyStore
import java.security.UnrecoverableKeyException
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * The only stored copy of the panel password: AES-GCM under an Android Keystore
 * key that needs a biometric for every use and dies when a biometric is added.
 * The file is in noBackupFilesDir, which Android never backs up or transfers.
 * A cipher returned here works only after BiometricPrompt has unlocked it.
 */
class PanelPasswordVault(context: Context) {
    private val file = File(context.noBackupFilesDir, FILE)

    fun stored(): Boolean = file.isFile

    /** Replaces the key, so anything stored before is deleted first. */
    fun newEncryptCipher(): Cipher {
        clear()
        val spec = KeyGenParameterSpec.Builder(
            ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setKeySize(256)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setUserAuthenticationRequired(true)
            .setInvalidatedByBiometricEnrollment(true)
        // Timeout 0 is "every use". Below API 30 that is the default.
        if (Build.VERSION.SDK_INT >= 30) {
            spec.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
        }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        generator.init(spec.build())
        return Cipher.getInstance(TRANSFORM).apply {
            init(Cipher.ENCRYPT_MODE, generator.generateKey())
        }
    }

    fun save(unlocked: Cipher, password: ByteArray) {
        val sealed = unlocked.iv + unlocked.doFinal(password)
        val partial = File(file.path + ".tmp")
        partial.writeBytes(sealed)
        check(partial.renameTo(file)) { "could not store the sealed password" }
    }

    /** Null when nothing usable is stored; a changed or lost key deletes the file. */
    fun decryptCipher(): Cipher? {
        if (!stored()) return null
        return try {
            val sealed = file.readBytes()
            val key = keystore().getKey(ALIAS, null) as? SecretKey
            if (key == null || sealed.size <= IV_BYTES + TAG_BITS / 8) {
                clear()
                null
            } else {
                Cipher.getInstance(TRANSFORM).apply {
                    init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, sealed, 0, IV_BYTES))
                }
            }
        } catch (_: KeyPermanentlyInvalidatedException) {
            clear()
            null
        } catch (_: UnrecoverableKeyException) {
            clear()
            null
        }
    }

    /** The caller wipes the returned bytes. Null means the file did not match the key. */
    fun decrypt(unlocked: Cipher): ByteArray? {
        val sealed = file.readBytes()
        return try {
            unlocked.doFinal(sealed, IV_BYTES, sealed.size - IV_BYTES)
        } catch (_: AEADBadTagException) {
            clear()
            null
        }
    }

    fun clear() {
        file.delete()
        File(file.path + ".tmp").delete()
        try {
            keystore().deleteEntry(ALIAS)
        } catch (error: Exception) {
            HostLog.event("panel sign-in key delete: ${error.javaClass.simpleName}")
        }
    }

    private fun keystore(): KeyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }

    private companion object {
        const val FILE = "panel-signin.bin"
        const val ALIAS = "levix_panel_signin"
        const val KEYSTORE = "AndroidKeyStore"
        const val TRANSFORM = "AES/GCM/NoPadding"
        const val IV_BYTES = 12
        const val TAG_BITS = 128
    }
}
