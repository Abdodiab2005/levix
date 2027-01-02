// Shared list, form dialog, target picker and delete-confirmation pattern for
// todos, debts, notes and warnings. Built strictly from components/ui primitives.

import { Plus, RefreshCw, Users } from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import { useState } from "react";
import { RecipientPicker } from "../../components/RecipientPicker";
import {
  Button,
  CodeText,
  ConfirmDialog,
  Dialog,
  DialogActions,
  EmptyState,
  Field,
  IconButton,
  Input,
  LoadingState,
  PageHeader,
  Pagination,
  SearchList,
  StatusText,
  UserText,
  usePagination,
} from "../../components/ui";
import { useI18n } from "../../context/I18nContext";
import { cleanPeerLabel, isPhoneDisplay } from "./dataHelpers";

export interface DeleteConfirmationState {
  title: string;
  body: string;
  confirmLabel?: string;
  onConfirm: () => Promise<void> | void;
}

export function PeerLabel({
  name,
  fallback,
  className,
}: {
  name?: string | null;
  fallback: string;
  className?: string;
}) {
  const clean = cleanPeerLabel(name);
  if (!clean) {
    return <span className={className}>{fallback}</span>;
  }
  if (isPhoneDisplay(clean)) {
    return <CodeText className={className}>{clean}</CodeText>;
  }
  return (
    <UserText lines={1} className={className}>
      {clean}
    </UserText>
  );
}

interface DataListPageProps<T> {
  icon: ReactNode;
  title: string;
  description: string;
  items: readonly T[];
  totalCount: number;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  onRefresh: () => void;
  createLabel?: string;
  onCreate?: () => void;
  query: string;
  onQueryChange: (value: string) => void;
  searchPlaceholder: string;
  hasActiveFilters: boolean;
  onClearFilters: () => void;
  filterControl?: ReactNode;
  sortControl?: ReactNode;
  summary?: ReactNode;
  emptyTitle: string;
  emptyDescription: string;
  resetKey: string;
  getKey: (item: T) => string;
  renderItem: (item: T) => ReactNode;
  confirmDelete: DeleteConfirmationState | null;
  deleting: boolean;
  onCancelDelete: () => void;
}

export function DataListPage<T>({
  icon,
  title,
  description,
  items,
  totalCount,
  loading,
  refreshing,
  error,
  onRefresh,
  createLabel,
  onCreate,
  query,
  onQueryChange,
  searchPlaceholder,
  hasActiveFilters,
  onClearFilters,
  filterControl,
  sortControl,
  summary,
  emptyTitle,
  emptyDescription,
  resetKey,
  getKey,
  renderItem,
  confirmDelete,
  deleting,
  onCancelDelete,
}: DataListPageProps<T>) {
  const { t } = useI18n();
  const { page, pageCount, pageItems, setPage, total } = usePagination(items as T[], 20, resetKey);

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        icon={icon}
        title={title}
        description={description}
        actions={
          <>
            <IconButton
              label={t("refresh")}
              icon={<RefreshCw size={18} className={refreshing ? "animate-spin" : undefined} />}
              onClick={onRefresh}
              disabled={loading || refreshing}
            />
            {onCreate && createLabel && (
              <Button variant="primary" icon={<Plus size={16} />} onClick={onCreate}>
                {createLabel}
              </Button>
            )}
          </>
        }
      />

      {summary}

      <SearchList
        query={query}
        onQueryChange={onQueryChange}
        searchPlaceholder={searchPlaceholder}
        surface="card"
        controls={
          <>
            {filterControl}
            {sortControl}
          </>
        }
        footer={
          !loading && !error && items.length > 0 ? (
            <Pagination
              page={page}
              pageCount={pageCount}
              total={total}
              onPageChange={setPage}
              label={title}
            />
          ) : undefined
        }
      >
        {loading ? (
          <LoadingState text={t("loading")} className="flex-1" />
        ) : error ? (
          <EmptyState
            kind="error"
            className="flex-1 rounded-none bg-transparent"
            description={error}
            action={
              <Button variant="secondary" onClick={onRefresh}>
                {t("tryAgain")}
              </Button>
            }
          />
        ) : totalCount === 0 ? (
          <EmptyState
            kind="empty"
            className="flex-1 rounded-none bg-transparent"
            title={emptyTitle}
            description={emptyDescription}
            action={
              onCreate && createLabel ? (
                <Button variant="primary" icon={<Plus size={16} />} onClick={onCreate}>
                  {createLabel}
                </Button>
              ) : undefined
            }
          />
        ) : items.length === 0 ? (
          <EmptyState
            kind="no-results"
            className="flex-1 rounded-none bg-transparent"
            action={
              hasActiveFilters ? (
                <Button variant="secondary" onClick={onClearFilters}>
                  {t("clearFilters")}
                </Button>
              ) : undefined
            }
          />
        ) : (
          <ul className="m-0 flex list-none flex-col divide-y divide-line-soft p-0">
            {pageItems.map((item) => (
              <li key={getKey(item)}>{renderItem(item)}</li>
            ))}
          </ul>
        )}
      </SearchList>

      <ConfirmDialog
        isOpen={Boolean(confirmDelete)}
        onClose={onCancelDelete}
        onConfirm={() => {
          if (confirmDelete) void confirmDelete.onConfirm();
        }}
        title={confirmDelete?.title ?? t("delete")}
        confirmLabel={confirmDelete?.confirmLabel ?? t("delete")}
        cancelLabel={t("cancel")}
        variant="danger"
        loading={deleting}
      >
        <p className="text-sm text-muted">{confirmDelete?.body}</p>
      </ConfirmDialog>
    </div>
  );
}

interface DataFormDialogProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  submitLabel: string;
  saving: boolean;
  disabled?: boolean;
  error?: string | null;
  formId: string;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  children: ReactNode;
}

export function DataFormDialog({
  isOpen,
  onClose,
  title,
  submitLabel,
  saving,
  disabled = false,
  error,
  formId,
  onSubmit,
  children,
}: DataFormDialogProps) {
  const { t } = useI18n();
  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      variant="mobileFullscreen"
      footer={
        <DialogActions
          cancelLabel={t("cancel")}
          onCancel={onClose}
          confirmLabel={submitLabel}
          form={formId}
          disabled={disabled}
          loading={saving}
        />
      }
    >
      <form id={formId} className="flex flex-col gap-4" onSubmit={onSubmit} noValidate>
        {children}
        {error && <StatusText>{error}</StatusText>}
      </form>
    </Dialog>
  );
}

interface TargetPickerFieldProps {
  id: string;
  label: string;
  description?: string;
  error?: string;
  mode: "contact" | "group";
  allowSelf?: boolean;
  selfLinked?: boolean;
  value: string;
  displayName: string | null;
  onChange: (nextId: string, nextDisplayName: string | null) => void;
}

export function TargetPickerField({
  id,
  label,
  description,
  error,
  mode,
  allowSelf = false,
  selfLinked = false,
  value,
  displayName,
  onChange,
}: TargetPickerFieldProps) {
  const { t } = useI18n();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [manualPhone, setManualPhone] = useState("");
  const isSelf = value === "self";
  const selectedLabel = isSelf
    ? t("dataMyAccount")
    : displayName
      ? displayName
      : value
        ? mode === "group"
          ? t("recipientGroup")
          : t("recipientContact")
        : t("dataNoneSelected");

  return (
    <Field label={label} htmlFor={id} description={description} error={error}>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            id={id}
            type="button"
            variant="secondary"
            icon={<Users size={16} />}
            onClick={() => setPickerOpen(true)}
          >
            {mode === "group" ? t("dataPickGroup") : t("dataPickContact")}
          </Button>
          {allowSelf && selfLinked && !isSelf && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setManualPhone("");
                onChange("self", t("dataMyAccount"));
              }}
            >
              {t("dataUseMyAccount")}
            </Button>
          )}
          <span className="min-w-0 truncate text-sm font-semibold text-text-main">
            <PeerLabel name={selectedLabel} fallback={t("dataNoneSelected")} />
          </span>
        </div>
        {mode === "contact" && (
          <Input
            technical
            type="tel"
            value={manualPhone}
            onChange={(event) => {
              const raw = event.target.value;
              setManualPhone(raw);
              const trimmed = raw.trim();
              if (trimmed) {
                onChange(trimmed, trimmed);
              } else if (allowSelf && selfLinked) {
                onChange("self", t("dataMyAccount"));
              } else {
                onChange("", null);
              }
            }}
            placeholder={t("dataPhonePlaceholder")}
            aria-label={t("dataPhonePlaceholder")}
          />
        )}
      </div>

      <RecipientPicker
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        title={mode === "group" ? t("dataPickGroup") : t("dataPickContact")}
        includeGroups={mode === "group"}
        includeContacts={mode === "contact"}
        selectedIds={value && value !== "self" ? [value] : []}
        onPick={(pickedId, _item, pickedTitle) => {
          setManualPhone("");
          onChange(pickedId, pickedTitle ?? null);
          setPickerOpen(false);
        }}
      />
    </Field>
  );
}
