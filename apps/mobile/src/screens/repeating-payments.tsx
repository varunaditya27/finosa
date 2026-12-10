import { StyleSheet, View } from "react-native";
import { useAnswerRepeatingPayment, useRepeatingPayments } from "@/api/recurring";
import { AppText } from "@/components/app-text";
import { Button } from "@/components/button";
import { Card } from "@/components/card";
import { EmptyState } from "@/components/empty-state";
import { ListRow } from "@/components/list-row";
import { ErrorState, LoadingState } from "@/components/query-status";
import { Screen } from "@/components/screen";
import { useCloseSheet } from "@/close-sheet";
import { formatDay } from "@/domain/dates";
import { formatSigned } from "@/domain/money";
import { FREQUENCY_LABEL, type RepeatingPayment } from "@/domain/types";
import { colors, spacing } from "@/theme";

const detail = (p: RepeatingPayment) => `${FREQUENCY_LABEL[p.frequency]}, next about ${formatDay(p.nextDate)}`;

export function RepeatingPayments() {
  const close = useCloseSheet();
  const pendingQuery = useRepeatingPayments("pending");
  const confirmedQuery = useRepeatingPayments("confirmed");
  const answer = useAnswerRepeatingPayment();
  const pending = pendingQuery.data;
  const confirmed = confirmedQuery.data;

  return (
    <Screen title="Repeating payments" onClose={() => close()}>
      {pending === undefined || confirmed === undefined ? (
        pendingQuery.error ? (
          <ErrorState message={pendingQuery.error.message} onRetry={() => pendingQuery.refetch()} />
        ) : confirmedQuery.error ? (
          <ErrorState message={confirmedQuery.error.message} onRetry={() => confirmedQuery.refetch()} />
        ) : (
          <LoadingState />
        )
      ) : pending.length === 0 && confirmed.length === 0 ? (
        <EmptyState title="None found yet" body="A payment that comes back on a schedule shows up here after its third time." />
      ) : (
        <>
          {answer.error ? (
            <AppText color={colors.negative} role="alert">
              {answer.error.message}
            </AppText>
          ) : null}
          {pending.length > 0 ? (
            <View style={styles.section}>
              <AppText variant="heading" role="heading">
                To check
              </AppText>
              {pending.map((p) => (
                <Card key={p.id} style={styles.card}>
                  <View style={styles.top}>
                    <View style={styles.text}>
                      <AppText variant="bodyStrong" selectable>
                        {p.label}
                      </AppText>
                      <AppText variant="caption" color={colors.muted}>
                        {detail(p)}
                      </AppText>
                      <AppText variant="caption" color={colors.muted}>
                        {p.occurrences} payments so far
                      </AppText>
                    </View>
                    <AppText variant="bodyStrong" numeric>
                      {formatSigned(p.kind, p.amount)}
                    </AppText>
                  </View>
                  <View style={styles.actions}>
                    <Button title="Confirm" onPress={() => !answer.isPending && answer.mutate({ id: p.id, action: "confirm" })} />
                    <Button title="Dismiss" variant="quiet" onPress={() => !answer.isPending && answer.mutate({ id: p.id, action: "dismiss" })} />
                  </View>
                </Card>
              ))}
            </View>
          ) : null}
          {confirmed.length > 0 ? (
            <View style={styles.section}>
              <AppText variant="heading" role="heading">
                Confirmed
              </AppText>
              <Card padded={false}>
                {confirmed.map((p, index) => (
                  <ListRow key={p.id} first={index === 0} title={p.label} subtitle={detail(p)} amount={formatSigned(p.kind, p.amount)} />
                ))}
              </Card>
            </View>
          ) : null}
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  section: { gap: spacing.sm },
  card: { gap: spacing.md },
  top: { flexDirection: "row", justifyContent: "space-between", gap: spacing.md },
  text: { flex: 1, gap: spacing.xs },
  actions: { gap: spacing.sm },
});
