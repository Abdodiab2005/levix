package net.leviro.levix

import android.content.Context
import android.os.Handler
import android.os.Looper
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.nio.charset.StandardCharsets
import java.util.concurrent.atomic.AtomicBoolean

internal data class WhatsAppSessionLine(
    val state: String?,
    val code: Int?,
    val reason: String?,
    val stage: String?,
    val pairingMethod: String?,
)

private val knownWhatsAppStages = setOf(
    "idle",
    "starting",
    "awaiting_qr",
    "requesting_code",
    "awaiting_code",
    "linking",
    "initializing",
    "ready",
    "reconnecting",
    "paused",
    "disconnected",
    "retry_exhausted",
    "logged_out",
    "error",
    "consent_required",
)

private val knownWhatsAppPairingMethods = setOf("qr", "pairing")

/** Parse `state|code|reason|stage|pairingMethod`, accepting only known optional tokens. */
internal fun parseWhatsAppSessionLine(data: String): WhatsAppSessionLine {
    val parts = data.split("|", limit = 5)
    val stage = parts.getOrNull(3)?.trim()?.takeIf { it.isNotBlank() }
        ?.takeIf { it in knownWhatsAppStages }
    val pairingMethod = parts.getOrNull(4)?.trim()?.takeIf { it.isNotBlank() }
        ?.takeIf { it in knownWhatsAppPairingMethods }
    return WhatsAppSessionLine(
        state = parts.getOrNull(0),
        code = parts.getOrNull(1)?.toIntOrNull(),
        reason = parts.getOrNull(2)?.takeIf { it.isNotBlank() },
        stage = stage,
        pairingMethod = pairingMethod,
    )
}

/**
 * One Node.js child process. Unpacks the Levix JS bundle, then execs
 * `libnode.so` against `boot.mjs` from nativeLibraryDir (Android 10+ W^X).
 */
object NodeRuntime {
    private const val BINARY_NAME = "libnode.so"
    private const val STOP_GRACE_MS = 8_000L

    private val lock = Any()
    private val mainHandler = Handler(Looper.getMainLooper())
    private val stopping = AtomicBoolean(false)
    private val starting = AtomicBoolean(false)

    @Volatile
    private var process: Process? = null

    private var latestNetworkOnline: Boolean? = null
    private var sentNetworkOnline: Boolean? = null

    @Volatile
    var unexpectedExitListener: ((Int) -> Unit)? = null

    fun start(context: Context) {
        val live = process
        if (live != null && live.isAlive) {
            HostLog.event("node start skipped: already running")
            return
        }
        if (!starting.compareAndSet(false, true)) return
        val app = context.applicationContext
        Thread({
            try {
                startBlocking(app)
            } catch (error: Exception) {
                val message = error.message ?: error.javaClass.simpleName
                HostLog.event("node start failed: $message")
                mainHandler.post {
                    HostState.markNodeError(message)
                    if (!stopping.get()) unexpectedExitListener?.invoke(-1)
                }
            } finally {
                starting.set(false)
            }
        }, "levix-node-start").start()
    }

    fun stop() {
        stopping.set(true)
        val live: Process?
        synchronized(lock) {
            live = process
        }
        if (live == null) return
        HostLog.event("node stop requested")
        live.destroy()
        val deadline = System.currentTimeMillis() + STOP_GRACE_MS
        while (live.isAlive && System.currentTimeMillis() < deadline) {
            try {
                Thread.sleep(50L)
            } catch (_: InterruptedException) {
                break
            }
        }
        if (live.isAlive) {
            HostLog.event("node stop: sending SIGKILL")
            live.destroyForcibly()
        }
        synchronized(lock) {
            if (process === live) {
                process = null
                sentNetworkOnline = null
            }
            latestNetworkOnline = null
        }
    }

    fun isAlive(): Boolean {
        val live = process
        return live != null && live.isAlive
    }

    fun setNetworkOnline(online: Boolean) {
        synchronized(lock) {
            latestNetworkOnline = online
            val live = process
            if (live == null || !live.isAlive) return
            if (sentNetworkOnline == online) return
            if (writeNetworkCommandLocked(live, online)) {
                sentNetworkOnline = online
            }
        }
    }

    private fun writeNetworkCommandLocked(child: Process, online: Boolean): Boolean {
        val cmd = if (online) "network online\n" else "network offline\n"
        return try {
            child.outputStream.write(cmd.toByteArray(StandardCharsets.UTF_8))
            child.outputStream.flush()
            HostLog.event("node stdin: ${cmd.trim()}")
            true
        } catch (e: Exception) {
            HostLog.event("failed to write to node stdin: ${e.message}")
            false
        }
    }

    private fun startBlocking(app: Context) {
        val binary = File(app.applicationInfo.nativeLibraryDir, BINARY_NAME)
        if (!binary.exists()) {
            val message = "node binary missing at nativeLibraryDir/$BINARY_NAME"
            HostLog.event(message)
            mainHandler.post { HostState.markNodeError(message) }
            return
        }
        mainHandler.post { HostState.markNodeStarting() }
        val appDir = LevixAppBundle.ensure(app)
        val initialOnline = synchronized(lock) { latestNetworkOnline } ?: HostNetwork.isValidated(app)
        if (initialOnline) {
            HostLog.event("node start: network validated")
        } else {
            HostLog.event("node start: network not validated; starting Node with WhatsApp paused")
        }
        val boot = File(appDir, LevixAppBundle.BOOT_FILE)
        val dataDir = LevixAppBundle.dataDir(app)
        // Boot facts (not operator settings): install channel and initial
        // validated-network state. Only a package installed by Google Play
        // receives --levix-play-install; --levix-network-offline prevents
        // WhatsApp from dialling before DNS/TLS work while letting Node and
        // the panel start immediately.
        val args = mutableListOf(binary.absolutePath, boot.absolutePath)
        if (PlayExperience.installedByPlay(app)) args.add("--levix-play-install")
        if (!initialOnline) args.add("--levix-network-offline")
        val builder = ProcessBuilder(args)
            .directory(appDir)
            .redirectErrorStream(true)
        val env = builder.environment()
        env["LEVIX_ANDROID"] = "1"
        env["LEVIX_DATA_DIR"] = dataDir.absolutePath
        env["LEVIX_OPEN_BROWSER"] = "0"
        env["HOME"] = dataDir.absolutePath
        env["TMPDIR"] = app.cacheDir.absolutePath
        env["NODE_DISABLE_COLORS"] = "1"
        env["LD_LIBRARY_PATH"] = app.applicationInfo.nativeLibraryDir
        env["OPENSSL_CONF"] = "/dev/null"
        val ffmpegBinary = File(app.applicationInfo.nativeLibraryDir, "libffmpeg.so")
        if (ffmpegBinary.exists()) {
            env["LEVIX_FFMPEG_PATH"] = ffmpegBinary.absolutePath
        }
        val started = try {
            builder.start()
        } catch (error: Exception) {
            HostLog.event("node start failed: ${error.javaClass.simpleName}: ${error.message}")
            mainHandler.post { HostState.markNodeError(error.message ?: "start failed") }
            return
        }
        synchronized(lock) {
            process = started
            sentNetworkOnline = initialOnline
            val currentOnline = latestNetworkOnline ?: HostNetwork.isValidated(app)
            if (currentOnline != initialOnline && writeNetworkCommandLocked(started, currentOnline)) {
                sentNetworkOnline = currentOnline
            }
        }
        HostLog.event("node started")
        Thread({ pumpOutput(started) }, "levix-node-out").apply { isDaemon = true }.start()
        Thread({ awaitExit(started) }, "levix-node-wait").apply { isDaemon = true }.start()
    }

    /**
     * Reads Node's stdout line by line, and never closes the read end itself.
     *
     * A `use` block here closed the pipe as soon as the loop ended, including
     * when `readLine()` returned null or a listener threw while Node was still
     * running. Node's next `console.log` then failed with EPIPE, its fatal
     * handler wrote to the same closed pipe, and the pair filed 130 crash
     * reports before Android's SIGTERM arrived (fixed on the Node side in
     * src/utils/stdio.cjs, and here at the source). Only the process teardown
     * closes these descriptors: `stop()` destroys the child and `awaitExit`
     * reaps it.
     *
     * A line listener that throws must not take the thread down either, or the
     * rest of Node's startup lines are lost and the panel never reports ready.
     */
    private fun pumpOutput(child: Process) {
        val reader = BufferedReader(InputStreamReader(child.inputStream, StandardCharsets.UTF_8))
        while (true) {
            val line = try {
                reader.readLine() ?: break
            } catch (_: java.io.IOException) {
                // Node closed its end, or the process was destroyed.
                break
            }
            try {
                handleLine(line)
            } catch (error: Throwable) {
                HostLog.event("node line handler failed: ${error.javaClass.simpleName}")
            }
        }
    }

    private fun handleLine(line: String) {
        when {
            line.startsWith("version ") -> {
                val version = line.removePrefix("version ").trim()
                HostLog.event("node $line")
                mainHandler.post { HostState.setNodeVersion(version) }
            }
            line.startsWith("platform ") -> {
                val platform = line.removePrefix("platform ").trim()
                HostLog.event("node $line")
                mainHandler.post { HostState.setNodePlatform(platform) }
            }
            line.startsWith("arch ") -> {
                val arch = line.removePrefix("arch ").trim()
                HostLog.event("node $line")
                mainHandler.post { HostState.setNodeArch(arch) }
            }
            line == "sqlite ok" -> {
                HostLog.event("node sqlite ok")
                mainHandler.post { HostState.markSqliteOk() }
            }
            line.startsWith("tls ok ") -> {
                HostLog.event("node $line")
                mainHandler.post { HostState.markTlsOk() }
            }
            line.startsWith("tls wait ") || line.startsWith("tls skipped ") || line.startsWith("tls error ") -> {
                HostLog.event("node $line")
            }
            line.startsWith("sqlite error ") -> {
                HostLog.event("node $line")
                mainHandler.post { HostState.markNodeError(line) }
            }
            line == "Database ready" -> {
                HostLog.event("node $line")
                mainHandler.post { HostState.markDatabaseReady() }
            }
            line.startsWith("Commands loaded ") -> {
                val count = line.removePrefix("Commands loaded ").trim().toIntOrNull()
                HostLog.event("node $line")
                mainHandler.post { HostState.markCommandsLoaded(count) }
            }
            line.startsWith("Panel listening ") -> {
                val url = line.removePrefix("Panel listening ").trim()
                HostLog.event("node $line")
                mainHandler.post { HostState.markPanelListening(url) }
            }
            line == "Levix ready" -> {
                HostLog.event("node $line")
                mainHandler.post {
                    HostState.markLevixReady()
                    HostState.heartbeat()
                }
            }
            line.startsWith("heartbeat ") -> {
                mainHandler.post {
                    HostState.heartbeat()
                    HostState.markNodeAlive()
                }
                HostLog.heartbeat(HostState.snapshot.heartbeatCount + 1L)
            }
            line.startsWith("whatsapp session ") -> {
                val data = line.removePrefix("whatsapp session ").trim()
                // Five tokens since Phase 02b: state|code|reason|stage|pairingMethod.
                // A line from a host that has not been rebuilt has three, so the
                // last two are nullable rather than required.
                val session = parseWhatsAppSessionLine(data)
                HostLog.event("node whatsapp: state=${session.state} code=${session.code} reason=${session.reason} stage=${session.stage}")
                mainHandler.post {
                    HostState.setWhatsAppStatus(session.state, session.code, session.reason, session.stage, session.pairingMethod)
                }
            }
            line.startsWith("pid ") -> HostLog.event("node $line")
            else -> {
                val trimmed = line.trim()
                if (trimmed.isEmpty() || looksSecret(trimmed)) return
                if (isNoisyLoggerLine(trimmed)) return
                HostLog.event("node: ${trimmed.take(200)}")
                mainHandler.post { HostState.setNodeLine(trimmed.take(200)) }
            }
        }
    }

    private fun awaitExit(child: Process) {
        val code = try {
            child.waitFor()
        } catch (_: InterruptedException) {
            -1
        }
        synchronized(lock) {
            if (process === child) {
                process = null
                sentNetworkOnline = null
            }
        }
        val user = stopping.getAndSet(false)
        if (user) {
            HostLog.event("node exited after user stop code=$code")
            mainHandler.post { HostState.markNodeStopped() }
        } else {
            HostLog.event("node crashed code=$code")
            mainHandler.post {
                HostState.markNodeError("exited $code")
                unexpectedExitListener?.invoke(code)
            }
        }
    }

    private fun looksSecret(line: String): Boolean {
        val lower = stripAnsi(line).lowercase()
        return lower.contains("setup code") ||
            lower.contains("password") ||
            lower.contains("api key") ||
            lower.contains("token") ||
            lower.contains("secret")
    }

    private fun isNoisyLoggerLine(line: String): Boolean {
        val plain = stripAnsi(line)
        return plain.contains("INFO:") ||
            plain.contains("WARN:") ||
            plain.contains("DEBUG:") ||
            plain.contains("TRACE:")
    }

    private fun stripAnsi(line: String): String {
        return ANSI.replace(line, "")
    }

    private val ANSI = Regex("\u001B\\[[0-9;]*m")
}
