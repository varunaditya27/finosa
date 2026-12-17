import { StyleSheet, View } from "react-native";
import { AppText } from "@/components/app-text";
import { Button } from "@/components/button";
import { addDays, todayString } from "@/domain/dates";
import { colors, minTouch, radius, spacing, type } from "@/theme";

type Props = { label: string; value: string; onChange: (date: string) => void; error?: string; shortcuts?: boolean };

// The browser's own date input. The native picker package has no web version.
export function DateField({ label, value, onChange, error, shortcuts }: Props) {
  return (
    <View style={styles.field}>
      <AppText variant="label">{label}</AppText>
      <input
        type="date"
        aria-label={label}
        value={value}
        max={todayString()}
        // An empty value means the person cleared the box; keep the last good date.
        onChange={(event) => event.target.value && onChange(event.target.value)}
        style={{
          ...type.body,
          height: minTouch,
          padding: `0 ${spacing.md}px`,
          border: `1px solid ${error ? colors.negative : colors.hairline}`,
          borderRadius: radius.control,
          backgroundColor: colors.surface,
          color: colors.ink,
          boxSizing: "border-box",
        }}
      />
      {error ? (
        <AppText variant="caption" color={colors.negative} aria-live="polite" selectable>
          {error}
        </AppText>
      ) : null}
      {shortcuts ? (
        <View style={styles.shortcuts}>
          <Button title="Today" variant="secondary" onPress={() => onChange(todayString())} />
          <Button title="Yesterday" variant="secondary" onPress={() => onChange(addDays(todayString(), -1))} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: spacing.xs },
  shortcuts: { flexDirection: "row", gap: spacing.sm, marginTop: spacing.xs },
});
