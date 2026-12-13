import { FamiljenGrotesk_400Regular, FamiljenGrotesk_500Medium, FamiljenGrotesk_600SemiBold, FamiljenGrotesk_700Bold } from "@expo-google-fonts/familjen-grotesk";
import { Petrona_500Medium, Petrona_600SemiBold } from "@expo-google-fonts/petrona";
import { useFonts } from "expo-font";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { useEffect } from "react";
import { SessionProvider, useSession } from "@/auth/session-context";
import { LedgerProvider } from "@/store/ledger-store";

SplashScreen.preventAutoHideAsync();

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1 } } });

function RootNavigator() {
  const { status } = useSession();

  useEffect(() => {
    // The splash stays up until the saved session has been read, so a signed-in person never sees the sign-in screen flash by.
    if (status !== "loading") SplashScreen.hide();
  }, [status]);

  if (status === "loading") return null;

  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Protected guard={status === "signedIn"}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="add-transaction" options={{ presentation: "modal" }} />
        <Stack.Screen name="add-account" options={{ presentation: "modal" }} />
        <Stack.Screen name="add-transfer" options={{ presentation: "modal" }} />
        <Stack.Screen name="import" options={{ presentation: "modal" }} />
        <Stack.Screen name="change-category" options={{ presentation: "modal" }} />
        <Stack.Screen name="check-balance" options={{ presentation: "modal" }} />
        <Stack.Screen name="category-guesses" options={{ presentation: "modal" }} />
        <Stack.Screen name="repeating-payments" options={{ presentation: "modal" }} />
      </Stack.Protected>
      <Stack.Protected guard={status === "signedOut"}>
        <Stack.Screen name="sign-in" />
      </Stack.Protected>
    </Stack>
  );
}

export default function RootLayout() {
  const [loaded, error] = useFonts({
    FamiljenGrotesk_400Regular,
    FamiljenGrotesk_500Medium,
    FamiljenGrotesk_600SemiBold,
    FamiljenGrotesk_700Bold,
    Petrona_500Medium,
    Petrona_600SemiBold,
  });

  if (!loaded && !error) return null;

  return (
    <QueryClientProvider client={queryClient}>
      <LedgerProvider>
        <SessionProvider>
          <RootNavigator />
        </SessionProvider>
      </LedgerProvider>
    </QueryClientProvider>
  );
}
