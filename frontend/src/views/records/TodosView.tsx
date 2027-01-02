// Todos management page (#todos). Composes the shared DataListPage + DataFormDialog pattern.

import { CheckSquare, Pencil, Trash2 } from "lucide-react";
import type { FC, FormEvent } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api } from "../../api/client";
import { useToast } from "../../components/Toasts";
import { Field, IconButton, ListRow, Textarea, UserText } from "../../components/ui";
import { useI18n } from "../../context/I18nContext";
import type { TodoRow } from "../../types";
import { fill } from "../../utils/fill";
import { userErrorMessage } from "../../utils/userError";
import {
  DataFormDialog,
  DataListPage,
  type DeleteConfirmationState,
  PeerLabel,
  TargetPickerField,
} from "./DataPattern";
import { type FlatTodoItem, flattenTodos } from "./dataHelpers";

export const TodosView: FC = () => {
  const { t } = useI18n();
  const { toast } = useToast();

  const [rows, setRows] = useState<TodoRow[]>([]);
  const [accountEpoch, setAccountEpoch] = useState(0);
  const [selfLinked, setSelfLinked] = useState(false);
  const [limits, setLimits] = useState({ maxTasks: 50, maxTaskChars: 500 });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<FlatTodoItem | null>(null);
  const [ownerId, setOwnerId] = useState("self");
  const [ownerLabel, setOwnerLabel] = useState<string | null>(null);
  const [taskText, setTaskText] = useState("");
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
        const res = await api.getTodos();
        if (loadGen.current !== gen) return;
        setRows(Array.isArray(res.todos) ? res.todos : []);
        setAccountEpoch(res.accountEpoch ?? 0);
        setSelfLinked(Boolean(res.selfLinked));
        if (res.limits) setLimits(res.limits);
        setError(null);
      } catch (err) {
        if (loadGen.current !== gen) return;
        const msg = userErrorMessage(t, err, "todosLoadError");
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

  const allItems = useMemo(() => flattenTodos(rows), [rows]);

  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    if (!needle) return allItems;
    return allItems.filter(
      (item) =>
        item.text.toLocaleLowerCase().includes(needle) ||
        (item.ownerName ?? "").toLocaleLowerCase().includes(needle),
    );
  }, [allItems, query]);

  const openCreate = () => {
    setEditing(null);
    setOwnerId(selfLinked ? "self" : "");
    setOwnerLabel(selfLinked ? t("dataMyAccount") : null);
    setTaskText("");
    setFormError(null);
    setFormOpen(true);
  };

  const openEdit = (item: FlatTodoItem) => {
    setEditing(item);
    setOwnerId(item.userId);
    setOwnerLabel(item.ownerName);
    setTaskText(item.text);
    setFormError(null);
    setFormOpen(true);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = taskText.trim();
    if (!trimmed) {
      setFormError(t("dataErrorInvalidText"));
      return;
    }
    if (trimmed.length > limits.maxTaskChars) {
      setFormError(fill(t("todosTextTooLong"), { max: limits.maxTaskChars }));
      return;
    }
    if (!editing && !ownerId) {
      setFormError(t("dataErrorInvalidContact"));
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      if (editing) {
        await api.updateTodo(editing.userId, editing.index, {
          text: trimmed,
          expected: editing.text,
          accountEpoch,
        });
        toast(t("todosUpdated"), "success");
      } else {
        await api.addTodo({
          userId: ownerId === "self" ? undefined : ownerId,
          text: trimmed,
          accountEpoch,
        });
        toast(t("todosAdded"), "success");
      }
      setFormOpen(false);
      await load(true);
    } catch (err) {
      const msg = userErrorMessage(t, err, "todosSaveError");
      setFormError(msg);
      // The open form points at an item that moved: close it before reloading.
      if (err instanceof ApiError && err.code === "CHANGED") {
        setFormOpen(false);
        toast(msg, "error");
      }
      if (err instanceof ApiError && err.status === 409) {
        void load(true);
      }
    } finally {
      setSaving(false);
    }
  };

  const askDelete = (item: FlatTodoItem) => {
    setConfirmDelete({
      title: t("todosDeleteTitle"),
      body: fill(t("todosDeleteBody"), { text: item.text }),
      onConfirm: async () => {
        setDeleting(true);
        try {
          await api.deleteTodo(item.userId, item.index, item.text, accountEpoch);
          toast(t("todosDeleted"), "success");
          setConfirmDelete(null);
          await load(true);
        } catch (err) {
          toast(userErrorMessage(t, err, "todosDeleteError"), "error");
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
        icon={<CheckSquare size={22} />}
        title={t("todosTitle")}
        description={t("todosSubtitle")}
        items={visible}
        totalCount={allItems.length}
        loading={loading}
        refreshing={refreshing}
        error={error}
        onRefresh={() => void load(true)}
        createLabel={t("todosAdd")}
        onCreate={openCreate}
        query={query}
        onQueryChange={setQuery}
        searchPlaceholder={t("todosSearchPlaceholder")}
        hasActiveFilters={query.trim().length > 0}
        onClearFilters={() => setQuery("")}
        emptyTitle={t("todosEmptyTitle")}
        emptyDescription={t("todosEmptyBody")}
        resetKey={query}
        getKey={(item) => item.key}
        renderItem={(item) => (
          <ListRow
            leading={<CheckSquare size={18} className="text-brand-cyan" />}
            title={<UserText lines={3}>{item.text}</UserText>}
            meta={
              <PeerLabel
                name={item.ownerName}
                fallback={t("recipientContact")}
                className="text-xs text-muted"
              />
            }
            trailing={
              <div className="flex items-center gap-1">
                <IconButton
                  label={t("edit")}
                  icon={<Pencil size={16} />}
                  onClick={() => openEdit(item)}
                />
                <IconButton
                  label={t("delete")}
                  icon={<Trash2 size={16} />}
                  onClick={() => askDelete(item)}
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
        title={editing ? t("todosEditTitle") : t("todosAddTitle")}
        submitLabel={editing ? t("save") : t("add")}
        saving={saving}
        error={formError}
        formId="todo-data-form"
        onSubmit={handleSubmit}
      >
        {!editing && (
          <TargetPickerField
            id="todo-owner"
            label={t("todosOwnerLabel")}
            mode="contact"
            allowSelf
            selfLinked={selfLinked}
            value={ownerId}
            displayName={ownerLabel}
            onChange={(nextId, nextLabel) => {
              setOwnerId(nextId);
              setOwnerLabel(nextLabel);
            }}
          />
        )}
        <Field
          label={t("todosTaskLabel")}
          htmlFor="todo-task-text"
          description={fill(t("dataCharCount"), {
            n: taskText.trim().length,
            max: limits.maxTaskChars,
          })}
        >
          <Textarea
            id="todo-task-text"
            rows={4}
            maxLength={limits.maxTaskChars}
            value={taskText}
            onChange={(event) => setTaskText(event.target.value)}
            placeholder={t("todosTaskPlaceholder")}
          />
        </Field>
      </DataFormDialog>
    </>
  );
};
