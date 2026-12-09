import { StyleSheet, View } from "react-native";
import { AppText } from "@/components/app-text";
import { FocusPressable } from "@/components/focus-pressable";
import { colors, spacing } from "@/theme";

type Props = {
  title: string;
  subtitle: string;
  amount: string;
  amountColor?: string;
  first?: boolean;
  /** Makes the whole row a button. */
  onPress?: () => void;
};

// Rows sit inside one Card and are separated by hairlines, not one box per row.
export function ListRow({ title, subtitle, amount, amountColor = colors.ink, first, onPress }: Props) {
  const style = [styles.row, !first && styles.divider];
  const content = (
    <>
      <View style={styles.text}>
        <AppText variant="bodyStrong" selectable>
          {title}
        </AppText>
        <AppText variant="caption" color={colors.muted} selectable>
          {subtitle}
        </AppText>
      </View>
      <AppText variant="bodyStrong" color={amountColor} numeric selectable>
        {amount}
      </AppText>
    </>
  );
  return onPress ? (
    <FocusPressable ringInset role="button" onPress={onPress} style={style}>
      {content}
    </FocusPressable>
  ) : (
    <View style={style}>{content}</View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + spacing.xs,
    minHeight: 56,
  },
  divider: { borderTopWidth: 1, borderTopColor: colors.hairline },
  text: { flex: 1, gap: spacing.xs },
});
