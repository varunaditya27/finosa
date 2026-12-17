import { useRouter } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useAccounts } from "@/api/accounts";
import { useRepeatingPayments } from "@/api/recurring";
import { useSuggestions } from "@/api/suggestions";
import { useMonthlySummary } from "@/api/summaries";
import { AppText } from "@/components/app-text";
import { Button } from "@/components/button";
import { Card } from "@/components/card";
import { EmptyState } from "@/components/empty-state";
import { FocusPressable } from "@/components/focus-pressable";
import { Icon } from "@/components/icon";
import { IconButton } from "@/components/icon-button";
import { ErrorState, LoadingState } from "@/components/query-status";
import { Screen } from "@/components/screen";
import { UNCATEGORIZED } from "@/domain/categories";
import { addMonths, formatMonth, monthOf, todayString } from "@/domain/dates";
import { formatRupees, formatSigned } from "@/domain/money";
import { colors, radius, spacing } from "@/theme";

export function Overview() {
  const router = useRouter();
  const [month, setMonth] = useState(monthOf(todayString()));
  const { data: accounts, error: accountsError, refetch: refetchAccounts } = useAccounts();
  const summaryQuery = useMonthlySummary(month, (accounts?.length ?? 0) > 0);
  const summary = summaryQuery.data;
  const guesses = useSuggestions().data?.length ?? 0;
  const repeats = useRepeatingPayments("pending").data?.length ?? 0;

  return (
    <Screen title="Overview" action={{ label: "Add", onPress: () => router.push("/add-transaction") }}>
      {accounts === undefined ? (
        accountsError ? <ErrorState message={accountsError.message} onRetry={() => refetchAccounts()} /> : <LoadingState />
      ) : accounts.length === 0 ? (
        <EmptyState title="Start with an account" body="An account is a place your money sits, like a bank account or cash in hand. Add one to begin.">
          <Button title="Add account" onPress={() => router.push("/add-account")} />
        </EmptyState>
      ) : (
        <>
          {guesses > 0 ? (
            <Waiting text={`${guesses} category ${guesses === 1 ? "guess" : "guesses"} to check`} onPress={() => router.push("/category-guesses")} />
          ) : null}
          {repeats > 0 ? (
            <Waiting text={`${repeats} repeating ${repeats === 1 ? "payment" : "payments"} to check`} onPress={() => router.push("/repeating-payments")} />
          ) : null}
          <Card style={styles.summary}>
            <AppText variant="label" color={colors.muted}>
              Across all accounts
            </AppText>
            <AppText variant="title" numeric selectable>
              {formatRupees(accounts.reduce((sum, account) => sum + account.balance, 0n))}
            </AppText>
            <AppText variant="caption" color={colors.muted}>
              Worked out from your records, not from a bank.
            </AppText>
          </Card>
          <View style={styles.monthRow}>
            <IconButton icon="chevron-left" label="Previous month" onPress={() => setMonth(addMonths(month, -1))} />
            <AppText variant="heading" role="heading">
              {formatMonth(month)}
            </AppText>
            <IconButton icon="chevron-right" label="Next month" onPress={() => setMonth(addMonths(month, 1))} />
          </View>

          {summary === undefined ? (
            summaryQuery.error ? <ErrorState message={summaryQuery.error.message} onRetry={() => summaryQuery.refetch()} /> : <LoadingState />
          ) : summary.income > 0n || summary.expense > 0n ? (
            <>
              {summaryQuery.isRefetchError ? (
                <AppText variant="caption" color={colors.attention}>
                  Could not refresh. Showing the last totals received.
                </AppText>
              ) : null}
              <Card style={styles.summary}>
                <AppText variant="label" color={colors.muted}>
                  Income minus expenses
                </AppText>
                <AppText variant="display" numeric selectable>
                  {formatRupees(summary.income - summary.expense)}
                </AppText>
                <View style={styles.split}>
                  <View>
                    <AppText variant="caption" color={colors.muted}>
                      Income
                    </AppText>
                    <AppText variant="bodyStrong" color={colors.positive} numeric selectable>
                      {formatSigned("income", summary.income)}
                    </AppText>
                  </View>
                  <View>
                    <AppText variant="caption" color={colors.muted}>
                      Expenses
                    </AppText>
                    <AppText variant="bodyStrong" numeric selectable>
                      {formatSigned("expense", summary.expense)}
                    </AppText>
                  </View>
                </View>
              </Card>

              <View style={styles.section}>
                <AppText variant="heading" role="heading">
                  Where it went
                </AppText>
                {summary.expenseByCategory.length === 0 ? (
                  <AppText color={colors.muted}>No spending recorded in {formatMonth(month)}.</AppText>
                ) : (
                  <Card padded={false}>
                    {summary.expenseByCategory.map(({ categoryId, name, total }, index) => {
                      const share = Number((total * 10000n) / summary.expense) / 100;
                      return (
                        <FocusPressable
                          ringInset
                          key={categoryId ?? UNCATEGORIZED}
                          role="button"
                          aria-label={`${name}, ${formatRupees(total)}, ${Math.round(share)} percent of spending. Opens the matching transactions.`}
                          onPress={() =>
                            router.navigate({ pathname: "/history", params: { month, category: categoryId ?? UNCATEGORIZED } })
                          }
                          style={({ pressed }) => [styles.categoryRow, index > 0 && styles.divider, { opacity: pressed ? 0.7 : 1 }]}
                        >
                          <View style={styles.categoryTop}>
                            <AppText variant="bodyStrong">{name}</AppText>
                            <AppText variant="bodyStrong" numeric>
                              {formatRupees(total)}
                            </AppText>
                          </View>
                          <View style={styles.track}>
                            <View style={[styles.fill, { width: `${share}%` }]} />
                          </View>
                          <AppText variant="caption" color={colors.muted}>
                            {Math.round(share)}% of spending
                          </AppText>
                        </FocusPressable>
                      );
                    })}
                  </Card>
                )}
              </View>
            </>
          ) : (
            <EmptyState title={`No transactions in ${formatMonth(month)}`} body="Add one, or use the arrows to look at another month.">
              <Button title="Add transaction" onPress={() => router.push("/add-transaction")} />
            </EmptyState>
          )}
        </>
      )}
    </Screen>
  );
}

function Waiting({ text, onPress }: { text: string; onPress: () => void }) {
  return (
    <FocusPressable role="button" onPress={onPress} style={({ pressed }) => [styles.waiting, { opacity: pressed ? 0.7 : 1 }]}>
      <AppText variant="bodyStrong">{text}</AppText>
      <Icon name="chevron-right" color={colors.muted} />
    </FocusPressable>
  );
}

const styles = StyleSheet.create({
  waiting: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: colors.mint,
    borderRadius: radius.control,
    borderCurve: "continuous",
    paddingHorizontal: spacing.md,
    minHeight: 56,
  },
  monthRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  section: { gap: spacing.sm },
  summary: { gap: spacing.xs },
  split: { flexDirection: "row", gap: spacing.xl, marginTop: spacing.sm },
  categoryRow: { padding: spacing.md, gap: spacing.xs, minHeight: 72 },
  divider: { borderTopWidth: 1, borderTopColor: colors.hairline },
  categoryTop: { flexDirection: "row", justifyContent: "space-between", gap: spacing.md },
  track: { height: 6, borderRadius: radius.pill, backgroundColor: colors.mint, overflow: "hidden" },
  fill: { height: 6, borderRadius: radius.pill, backgroundColor: colors.jade },
});
