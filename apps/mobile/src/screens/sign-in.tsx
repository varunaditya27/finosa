import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { ApiError } from "@/api/client";
import { AppText } from "@/components/app-text";
import { Button } from "@/components/button";
import { Screen } from "@/components/screen";
import { TextField } from "@/components/text-field";
import { useSession, type AuthMode } from "@/auth/session-context";
import { colors, spacing } from "@/theme";

const MIN_PASSWORD = 12;

type Errors = { email?: string; password?: string; form?: string };

export function SignIn() {
  const { authenticate } = useSession();
  const [mode, setMode] = useState<AuthMode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  // A second tap while the first is still waiting for the server must not send the form twice.
  const sending = useRef(false);

  function submit() {
    if (sending.current) return;
    const next: Errors = {};
    if (email.trim() === "") next.email = "Enter your email.";
    if (password === "") next.password = "Enter your password.";
    else if (mode === "signup" && password.length < MIN_PASSWORD) next.password = `Use at least ${MIN_PASSWORD} characters.`;
    setErrors(next);
    if (Object.keys(next).length > 0) return;

    sending.current = true;
    authenticate(mode, email.trim(), password).catch((error: unknown) => {
      sending.current = false;
      const shown: Errors = {};
      for (const { path, message } of error instanceof ApiError ? error.fieldErrors : []) {
        if (path === "email" || path === "password") shown[path] = message;
      }
      setErrors(Object.keys(shown).length > 0 ? shown : { form: error instanceof Error ? error.message : "Something went wrong." });
    });
  }

  const signingUp = mode === "signup";
  return (
    <Screen title="FinOSA">
      <AppText variant="heading" role="heading">
        {signingUp ? "Create account" : "Sign in"}
      </AppText>
      <View style={styles.form}>
        <TextField
          label="Email"
          value={email}
          onChangeText={setEmail}
          error={errors.email}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="email"
          textContentType="emailAddress"
        />
        <TextField
          label="Password"
          value={password}
          onChangeText={setPassword}
          error={errors.password}
          hint={signingUp ? `At least ${MIN_PASSWORD} characters.` : undefined}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete={signingUp ? "new-password" : "current-password"}
          textContentType={signingUp ? "newPassword" : "password"}
          onSubmitEditing={submit}
        />
      </View>
      {errors.form ? (
        <AppText color={colors.negative} role="alert">
          {errors.form}
        </AppText>
      ) : null}
      <View style={styles.actions}>
        <Button title={signingUp ? "Create account" : "Sign in"} onPress={submit} />
        <Button
          title={signingUp ? "I already have an account" : "Create an account"}
          variant="quiet"
          onPress={() => {
            setMode(signingUp ? "login" : "signup");
            setErrors({});
          }}
        />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  form: { gap: spacing.md },
  actions: { gap: spacing.sm },
});
