import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useCategories } from "@/api/categories";
import { useSetCategory } from "@/api/transactions";
import { AppText } from "@/components/app-text";
import { Button } from "@/components/button";
import { ChoiceGroup } from "@/components/choice-group";
import { ErrorState, LoadingState } from "@/components/query-status";
import { Screen } from "@/components/screen";
import { useLedger } from "@/store/ledger-store";
import { useCloseSheet } from "@/close-sheet";
import { colors, spacing } from "@/theme";

export function ChangeCategory() {
  const close = useCloseSheet();
  const { dispatch } = useLedger();
  const { id, kind, categoryId, title } = useLocalSearchParams<{ id: string; kind: string; categoryId: string; title: string }>();
  const categoriesQuery = useCategories();
  const setCategory = useSetCategory();
  const [picked, setPicked] = useState<string | null>(categoryId || null);
  const [error, setError] = useState<string | null>(null);

  const categories = categoriesQuery.data;
  if (categories === undefined) {
    return (
      <Screen title="Change category" onClose={() => close()}>
        {categoriesQuery.error ? <ErrorState message={categoriesQuery.error.message} onRetry={() => categoriesQuery.refetch()} /> : <LoadingState />}
      </Screen>
    );
  }

  const options = categories.filter((c) => c.kind === kind).map((c) => ({ value: c.id, label: c.name }));

  const save = () =>
    setCategory.mutate(
      { id, categoryId: picked },
      {
        onSuccess: () => {
          dispatch({ type: "notify", message: picked ? `Category changed to ${options.find((o) => o.value === picked)?.label}.` : "Category cleared." });
          close();
        },
        onError: (e) => setError(e.message),
      },
    );

  return (
    <Screen title="Change category" onClose={() => close()}>
      <AppText variant="bodyStrong">{title}</AppText>
      <ChoiceGroup label="Category" options={options} value={picked} onChange={setPicked} clearable />
      {error ? (
        <AppText color={colors.negative} role="alert">
          {error}
        </AppText>
      ) : null}
      <View style={styles.actions}>
        <Button title="Save category" onPress={save} />
        <Button title="Cancel" variant="quiet" onPress={() => close()} />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({ actions: { gap: spacing.sm } });
