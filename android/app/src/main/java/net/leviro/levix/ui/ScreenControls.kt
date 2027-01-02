package net.leviro.levix.ui

import android.content.Context
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import net.leviro.levix.HostBattery
import net.leviro.levix.R
import net.leviro.levix.UiPrefs

/** Controls shared by Home and Settings so neither screen duplicates them. */
object ScreenControls {
    fun languageName(context: Context, code: String): String = context.getString(
        when (code) {
            "ar" -> R.string.language_name_ar
            "en" -> R.string.language_name_en
            "pt-BR" -> R.string.language_name_pt_br
            else -> R.string.language_name_es_419
        },
    )

    fun showLanguagePicker(context: Context) {
        val names = UiPrefs.LANGUAGES.map { languageName(context, it) }.toTypedArray()
        val checked = UiPrefs.LANGUAGES.indexOf(UiPrefs.language(context)).coerceAtLeast(0)
        MaterialAlertDialogBuilder(context)
            .setTitle(R.string.language_picker_title)
            .setSingleChoiceItems(names, checked) { dialog, which ->
                dialog.dismiss()
                val language = UiPrefs.LANGUAGES[which]
                if (language != UiPrefs.language(context)) {
                    UiPrefs.set(context, language, UiPrefs.theme(context), "language")
                }
            }
            .show()
    }

    /** Wires a [ListRow] to the current battery-exemption state. */
    fun bindBatteryRow(row: ListRow) {
        val context = row.context
        if (!HostBattery.isUnrestricted(context)) {
            row.setSubtitle(R.string.battery_restricted_hint)
            row.setBadge(R.string.status_restricted, ListRow.Tone.WARN)
            row.setShowChevron(true)
            row.onRowClick { HostBattery.requestUnrestricted(context) }
        } else {
            row.setSubtitle(R.string.battery_ok_short)
            row.setBadge(R.string.status_protected, ListRow.Tone.OK)
            row.setShowChevron(false)
            row.onRowClick(null)
        }
    }
}
