import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useAccounts, useBalanceOn } from "@/api/accounts";
import { ApiError } from "@/api/client";
import { AppText } from "@/components/app-text";
import { Button } from "@/components/button";
import { Card } from "@/components/card";
import { Screen } from "@/components/screen";
import { TextField } from "@/components/text-field";
import { formatDay, todayString } from "@/domain/dates";
import { dateProblem } from "@/domain/ledger";
import { formatRupees, parseRupees } from "@/domain/money";
import { compareWithStatement } from "@/domain/reconciliation";
import { useCloseSheet } from "@/close-sheet";
import { colors, spacing } from "@/theme";

type Result = { date: string; app: bigint; statement: bigint };

export function CheckBalance() {
  const close = useCloseSheet();
  const { id, name } = useLocalSearchParams<{ id: string; name: string }>();
  const { data: accounts } = useAccounts();
  const balanceOn = useBalanceOn();
  const [statement, setStatement] = useState("");
  const [date, setDate] = useState(todayString());
  const [errors, setErrors] = useState<{ statement?: string; date?: string; form?: string }>({});
  const [result, setResult] = useState<Result | null>(null);

  const check = () => {
    const parsed = parseRupees(statement, { allowZero: true });
    const problem = dateProblem(date, todayString(), accounts?.find((a) => a.id === id)?.openingDate);
    setErrors({ statement: parsed.ok ? undefined : parsed.error, date: problem ?? undefined });
    setResult(null);
    if (!parsed.ok || problem) return;
    balanceOn.mutate(
      { id, asOf: date },
      {
        onSuccess: (app) => setResult({ date, app, statement: parsed.paise }),
        onError: (e) => setErrors({ form: e instanceof ApiError && e.fieldErrors.length > 0 ? e.fieldErrors[0].message : e.message }),
      },
    );
  };

  const comparison = result && compareWithStatement(result.app, result.statement);
  return (
    <Screen title="Check balance" onClose={() => close()}>
      <AppText variant="bodyStrong">{name}</AppText>
      <View style={styles.form}>
        <TextField
          label="Closing balance on the statement, in ₹"
          value={statement}
          onChangeText={(text) => {
            setStatement(text);
            setResult(null);
          }}
          error={errors.statement}
          keyboardType="decimal-pad"
        />
        <TextField
          label="Statement date"
          value={date}
          onChangeText={(text) => {
            setDate(text);
            setResult(null);
          }}
          error={errors.date}
          hint="Format: YYYY-MM-DD"
          keyboardType="numbers-and-punctuation"
        />
      </View>
      {errors.form ? (
        <AppText color={colors.negative} role="alert">
          {errors.form}
        </AppText>
      ) : null}
      {result && comparison ? (
        <Card aria-live="polite">
          <AppText>FinOSA on {formatDay(result.date)}: {formatRupees(result.app)}</AppText>
          <AppText>Statement: {formatRupees(result.statement)}</AppText>
          <AppText variant="bodyStrong" color={comparison.matches ? colors.positive : colors.attention}>
            {comparison.message}
          </AppText>
        </Card>
      ) : null}
      <View style={styles.actions}>
        <Button title={balanceOn.isPending ? "Checking…" : "Check"} onPress={check} />
        <Button title="Close" variant="quiet" onPress={() => close()} />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({ form: { gap: spacing.md }, actions: { gap: spacing.sm } });
