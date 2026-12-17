import { AppText } from "@/components/app-text";
import { Button } from "@/components/button";
import { colors } from "@/theme";

type Props = { title: string; onPress: () => void; errors: Record<string, string | undefined> };

// Lives in the Screen footer, so the problem and the button are visible without scrolling the form.
export function FormActions({ title, onPress, errors }: Props) {
  const error = errors.form ?? Object.values(errors).find(Boolean);
  return (
    <>
      {error ? (
        <AppText color={colors.negative} role="alert">
          {error}
        </AppText>
      ) : null}
      <Button title={title} onPress={onPress} />
    </>
  );
}
