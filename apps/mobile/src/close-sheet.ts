import { useRouter } from "expo-router";

/** Closes a sheet. When it was the first screen opened, as after a page refresh, there is nothing behind it, so go home. */
export function useCloseSheet() {
  const router = useRouter();
  return () => (router.canGoBack() ? router.back() : router.replace("/"));
}
