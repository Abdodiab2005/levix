// file: frontend/src/views/plus/VisibilityTab.tsx
import { EyeOff } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api/client";
import {
  Checkbox,
  CodeText,
  Field,
  FormActions,
  LoadingState,
  SearchList,
  Section,
  Select,
  StatusText,
  Toggle,
  useDirtyForm,
} from "../../components/ui";
import { useI18n } from "../../context/I18nContext";
import { fill } from "../../utils/fill";
import { RetryError } from "../settings/RetryError";
import { plusErrorCode, plusErrorMessage, plusGet, plusPut, withPlus } from "./plusApi";
import { createWriteQueue } from "./plusUiLogic";
import type { PlusVisibility } from "./types";

export function VisibilityTab({ onInactive }: { onInactive: () => void }) {
  const { t } = useI18n();
  const [visibility, setVisibility] = useState<PlusVisibility | null>(null);
  const [commands, setCommands] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let live = true;
    setLoading(true);
    Promise.all([
      plusGet<PlusVisibility>("/visibility"),
      api.get<{ commands: Array<{ name: string }> }>("/commands"),
    ])
      .then(([next, catalog]) => {
        if (!live) return;
        setVisibility(next);
        setCommands(catalog.commands.map((command) => command.name));
        setError(null);
      })
      .catch((err) => {
        if (!live) return;
        const code = plusErrorCode(err);
        if (code === "inactive") onInactive();
        setError(plusErrorMessage(t, err));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [reloadToken, onInactive, t]);

  if (loading && !visibility) return <LoadingState text={t("loading")} />;
  if (error && !visibility) {
    return (
      <RetryError
        icon={<EyeOff size={28} />}
        error={error}
        onRetry={() => setReloadToken((value) => value + 1)}
      />
    );
  }
  if (!visibility) return null;

  return (
    <VisibilityForm
      visibility={visibility}
      commands={commands}
      onSaved={setVisibility}
      onInactive={onInactive}
    />
  );
}

type ProgressFormData = {
  hideProgress: PlusVisibility["hideProgress"];
  commands: string[];
};

function VisibilityForm({
  visibility,
  commands,
  onSaved,
  onInactive,
}: {
  visibility: PlusVisibility;
  commands: string[];
  onSaved: (next: PlusVisibility) => void;
  onInactive: () => void;
}) {
  const { t } = useI18n();
  const commandsKey = useMemo(() => visibility.commands.join(","), [visibility.commands]);
  const savedBaseline = useMemo<ProgressFormData>(
    () => ({
      hideProgress: visibility.hideProgress,
      commands: visibility.commands,
    }),
    [visibility.hideProgress, commandsKey],
  );
  const form = useDirtyForm<ProgressFormData>(
    savedBaseline,
    "plusExtErrorFailed",
    plusErrorMessage,
  );
  const prevBaselineRef = useRef(savedBaseline);

  useEffect(() => {
    if (prevBaselineRef.current !== savedBaseline) {
      const prev = prevBaselineRef.current;
      prevBaselineRef.current = savedBaseline;
      const userEditedProgress = form.draft.hideProgress !== prev.hideProgress;
      const userEditedCommands = form.draft.commands.join(",") !== prev.commands.join(",");
      if (userEditedProgress || userEditedCommands) {
        form.setDraft({
          hideProgress: userEditedProgress ? form.draft.hideProgress : savedBaseline.hideProgress,
          commands: userEditedCommands ? form.draft.commands : savedBaseline.commands,
        });
      }
    }
  }, [savedBaseline, form.draft.hideProgress, form.draft.commands, form.setDraft]);

  const writeQueueRef = useRef(createWriteQueue());
  const savedRef = useRef(visibility);
  savedRef.current = visibility;

  const [savingWatermark, setSavingWatermark] = useState(false);
  const [watermarkError, setWatermarkError] = useState<string | null>(null);
  const [search, setSearch] = useState("");

  const visibleCommands = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return commands;
    return commands.filter((name) => name.toLowerCase().includes(needle));
  }, [commands, search]);

  async function setWatermark(hide: boolean) {
    setSavingWatermark(true);
    setWatermarkError(null);
    try {
      const next = await writeQueueRef.current.enqueue(async () => {
        const current = savedRef.current;
        return withPlus(
          () =>
            plusPut<PlusVisibility>("/visibility", {
              hideWatermark: hide,
              hideProgress: current.hideProgress,
              commands: current.commands,
            }),
          onInactive,
        );
      });
      savedRef.current = next;
      onSaved(next);
    } catch (err) {
      const code = plusErrorCode(err);
      if (code !== "inactive") setWatermarkError(plusErrorMessage(t, err));
    } finally {
      setSavingWatermark(false);
    }
  }

  function toggleCommand(name: string, checked: boolean) {
    form.setField(
      "commands",
      checked
        ? [...form.draft.commands, name]
        : form.draft.commands.filter((item) => item !== name),
    );
  }

  return (
    <Section>
      <div className="flex flex-col gap-1.5">
        <Toggle
          checked={visibility.hideWatermark}
          disabled={savingWatermark}
          label={t("plusVisibilityWatermark")}
          description={t("plusVisibilityWatermarkHint")}
          onChange={(value) => void setWatermark(value)}
        />
        {watermarkError && <StatusText>{watermarkError}</StatusText>}
      </div>

      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void form.save(async (draft) => {
            const next = await writeQueueRef.current.enqueue(async () => {
              const current = savedRef.current;
              return withPlus(
                () =>
                  plusPut<PlusVisibility>("/visibility", {
                    hideWatermark: current.hideWatermark,
                    hideProgress: draft.hideProgress,
                    commands: draft.commands,
                  }),
                onInactive,
              );
            });
            savedRef.current = next;
            onSaved(next);
          });
        }}
      >
        <Field label={t("plusVisibilityProgress")} htmlFor="plus-hide-progress">
          <Select
            id="plus-hide-progress"
            value={form.draft.hideProgress}
            onChange={(event) =>
              form.setField("hideProgress", event.target.value as PlusVisibility["hideProgress"])
            }
          >
            <option value="none">{t("plusProgressNone")}</option>
            <option value="all">{t("plusProgressAll")}</option>
            <option value="selected">{t("plusProgressSelected")}</option>
          </Select>
        </Field>

        {form.draft.hideProgress === "selected" && (
          <Field
            label={t("plusVisibilityCommands")}
            htmlFor="plus-visibility-search"
            description={`${fill(t("plusVisibilitySelectedCount"), {
              n: form.draft.commands.length,
              max: commands.length,
            })} · ${t("plusVisibilityCommandsHint")}`}
          >
            <SearchList
              query={search}
              onQueryChange={setSearch}
              searchId="plus-visibility-search"
              searchDescribedBy="plus-visibility-search-message"
              searchPlaceholder={t("plusMessagesSearch")}
              searchLabel={t("plusVisibilityCommands")}
              surface="scroll"
              resultsClassName="h-72 p-3"
            >
              {visibleCommands.length === 0 ? (
                <p className="m-auto text-center text-sm text-muted">{t("emptyMatches")}</p>
              ) : (
                <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                  {visibleCommands.map((name) => (
                    <Checkbox
                      key={name}
                      checked={form.draft.commands.includes(name)}
                      onChange={(event) => toggleCommand(name, event.target.checked)}
                      label={<CodeText className="text-xs">{name}</CodeText>}
                    />
                  ))}
                </div>
              )}
            </SearchList>
          </Field>
        )}

        <FormActions
          dirty={form.dirty}
          saving={form.status === "saving"}
          justSaved={form.status === "saved"}
          error={form.error}
          onDiscard={form.revert}
          saveLabel={t("save")}
          discardLabel={t("discard")}
          unsavedLabel={t("unsavedChanges")}
          savedLabel={t("saved")}
        />
      </form>
    </Section>
  );
}
