import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import { useRouter } from "expo-router";
import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useAccounts } from "@/api/accounts";
import { ApiError } from "@/api/client";
import { useCommitImport, usePreviewImport } from "@/api/imports";
import { AppText } from "@/components/app-text";
import { Button } from "@/components/button";
import { Card } from "@/components/card";
import { ChoiceGroup } from "@/components/choice-group";
import { EmptyState } from "@/components/empty-state";
import { FocusPressable } from "@/components/focus-pressable";
import { Icon } from "@/components/icon";
import { ErrorState, LoadingState } from "@/components/query-status";
import { Screen } from "@/components/screen";
import { formatDay, todayString } from "@/domain/dates";
import { defaultKeptLines, duplicateReason, fileSizeError, importSummary, toggleLine, type PreviewRow } from "@/domain/imports";
import { formatSigned } from "@/domain/money";
import { useLedger } from "@/store/ledger-store";
import { useCloseSheet } from "@/close-sheet";
import { colors, minTouch, radius, spacing } from "@/theme";

// The server's message for a bad file or line says more than its general "failed validation".
const messageOf = (error: Error) =>
  error instanceof ApiError && error.fieldErrors.length > 0 ? error.fieldErrors.map((f) => f.message).join(" ") : error.message;

function RowItem({ item, kept, onToggle, first }: { item: PreviewRow; kept: boolean; onToggle: () => void; first: boolean }) {
  const failed = item.status === "error";
  const title = failed ? `Line ${item.line}` : item.row.description;
  const detail = failed
    ? item.errors.map((e) => e.message).join(" ")
    : [formatDay(item.row.date), item.status === "duplicate" ? duplicateReason(item.duplicate) : null].filter(Boolean).join(" · ");
  return (
    <FocusPressable
      ringInset
      role="checkbox"
      aria-checked={kept}
      aria-disabled={failed}
      disabled={failed}
      onPress={onToggle}
      style={[styles.row, !first && styles.divider]}
    >
      <View style={[styles.box, kept && styles.boxOn]}>{kept ? <Icon name="check" size={18} color={colors.surface} /> : null}</View>
      <View style={styles.text}>
        <AppText variant="bodyStrong">{title}</AppText>
        <AppText variant="caption" color={failed ? colors.negative : colors.muted}>
          {detail}
        </AppText>
      </View>
      {failed ? null : (
        <AppText variant="bodyStrong" numeric>
          {formatSigned(item.row.kind, item.row.amount)}
        </AppText>
      )}
    </FocusPressable>
  );
}

export function ImportFile() {
  const router = useRouter();
  const close = useCloseSheet();
  const { dispatch } = useLedger();
  const accountsQuery = useAccounts();
  const preview = usePreviewImport();
  const commit = useCommitImport();
  const [pickedAccountId, setAccountId] = useState<string | null>(null);
  const [csv, setCsv] = useState<string | null>(null);
  const [kept, setKept] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);
  // The sheet takes a moment to close, so a second tap on Import must not send the file twice.
  const sent = useRef(false);

  const accounts = accountsQuery.data;
  if (accounts === undefined) {
    return (
      <Screen title="Import a file" onClose={() => close()}>
        {accountsQuery.error ? <ErrorState message={accountsQuery.error.message} onRetry={() => accountsQuery.refetch()} /> : <LoadingState />}
      </Screen>
    );
  }
  if (accounts.length === 0) {
    return (
      <Screen title="Import a file" onClose={() => close()}>
        <EmptyState title="Add an account first" body="Imported rows go into an account, so FinOSA needs at least one.">
          <Button title="Add account" onPress={() => router.replace("/add-account")} />
        </EmptyState>
      </Screen>
    );
  }

  // With one account there is nothing to choose, so it is picked for the person.
  const accountId = pickedAccountId ?? (accounts.length === 1 ? accounts[0].id : null);
  const result = preview.data;

  const pick = async () => {
    if (!accountId) return setError("Choose the account first.");
    setError(null);
    const picked = await DocumentPicker.getDocumentAsync({ type: "*/*" });
    if (picked.canceled) return;
    const asset = picked.assets[0];
    const tooBig = fileSizeError(asset.size);
    if (tooBig) return setError(tooBig);
    let text: string;
    try {
      text = await new File(asset.uri).text();
    } catch {
      return setError("This file could not be read.");
    }
    preview.mutate(
      { accountId, csv: text },
      {
        onSuccess: (data) => {
          setCsv(text);
          setKept(defaultKeptLines(data.rows));
        },
        onError: (e) => setError(messageOf(e)),
      },
    );
  };

  const back = () => {
    preview.reset();
    setCsv(null);
    setError(null);
  };

  const save = () => {
    if (sent.current || !accountId || csv === null) return;
    if (kept.length === 0) return setError("Tick at least one row.");
    setError(null);
    sent.current = true;
    commit.mutate(
      { accountId, csv, keepLines: kept },
      {
        onSuccess: (batch) => {
          dispatch({ type: "notify", message: `Import finished: ${importSummary(batch)}.` });
          close();
        },
        // Let the person try again; their ticks stay as they were.
        onError: (e) => {
          sent.current = false;
          setError(messageOf(e));
        },
      },
    );
  };

  const errorText = error ? (
    <AppText color={colors.negative} role="alert">
      {error}
    </AppText>
  ) : null;

  if (preview.isPending) {
    return (
      <Screen title="Import a file" onClose={() => close()}>
        <LoadingState />
      </Screen>
    );
  }

  if (!result || csv === null) {
    return (
      <Screen title="Import a file" onClose={() => close()}>
        <ChoiceGroup
          label="Account"
          options={accounts.map((a) => ({ value: a.id, label: a.name }))}
          value={accountId}
          onChange={setAccountId}
        />
        <View style={styles.group}>
          <Button title="Choose file" onPress={pick} />
          <AppText variant="caption" color={colors.muted}>
            A CSV file with the columns date, description, amount and direction (income or expense). A reference column is optional.
          </AppText>
        </View>
        {errorText}
      </Screen>
    );
  }

  const { counts } = result;
  return (
    <Screen title="Review rows" onClose={() => close()}>
      <AppText>
        {counts.rows} rows: {counts.new} new, {counts.duplicates} possible repeats, {counts.errors} with errors.
      </AppText>
      {result.previouslyImported ? (
        <AppText color={colors.attention}>
          You imported this file on {formatDay(todayString(new Date(result.previouslyImported.importedAt)))} already.
        </AppText>
      ) : null}
      <Card padded={false}>
        {result.rows.map((item, index) => (
          <RowItem
            key={item.line}
            item={item}
            kept={kept.includes(item.line)}
            onToggle={() => setKept((current) => toggleLine(current, item.line))}
            first={index === 0}
          />
        ))}
      </Card>
      {errorText}
      <View style={styles.group}>
        <Button title={`Import ${kept.length} ${kept.length === 1 ? "row" : "rows"}`} onPress={save} />
        <Button title="Choose another file" variant="quiet" onPress={back} />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  group: { gap: spacing.sm },
  row: { flexDirection: "row", alignItems: "center", gap: spacing.md, paddingHorizontal: spacing.md, paddingVertical: spacing.sm + spacing.xs, minHeight: minTouch },
  divider: { borderTopWidth: 1, borderTopColor: colors.hairline },
  text: { flex: 1, gap: spacing.xs },
  box: { width: 24, height: 24, borderRadius: radius.control / 2, borderWidth: 2, borderColor: colors.muted, alignItems: "center", justifyContent: "center" },
  boxOn: { backgroundColor: colors.ink, borderColor: colors.ink },
});
