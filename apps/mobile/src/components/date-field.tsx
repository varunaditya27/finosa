import DateTimePicker, { DateTimePickerAndroid } from "@react-native-community/datetimepicker";
import { StyleSheet, View } from "react-native";
import { AppText } from "@/components/app-text";
import { Button } from "@/components/button";
import { FocusPressable } from "@/components/focus-pressable";
import { addDays, formatDay, parseLocalDate, todayString } from "@/domain/dates";
import { colors, minTouch, radius, spacing, type } from "@/theme";

type Props = { label: string; value: string; onChange: (date: string) => void; error?: string; shortcuts?: boolean };

export function DateField({ label, value, onChange, error, shortcuts }: Props) {
  const openAndroid = () =>
    DateTimePickerAndroid.open({
      value: parseLocalDate(value),
      mode: "date",
      maximumDate: new Date(),
      onValueChange: (_event, date) => onChange(todayString(date)),
    });
  return (
    <View style={styles.field}>
      <AppText variant="label">{label}</AppText>
      {process.env.EXPO_OS === "ios" ? (
        <View style={styles.iosPicker}>
          <DateTimePicker
            value={parseLocalDate(value)}
            mode="date"
            display="compact"
            maximumDate={new Date()}
            accentColor={colors.jade}
            accessibilityLabel={label}
            onValueChange={(_event, date) => onChange(todayString(date))}
          />
        </View>
      ) : (
        <FocusPressable
          role="button"
          aria-label={`${label}: ${formatDay(value)}. Opens a calendar.`}
          onPress={openAndroid}
          style={[styles.input, { borderColor: error ? colors.negative : colors.hairline }]}
        >
          <AppText style={type.body}>{formatDay(value)}</AppText>
        </FocusPressable>
      )}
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
  iosPicker: { minHeight: minTouch, alignItems: "flex-start", justifyContent: "center" },
  input: {
    minHeight: minTouch,
    paddingHorizontal: spacing.md,
    justifyContent: "center",
    borderWidth: 1,
    borderRadius: radius.control,
    borderCurve: "continuous",
    backgroundColor: colors.surface,
  },
  shortcuts: { flexDirection: "row", gap: spacing.sm, marginTop: spacing.xs },
});
