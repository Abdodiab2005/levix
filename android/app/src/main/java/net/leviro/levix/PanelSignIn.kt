package net.leviro.levix

import android.content.Context
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import android.text.InputType
import android.view.View
import android.view.WindowManager
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.Toast
import androidx.annotation.StringRes
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.lifecycleScope
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import java.io.File
import javax.crypto.Cipher
import kotlin.coroutines.resume
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext

/**
 * Fingerprint sign-in entry points. A settings screen calls [state], [enable]
 * and [disable]; [PanelActivity] calls [beforeLoad].
 */
object PanelSignIn {
    enum class State { UNAVAILABLE, OFF, ON }

    fun state(context: Context): State {
        val vault = PanelPasswordVault(context)
        // A Keystore error other than a changed key keeps the file, so it stays ON.
        val on = vault.stored() &&
            runCatching { vault.decryptCipher() != null }.getOrDefault(true)
        return when {
            on -> State.ON
            biometricsReady(context) -> State.OFF
            else -> State.UNAVAILABLE
        }
    }

    fun disable(context: Context) = PanelPasswordVault(context).clear()

    /**
     * Asks for the panel password, checks it with the running host, then asks
     * for a biometric to encrypt it. [onDone] gets true when sign-in is on.
     */
    fun enable(activity: AppCompatActivity, onDone: (Boolean) -> Unit) {
        if (!biometricsReady(activity)) {
            refuse(activity, R.string.signin_not_enabled, onDone)
            return
        }
        val field = EditText(activity).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            setHint(R.string.signin_password_hint)
            // No autofill service and no saved view state may copy the password.
            importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
            isSaveEnabled = false
        }
        val pad = (24 * activity.resources.displayMetrics.density).toInt()
        val box = FrameLayout(activity).apply {
            setPadding(pad, 0, pad, 0)
            addView(field)
        }
        val dialog = MaterialAlertDialogBuilder(activity)
            .setTitle(R.string.signin_enable_title)
            .setMessage(R.string.signin_enable_body)
            .setView(box)
            .setPositiveButton(R.string.signin_continue) { _, _ ->
                val password = field.text.toString().toByteArray(Charsets.UTF_8)
                field.text.clear()
                enrol(activity, password, onDone)
            }
            .setNegativeButton(R.string.media_cancel) { _, _ -> onDone(false) }
            .setOnCancelListener { onDone(false) }
            .create()
        dialog.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        val closer = object : DefaultLifecycleObserver {
            override fun onDestroy(owner: LifecycleOwner) = dialog.dismiss()
        }
        dialog.setOnDismissListener { activity.lifecycle.removeObserver(closer) }
        activity.lifecycle.addObserver(closer)
        dialog.show()
    }

    /**
     * Calls [load] after at most one sign-in attempt. Without a stored password,
     * or for any other origin, it calls [load] at once.
     */
    fun beforeLoad(
        activity: AppCompatActivity,
        sock: File,
        url: String,
        recreated: Boolean,
        load: () -> Unit,
    ) {
        val vault = PanelPasswordVault(activity)
        if (!PanelSignInPolicy.shouldOffer(url, vault.stored(), recreated)) {
            load()
            return
        }
        activity.lifecycleScope.launch {
            try {
                signIn(activity, sock, vault)
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                HostLog.event("panel sign-in: ${error.javaClass.simpleName}")
            }
            load()
        }
    }

    private suspend fun signIn(activity: AppCompatActivity, sock: File, vault: PanelPasswordVault) {
        if (!withContext(Dispatchers.IO) { PanelLogin.sessionNeeded(sock) }) return
        val cipher = withContext(Dispatchers.IO) { vault.decryptCipher() } ?: return
        val unlocked = authenticate(
            activity, cipher,
            R.string.signin_prompt_title, R.string.signin_prompt_subtitle, R.string.signin_use_password,
        ) ?: return
        val password = vault.decrypt(unlocked) ?: return
        try {
            val result = withContext(Dispatchers.IO) { PanelLogin.post(sock, password) }
            if (PanelSignInPolicy.dropsStored(result)) vault.clear()
            HostLog.event("panel sign-in: $result")
        } finally {
            password.fill(0)
        }
    }

    private fun enrol(activity: AppCompatActivity, password: ByteArray, onDone: (Boolean) -> Unit) {
        activity.lifecycleScope.launch {
            var on = false
            var failure = R.string.signin_not_enabled
            try {
                if (password.isNotEmpty()) {
                    val sock = PanelHttp.sockFile(activity.filesDir)
                    val result = withContext(Dispatchers.IO) { PanelLogin.post(sock, password) }
                    if (result == PanelSignInPolicy.Result.SIGNED_IN) {
                        val vault = PanelPasswordVault(activity)
                        val cipher = withContext(Dispatchers.IO) { vault.newEncryptCipher() }
                        val unlocked = authenticate(
                            activity, cipher,
                            R.string.signin_enable_title, R.string.signin_enable_subtitle,
                            R.string.media_cancel,
                        )
                        if (unlocked != null) {
                            vault.save(unlocked, password)
                            on = true
                        } else {
                            vault.clear()
                        }
                    } else {
                        failure = when (result) {
                            PanelSignInPolicy.Result.REJECTED -> R.string.signin_wrong_password
                            PanelSignInPolicy.Result.THROTTLED -> R.string.signin_too_many
                            else -> R.string.signin_unreachable
                        }
                    }
                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                HostLog.event("panel sign-in setup: ${error.javaClass.simpleName}")
            } finally {
                password.fill(0)
            }
            if (on) onDone(true) else refuse(activity, failure, onDone)
        }
    }

    private fun refuse(context: Context, @StringRes message: Int, onDone: (Boolean) -> Unit) {
        Toast.makeText(context, message, Toast.LENGTH_LONG).show()
        onDone(false)
    }

    /** The unlocked cipher, or null when the user or Android closed the prompt. */
    private suspend fun authenticate(
        activity: AppCompatActivity,
        cipher: Cipher,
        @StringRes title: Int,
        @StringRes subtitle: Int,
        @StringRes negative: Int,
    ): Cipher? = suspendCancellableCoroutine { waiting ->
        fun finish(result: Cipher?) {
            if (waiting.isActive) waiting.resume(result)
        }
        val cancel = CancellationSignal()
        waiting.invokeOnCancellation { cancel.cancel() }
        val builder = BiometricPrompt.Builder(activity)
            .setTitle(activity.getString(title))
            .setSubtitle(activity.getString(subtitle))
            .setNegativeButton(activity.getString(negative), activity.mainExecutor) { _, _ ->
                finish(null)
            }
        // API 29 has no authenticator choice; a CryptoObject there is strong-only.
        if (Build.VERSION.SDK_INT >= 30) {
            builder.setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
        }
        builder.build().authenticate(
            BiometricPrompt.CryptoObject(cipher),
            cancel,
            activity.mainExecutor,
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) =
                    finish(result.cryptoObject?.cipher)

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) =
                    finish(null)
            },
        )
    }

    private fun biometricsReady(context: Context): Boolean {
        val manager = context.getSystemService(BiometricManager::class.java) ?: return false
        val status = if (Build.VERSION.SDK_INT >= 30) {
            manager.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG)
        } else {
            @Suppress("DEPRECATION")
            manager.canAuthenticate()
        }
        return status == BiometricManager.BIOMETRIC_SUCCESS
    }
}
