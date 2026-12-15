import { useMe } from "@/api/me";
import { AppText } from "@/components/app-text";
import { Button } from "@/components/button";
import { Card } from "@/components/card";
import { Screen } from "@/components/screen";
import { useSession } from "@/auth/session-context";
import { colors } from "@/theme";

export function Profile() {
  const { signOut } = useSession();
  const { data: me } = useMe();
  return (
    <Screen title="Profile">
      <Card>
        <AppText variant="label" color={colors.muted}>
          Signed in as
        </AppText>
        <AppText variant="bodyStrong" selectable>
          {me?.email ?? " "}
        </AppText>
      </Card>
      <Button title="Sign out" variant="secondary" onPress={() => void signOut()} />
      <AppText variant="caption" color={colors.muted}>
        This is a practice app. No bank is connected, and nothing here is financial advice.
      </AppText>
    </Screen>
  );
}
