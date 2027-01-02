// Group notes management page (#notes). Composes the shared DataListPage + DataFormDialog pattern.

import { Pencil, StickyNote, Trash2 } from "lucide-react";
import type { FC, FormEvent } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api } from "../../api/client";
import { useToast } from "../../components/Toasts";
import {
  CodeText,
  Field,
  FilterButton,
  IconButton,
  Input,
  ListRow,
  Select,
  SortMenu,
  Textarea,
  UserText,
} from "../../components/ui";
import { useI18n } from "../../context/I18nContext";
import type { NoteItem } from "../../types";
import { fill } from "../../utils/fill";
import { userErrorMessage } from "../../utils/userError";
import {
  DataFormDialog,
  DataListPage,
  type DeleteConfirmationState,
  PeerLabel,
  TargetPickerField,
} from "./DataPattern";
import { distinctGroupsFromNotes, normalizeKeywordDraft } from "./dataHelpers";

type NoteSort = "keyword" | "group";

export const NotesView: FC = () => {
  const { t } = useI18n();
  const { toast } = useToast();

  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [accountEpoch, setAccountEpoch] = useState(0);
  const [limits, setLimits] = useState({
    maxKeywordChars: 64,
    maxTextChars: 65536,
  });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [groupFilter, setGroupFilter] = useState("all");
  const [sort, setSort] = useState<NoteSort>("keyword");

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<NoteItem | null>(null);
  const [groupId, setGroupId] = useState("");
  const [groupLabel, setGroupLabel] = useState<string | null>(null);
  const [keyword, setKeyword] = useState("");
  const [noteText, setNoteText] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [confirmDelete, setConfirmDelete] = useState<DeleteConfirmationState | null>(null);
  const [deleting, setDeleting] = useState(false);
  const loadGen = useRef(0);

  const load = useCallback(
    async (isRefresh = false) => {
      const gen = ++loadGen.current;
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      try {
        const res = await api.getNotes();
        if (loadGen.current !== gen) return;
        setNotes(Array.isArray(res.notes) ? res.notes : []);
        setAccountEpoch(res.accountEpoch ?? 0);
        if (res.limits) setLimits(res.limits);
        setError(null);
      } catch (err) {
        if (loadGen.current !== gen) return;
        const msg = userErrorMessage(t, err, "notesLoadError");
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

  const groups = useMemo(() => distinctGroupsFromNotes(notes), [notes]);

  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    const filtered = notes.filter((note) => {
      if (groupFilter !== "all" && note.group_id !== groupFilter) return false;
      if (!needle) return true;
      return (
        note.keyword.toLocaleLowerCase().includes(needle) ||
        note.note_text.toLocaleLowerCase().includes(needle) ||
        (note.groupName ?? "").toLocaleLowerCase().includes(needle)
      );
    });
    return [...filtered].sort((a, b) => {
      if (sort === "group") {
        return (
          (a.groupName ?? "").localeCompare(b.groupName ?? "") || a.keyword.localeCompare(b.keyword)
        );
      }
      return a.keyword.localeCompare(b.keyword);
    });
  }, [notes, query, groupFilter, sort]);

  const openCreate = () => {
    setEditing(null);
    setGroupId("");
    setGroupLabel(null);
    setKeyword("");
    setNoteText("");
    setFormError(null);
    setFormOpen(true);
  };

  const openEdit = (note: NoteItem) => {
    setEditing(note);
    setGroupId(note.group_id);
    setGroupLabel(note.groupName ?? null);
    setKeyword(note.keyword);
    setNoteText(note.note_text);
    setFormError(null);
    setFormOpen(true);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // An untouched keyword is sent as stored and is not re-validated.
    const kept = editing !== null && keyword === editing.keyword;
    const cleanKeyword = kept ? keyword : normalizeKeywordDraft(keyword);
    const cleanText = noteText.trim();
    if (!groupId) {
      setFormError(t("dataErrorInvalidGroup"));
      return;
    }
    if (!kept && (!cleanKeyword || /\s/.test(cleanKeyword) || cleanKeyword.includes("#"))) {
      setFormError(t("dataErrorInvalidKeyword"));
      return;
    }
    if (!kept && cleanKeyword.length > limits.maxKeywordChars) {
      setFormError(fill(t("notesKeywordTooLong"), { max: limits.maxKeywordChars }));
      return;
    }
    if (!cleanText) {
      setFormError(t("dataErrorInvalidText"));
      return;
    }
    if (cleanText.length > limits.maxTextChars) {
      setFormError(fill(t("notesTextTooLong"), { max: limits.maxTextChars }));
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      if (editing) {
        await api.updateNote(editing.group_id, editing.keyword, {
          keyword: cleanKeyword,
          text: cleanText,
          accountEpoch,
        });
        toast(t("notesUpdated"), "success");
      } else {
        await api.addNote({
          groupId,
          keyword: cleanKeyword,
          text: cleanText,
          accountEpoch,
        });
        toast(t("notesAdded"), "success");
      }
      setFormOpen(false);
      await load(true);
    } catch (err) {
      const msg = userErrorMessage(t, err, "notesSaveError");
      setFormError(msg);
      if (err instanceof ApiError && err.status === 409) {
        void load(true);
      }
    } finally {
      setSaving(false);
    }
  };

  const askDelete = (note: NoteItem) => {
    setConfirmDelete({
      title: t("notesDeleteTitle"),
      body: fill(t("notesDeleteBody"), { keyword: `#${note.keyword}` }),
      onConfirm: async () => {
        setDeleting(true);
        try {
          await api.deleteNote(note.group_id, note.keyword, accountEpoch);
          toast(t("notesDeleted"), "success");
          setConfirmDelete(null);
          await load(true);
        } catch (err) {
          toast(userErrorMessage(t, err, "notesDeleteError"), "error");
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
    <>
      <DataListPage
        icon={<StickyNote size={22} />}
        title={t("notesTitle")}
        description={t("notesSubtitle")}
        items={visible}
        totalCount={notes.length}
        loading={loading}
        refreshing={refreshing}
        error={error}
        onRefresh={() => void load(true)}
        createLabel={t("notesAdd")}
        onCreate={openCreate}
        query={query}
        onQueryChange={setQuery}
        searchPlaceholder={t("notesSearchPlaceholder")}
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
              <Field label={t("notesGroupLabel")} htmlFor="notes-group-filter">
                <Select
                  id="notes-group-filter"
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
            onChange={(value) => setSort(value as NoteSort)}
            options={[
              { value: "keyword", label: t("notesSortKeyword") },
              { value: "group", label: t("notesSortGroup") },
            ]}
          />
        }
        emptyTitle={t("notesEmptyTitle")}
        emptyDescription={t("notesEmptyBody")}
        resetKey={`${query}|${groupFilter}|${sort}`}
        getKey={(note) => `${note.group_id}:${note.keyword}`}
        renderItem={(note) => (
          <ListRow
            leading={<StickyNote size={18} className="text-brand-cyan" />}
            title={<CodeText>{`#${note.keyword}`}</CodeText>}
            meta={
              <div className="flex flex-col gap-0.5 text-xs text-muted">
                <PeerLabel name={note.groupName} fallback={t("recipientGroup")} />
                <UserText lines={2}>{note.note_text}</UserText>
              </div>
            }
            trailing={
              <div className="flex items-center gap-1">
                <IconButton
                  label={t("edit")}
                  icon={<Pencil size={16} />}
                  onClick={() => openEdit(note)}
                />
                <IconButton
                  label={t("delete")}
                  icon={<Trash2 size={16} />}
                  onClick={() => askDelete(note)}
                />
              </div>
            }
          />
        )}
        confirmDelete={confirmDelete}
        deleting={deleting}
        onCancelDelete={() => setConfirmDelete(null)}
      />

      <DataFormDialog
        isOpen={formOpen}
        onClose={() => setFormOpen(false)}
        title={editing ? t("notesEditTitle") : t("notesAddTitle")}
        submitLabel={editing ? t("save") : t("add")}
        saving={saving}
        error={formError}
        formId="note-data-form"
        onSubmit={handleSubmit}
      >
        {editing ? (
          <Field label={t("notesGroupLabel")}>
            <p className="text-sm font-semibold text-text-main">
              <PeerLabel name={groupLabel} fallback={t("recipientGroup")} />
            </p>
          </Field>
        ) : (
          <TargetPickerField
            id="note-group"
            label={t("notesGroupLabel")}
            mode="group"
            value={groupId}
            displayName={groupLabel}
            onChange={(nextId, nextLabel) => {
              setGroupId(nextId);
              setGroupLabel(nextLabel);
            }}
          />
        )}
        <Field
          label={t("notesKeywordLabel")}
          htmlFor="note-keyword"
          description={t("notesKeywordHint")}
        >
          <Input
            id="note-keyword"
            technical
            maxLength={limits.maxKeywordChars}
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder={t("notesKeywordPlaceholder")}
          />
        </Field>
        <Field
          label={t("notesTextLabel")}
          htmlFor="note-text"
          description={fill(t("dataCharCount"), {
            n: noteText.trim().length,
            max: limits.maxTextChars,
          })}
        >
          <Textarea
            id="note-text"
            rows={5}
            maxLength={limits.maxTextChars}
            value={noteText}
            onChange={(event) => setNoteText(event.target.value)}
            placeholder={t("notesTextPlaceholder")}
          />
        </Field>
      </DataFormDialog>
    </>
  );
};
