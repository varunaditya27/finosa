import { useRouter } from "expo-router";
import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useAccounts } from "@/api/accounts";
import { ApiError } from "@/api/client";
import { useCategories } from "@/api/categories";
import { useCreateTransaction } from "@/api/transactions";
import { Button } from "@/components/button";
import { ChoiceGroup } from "@/components/choice-group";
import { EmptyState } from "@/components/empty-state";
import { ErrorState, LoadingState } from "@/components/query-status";
import { AppText } from "@/components/app-text";
import { Screen } from "@/components/screen";
import { TextField } from "@/components/text-field";
import { addDays, todayString } from "@/domain/dates";
import { dateProblem } from "@/domain/ledger";
import { formatSigned, parseRupees } from "@/domain/money";
import type { TxKind } from "@/domain/types";
import { useLedger } from "@/store/ledger-store";
import { useCloseSheet } from "@/close-sheet";
import { colors, spacing } from "@/theme";

const KIND_OPTIONS: { value: TxKind; label: string }[] = [
  { value: "expense", label: "Expense" },
  { value: "income", label: "Income" },
];

type Errors = { amount?: string; account?: string; date?: string; form?: string };

// Where a server field error is shown on this form.
const FIELD_OF_PATH: Record<string, keyof Errors> = { amountMinor: "amount", accountId: "account", effectiveDate: "date" };

export function AddTransaction() {
  const router = useRouter();
  const close = useCloseSheet();
  const { dispatch } = useLedger();
  const accountsQuery = useAccounts();
  const categoriesQuery = useCategories();
  const create = useCreateTransaction();
  const [kind, setKind] = useState<TxKind | null>("expense");
  const [amount, setAmount] = useState("");
  const [pickedAccountId, setAccountId] = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [date, setDate] = useState(todayString());
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  // The sheet takes a moment to close, so a second tap on Save must not add the transaction twice.
  const saved = useRef(false);

  const accounts = accountsQuery.data;
  const categories = categoriesQuery.data;
  if (accounts === undefined || categories === undefined) {
    const failed = accountsQuery.error ?? categoriesQuery.error;
    return (
      <Screen title="Add transaction" onClose={() => close()}>
        {failed ? (
          <ErrorState
            message={failed.message}
            onRetry={() => {
              void accountsQuery.refetch();
              void categoriesQuery.refetch();
            }}
          />
        ) : (
          <LoadingState />
        )}
      </Screen>
    );
  }

  // With one account there is nothing to choose, so it is picked for the person.
  const accountId = pickedAccountId ?? (accounts.length === 1 ? accounts[0].id : null);

  if (accounts.length === 0) {
    return (
      <Screen title="Add transaction" onClose={() => close()}>
        <EmptyState title="Add an account first" body="A transaction belongs to an account, so FinOSA needs at least one.">
          <Button title="Add account" onPress={() => router.replace("/add-account")} />
        </EmptyState>
      </Screen>
    );
  }

  const categoryOptions = categories.filter((c) => c.kind === kind).map((c) => ({ value: c.id, label: c.name }));

  const save = () => {
    if (saved.current) return;
    const account = accounts.find((a) => a.id === accountId);
    const next: Errors = {};
    const parsed = parseRupees(amount);
    if (!parsed.ok) next.amount = parsed.error;
    if (!account) next.account = "Choose the account this belongs to.";
    const problem = dateProblem(date, todayString(), account?.openingDate);
    if (problem) next.date = problem;
    setErrors(next);
    if (Object.keys(next).length > 0 || !parsed.ok || !account || kind === null) return;

    saved.current = true;
    create.mutate(
      { accountId: account.id, kind, amount: parsed.paise, date, description: note.trim(), categoryId },
      {
        onSuccess: () => {
          dispatch({ type: "notify", message: `Added ${formatSigned(kind, parsed.paise)} to ${account.name}.` });
          close();
        },
        // Let the person try again; what they typed stays in the form.
        onError: (error) => {
          saved.current = false;
          const shown: Errors = {};
          for (const { path, message } of error instanceof ApiError ? error.fieldErrors : []) {
            shown[FIELD_OF_PATH[path] ?? "form"] = message;
          }
          setErrors(Object.keys(shown).length > 0 ? shown : { form: error.message });
        },
      },
    );
  };

  return (
    <Screen title="Add transaction" onClose={() => close()}>
      <View style={styles.form}>
        <ChoiceGroup
          label="Type"
          options={KIND_OPTIONS}
          value={kind}
          onChange={(value) => {
            setKind(value);
            setCategoryId(null);
          }}
        />
        <TextField label="Amount in ₹" value={amount} onChangeText={setAmount} error={errors.amount} keyboardType="decimal-pad" />
        <ChoiceGroup
          label="Account"
          options={accounts.map((a) => ({ value: a.id, label: a.name }))}
          value={accountId}
          onChange={setAccountId}
          error={errors.account}
        />
        <ChoiceGroup label="Category (optional)" options={categoryOptions} value={categoryId} onChange={setCategoryId} clearable />
        <TextField label="Date" value={date} onChangeText={setDate} error={errors.date} hint="Format: YYYY-MM-DD" keyboardType="numbers-and-punctuation" />
        <View style={styles.dateShortcuts}>
          <Button title="Today" variant="secondary" onPress={() => setDate(todayString())} />
          <Button title="Yesterday" variant="secondary" onPress={() => setDate(addDays(todayString(), -1))} />
        </View>
        <TextField label="Note (optional)" value={note} onChangeText={setNote} maxLength={60} />
      </View>
      {errors.form ? (
        <AppText color={colors.negative} role="alert">
          {errors.form}
        </AppText>
      ) : null}
      <View style={styles.actions}>
        <Button title="Save transaction" onPress={save} />
        <Button title="Cancel" variant="quiet" onPress={() => close()} />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  form: { gap: spacing.md },
  dateShortcuts: { flexDirection: "row", gap: spacing.sm },
  actions: { gap: spacing.sm },
});
