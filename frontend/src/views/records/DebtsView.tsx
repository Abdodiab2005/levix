// Debts management page (#debts). Composes the shared DataListPage + DataFormDialog pattern.

import { CheckCircle2, Pencil, RotateCcw, Trash2, Wallet } from "lucide-react";
import type { FC, FormEvent } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api } from "../../api/client";
import { useToast } from "../../components/Toasts";
import {
  Badge,
  CodeText,
  Field,
  FilterButton,
  IconButton,
  Input,
  ListRow,
  MenuItem,
  OverflowMenu,
  RadioGroup,
  RelativeTime,
  Select,
  SortMenu,
  Textarea,
  UserText,
} from "../../components/ui";
import { useI18n } from "../../context/I18nContext";
import type { DebtCurrencyTotal, DebtItem } from "../../types";
import { fill } from "../../utils/fill";
import { userErrorMessage } from "../../utils/userError";
import {
  DataFormDialog,
  DataListPage,
  type DeleteConfirmationState,
  PeerLabel,
  TargetPickerField,
} from "./DataPattern";
import { computeUnsettledTotals, formatMoney } from "./dataHelpers";

type DebtStatusFilter = "all" | "unsettled" | "settled";
type DebtSort = "newest" | "oldest" | "amountDesc" | "amountAsc";

export const DebtsView: FC = () => {
  const { t, language } = useI18n();
  const { toast } = useToast();

  const [debts, setDebts] = useState<DebtItem[]>([]);
  const [serverTotals, setServerTotals] = useState<DebtCurrencyTotal[] | null>(null);
  const [accountEpoch, setAccountEpoch] = useState(0);
  const [selfLinked, setSelfLinked] = useState(false);
  const [limits, setLimits] = useState({
    maxDebtsPerChat: 100,
    maxDescriptionChars: 300,
    maxCurrencyChars: 16,
  });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<DebtStatusFilter>("all");
  const [currencyFilter, setCurrencyFilter] = useState("all");
  const [sort, setSort] = useState<DebtSort>("newest");

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<DebtItem | null>(null);
  const [debtorId, setDebtorId] = useState("");
  const [debtorLabel, setDebtorLabel] = useState<string | null>(null);
  const [creditorId, setCreditorId] = useState("self");
  const [creditorLabel, setCreditorLabel] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [description, setDescription] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);

  const [confirmDelete, setConfirmDelete] = useState<DeleteConfirmationState | null>(null);
  const [deleting, setDeleting] = useState(false);
  const loadGen = useRef(0);

  const load = useCallback(
    async (isRefresh = false) => {
      const gen = ++loadGen.current;
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      try {
        const res = await api.getDebts();
        if (loadGen.current !== gen) return;
        setDebts(Array.isArray(res.debts) ? res.debts : []);
        setServerTotals(res.summary?.unsettledTotals ?? null);
        setAccountEpoch(res.accountEpoch ?? 0);
        setSelfLinked(Boolean(res.selfLinked));
        if (res.limits) setLimits(res.limits);
        setError(null);
      } catch (err) {
        if (loadGen.current !== gen) return;
        const msg = userErrorMessage(t, err, "debtsLoadError");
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

  const unsettledTotals = useMemo(
    () => serverTotals ?? computeUnsettledTotals(debts),
    [serverTotals, debts],
  );

  const currencies = useMemo(() => {
    const set = new Set<string>();
    for (const d of debts) {
      if (d.currency) set.add(d.currency.toUpperCase());
    }
    return [...set].sort();
  }, [debts]);

  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    const filtered = debts.filter((debt) => {
      if (statusFilter === "unsettled" && debt.settled) return false;
      if (statusFilter === "settled" && !debt.settled) return false;
      if (currencyFilter !== "all" && debt.currency.toUpperCase() !== currencyFilter) return false;
      if (!needle) return true;
      return (
        (debt.description ?? "").toLocaleLowerCase().includes(needle) ||
        (debt.debtorName ?? "").toLocaleLowerCase().includes(needle) ||
        (debt.creditorName ?? "").toLocaleLowerCase().includes(needle) ||
        debt.currency.toLocaleLowerCase().includes(needle) ||
        String(debt.amount).includes(needle)
      );
    });
    return [...filtered].sort((a, b) => {
      if (sort === "oldest") return a.created_at - b.created_at || a.id - b.id;
      if (sort === "amountDesc") return b.amount - a.amount || b.created_at - a.created_at;
      if (sort === "amountAsc") return a.amount - b.amount || b.created_at - a.created_at;
      return b.created_at - a.created_at || b.id - a.id;
    });
  }, [debts, query, statusFilter, currencyFilter, sort]);

  const activeFilters = (statusFilter !== "all" ? 1 : 0) + (currencyFilter !== "all" ? 1 : 0);

  const openCreate = () => {
    setEditing(null);
    setDebtorId("");
    setDebtorLabel(null);
    setCreditorId(selfLinked ? "self" : "");
    setCreditorLabel(selfLinked ? t("dataMyAccount") : null);
    setAmount("");
    setCurrency("USD");
    setDescription("");
    setFormError(null);
    setFormOpen(true);
  };

  const openEdit = (debt: DebtItem) => {
    setEditing(debt);
    setDebtorId(debt.debtor_id);
    setDebtorLabel(debt.debtorName ?? null);
    setCreditorId(debt.creditor_id);
    setCreditorLabel(debt.creditorName ?? null);
    setAmount(String(debt.amount));
    setCurrency(debt.currency || "USD");
    setDescription(debt.description ?? "");
    setFormError(null);
    setFormOpen(true);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const numericAmount = Number(amount.trim());
    if (!debtorId) {
      setFormError(t("dataErrorInvalidContact"));
      return;
    }
    if (!creditorId) {
      setFormError(t("dataErrorInvalidContact"));
      return;
    }
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setFormError(t("dataErrorInvalidAmount"));
      return;
    }
    const cleanCurrency = currency.trim().toUpperCase() || "USD";
    if (cleanCurrency.length > limits.maxCurrencyChars) {
      setFormError(t("dataErrorInvalidCurrency"));
      return;
    }
    const cleanDescription = description.trim();
    if (cleanDescription.length > limits.maxDescriptionChars) {
      setFormError(fill(t("debtsDescriptionTooLong"), { max: limits.maxDescriptionChars }));
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      if (editing) {
        await api.updateDebt(editing.id, {
          debtorId: debtorId === "self" ? "self" : debtorId,
          creditorId: creditorId === "self" ? "self" : creditorId,
          amount: numericAmount,
          currency: cleanCurrency,
          description: cleanDescription,
          accountEpoch,
        });
        toast(t("debtsUpdated"), "success");
      } else {
        await api.addDebt({
          debtorId,
          creditorId: creditorId === "self" ? undefined : creditorId,
          amount: numericAmount,
          currency: cleanCurrency,
          description: cleanDescription,
          accountEpoch,
        });
        toast(t("debtsAdded"), "success");
      }
      setFormOpen(false);
      await load(true);
    } catch (err) {
      const msg = userErrorMessage(t, err, "debtsSaveError");
      setFormError(msg);
      if (err instanceof ApiError && err.status === 409) {
        void load(true);
      }
    } finally {
      setSaving(false);
    }
  };

  const toggleSettled = async (debt: DebtItem) => {
    setBusyId(debt.id);
    try {
      await api.updateDebt(debt.id, { settled: !debt.settled, accountEpoch });
      toast(debt.settled ? t("debtsReopened") : t("debtsMarkedSettled"), "success");
      await load(true);
    } catch (err) {
      toast(userErrorMessage(t, err, "debtsSaveError"), "error");
      if (err instanceof ApiError && err.status === 409) void load(true);
    } finally {
      setBusyId(null);
    }
  };

  const askDelete = (debt: DebtItem) => {
    const label = formatMoney(debt.amount, debt.currency, language);
    setConfirmDelete({
      title: t("debtsDeleteTitle"),
      body: fill(t("debtsDeleteBody"), { amount: label }),
      onConfirm: async () => {
        setDeleting(true);
        try {
          await api.deleteDebt(debt.id, accountEpoch);
          toast(t("debtsDeleted"), "success");
          setConfirmDelete(null);
          await load(true);
        } catch (err) {
          toast(userErrorMessage(t, err, "debtsDeleteError"), "error");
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
        icon={<Wallet size={22} />}
        title={t("debtsTitle")}
        description={t("debtsSubtitle")}
        items={visible}
        totalCount={debts.length}
        loading={loading}
        refreshing={refreshing}
        error={error}
        onRefresh={() => void load(true)}
        createLabel={t("debtsAdd")}
        onCreate={openCreate}
        query={query}
        onQueryChange={setQuery}
        searchPlaceholder={t("debtsSearchPlaceholder")}
        hasActiveFilters={query.trim().length > 0 || activeFilters > 0}
        onClearFilters={() => {
          setQuery("");
          setStatusFilter("all");
          setCurrencyFilter("all");
        }}
        summary={
          unsettledTotals.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-muted">{t("debtsUnsettledTotal")}:</span>
              {unsettledTotals.map((entry) => (
                <Badge key={entry.currency} tone="warn">
                  <CodeText>{formatMoney(entry.total, entry.currency, language)}</CodeText>
                </Badge>
              ))}
            </div>
          ) : undefined
        }
        filterControl={
          <FilterButton
            label={t("filter")}
            resetLabel={t("reset")}
            activeCount={activeFilters}
            onReset={() => {
              setStatusFilter("all");
              setCurrencyFilter("all");
            }}
          >
            <div className="flex flex-col gap-3">
              <Field label={t("debtsFilterStatus")}>
                <RadioGroup
                  name="debt-status-filter"
                  value={statusFilter}
                  onChange={(value) => setStatusFilter(value as DebtStatusFilter)}
                  options={[
                    { value: "all", label: t("debtsFilterAll") },
                    { value: "unsettled", label: t("debtUnsettled") },
                    { value: "settled", label: t("debtSettled") },
                  ]}
                />
              </Field>
              {currencies.length > 1 && (
                <Field label={t("debtsCurrencyLabel")} htmlFor="debt-currency-filter">
                  <Select
                    id="debt-currency-filter"
                    value={currencyFilter}
                    onChange={(event) => setCurrencyFilter(event.target.value)}
                  >
                    <option value="all">{t("debtsFilterAllCurrencies")}</option>
                    {currencies.map((code) => (
                      <option key={code} value={code}>
                        {code}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
            </div>
          </FilterButton>
        }
        sortControl={
          <SortMenu
            label={t("sort")}
            value={sort}
            onChange={(value) => setSort(value as DebtSort)}
            options={[
              { value: "newest", label: t("sortNewest") },
              { value: "oldest", label: t("sortOldest") },
              { value: "amountDesc", label: t("debtsSortHigh") },
              { value: "amountAsc", label: t("debtsSortLow") },
            ]}
          />
        }
        emptyTitle={t("debtsEmptyTitle")}
        emptyDescription={t("debtsEmptyBody")}
        resetKey={`${query}|${statusFilter}|${currencyFilter}|${sort}`}
        getKey={(debt) => String(debt.id)}
        renderItem={(debt) => (
          <ListRow
            leading={<Wallet size={18} className={debt.settled ? "text-ok" : "text-warn"} />}
            title={
              <span className="inline-flex flex-wrap items-center gap-2">
                <CodeText>{formatMoney(debt.amount, debt.currency, language)}</CodeText>
                <Badge tone={debt.settled ? "ok" : "warn"}>
                  {debt.settled ? t("debtSettled") : t("debtUnsettled")}
                </Badge>
              </span>
            }
            meta={
              <div className="flex flex-col gap-0.5 text-xs text-muted">
                <span className="inline-flex flex-wrap items-center gap-1.5">
                  <PeerLabel name={debt.debtorName} fallback={t("recipientContact")} />
                  <span aria-hidden="true">→</span>
                  <PeerLabel name={debt.creditorName} fallback={t("recipientContact")} />
                  <span aria-hidden="true">·</span>
                  <RelativeTime value={debt.created_at} />
                </span>
                {debt.description && <UserText lines={2}>{debt.description}</UserText>}
              </div>
            }
            trailing={
              <div className="flex items-center gap-1">
                <IconButton
                  label={debt.settled ? t("debtsMarkUnsettled") : t("debtsMarkSettled")}
                  icon={debt.settled ? <RotateCcw size={16} /> : <CheckCircle2 size={16} />}
                  disabled={busyId === debt.id}
                  onClick={() => void toggleSettled(debt)}
                />
                <OverflowMenu label={t("more")}>
                  <MenuItem icon={<Pencil size={16} />} onSelect={() => openEdit(debt)}>
                    {t("edit")}
                  </MenuItem>
                  <MenuItem danger icon={<Trash2 size={16} />} onSelect={() => askDelete(debt)}>
                    {t("delete")}
                  </MenuItem>
                </OverflowMenu>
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
        title={editing ? t("debtsEditTitle") : t("debtsAddTitle")}
        submitLabel={editing ? t("save") : t("add")}
        saving={saving}
        error={formError}
        formId="debt-data-form"
        onSubmit={handleSubmit}
      >
        <TargetPickerField
          id="debt-debtor"
          label={t("debtsDebtorLabel")}
          mode="contact"
          allowSelf
          selfLinked={selfLinked}
          value={debtorId}
          displayName={debtorLabel}
          onChange={(nextId, nextLabel) => {
            setDebtorId(nextId);
            setDebtorLabel(nextLabel);
          }}
        />
        <TargetPickerField
          id="debt-creditor"
          label={t("debtsCreditorLabel")}
          mode="contact"
          allowSelf
          selfLinked={selfLinked}
          value={creditorId}
          displayName={creditorLabel}
          onChange={(nextId, nextLabel) => {
            setCreditorId(nextId);
            setCreditorLabel(nextLabel);
          }}
        />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t("debtsAmountLabel")} htmlFor="debt-amount">
            <Input
              id="debt-amount"
              technical
              type="number"
              inputMode="decimal"
              step="any"
              min="0"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              placeholder="0.00"
            />
          </Field>
          <Field label={t("debtsCurrencyLabel")} htmlFor="debt-currency">
            <Input
              id="debt-currency"
              technical
              maxLength={limits.maxCurrencyChars}
              value={currency}
              onChange={(event) => setCurrency(event.target.value.toUpperCase())}
              placeholder="USD"
            />
          </Field>
        </div>
        <Field
          label={t("debtsDescriptionLabel")}
          htmlFor="debt-description"
          description={fill(t("dataCharCount"), {
            n: description.trim().length,
            max: limits.maxDescriptionChars,
          })}
        >
          <Textarea
            id="debt-description"
            rows={3}
            maxLength={limits.maxDescriptionChars}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder={t("debtsDescriptionPlaceholder")}
          />
        </Field>
      </DataFormDialog>
    </>
  );
};
