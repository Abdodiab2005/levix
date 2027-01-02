// file: frontend/src/views/schedules/StatusFields.tsx
// The status part of the schedule form: who sees the post.

import { RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../../api/client";
import {
  Button,
  Callout,
  Checkbox,
  Input,
  RadioGroup,
  Spinner,
  StatusText,
  UserText,
} from "../../components/ui";
import { useI18n } from "../../context/I18nContext";
import type { StatusAudienceMode, StatusContact } from "../../types";
import { fill } from "../../utils/fill";
import { userErrorMessage } from "../../utils/userError";

export function StatusAudienceFields({
  mode,
  onModeChange,
  selected,
  onSelectedChange,
}: {
  mode: StatusAudienceMode;
  onModeChange: (mode: StatusAudienceMode) => void;
  selected: string[];
  onSelectedChange: (ids: string[]) => void;
}) {
  const { t } = useI18n();
  const [contacts, setContacts] = useState<StatusContact[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [search, setSearch] = useState("");
  const choosing = mode !== "all";

  // Read on demand: the backend fetches the address book from the phone.
  useEffect(() => {
    if (!choosing || contacts) return;
    let active = true;
    setError(null);
    api
      .getStatusContacts()
      .then((res) => {
        if (!active) return;
        setContacts([...res.contacts].sort((a, b) => a.name.localeCompare(b.name)));
      })
      .catch((err) => {
        if (active) setError(userErrorMessage(t, err, "statusErrorContacts"));
      });
    return () => {
      active = false;
    };
  }, [choosing, attempt]);

  const needle = search.trim().toLowerCase();
  const digits = needle.replace(/\D/g, "");
  const shown = (contacts ?? []).filter(
    (c) =>
      !needle ||
      c.name.toLowerCase().includes(needle) ||
      (digits !== "" && c.phone.includes(digits)),
  );
  const chosen = new Set(selected);

  return (
    <div className="flex flex-col gap-2">
      <RadioGroup
        label={t("statusAudienceLabel")}
        name="status-audience"
        value={mode}
        onChange={(next) => {
          // A list built to exclude people must never become the list to share with.
          onSelectedChange([]);
          onModeChange(next);
        }}
        options={[
          { value: "all", label: t("statusAudienceAll") },
          { value: "except", label: t("statusAudienceExcept") },
          { value: "only", label: t("statusAudienceOnly") },
        ]}
      />
      <p className="text-xs text-muted">{t("statusAudienceNote")}</p>

      {choosing && error && (
        <Callout
          tone="warn"
          title={error}
          action={
            <Button
              variant="secondary"
              size="sm"
              icon={<RotateCcw size={14} />}
              onClick={() => setAttempt((value) => value + 1)}
            >
              {t("retryLoad")}
            </Button>
          }
        />
      )}
      {choosing && !error && !contacts && (
        <div className="flex justify-center p-4">
          <Spinner label={t("statusContactsLoading")} />
        </div>
      )}
      {choosing && !error && contacts && (
        <>
          <Input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("statusContactSearch")}
            aria-label={t("statusContactSearch")}
          />
          <StatusText tone="muted" className="text-xs">
            {fill(t("statusContactsSelected"), { count: selected.length })}
          </StatusText>
          <div className="max-h-64 overflow-y-auto rounded-xl border border-line bg-panel-raised px-3">
            {shown.map((contact) => (
              <Checkbox
                key={contact.id}
                checked={chosen.has(contact.id)}
                onChange={(e) =>
                  onSelectedChange(
                    e.target.checked
                      ? [...selected, contact.id]
                      : selected.filter((id) => id !== contact.id),
                  )
                }
                label={
                  <>
                    <UserText lines={1}>{contact.name}</UserText>
                    <bdi dir="ltr" className="block text-xs text-muted">
                      {contact.phone}
                    </bdi>
                  </>
                }
              />
            ))}
            {shown.length === 0 && (
              <p className="py-4 text-center text-sm text-muted">{t("noRecipientsFound")}</p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
