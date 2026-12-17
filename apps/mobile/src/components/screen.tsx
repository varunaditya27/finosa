import { useFocusEffect } from "expo-router";
import Head from "expo-router/head";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Keyboard, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { AppText } from "@/components/app-text";
import { Button } from "@/components/button";
import { IconButton } from "@/components/icon-button";
import { colors, radius, spacing } from "@/theme";
import { useLedger } from "@/store/ledger-store";

type Props = {
  title: string;
  children: ReactNode;
  /** Button in the header corner, for example "Add". */
  action?: { label: string; onPress: () => void };
  /** Shows a close button instead, for screens that slide over the tabs. */
  onClose?: () => void;
  /** Stays in view below the scrolling content, for the main action of a form. */
  footer?: ReactNode;
};

export function Screen({ title, children, action, onClose, footer }: Props) {
  const { state, dispatch } = useLedger();
  // A saved-message belongs to the screen it appeared on, so leaving a tab clears it. Sheets skip this
  // because they close right after saving, and the message must survive until the tab behind is shown.
  useFocusEffect(
    useCallback(() => {
      if (onClose) return;
      return () => dispatch({ type: "dismissNotice" });
    }, [onClose, dispatch]),
  );
  const keyboardHeight = useKeyboardHeight();
  return (
    <SafeAreaView style={styles.safe} edges={onClose ? ["top", "bottom"] : ["top"]}>
      {process.env.EXPO_OS === "web" ? (
        <Head>
          <title>{`${title} · FinOSA`}</title>
        </Head>
      ) : null}
      <View style={[styles.flex, { paddingBottom: keyboardHeight }]}>
      <View style={styles.header}>
        <AppText variant="title" role="heading">
          {title}
        </AppText>
        {action ? <Button variant="secondary" title={action.label} onPress={action.onPress} /> : null}
        {onClose ? <IconButton icon="close" label="Close" onPress={onClose} /> : null}
      </View>
      <ScrollView contentContainerStyle={[styles.frame, styles.content]} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
        {state.notice && !onClose ? (
          <View style={styles.notice} aria-live="polite">
            <AppText style={styles.noticeText} selectable>
              {state.notice}
            </AppText>
            <IconButton icon="close" label="Dismiss message" onPress={() => dispatch({ type: "dismissNotice" })} />
          </View>
        ) : null}
        {children}
      </ScrollView>
      {footer ? (
        <View style={styles.footerBar}>
          <View style={[styles.frame, styles.footer]}>{footer}</View>
        </View>
      ) : null}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.porcelain },
  flex: { flex: 1 },
  // Keeps lines readable when the web build is opened in a wide window.
  frame: { width: "100%", maxWidth: 720, alignSelf: "center" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    width: "100%",
    maxWidth: 720,
    alignSelf: "center",
  },
  footerBar: { borderTopWidth: 1, borderTopColor: colors.hairline, backgroundColor: colors.porcelain },
  footer: { padding: spacing.md, gap: spacing.sm },
  content: { padding: spacing.md, gap: spacing.lg },
  notice: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: colors.mint,
    borderRadius: radius.control,
    borderCurve: "continuous",
    paddingLeft: spacing.md,
  },
  noticeText: { flex: 1 },
});

// On an edge-to-edge Android screen the keyboard covers the app instead of resizing it, and KeyboardAvoidingView does not
// make room, so the footer would stay hidden behind the keys.
function useKeyboardHeight() {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const show = Keyboard.addListener("keyboardDidShow", (event) => setHeight(event.endCoordinates.height));
    const hide = Keyboard.addListener("keyboardDidHide", () => setHeight(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return height;
}
