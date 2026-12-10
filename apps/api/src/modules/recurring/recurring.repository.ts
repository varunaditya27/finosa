import type { CandidateStatus, Frequency, PrismaClient, TransactionKind } from "../../infrastructure/database/generated/client.ts";

export interface RecurringCandidate {
  id: string;
  kind: TransactionKind;
  label: string;
  frequency: Frequency;
  typicalAmountMinor: bigint;
  lastDate: string;
  nextExpectedDate: string;
  occurrences: number;
  confidence: number;
  reason: string;
  model: string;
  modelVersion: string;
  status: CandidateStatus;
}

export type ResolveResult = { outcome: "done"; candidate: RecurringCandidate } | { outcome: "not_found" } | { outcome: "already_resolved" };

export interface RecurringRepository {
  // shortcut: newest 100 only, no paging, like the suggestion list. Add a cursor when a user can have more.
  list(userId: string, status: "pending" | "confirmed"): Promise<RecurringCandidate[]>;
  resolve(userId: string, id: string, action: "confirm" | "dismiss"): Promise<ResolveResult>;
}

const LIST_LIMIT = 100;
const date = (d: Date) => d.toISOString().slice(0, 10);

type Row = Awaited<ReturnType<PrismaClient["recurringCandidate"]["findFirstOrThrow"]>>;
const toCandidate = (row: Row): RecurringCandidate => ({
  id: row.id,
  kind: row.kind,
  label: row.label,
  frequency: row.frequency,
  typicalAmountMinor: row.typicalAmountMinor,
  lastDate: date(row.lastDate),
  nextExpectedDate: date(row.nextExpectedDate),
  occurrences: row.occurrences,
  confidence: row.confidence,
  reason: row.reason,
  model: row.model,
  modelVersion: row.modelVersion,
  status: row.status,
});

export function createRecurringRepository(db: PrismaClient): RecurringRepository {
  return {
    async list(userId, status) {
      const rows = await db.recurringCandidate.findMany({
        where: { userId, status },
        orderBy: [{ nextExpectedDate: "asc" }, { id: "asc" }],
        take: LIST_LIMIT,
      });
      return rows.map(toCandidate);
    },

    async resolve(userId, id, action) {
      // The status in the condition is the claim: only one of two simultaneous requests can change a pending row.
      const [updated] = await db.recurringCandidate.updateManyAndReturn({
        where: { id, userId, status: "pending" },
        data: { status: action === "confirm" ? "confirmed" : "dismissed", resolvedAt: new Date() },
      });
      if (updated) return { outcome: "done", candidate: toCandidate(updated) };
      const exists = await db.recurringCandidate.findFirst({ where: { id, userId }, select: { id: true } });
      return { outcome: exists ? "already_resolved" : "not_found" };
    },
  };
}
