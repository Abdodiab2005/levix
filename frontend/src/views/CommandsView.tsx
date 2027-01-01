// file: frontend/src/views/CommandsView.tsx

import { Terminal } from "lucide-react";
import type React from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api/client";
import { useToast } from "../components/Toasts";
import {
  Button,
  Card,
  EmptyState,
  FilterButton,
  Input,
  PageHeader,
  PlusFeatureRow,
  RadioGroup,
  SaveField,
  Skeleton,
  SortMenu,
  Toolbar,
  useSavedValue,
} from "../components/ui";
import { useI18n } from "../context/I18nContext";
import { intlLocale } from "../i18n/locale";
import type { CommandItem, PermissionLevel } from "../types";
import { fill } from "../utils/fill";
import { CommandAliasDialog } from "./commands/CommandAliasDialog";
import { CommandMobileList } from "./commands/CommandMobileList";
import { CommandTable } from "./commands/CommandTable";
import {
  activeCommandFilterCount,
  type CommandFilters,
  type CommandScopeFilter,
  type CommandSort,
  type CommandStatusFilter,
  commandMatches,
  EMPTY_COMMAND_FILTERS,
  sortCommands,
} from "./commands/filters";
import {
  type CommandActions,
  commandErrorKey,
  commandId,
  useCommandLabels,
} from "./commands/shared";

// What the server sends in GET /commands `levels`. An unlabelled level stays
// selectable; its label is a translation, never the raw level name.
const FALLBACK_LEVELS = ["MEMBERS", "ADMINS_ONLY", "ADMINS_OWNER", "OWNER_ONLY"];

const SKELETON_ROWS = ["s1", "s2", "s3", "s4", "s5"];

export const CommandsView: React.FC = () => {
  const { t, language } = useI18n();
  const { toast } = useToast();
  const { permissionLabel, statusOptions } = useCommandLabels();
  const [commands, setCommands] = useState<CommandItem[]>([]);
  const [levels, setLevels] = useState<string[]>(FALLBACK_LEVELS);
  const [prefix, setPrefix] = useState<string>("!");
  const prefixField = useSavedValue(prefix, "commandUpdateFailed");
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState<CommandFilters>(EMPTY_COMMAND_FILTERS);
  const [sort, setSort] = useState<CommandSort>("name");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // One open row at a time keeps the catalog compact: opening a command closes the last one.
  const [expanded, setExpanded] = useState<string | null>(null);
  const [editingAliasesCmd, setEditingAliasesCmd] = useState<CommandItem | null>(null);

  const loadCommands = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getCommands();
      if (res?.commands) setCommands(res.commands);
      if (res?.prefix) setPrefix(res.prefix);
      if (Array.isArray(res?.levels) && res.levels.length) setLevels(res.levels);
      setError(null);
    } catch (err: unknown) {
      const message = t(commandErrorKey(err, "loadError"));
      setError(message);
      toast(message, "error");
    } finally {
      setLoading(false);
    }
  }, [t, toast]);

  useEffect(() => {
    loadCommands();
  }, [loadCommands]);

  const savePrefix = () => {
    const clean = prefixField.value.trim();
    if (!clean || clean.length > 3) {
      toast(t("prefixValidation"), "error");
      return;
    }
    void prefixField.save(async () => {
      await api.updatePrefix(clean);
      setPrefix(clean);
      toast(`${t("prefixUpdated")} (${clean})`, "success");
    });
  };

  const handleToggleEnabled = async (cmd: CommandItem, enabled: boolean) => {
    setCommands((prev) =>
      prev.map((c) => (commandId(c) === commandId(cmd) ? { ...c, enabled, overridden: true } : c)),
    );
    try {
      await api.updateCommand(cmd.name, { enabled });
      // `t()` puts `{name}` back in — one wording per language, no inline ternary.
      toast(
        t(enabled ? "commandEnabled" : "commandDisabled").replace("{name}", cmd.name),
        "success",
      );
    } catch (err: unknown) {
      toast(t(commandErrorKey(err, "commandUpdateFailed")), "error");
      loadCommands();
    }
  };

  const persistPermission = async (cmd: CommandItem, permission: PermissionLevel) => {
    await api.updateCommand(cmd.name, { permission });
    setCommands((prev) =>
      prev.map((c) =>
        commandId(c) === commandId(cmd) ? { ...c, permission, overridden: true } : c,
      ),
    );
  };

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(t("copied"), "success");
    } catch {
      toast(t("copyFailed"), "error");
    }
  };

  const toggleDetails = (id: string) => {
    setExpanded((prev) => (prev === id ? null : id));
  };

  const handleAliasesSaved = (command: CommandItem, aliases: string[]) => {
    setCommands((prev) =>
      prev.map((c) => (commandId(c) === commandId(command) ? { ...c, aliases } : c)),
    );
  };

  const resetFilters = () => {
    setSearch("");
    setFilters(EMPTY_COMMAND_FILTERS);
  };

  const collator = useMemo(
    () => new Intl.Collator(intlLocale(language, { ar: "ar", en: "en" })),
    [language],
  );
  const query = search.trim().toLowerCase();
  const visible = useMemo(
    () =>
      sortCommands(
        commands.filter((command) => commandMatches(command, query, filters)),
        sort,
        collator,
      ),
    [commands, query, filters, sort, collator],
  );

  const actionCount = activeCommandFilterCount(filters);
  const hasNarrowing = query.length > 0 || actionCount > 0;

  const actions: CommandActions = {
    onToggleEnabled: (cmd, enabled) => void handleToggleEnabled(cmd, enabled),
    onEditAliases: (cmd) => setEditingAliasesCmd(cmd),
    onSavePermission: persistPermission,
    onCopy: (text) => void handleCopy(text),
  };

  return (
    <div className="flex flex-col gap-5 sm:gap-6">
      <PageHeader
        icon={<Terminal size={20} />}
        title={t("commands")}
        description={t("commandsSub")}
      />

      <SaveField
        className="sm:max-w-xs"
        label={t("activePrefix")}
        htmlFor="command-prefix"
        dirty={prefixField.dirty}
        saving={prefixField.status === "saving"}
        justSaved={prefixField.status === "saved"}
        error={prefixField.error}
        onSave={savePrefix}
        onRevert={prefixField.revert}
        saveLabel={t("save")}
        savedLabel={t("saved")}
      >
        <Input
          id="command-prefix"
          technical
          maxLength={3}
          value={prefixField.value}
          onChange={(event) => prefixField.setValue(event.target.value)}
          className="font-mono"
        />
      </SaveField>

      <PlusFeatureRow
        tab="messages"
        title={t("plusRowCommandsTitle")}
        benefit={t("plusRowCommandsBenefit")}
      />

      <div className="flex flex-col gap-3" data-tour="commands-list">
        <Toolbar>
          <Input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("searchPlaceholder")}
            aria-label={t("searchPlaceholder")}
            className="min-w-48 flex-1"
          />
          <SortMenu
            label={t("sort")}
            value={sort}
            onChange={setSort}
            options={[
              { value: "name", label: t("sortByName") },
              { value: "status", label: t("sortStatus") },
            ]}
          />
          <FilterButton
            label={t("filter")}
            resetLabel={t("clearFilters")}
            activeCount={actionCount}
            onReset={resetFilters}
          >
            <RadioGroup<CommandStatusFilter>
              label={t("filterStatus")}
              name="cmd-status"
              value={filters.status}
              onChange={(status) => setFilters((prev) => ({ ...prev, status }))}
              options={statusOptions("all")}
            />
            <RadioGroup<CommandScopeFilter>
              label={t("filterScope")}
              name="cmd-scope"
              value={filters.scope}
              onChange={(scope) => setFilters((prev) => ({ ...prev, scope }))}
              options={[
                { value: "all", label: t("statusAny") },
                { value: "allChats", label: t("scopeAllChats") },
                { value: "groups", label: t("scopeGroupsOnly") },
                { value: "private", label: t("scopePrivateOnly") },
                { value: "groupSub", label: t("scopeGroupSub") },
                { value: "general", label: t("scopeGeneral") },
              ]}
            />
            <RadioGroup
              label={t("filterPermission")}
              name="cmd-permission"
              value={filters.permission}
              onChange={(permission) => setFilters((prev) => ({ ...prev, permission }))}
              options={[
                { value: "all", label: t("statusAny") },
                ...levels.map((level) => ({ value: level, label: permissionLabel(level) })),
                { value: "overridden", label: t("overriddenOnly") },
                { value: "locked", label: t("lockedOnly") },
              ]}
            />
          </FilterButton>
        </Toolbar>

        {!loading && !error && (
          <p aria-live="polite" className="text-xs text-muted">
            {fill(t("resultCountOf"), { n: visible.length, total: commands.length })}
          </p>
        )}
      </div>

      {loading ? (
        <Card padded={false} className="overflow-hidden">
          <div className="divide-y divide-line/40" aria-busy="true">
            {SKELETON_ROWS.map((id) => (
              <div key={id} className="flex min-h-12 items-center gap-3 px-4 py-2.5">
                <Skeleton className="h-4 w-28" />
                <Skeleton className="ms-auto h-4 w-14" />
                <Skeleton className="h-8 w-10" />
              </div>
            ))}
          </div>
        </Card>
      ) : error && commands.length === 0 ? (
        <EmptyState
          kind="error"
          description={error}
          action={
            <Button variant="primary" onClick={() => void loadCommands()}>
              {t("retryLoad")}
            </Button>
          }
        />
      ) : commands.length === 0 ? (
        <EmptyState kind="empty" />
      ) : visible.length === 0 ? (
        <EmptyState
          kind="no-results"
          description={t("noMatchingCommands")}
          action={
            hasNarrowing ? (
              <Button variant="secondary" onClick={resetFilters}>
                {t("clearFilters")}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <Card padded={false} className="overflow-hidden">
          <div className="md:hidden">
            <CommandMobileList
              commands={visible}
              prefix={prefix}
              levels={levels}
              expanded={expanded}
              onToggleDetails={toggleDetails}
              actions={actions}
            />
          </div>
          <div className="hidden md:block">
            <CommandTable
              commands={visible}
              prefix={prefix}
              levels={levels}
              expanded={expanded}
              onToggleDetails={toggleDetails}
              actions={actions}
            />
          </div>
        </Card>
      )}

      <CommandAliasDialog
        command={editingAliasesCmd}
        prefix={prefix}
        onClose={() => setEditingAliasesCmd(null)}
        onSaved={handleAliasesSaved}
      />
    </div>
  );
};
