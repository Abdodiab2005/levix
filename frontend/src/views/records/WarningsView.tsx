// Warnings management page (#warnings): clear and delete only.
// Composes the shared DataListPage + ConfirmDialog pattern.

import { ShieldAlert, Trash2, XCircle } from "lucide-react";
import type { FC } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api } from "../../api/client";
import { useToast } from "../../components/Toasts";
import {
  Badge,
  Disclosure,
  Field,
  FilterButton,
  IconButton,
  ListRow,
  RelativeTime,
  Select,
  SortMenu,
  UserText,
} from "../../components/ui";
import { useI18n } from "../../context/I18nContext";
import type { WarningRow } from "../../types";
import { fill } from "../../utils/fill";
import { userErrorMessage } from "../../utils/userError";
import { DataListPage, type DeleteConfirmationState, PeerLabel } from "./DataPattern";
import { cleanPeerLabel, distinctGroupsFromWarnings } from "./dataHelpers";

type WarningSort = "countDesc" | "group";

export const WarningsView: FC = () => {
  const { t } = useI18n();
  const { toast } = useToast();

  const [rows, setRows] = useState<WarningRow[]>([]);
  const [accountEpoch, setAccountEpoch] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [groupFilter, setGroupFilter] = useState("all");
  const [sort, setSort] = useState<WarningSort>("countDesc");

  const [confirmDelete, setConfirmDelete] = useState<DeleteConfirmationState | null>(null);
  const [deleting, setDeleting] = useState(false);
  const loadGen = useRef(0);

  const load = useCallback(
    async (isRefresh = false) => {
      const gen = ++loadGen.current;
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      try {
        const res = await api.getWarnings();
        if (loadGen.current !== gen) return;
        const nonEmpty = (Array.isArray(res.warnings) ? res.warnings : []).filter(
          (row) => Array.isArray(row.warnings) && row.warnings.length > 0,
        );
        setRows(nonEmpty);
        setAccountEpoch(res.accountEpoch ?? 0);
        setError(null);
      } catch (err) {
        if (loadGen.current !== gen) return;
        const msg = userErrorMessage(t, err, "warningsLoadError");
        setError(msg);
        toast(msg, "error");
      } finally {
        if (loadGen.current === gen) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [t, toast],
  );

  useEffect(() => {
    void load(false);
  }, [load]);

  const groups = useMemo(() => distinctGroupsFromWarnings(rows), [rows]);

  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    const filtered = rows.filter((row) => {
      if (groupFilter !== "all" && row.group_id !== groupFilter) return false;
      if (!needle) return true;
      return (
        (row.userName ?? "").toLocaleLowerCase().includes(needle) ||
        (row.groupName ?? "").toLocaleLowerCase().includes(needle) ||
        row.warnings.some((entry) => (entry.reason ?? "").toLocaleLowerCase().includes(needle))
      );
    });
    return [...filtered].sort((a, b) => {
      if (sort === "group") {
        return (
          (a.groupName ?? "").localeCompare(b.groupName ?? "") ||
          (a.userName ?? "").localeCompare(b.userName ?? "")
        );
      }
      return b.warnings.length - a.warnings.length;
    });
  }, [rows, query, groupFilter, sort]);

  const askClearMember = (row: WarningRow) => {
    const who = cleanPeerLabel(row.userName) ?? t("recipientContact");
    setConfirmDelete({
      title: t("warningsClearTitle"),
      body: fill(t("warningsClearBody"), { name: who, count: row.warnings.length }),
      confirmLabel: t("clearWarnings"),
      onConfirm: async () => {
        setDeleting(true);
        try {
          await api.clearWarnings(row.group_id, row.user_id, accountEpoch);
          toast(t("warningsCleared"), "success");
          setConfirmDelete(null);
          await load(true);
        } catch (err) {
          toast(userErrorMessage(t, err, "warningsClearError"), "error");
          if (err instanceof ApiError && err.status === 409) {
            setConfirmDelete(null);
            void load(true);
          }
        } finally {
          setDeleting(false);
        }
      },
    });
  };

  const askDeleteOne = (row: WarningRow, index: number, reason: string) => {
    const seenDate = row.warnings[index]?.date;
    setConfirmDelete({
      title: t("warningsDeleteOneTitle"),
      body: fill(t("warningsDeleteOneBody"), { reason: reason || t("warningsNoReason") }),
      onConfirm: async () => {
        setDeleting(true);
        try {
          await api.deleteWarning(row.group_id, row.user_id, index, seenDate, accountEpoch);
          toast(t("warningsDeletedOne"), "success");
          setConfirmDelete(null);
          await load(true);
        } catch (err) {
          toast(userErrorMessage(t, err, "warningsDeleteError"), "error");
          if (err instanceof ApiError && err.status === 409) {
            setConfirmDelete(null);
            void load(true);
          }
        } finally {
          setDeleting(false);
        }
      },
    });
  };

  return (
    <DataListPage
      icon={<ShieldAlert size={22} />}
      title={t("warningsTitle")}
      description={t("warningsSubtitle")}
      items={visible}
      totalCount={rows.length}
      loading={loading}
      refreshing={refreshing}
      error={error}
      onRefresh={() => void load(true)}
      query={query}
      onQueryChange={setQuery}
      searchPlaceholder={t("warningsSearchPlaceholder")}
      hasActiveFilters={query.trim().length > 0 || groupFilter !== "all"}
      onClearFilters={() => {
        setQuery("");
        setGroupFilter("all");
      }}
      filterControl={
        groups.length > 1 ? (
          <FilterButton
            label={t("filter")}
            resetLabel={t("reset")}
            activeCount={groupFilter !== "all" ? 1 : 0}
            onReset={() => setGroupFilter("all")}
          >
            <Field label={t("notesGroupLabel")} htmlFor="warnings-group-filter">
              <Select
                id="warnings-group-filter"
                value={groupFilter}
                onChange={(event) => setGroupFilter(event.target.value)}
              >
                <option value="all">{t("dataAllGroups")}</option>
                {groups.map((group) => (
                  <option key={group.id} value={group.id} dir="auto">
                    {group.label ?? t("recipientGroup")}
                  </option>
                ))}
              </Select>
            </Field>
          </FilterButton>
        ) : undefined
      }
      sortControl={
        <SortMenu
          label={t("sort")}
          value={sort}
          onChange={(value) => setSort(value as WarningSort)}
          options={[
            { value: "countDesc", label: t("warningsSortCount") },
            { value: "group", label: t("notesSortGroup") },
          ]}
        />
      }
      emptyTitle={t("warningsEmptyTitle")}
      emptyDescription={t("warningsEmptyBody")}
      resetKey={`${query}|${groupFilter}|${sort}`}
      getKey={(row) => `${row.group_id}:${row.user_id}`}
      renderItem={(row) => (
        <div className="flex flex-col">
          <ListRow
            leading={<ShieldAlert size={18} className="text-warn" />}
            title={
              <span className="inline-flex flex-wrap items-center gap-2">
                <PeerLabel name={row.userName} fallback={t("recipientContact")} />
                <Badge tone="warn">
                  {fill(t("warningsCountBadge"), { n: row.warnings.length })}
                </Badge>
              </span>
            }
            meta={<PeerLabel name={row.groupName} fallback={t("recipientGroup")} />}
            trailing={
              <IconButton
                label={t("clearWarnings")}
                icon={<XCircle size={16} />}
                onClick={() => askClearMember(row)}
              />
            }
          />
          <Disclosure
            variant="flat"
            className="px-4 pb-2"
            summary={
              <span className="text-xs font-semibold text-muted">
                {fill(t("warningsViewEntries"), { n: row.warnings.length })}
              </span>
            }
          >
            <ul className="m-0 flex list-none flex-col divide-y divide-line-soft p-0">
              {row.warnings.map((entry, idx) => {
                const reason = entry.reason?.trim() || t("warningsNoReason");
                const issuer = cleanPeerLabel(entry.byName);
                return (
                  <ListRow
                    as="li"
                    key={`${row.group_id}:${row.user_id}:${entry.messageId ?? entry.date ?? idx}`}
                    title={<UserText lines={2}>{reason}</UserText>}
                    meta={
                      <span className="inline-flex flex-wrap items-center gap-1.5 text-xs text-muted">
                        {entry.date && <RelativeTime value={entry.date} />}
                        {issuer && (
                          <>
                            <span aria-hidden="true">·</span>
                            <PeerLabel name={issuer} fallback={t("recipientContact")} />
                          </>
                        )}
                      </span>
                    }
                    trailing={
                      <IconButton
                        label={t("delete")}
                        icon={<Trash2 size={16} />}
                        onClick={() => askDeleteOne(row, idx, reason)}
                      />
                    }
                  />
                );
              })}
            </ul>
          </Disclosure>
        </div>
      )}
      confirmDelete={confirmDelete}
      deleting={deleting}
      onCancelDelete={() => setConfirmDelete(null)}
    />
  );
};
