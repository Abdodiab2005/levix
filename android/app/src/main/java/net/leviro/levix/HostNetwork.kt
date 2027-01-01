package net.leviro.levix

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities

/**
 * Network validation check. After reboot, BOOT_COMPLETED often fires before
 * DNS/TLS work; Node and the panel start at once while WhatsApp stays paused
 * until the default network is validated.
 */
object HostNetwork {
    fun isValidated(capabilities: NetworkCapabilities?): Boolean {
        if (capabilities == null) return false
        return capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
            capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
    }

    fun isValidated(context: Context): Boolean {
        val cm = context.getSystemService(ConnectivityManager::class.java) ?: return false
        val network = cm.activeNetwork ?: return false
        return isValidated(cm.getNetworkCapabilities(network))
    }
}
