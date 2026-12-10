import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useCategories } from "@/api/categories";
import { useAnswerSuggestion, useSuggestions } from "@/api/suggestions";
import { AppText } from "@/components/app-text";
import { Button } from "@/components/button";
import { Card } from "@/components/card";
import { ChoiceGroup } from "@/components/choice-group";
import { EmptyState } from "@/components/empty-state";
import { ErrorState, LoadingState } from "@/components/query-status";
import { Screen } from "@/components/screen";
import { useCloseSheet } from "@/close-sheet";
import { formatDay } from "@/domain/dates";
import { formatSigned } from "@/domain/money";
import type { Category, Suggestion } from "@/domain/types";
import { colors, spacing } from "@/theme";

type Answer = { action: "accept" | "dismiss" } | { action: "correct"; categoryId: string };

export function CategoryGuesses() {
  const close = useCloseSheet();
  const suggestionsQuery = useSuggestions();
  const categoriesQuery = useCategories();
  const answer = useAnswerSuggestion();
  const suggestions = suggestionsQuery.data;
  const categories = categoriesQuery.data;

  return (
    <Screen title="Category guesses" onClose={() => close()}>
      {suggestions === undefined || categories === undefined ? (
        suggestionsQuery.error ? (
          <ErrorState message={suggestionsQuery.error.message} onRetry={() => suggestionsQuery.refetch()} />
        ) : categoriesQuery.error ? (
          <ErrorState message={categoriesQuery.error.message} onRetry={() => categoriesQuery.refetch()} />
        ) : (
          <LoadingState />
        )
      ) : suggestions.length === 0 ? (
        <EmptyState title="Nothing to check" body="Guesses appear after you save a transaction without a category." />
      ) : (
        <>
          {answer.error ? (
            <AppText color={colors.negative} role="alert">
              {answer.error.message}
            </AppText>
          ) : null}
          {suggestions.map((s) => (
            <GuessCard
              key={s.id}
              suggestion={s}
              categories={categories}
              onAnswer={(a) => {
                if (!answer.isPending) answer.mutate({ id: s.id, ...a });
              }}
            />
          ))}
        </>
      )}
    </Screen>
  );
}

function GuessCard({ suggestion: s, categories, onAnswer }: { suggestion: Suggestion; categories: Category[]; onAnswer: (a: Answer) => void }) {
  const [changing, setChanging] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const options = categories.filter((c) => c.kind === s.kind).map((c) => ({ value: c.id, label: c.name }));

  return (
    <Card style={styles.card}>
      <View style={styles.top}>
        <View style={styles.text}>
          <AppText variant="bodyStrong" selectable>
            {s.description || "No description"}
          </AppText>
          <AppText variant="caption" color={colors.muted}>
            {formatDay(s.date)}
          </AppText>
        </View>
        <AppText variant="bodyStrong" numeric>
          {formatSigned(s.kind, s.amount)}
        </AppText>
      </View>
      <View style={styles.guess}>
        <AppText variant="label">{s.categoryName}</AppText>
        <AppText variant="caption" color={colors.muted}>
          {s.reason}
        </AppText>
      </View>
      {changing ? (
        <>
          <ChoiceGroup label="Category" options={options} value={picked} onChange={setPicked} />
          <View style={styles.actions}>
            <Button title="Save category" onPress={() => picked && onAnswer({ action: "correct", categoryId: picked })} />
            <Button title="Cancel" variant="quiet" onPress={() => setChanging(false)} />
          </View>
        </>
      ) : (
        <View style={styles.actions}>
          <Button title="Accept" onPress={() => onAnswer({ action: "accept" })} />
          <Button title="Change" variant="secondary" onPress={() => setChanging(true)} />
          <Button title="Dismiss" variant="quiet" onPress={() => onAnswer({ action: "dismiss" })} />
        </View>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.md },
  top: { flexDirection: "row", justifyContent: "space-between", gap: spacing.md },
  text: { flex: 1, gap: spacing.xs },
  guess: { gap: spacing.xs },
  actions: { gap: spacing.sm },
});
