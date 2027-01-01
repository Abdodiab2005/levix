// file: frontend/src/views/commands/CommandDetails.tsx

import { ChevronDown, Copy, Edit3, Lock } from "lucide-react";
import {
  Badge,
  CodeText,
  Field,
  IconButton,
  SaveField,
  Select,
  useSavedValue,
} from "../../components/ui";
import type { CommandItem, PermissionLevel } from "../../types";
import { cn } from "../../utils/cn";
import { AliasToken } from "./AliasToken";
import { type CommandActions, useCommandLabels } from "./shared";

/**
 * Editable permission for one command. A locked command (`userAdminRequired`)
 * performs a real WhatsApp admin action, so the level is fixed and shown as a
 * read-only field with the reason instead of a control the server would refuse.
 */
export function CommandPermissionControl({
  command,
  levels,
  actions,
}: {
  command: CommandItem;
  levels: string[];
  actions: CommandActions;
}) {
  const { t, permissionLabel } = useCommandLabels();
  const field = useSavedValue(command.permission, "commandUpdateFailed");

  if (command.permissionLocked) {
    return (
      <fieldset
        aria-label={`${t("thRequiredRole")}: ${command.name}`}
        className="flex min-h-11 items-center gap-2.5 rounded-xl border border-line bg-panel-raised px-3 py-2.5"
      >
        <Lock size={16} className="shrink-0 text-muted" aria-hidden />
        <span className="min-w-0 whitespace-normal break-words text-sm text-text-main">
          {permissionLabel(command.permission)}
        </span>
      </fieldset>
    );
  }

  return (
    <SaveField
      dirty={field.dirty}
      saving={field.status === "saving"}
      justSaved={field.status === "saved"}
      error={field.error}
      onSave={() => field.save((next) => actions.onSavePermission(command, next))}
      onRevert={field.revert}
      saveLabel={t("save")}
      savedLabel={t("saved")}
    >
      <Select
        aria-label={`${t("thRequiredRole")}: ${command.name}`}
        value={field.value}
        onChange={(event) => field.setValue(event.target.value as PermissionLevel)}
      >
        {levels.map((level) => (
          <option key={level} value={level}>
            {permissionLabel(level)}
          </option>
        ))}
      </Select>
    </SaveField>
  );
}

export function CommandStatusBadge({ enabled }: { enabled: boolean }) {
  const { t } = useCommandLabels();
  return (
    <Badge tone={enabled ? "ok" : "neutral"} className="whitespace-normal text-center">
      {enabled ? t("statusEnabled") : t("statusDisabled")}
    </Badge>
  );
}

/** The chevron that opens and closes a row's details panel. */
export function DetailsToggle({
  open,
  controls,
  onToggle,
}: {
  open: boolean;
  controls: string;
  onToggle: () => void;
}) {
  const { t } = useCommandLabels();
  return (
    <IconButton
      size="md"
      variant="ghost"
      label={open ? t("hideDetails") : t("details")}
      aria-expanded={open}
      aria-controls={controls}
      icon={<ChevronDown size={18} className={cn("transition-transform", open && "rotate-180")} />}
      onClick={onToggle}
    />
  );
}

/**
 * The panel under a command row. Same markup on mobile and desktop; shows the
 * description, aliases, permission, scope, the override marker and the usage
 * lines, each with a copy button that copies the command with the live prefix.
 */
export function CommandDetails({
  command,
  prefix,
  levels,
  actions,
}: {
  command: CommandItem;
  prefix: string;
  levels: string[];
  actions: CommandActions;
}) {
  const { t, describe, scopeLabel, permissionLabel, usageLines } = useCommandLabels();
  const description = describe(command);
  const usages = usageLines(command, prefix);

  return (
    <div className="flex flex-col gap-5">
      {description && (
        <p dir="auto" className="min-w-0 break-words text-sm leading-relaxed text-muted">
          {description}
        </p>
      )}

      <div className="grid grid-cols-1 gap-x-5 gap-y-5 sm:grid-cols-2">
        <Field className="min-w-0" label={t("thAliases")}>
          <div className="flex flex-wrap items-center gap-1.5">
            {command.aliases?.length ? (
              command.aliases.map((alias) => (
                <AliasToken key={alias} alias={alias} prefix={prefix} />
              ))
            ) : (
              <span className="text-sm text-muted">{t("noAliases")}</span>
            )}
            <IconButton
              label={t("editAliases")}
              icon={<Edit3 size={16} />}
              onClick={() => actions.onEditAliases(command)}
            />
          </div>
        </Field>

        <Field className="min-w-0" label={t("thRequiredRole")}>
          <CommandPermissionControl command={command} levels={levels} actions={actions} />
          {command.permissionLocked && (
            <p className="text-xs text-muted">{t("permissionLockedReason")}</p>
          )}
        </Field>

        <Field className="min-w-0" label={t("thScope")}>
          <div>
            <Badge tone="info">{scopeLabel(command.chat)}</Badge>
          </div>
        </Field>

        <Field className="min-w-0" label={t("thStatus")}>
          <div className="flex flex-wrap items-center gap-1.5">
            <CommandStatusBadge enabled={command.enabled} />
            {command.overridden && <Badge tone="info">{t("overridden")}</Badge>}
          </div>
          <p className="text-xs text-muted">
            {t("defaultLabel")}: {permissionLabel(command.defaultPermission)}
          </p>
        </Field>
      </div>

      {usages.length > 0 && (
        <Field className="min-w-0" label={t("usage")}>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {usages.map((line) => (
              <li key={line}>
                <div className="flex min-h-11 items-center gap-2 rounded-xl bg-panel-raised px-3 py-2">
                  <CodeText className="min-w-0 flex-1 whitespace-pre-wrap break-words text-xs leading-relaxed text-muted">
                    {line}
                  </CodeText>
                  <IconButton
                    label={t("copyCommand")}
                    variant="ghost"
                    icon={<Copy size={16} />}
                    onClick={() => actions.onCopy(line)}
                  />
                </div>
              </li>
            ))}
          </ul>
        </Field>
      )}
    </div>
  );
}
