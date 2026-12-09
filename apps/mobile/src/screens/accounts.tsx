import { useRouter } from "expo-router";
import { useAccounts } from "@/api/accounts";
import { AppText } from "@/components/app-text";
import { Button } from "@/components/button";
import { Card } from "@/components/card";
import { EmptyState } from "@/components/empty-state";
import { ListRow } from "@/components/list-row";
import { ErrorState, LoadingState } from "@/components/query-status";
import { Screen } from "@/components/screen";
import { formatDay } from "@/domain/dates";
import { formatRupees } from "@/domain/money";
import { ACCOUNT_TYPE_LABEL } from "@/domain/types";
import { colors } from "@/theme";

export function Accounts() {
  const router = useRouter();
  const { data: accounts, error, refetch } = useAccounts();

  return (
    <Screen title="Accounts" action={{ label: "Add account", onPress: () => router.push("/add-account") }}>
      {accounts === undefined ? (
        error ? <ErrorState message={error.message} onRetry={() => refetch()} /> : <LoadingState />
      ) : accounts.length === 0 ? (
        <EmptyState title="No accounts yet" body="Add the first place your money sits.">
          <Button title="Add account" onPress={() => router.push("/add-account")} />
        </EmptyState>
      ) : (
        <>
          {error ? (
            <AppText variant="caption" color={colors.attention}>
              Could not refresh. Showing the last balances received.
            </AppText>
          ) : null}
          <Card padded={false}>
            {accounts.map((account, index) => (
              <ListRow
                key={account.id}
                first={index === 0}
                title={account.name}
                subtitle={`${ACCOUNT_TYPE_LABEL[account.type]} · counted from ${formatDay(account.openingDate)}`}
                amount={formatRupees(account.balance)}
                onPress={() => router.push({ pathname: "/check-balance", params: { id: account.id, name: account.name } })}
              />
            ))}
          </Card>
          <AppText variant="caption" color={colors.muted}>
            Each balance is the opening balance plus income minus expenses since the opening date. The server works it out from the
            records, not from a bank. Tap an account to check it against a bank statement.
          </AppText>
          <Button title="Add transaction" onPress={() => router.push("/add-transaction")} />
          {accounts.length > 1 ? <Button title="Add transfer" variant="secondary" onPress={() => router.push("/add-transfer")} /> : null}
        </>
      )}
    </Screen>
  );
}
