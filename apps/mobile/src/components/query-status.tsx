import { ActivityIndicator, StyleSheet, View } from "react-native";
import { Button } from "@/components/button";
import { EmptyState } from "@/components/empty-state";
import { colors, spacing } from "@/theme";

export function LoadingState() {
  return (
    <View style={styles.loading}>
      <ActivityIndicator color={colors.jade} aria-label="Loading" />
    </View>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <EmptyState title="Could not load" body={message}>
      <Button title="Try again" onPress={onRetry} />
    </EmptyState>
  );
}

const styles = StyleSheet.create({ loading: { paddingVertical: spacing.xl } });
