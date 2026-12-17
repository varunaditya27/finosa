import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import { useCallback } from "react";
import { StyleSheet, View } from "react-native";
import { useAccounts } from "@/api/accounts";
import { useCategories } from "@/api/categories";
import { useTransactions } from "@/api/transactions";
import { AppText } from "@/components/app-text";
import { Button } from "@/components/button";
import { Card } from "@/components/card";
import { ChoiceGroup } from "@/components/choice-group";
import { EmptyState } from "@/components/empty-state";
import { ListRow } from "@/components/list-row";
import { ErrorState, LoadingState } from "@/components/query-status";
import { Screen } from "@/components/screen";
import { UNCATEGORIZED } from "@/domain/categories";
import { formatDay, formatMonth, isValidDate } from "@/domain/dates";
import { formatSigned } from "@/domain/money";
import { isTransfer, transferLabel } from "@/domain/transfers";
import { colors, spacing } from "@/theme";

export function History() {
  const router = useRouter();
  // Bound to this screen, so clearing still targets History after another tab has become the focused route.
  const navigation = useNavigation<{ setParams: (params: Record<string, undefined>) => void }>();
  const { month, category } = useLocalSearchParams<{ month?: string; category?: string }>();
  const monthFilter = month && /^\d{4}-\d{2}$/.test(month) && isValidDate(`${month}-01`) ? month : undefined;
  const transactions = useTransactions({ month: monthFilter, category });
  const { data: accounts } = useAccounts();
  const { data: categories = [] } = useCategories();

  const accountNames = Object.fromEntries((accounts ?? []).map((a) => [a.id, a.name]));
  const categoryName = (id: string | null) => categories.find((c) => c.id === id)?.name ?? "Uncategorized";
  const categoryOptions = [...categories.map((c) => ({ value: c.id, label: c.name })), { value: UNCATEGORIZED, label: "Uncategorized" }];
  const rows = transactions.data?.pages.flatMap((page) => page.items) ?? [];
  // Every page carries the same totals, for everything the filters match.
  const totals = transactions.data?.pages[0]?.totals;
  const filtered = Boolean(monthFilter || category);
  const clear = () => router.setParams({ month: undefined, category: undefined });
  // Filters set from the Overview belong to that visit. Leave the tab and they reset, so it never reopens half-filtered.
  useFocusEffect(
    useCallback(() => () => navigation.setParams({ month: undefined, category: undefined }), [navigation]),
  );
  const activeFilters = [monthFilter && formatMonth(monthFilter), category && categoryName(category === UNCATEGORIZED ? null : category)]
    .filter(Boolean)
    .join(" · ");

  return (
    <Screen title="History" action={{ label: "Add", onPress: () => router.push("/add-transaction") }}>
      {totals === undefined ? (
        transactions.error ? <ErrorState message={transactions.error.message} onRetry={() => transactions.refetch()} /> : <LoadingState />
      ) : !filtered && totals.count === 0 ? (
        <EmptyState title="No transactions yet" body="Every balance and total in FinOSA is worked out from the transactions you record.">
          <Button
            title={accounts?.length === 0 ? "Add account" : "Add transaction"}
            onPress={() => router.push(accounts?.length === 0 ? "/add-account" : "/add-transaction")}
          />
          <Button title="Import a file" variant="secondary" onPress={() => router.push("/import")} />
        </EmptyState>
      ) : (
        <>
          <Button title="Import a file" variant="secondary" onPress={() => router.push("/import")} />
          <ChoiceGroup
            label="Category"
            options={categoryOptions}
            value={category ?? null}
            clearable
            scroll
            onChange={(value) => router.setParams({ category: value ?? undefined })}
          />
          {filtered ? (
            <View style={styles.filterRow}>
              <AppText variant="label" style={styles.filterText}>
                Showing: {activeFilters}
              </AppText>
              <Button title="Clear filters" variant="quiet" onPress={clear} />
            </View>
          ) : null}
          {transactions.isRefetchError ? (
            <AppText variant="caption" color={colors.attention}>
              Could not refresh. Showing the last list received.
            </AppText>
          ) : null}

          <AppText variant="caption" color={colors.muted} selectable>
            {totals.count} {totals.count === 1 ? "transaction" : "transactions"} · income {formatSigned("income", totals.income)} ·
            expenses {formatSigned("expense", totals.expense)}
          </AppText>

          {totals.count === 0 ? (
            <EmptyState title="Nothing matches these filters" body="Try another category, or clear the filters to see everything.">
              <Button title="Clear filters" onPress={clear} />
            </EmptyState>
          ) : (
            <>
              <Card padded={false}>
                {rows.map((tx, index) =>
                  isTransfer(tx.kind) ? (
                    <ListRow
                      key={tx.id}
                      first={index === 0}
                      title={transferLabel(tx, accountNames)}
                      subtitle={`${formatDay(tx.date)} · Transfer${tx.description ? ` · ${tx.description}` : ""}`}
                      amount={formatSigned(tx.kind, tx.amount)}
                    />
                  ) : (
                    <ListRow
                      key={tx.id}
                      first={index === 0}
                      title={tx.description || categoryName(tx.categoryId)}
                      subtitle={`${formatDay(tx.date)} · ${accountNames[tx.accountId] ?? "Unknown account"} · ${categoryName(tx.categoryId)}`}
                      amount={formatSigned(tx.kind, tx.amount)}
                      amountColor={tx.kind === "income" ? colors.positive : colors.ink}
                      onPress={() =>
                        router.push({
                          pathname: "/change-category",
                          params: { id: tx.id, kind: tx.kind, categoryId: tx.categoryId ?? "", title: tx.description || categoryName(tx.categoryId) },
                        })
                      }
                    />
                  ),
                )}
              </Card>
              {transactions.isFetchNextPageError ? (
                <AppText variant="caption" color={colors.attention}>
                  Could not load more.
                </AppText>
              ) : null}
              {transactions.hasNextPage ? (
                <Button
                  title={transactions.isFetchingNextPage ? "Loading…" : "Show more"}
                  variant="secondary"
                  onPress={() => {
                    if (!transactions.isFetchingNextPage) void transactions.fetchNextPage();
                  }}
                />
              ) : null}
            </>
          )}
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  filterRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.sm },
  filterText: { flex: 1 },
});
