import { useRouter } from "expo-router";
import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useAccounts } from "@/api/accounts";
import { ApiError } from "@/api/client";
import { useCreateTransfer } from "@/api/transfers";
import { AppText } from "@/components/app-text";
import { Button } from "@/components/button";
import { ChoiceGroup } from "@/components/choice-group";
import { EmptyState } from "@/components/empty-state";
import { ErrorState, LoadingState } from "@/components/query-status";
import { Screen } from "@/components/screen";
import { TextField } from "@/components/text-field";
import { addDays, todayString } from "@/domain/dates";
import { dateProblem } from "@/domain/ledger";
import { formatRupees, parseRupees } from "@/domain/money";
import { useLedger } from "@/store/ledger-store";
import { useCloseSheet } from "@/close-sheet";
import { colors, spacing } from "@/theme";

type Errors = { from?: string; to?: string; amount?: string; date?: string; form?: string };

// Where a server field error is shown on this form.
const FIELD_OF_PATH: Record<string, keyof Errors> = {
  fromAccountId: "from",
  toAccountId: "to",
  amountMinor: "amount",
  effectiveDate: "date",
};

export function AddTransfer() {
  const router = useRouter();
  const close = useCloseSheet();
  const { dispatch } = useLedger();
  const accountsQuery = useAccounts();
  const create = useCreateTransfer();
  const [fromId, setFromId] = useState<string | null>(null);
  const [toId, setToId] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(todayString());
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  // The sheet takes a moment to close, so a second tap on Save must not move the money twice.
  const saved = useRef(false);

  const accounts = accountsQuery.data;
  if (accounts === undefined) {
    return (
      <Screen title="Add transfer" onClose={() => close()}>
        {accountsQuery.error ? <ErrorState message={accountsQuery.error.message} onRetry={() => accountsQuery.refetch()} /> : <LoadingState />}
      </Screen>
    );
  }
  if (accounts.length < 2) {
    return (
      <Screen title="Add transfer" onClose={() => close()}>
        <EmptyState title="Add a second account first" body="A transfer moves money from one of your accounts to another.">
          <Button title="Add account" onPress={() => router.replace("/add-account")} />
        </EmptyState>
      </Screen>
    );
  }

  const options = accounts.map((a) => ({ value: a.id, label: a.name }));

  const save = () => {
    if (saved.current) return;
    const from = accounts.find((a) => a.id === fromId);
    const to = accounts.find((a) => a.id === toId);
    const next: Errors = {};
    const parsed = parseRupees(amount);
    if (!parsed.ok) next.amount = parsed.error;
    if (!from) next.from = "Choose the account the money leaves.";
    if (!to) next.to = "Choose the account the money goes to.";
    else if (to.id === from?.id) next.to = "Choose a different account.";
    if (from && to) {
      const problem = dateProblem(date, todayString(), from.openingDate > to.openingDate ? from.openingDate : to.openingDate);
      if (problem) next.date = problem;
    }
    setErrors(next);
    if (Object.keys(next).length > 0 || !parsed.ok || !from || !to) return;

    saved.current = true;
    create.mutate(
      { fromAccountId: from.id, toAccountId: to.id, amount: parsed.paise, date, description: note.trim() },
      {
        onSuccess: () => {
          dispatch({ type: "notify", message: `Moved ${formatRupees(parsed.paise)} from ${from.name} to ${to.name}.` });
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
    <Screen title="Add transfer" onClose={() => close()}>
      <View style={styles.form}>
        <ChoiceGroup label="From" options={options} value={fromId} onChange={setFromId} error={errors.from} />
        <ChoiceGroup label="To" options={options} value={toId} onChange={setToId} error={errors.to} />
        <TextField label="Amount in ₹" value={amount} onChangeText={setAmount} error={errors.amount} keyboardType="decimal-pad" />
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
        <Button title="Save transfer" onPress={save} />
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
