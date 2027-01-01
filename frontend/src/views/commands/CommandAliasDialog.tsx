// file: frontend/src/views/commands/CommandAliasDialog.tsx

import { Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../../api/client";
import { useToast } from "../../components/Toasts";
import { Button, CodeText, Dialog, DialogActions, Field, Input } from "../../components/ui";
import { useI18n } from "../../context/I18nContext";
import type { CommandItem } from "../../types";
import { AliasToken } from "./AliasToken";
import { commandErrorKey } from "./shared";

/**
 * The alias editor. Validation is unchanged: a leading prefix (or slash) is
 * stripped, the token is lowercased, duplicates are refused, and Save replaces
 * the whole list on the server before the row updates.
 */
export function CommandAliasDialog({
  command,
  prefix,
  onClose,
  onSaved,
}: {
  command: CommandItem | null;
  prefix: string;
  onClose: () => void;
  onSaved: (command: CommandItem, aliases: string[]) => void;
}) {
  const { t } = useI18n();
  const { toast } = useToast();
  const [tempAliases, setTempAliases] = useState<string[]>([]);
  const [newAliasText, setNewAliasText] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!command) return;
    setTempAliases(Array.isArray(command.aliases) ? [...command.aliases] : []);
    setNewAliasText("");
    setSaving(false);
  }, [command]);

  const addAlias = () => {
    const clean = newAliasText
      .trim()
      .replace(/^[!/#.?$]+/, "")
      .toLowerCase();
    if (!clean) return;
    if (tempAliases.includes(clean)) {
      toast(t("aliasAlreadyAdded"), "warning");
      return;
    }
    setTempAliases([...tempAliases, clean]);
    setNewAliasText("");
  };

  const removeAlias = (alias: string) => {
    setTempAliases(tempAliases.filter((value) => value !== alias));
  };

  const saveAliases = async () => {
    if (!command) return;
    setSaving(true);
    try {
      await api.updateCommand(command.name, { aliases: tempAliases });
      onSaved(command, tempAliases);
      toast(t("savedSuccessfully"), "success");
      onClose();
    } catch (err: unknown) {
      toast(t(commandErrorKey(err, "commandUpdateFailed")), "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      isOpen={Boolean(command)}
      onClose={onClose}
      title={
        command ? (
          <>
            {t("aliasesFor")} <CodeText>{`${prefix}${command.name}`}</CodeText>
          </>
        ) : (
          t("aliasesFor")
        )
      }
      footer={
        <DialogActions
          cancelLabel={t("cancel")}
          onCancel={onClose}
          confirmLabel={saving ? t("saving") : t("save")}
          onConfirm={saveAliases}
          loading={saving}
        />
      }
    >
      <div className="flex flex-col gap-4 py-1">
        <p className="text-sm text-muted">{t("aliasesHelp")}</p>

        <Field label={t("thAliases")}>
          <div className="flex flex-wrap items-center gap-2">
            {tempAliases.length > 0 ? (
              tempAliases.map((alias) => (
                <AliasToken
                  key={alias}
                  alias={alias}
                  prefix={prefix}
                  onRemove={() => removeAlias(alias)}
                />
              ))
            ) : (
              <span className="text-sm text-muted">{t("noAliases")}</span>
            )}
          </div>
        </Field>

        <Field label={t("addAlias")} htmlFor="new-alias-input">
          <div className="flex items-center gap-2">
            <Input
              id="new-alias-input"
              type="text"
              value={newAliasText}
              onChange={(event) => setNewAliasText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  addAlias();
                }
              }}
              placeholder={t("newAliasPlaceholder")}
              className="min-w-0 flex-1"
            />
            <Button variant="secondary" icon={<Plus size={16} />} onClick={addAlias}>
              {t("add")}
            </Button>
          </div>
        </Field>
      </div>
    </Dialog>
  );
}
