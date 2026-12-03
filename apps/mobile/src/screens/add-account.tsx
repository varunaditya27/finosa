import { useRouter } from "expo-router";
import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useAccounts, useCreateAccount } from "@/api/accounts";
import { ApiError } from "@/api/client";
import { AppText } from "@/components/app-text";
import { Button } from "@/components/button";
import { ChoiceGroup } from "@/components/choice-group";
import { Screen } from "@/components/screen";
import { TextField } from "@/components/text-field";
import { todayString } from "@/domain/dates";
import { dateProblem } from "@/domain/ledger";
import { parseRupees } from "@/domain/money";
import { ACCOUNT_TYPE_LABEL, type AccountType } from "@/domain/types";
import { useLedger } from "@/store/ledger-store";
import { colors, spacing } from "@/theme";

const TYPE_OPTIONS = (Object.keys(ACCOUNT_TYPE_LABEL) as AccountType[]).map((value) => ({ value, label: ACCOUNT_TYPE_LABEL[value] }));

type Errors = { name?: string; balance?: string; date?: string; form?: string };

// Where a server field error is shown on this form.
const FIELD_OF_PATH: Record<string, keyof Errors> = { name: "name", openingBalanceMinor: "balance", openingBalanceDate: "date" };

export function AddAccount() {
  const router = useRouter();
  const { dispatch } = useLedger();
  const { data: accounts = [] } = useAccounts();
  const create = useCreateAccount();
  const [name, setName] = useState("");
  const [type, setType] = useState<AccountType | null>("bank");
  const [balance, setBalance] = useState("");
  const [date, setDate] = useState(todayString());
  const [errors, setErrors] = useState<Errors>({});
  // The sheet takes a moment to close, so a second tap on Save must not create the account twice.
  const saved = useRef(false);

  function save() {
    if (saved.current) return;
    const next: Errors = {};
    const trimmed = name.trim();
    if (trimmed === "") next.name = "Enter a name for the account.";
    else if (accounts.some((a) => a.name.toLowerCase() === trimmed.toLowerCase())) {
      next.name = "You already have an account with this name.";
    }
    const parsed = balance.trim() === "" ? ({ ok: true, paise: 0n } as const) : parseRupees(balance, { allowZero: true });
    if (!parsed.ok) next.balance = parsed.error;
    const problem = dateProblem(date, todayString());
    if (problem) next.date = problem;
    setErrors(next);
    if (Object.keys(next).length > 0 || !parsed.ok || type === null) return;

    saved.current = true;
    create.mutate(
      { name: trimmed, type, openingBalance: parsed.paise, openingDate: date },
      {
        onSuccess: () => {
          dispatch({ type: "notify", message: `Added account "${trimmed}".` });
          router.back();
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
  }

  return (
    <Screen title="Add account" onClose={() => router.back()}>
      <View style={styles.form}>
        <TextField label="Account name" value={name} onChangeText={setName} error={errors.name} maxLength={40} autoCapitalize="words" />
        <ChoiceGroup label="Type" options={TYPE_OPTIONS} value={type} onChange={setType} />
        <TextField
          label="Opening balance (optional)"
          value={balance}
          onChangeText={setBalance}
          error={errors.balance}
          hint="What the account held on the date below. Leave empty for ₹0.00."
          keyboardType="decimal-pad"
        />
        <TextField label="Counted from" value={date} onChangeText={setDate} error={errors.date} hint="Format: YYYY-MM-DD" keyboardType="numbers-and-punctuation" />
        <AppText variant="caption" color={colors.muted}>
          Currency: Indian rupee (₹). Other currencies are not supported yet.
        </AppText>
      </View>
      {errors.form ? (
        <AppText color={colors.negative} role="alert">
          {errors.form}
        </AppText>
      ) : null}
      <View style={styles.actions}>
        <Button title="Save account" onPress={save} />
        <Button title="Cancel" variant="quiet" onPress={() => router.back()} />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  form: { gap: spacing.md },
  actions: { gap: spacing.sm },
});
