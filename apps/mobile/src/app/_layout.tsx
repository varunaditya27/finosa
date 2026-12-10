import { FamiljenGrotesk_400Regular, FamiljenGrotesk_500Medium, FamiljenGrotesk_600SemiBold, FamiljenGrotesk_700Bold } from "@expo-google-fonts/familjen-grotesk";
import { Petrona_500Medium, Petrona_600SemiBold } from "@expo-google-fonts/petrona";
import { useFonts } from "expo-font";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { useEffect } from "react";
import { LedgerProvider } from "@/store/ledger-store";

SplashScreen.preventAutoHideAsync();

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1 } } });

export default function RootLayout() {
  const [loaded, error] = useFonts({
    FamiljenGrotesk_400Regular,
    FamiljenGrotesk_500Medium,
    FamiljenGrotesk_600SemiBold,
    FamiljenGrotesk_700Bold,
    Petrona_500Medium,
    Petrona_600SemiBold,
  });

  useEffect(() => {
    // Hide on error too, so a font failure falls back to system fonts instead of a stuck splash.
    if (loaded || error) SplashScreen.hide();
  }, [loaded, error]);

  if (!loaded && !error) return null;

  return (
    <QueryClientProvider client={queryClient}>
      <LedgerProvider>
        <Stack screenOptions={{ headerShown: false }}>
          <Stack.Screen name="add-transaction" options={{ presentation: "modal" }} />
          <Stack.Screen name="add-account" options={{ presentation: "modal" }} />
          <Stack.Screen name="add-transfer" options={{ presentation: "modal" }} />
          <Stack.Screen name="import" options={{ presentation: "modal" }} />
          <Stack.Screen name="change-category" options={{ presentation: "modal" }} />
          <Stack.Screen name="check-balance" options={{ presentation: "modal" }} />
          <Stack.Screen name="category-guesses" options={{ presentation: "modal" }} />
          <Stack.Screen name="repeating-payments" options={{ presentation: "modal" }} />
        </Stack>
      </LedgerProvider>
    </QueryClientProvider>
  );
}
