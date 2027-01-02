package net.leviro.levix

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.Lifecycle
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import net.leviro.levix.media.MediaHubActivity
import net.leviro.levix.ui.LevixHeader
import net.leviro.levix.ui.ListRow
import net.leviro.levix.ui.Motion
import net.leviro.levix.ui.PowerButton
import net.leviro.levix.ui.ScreenControls

class MainActivity : AppCompatActivity(), CoachMarkOverlay.Host {
    private val uiHandler = Handler(Looper.getMainLooper())

    private lateinit var powerButton: PowerButton
    private lateinit var homeTitle: TextView
    private lateinit var activationSteps: TextView
    private lateinit var heroSubtitleText: TextView
    private lateinit var statusHint: TextView
    private lateinit var panelButton: Button

    private lateinit var rowWhatsApp: ListRow
    private lateinit var rowEngine: ListRow
    private lateinit var rowBattery: ListRow

    private var requestedAt = 0L
    private var renderedState: HomePresentation.State? = null
    private var openedShare: PendingShare? = null
    private var unsubscribe: (() -> Unit)? = null
    private val timeout = Runnable { render(HostState.snapshot) }

    // The home tour. Null means it is not on screen; the step it is on is
    // carried in saved state so a rotation or a theme change does not restart
    // the tour from the first stop.
    private var coachMarks: CoachMarkOverlay? = null
    private val coachBack = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            coachMarks?.goBack()
        }
    }

    private val notificationPermission = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        if (granted) {
            statusHint.visibility = View.GONE
            startHost()
        } else {
            requestedAt = 0L
            render(HostState.snapshot)
            statusHint.text = getString(R.string.notifications_required)
            statusHint.visibility = View.VISIBLE
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        setTheme(R.style.Theme_Levix)
        super.onCreate(savedInstanceState)
        SystemBars.applyEdgeToEdge(window)
        setContentView(R.layout.activity_main)
        onBackPressedDispatcher.addCallback(this, coachBack)

        val header = findViewById<LevixHeader>(R.id.homeHeader)
        val scroll = findViewById<View>(R.id.rootScrollView)
        ViewCompat.setOnApplyWindowInsetsListener(findViewById(R.id.homeRoot)) { _, windowInsets ->
            val insets = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
            )
            header.applySystemInsets(insets.left, insets.top, insets.right)
            scroll.setPadding(insets.left, 0, insets.right, insets.bottom)
            windowInsets
        }

        header.addAction(R.drawable.ic_globe, R.string.action_switch_language) {
            ScreenControls.showLanguagePicker(this)
        }
        header.addAction(R.drawable.ic_settings, R.string.action_settings) {
            startActivity(Intent(this, SettingsActivity::class.java))
        }
        if (savedInstanceState == null) header.playBrandIntro()

        requestedAt = savedInstanceState?.getLong("requestedAt") ?: 0L

        powerButton = findViewById(R.id.powerButton)
        homeTitle = findViewById(R.id.homeTitle)
        activationSteps = findViewById(R.id.activationSteps)
        heroSubtitleText = findViewById(R.id.heroSubtitleText)
        statusHint = findViewById(R.id.statusHint)
        panelButton = findViewById(R.id.panelButton)

        rowWhatsApp = findViewById(R.id.rowWhatsApp)
        rowEngine = findViewById(R.id.rowEngine)
        rowBattery = findViewById(R.id.rowBattery)

        powerButton.onPower { onPowerTapped() }
        panelButton.setOnClickListener { performPrimaryAction() }
        rowWhatsApp.onRowClick { WhatsAppStatusSheet.show(this) }
        findViewById<ListRow>(R.id.rowMediaHub).onRowClick {
            startActivity(Intent(this, MediaHubActivity::class.java))
        }
        findViewById<ListRow>(R.id.rowDiagnostics).onRowClick {
            LogsActionsSheet.show(this)
        }
        findViewById<ListRow>(R.id.rowShowGuide).onRowClick {
            startCoachMarks(0)
        }

        render(HostState.snapshot)
        maybeOpenPanel(intent)
        restoreCoachMarks(savedInstanceState)
        if (savedInstanceState == null && coachMarks == null) {
            Motion.riseIn(findViewById(R.id.homeRows))
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (maybeShowOnboarding(intent)) return
        maybeOpenPanel(intent)
    }

    private fun restoreCoachMarks(savedState: Bundle?) {
        if (savedState != null) {
            if (savedState.getBoolean(STATE_COACH_ACTIVE, false)) {
                startCoachMarks(savedState.getInt(STATE_COACH_TARGET, 0))
            }
            return
        }
        maybeShowOnboarding(intent)
    }

    private fun maybeShowOnboarding(intent: Intent?): Boolean {
        val shareWaiting = PendingShares.peek() != null
        val shouldStart = OnboardingGate.shouldShow(
            intent?.action,
            intent?.hasCategory(Intent.CATEGORY_LAUNCHER) == true,
            intent?.getBooleanExtra(EXTRA_OPEN_PANEL, false) == true,
            OnboardingGate.completed(this),
        ) || (shareWaiting && !OnboardingGate.completed(this))
        if (!shouldStart) return false
        startCoachMarks(0)
        return true
    }

    // MainActivity must remain exported for the launcher. Never accept service
    // start/stop controls through its extras: another installed app can launch
    // an exported activity with arbitrary extras. The notification's harmless
    // "open panel" navigation is the only action routed through this activity.
    private fun maybeOpenPanel(intent: Intent?) {
        if (intent?.getBooleanExtra(EXTRA_OPEN_PANEL, false) == true) {
            openPanel()
        }
    }

    private fun openPanel() {
        val pending = PendingShares.peek()
        if (pending != null) {
            openPendingShare(pending)
            return
        }
        val url = HostState.snapshot.panelUrl ?: "http://127.0.0.1:3001/"
        startActivity(
            Intent(this, PanelActivity::class.java)
                .putExtra(PanelActivity.EXTRA_URL, url)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP),
        )
    }

    private fun openPendingShare(share: PendingShare) {
        openedShare = share
        val panel = Intent(this, PanelActivity::class.java)
            .putExtra(
                PanelActivity.EXTRA_URL,
                PanelActivity.urlForHash(HostState.snapshot.panelUrl, ShareIncoming.PANEL_HASH),
            )
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP)
        val clip = ShareTargetActivity.clipDataFor(share.items)
        if (clip != null) {
            panel.clipData = clip
            panel.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        startActivity(panel)
    }

    private fun maybeOpenPendingShare(snapshot: HostState.Snapshot) {
        val share = PendingShares.peek() ?: return
        if (share === openedShare) return
        if (coachMarks != null || !OnboardingGate.completed(this)) return
        if (!snapshot.running || !snapshot.levixReady) return
        if (!lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) return
        openPendingShare(share)
    }

    // ---- Home tour ---------------------------------------------------------

    private fun startCoachMarks(target: Int) {
        if (isFinishing || isDestroyed || coachMarks != null) return
        val content = findViewById<ViewGroup>(android.R.id.content) ?: return
        val overlay = CoachMarkOverlay(this)
        coachMarks = overlay
        coachBack.isEnabled = true
        ViewCompat.setImportantForAccessibility(
            findViewById(R.id.homeRoot),
            View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS,
        )
        content.addView(
            overlay,
            ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            ),
        )
        overlay.start(this, target)
    }

    override fun coachTarget(targetId: Int): View? = findViewById<View>(targetId)

    override fun coachReveal(target: View) {
        val scroll = findViewById<ScrollView>(R.id.rootScrollView)
        if (target !== scroll && !isDescendantOf(target, scroll)) return
        val targetLocation = IntArray(2)
        target.getLocationInWindow(targetLocation)
        val scrollLocation = IntArray(2)
        scroll.getLocationInWindow(scrollLocation)
        val contentTop = targetLocation[1] - scrollLocation[1] + scroll.scrollY
        val breathing = (16 * resources.displayMetrics.density).toInt()
        val max = ((scroll.getChildAt(0)?.height ?: 0) +
            scroll.paddingTop + scroll.paddingBottom - scroll.height).coerceAtLeast(0)
        scroll.scrollTo(0, (contentTop - scroll.paddingTop - breathing).coerceIn(0, max))
    }

    override fun coachShift(dy: Int) {
        findViewById<ScrollView>(R.id.rootScrollView).scrollBy(0, -dy)
    }

    override fun coachFinished(completed: Boolean) {
        val overlay = coachMarks ?: return
        coachMarks = null
        coachBack.isEnabled = false
        (overlay.parent as? ViewGroup)?.removeView(overlay)
        ViewCompat.setImportantForAccessibility(
            findViewById(R.id.homeRoot),
            View.IMPORTANT_FOR_ACCESSIBILITY_AUTO,
        )
        if (completed) OnboardingGate.markCompleted(this)
        maybeOpenPendingShare(HostState.snapshot)
    }

    private fun isDescendantOf(target: View, container: View): Boolean {
        var parent = target.parent
        while (parent != null) {
            if (parent === container) return true
            parent = (parent as? View)?.parent
        }
        return false
    }

    override fun onResume() {
        super.onResume()
        render(HostState.snapshot)
    }

    override fun onStart() {
        super.onStart()
        unsubscribe = HostState.listen {
            uiHandler.post {
                if (lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) render(HostState.snapshot)
            }
        }
    }

    override fun onStop() {
        super.onStop()
        unsubscribe?.invoke()
        unsubscribe = null
        uiHandler.removeCallbacks(timeout)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putLong("requestedAt", requestedAt)
        outState.putBoolean(STATE_COACH_ACTIVE, coachMarks != null)
        outState.putInt(STATE_COACH_TARGET, coachMarks?.currentTarget() ?: 0)
        super.onSaveInstanceState(outState)
    }

    private fun onPowerTapped() {
        val snapshot = HostState.snapshot
        if (snapshot.running) {
            powerButton.isEnabled = false
            LevixHostService.stop(this)
            return
        }
        if (HomePresentation.from(snapshot, System.currentTimeMillis(), requestedAt).action ==
            HomePresentation.Action.START
        ) {
            requestStart()
        }
    }

    private fun performPrimaryAction() {
        when (HomePresentation.from(HostState.snapshot, System.currentTimeMillis(), requestedAt).action) {
            HomePresentation.Action.START -> requestStart()
            HomePresentation.Action.CONNECTION -> PanelActivity.open(this, "connection")
            HomePresentation.Action.PANEL -> openPanel()
            HomePresentation.Action.DIAGNOSTICS -> LogsActionsSheet.show(this)
            HomePresentation.Action.NONE -> Unit
        }
    }

    private fun startHost() {
        try {
            LevixHostService.start(this)
        } catch (_: RuntimeException) {
            requestedAt = 0L
            render(HostState.snapshot)
            statusHint.setText(R.string.home_start_rejected)
            statusHint.visibility = View.VISIBLE
        }
    }

    private fun requestStart() {
        requestedAt = System.currentTimeMillis()
        render(HostState.snapshot)
        if (Build.VERSION.SDK_INT >= 33) {
            val granted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
                return
            }
        }
        statusHint.visibility = View.GONE
        startHost()
    }

    private fun render(snapshot: HostState.Snapshot) {
        if (snapshot.running) requestedAt = 0L
        val now = System.currentTimeMillis()
        val home = HomePresentation.from(snapshot, now, requestedAt)
        renderHero(snapshot, home, now)
        renderWhatsAppRow(snapshot, home)
        renderEngineRow(snapshot, home)
        ScreenControls.bindBatteryRow(rowBattery)
        maybePromptForCrash(snapshot)
        maybeOpenPendingShare(snapshot)
        coachMarks?.refresh()
    }

    private fun maybePromptForCrash(snapshot: HostState.Snapshot) {
        if (crashPromptShown || !snapshot.running || !snapshot.levixReady ||
            !lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) ||
            !CrashReports.hasPending(this)
        ) return
        crashPromptShown = true
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.crash_prompt_title)
            .setMessage(R.string.crash_prompt_body)
            .setPositiveButton(R.string.crash_prompt_review) { _, _ ->
                PanelActivity.open(this, "settings/diagnostics")
            }
            .setNegativeButton(R.string.crash_prompt_later, null)
            .setNeutralButton(R.string.crash_prompt_delete) { _, _ ->
                CrashReports.deleteAll(this)
            }
            .show()
    }

    private fun renderHero(snapshot: HostState.Snapshot, home: HomePresentation, now: Long) {
        val stopped = home.action == HomePresentation.Action.START
        val good = home.state == HomePresentation.State.READY
        val bad = home.state == HomePresentation.State.FAILED ||
            home.state == HomePresentation.State.EXPIRED
        val changed = renderedState != home.state
        renderedState = home.state

        val powerState = when {
            !snapshot.running -> if (home.busy) PowerButton.State.STARTING else PowerButton.State.OFF
            home.busy -> PowerButton.State.STARTING
            else -> PowerButton.State.RUNNING
        }
        powerButton.state = powerState
        powerButton.isEnabled = snapshot.running || stopped
        val powerLabelRes = when (powerState) {
            PowerButton.State.OFF -> R.string.power_start
            PowerButton.State.STARTING -> R.string.power_starting
            PowerButton.State.RUNNING -> R.string.power_stop
        }
        val powerDescRes = if (snapshot.running) R.string.btn_stop_host else R.string.btn_start_host
        powerButton.setLabel(
            text = getString(powerLabelRes),
            description = getString(powerDescRes),
            stateDescription = getString(home.title),
        )

        val titleColor = ContextCompat.getColor(
            this,
            when {
                good -> R.color.levix_ok
                bad -> R.color.levix_danger
                home.state == HomePresentation.State.ATTENTION -> R.color.levix_warn
                stopped -> R.color.levix_text
                else -> R.color.levix_primary_bright
            },
        )
        homeTitle.apply {
            setText(home.title)
            setTextColor(titleColor)
            if (changed && isLaidOut && Motion.enabled(context)) {
                alpha = 0.5f
                animate().alpha(1f).setDuration(180L).start()
            }
        }
        activationSteps.apply {
            visibility = if (good) View.GONE else View.VISIBLE
            setText(if (home.step == 1) R.string.home_step_start else R.string.home_step_connect)
        }
        heroSubtitleText.setText(home.body)

        panelButton.setText(if (stopped) R.string.btn_open_panel else home.actionLabel)
        panelButton.isEnabled = !stopped && home.action != HomePresentation.Action.NONE

        // A one-shot deadline replaces the unconditional one-second redraw loop.
        uiHandler.removeCallbacks(timeout)
        if (home.busy) {
            val since = when {
                !snapshot.running -> requestedAt
                home.step == 1 -> snapshot.startedAtMs
                else -> snapshot.whatsAppSinceMs
            }
            uiHandler.postDelayed(timeout, (since + HomePresentation.WAIT_MS - now).coerceAtLeast(1L))
        }
    }

    private fun renderWhatsAppRow(snapshot: HostState.Snapshot, home: HomePresentation) {
        val label = when {
            !snapshot.running -> R.string.status_offline
            home.step == 1 -> R.string.status_unknown_short
            home.state == HomePresentation.State.READY -> R.string.status_connected
            home.state == HomePresentation.State.PAIRING -> R.string.status_pairing_short
            home.state == HomePresentation.State.EXPIRED -> R.string.status_expired_short
            home.state == HomePresentation.State.FAILED -> R.string.status_failed
            home.state == HomePresentation.State.RECONNECTING -> R.string.status_reconnecting
            home.state == HomePresentation.State.PAUSED -> R.string.status_paused
            home.state == HomePresentation.State.ATTENTION -> R.string.status_terms
            home.busy -> R.string.status_starting
            else -> R.string.status_unknown_short
        }
        val tone = when {
            !snapshot.running || home.step == 1 -> ListRow.Tone.NEUTRAL
            home.state == HomePresentation.State.READY -> ListRow.Tone.OK
            home.state == HomePresentation.State.FAILED ||
                home.state == HomePresentation.State.EXPIRED -> ListRow.Tone.DANGER
            home.state == HomePresentation.State.PAIRING ||
                home.state == HomePresentation.State.RECONNECTING ||
                home.state == HomePresentation.State.PAUSED ||
                home.state == HomePresentation.State.ATTENTION -> ListRow.Tone.WARN
            home.busy -> ListRow.Tone.INFO
            else -> ListRow.Tone.NEUTRAL
        }
        rowWhatsApp.setBadge(label, tone)
        rowWhatsApp.setSubtitle(
            when {
                !snapshot.running || home.step == 1 -> R.string.card_whatsapp_desc_offline
                home.state == HomePresentation.State.READY -> R.string.card_whatsapp_desc_connected_short
                else -> R.string.home_connection_details
            },
        )
    }

    private fun renderEngineRow(snapshot: HostState.Snapshot, home: HomePresentation) {
        if (!snapshot.running) {
            rowEngine.setBadge(R.string.status_stopped, ListRow.Tone.NEUTRAL)
            rowEngine.setSubtitle(R.string.card_engine_desc_stopped_short)
            return
        }
        when {
            snapshot.levixReady && snapshot.nodeAlive && snapshot.nodeError == null -> {
                rowEngine.setBadge(R.string.status_operational, ListRow.Tone.OK)
                rowEngine.setSubtitle(R.string.card_engine_desc_running_short)
            }
            snapshot.nodeError != null -> {
                rowEngine.setBadge(R.string.status_failed, ListRow.Tone.DANGER)
                rowEngine.setSubtitle(R.string.home_engine_error_body)
            }
            else -> {
                rowEngine.setBadge(
                    if (home.busy) R.string.status_starting else R.string.status_unknown_short,
                    if (home.busy) ListRow.Tone.INFO else ListRow.Tone.NEUTRAL,
                )
                rowEngine.setSubtitle(
                    if (home.busy) R.string.card_engine_desc_starting_short else R.string.home_start_timeout,
                )
            }
        }
    }

    companion object {
        const val EXTRA_OPEN_PANEL = "openPanel"

        private const val STATE_COACH_ACTIVE = "coachActive"
        private const val STATE_COACH_TARGET = "coachTarget"

        private var crashPromptShown = false
    }
}
