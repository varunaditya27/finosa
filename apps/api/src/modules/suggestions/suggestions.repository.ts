import type { CategoryKind, PrismaClient, SuggestionStatus, TransactionKind } from "../../infrastructure/database/generated/client.ts";
import { setCategoryIn } from "../transactions/transactions.repository.ts";

export interface PendingSuggestion {
  id: string;
  transactionId: string;
  category: { id: string; name: string };
  confidence: number;
  reason: string;
  model: string;
  modelVersion: string;
  transaction: {
    kind: TransactionKind;
    amountMinor: bigint;
    effectiveDate: string;
    description: string | null;
    merchant: string | null;
  };
}

export type Resolution = { action: "accept" } | { action: "correct"; categoryId: string } | { action: "dismiss" };

export interface ResolvedSuggestion {
  id: string;
  transactionId: string;
  status: SuggestionStatus;
  categoryId: string;
  chosenCategoryId: string | null;
  resolvedAt: Date;
}

export type ResolveResult =
  | { outcome: "done"; suggestion: ResolvedSuggestion }
  | { outcome: "not_found" }
  | { outcome: "already_resolved" }
  | { outcome: "transaction_changed" }
  | { outcome: "bad_category" };

export interface SuggestionRepository {
  // shortcut: newest 100 only, no paging; resolving them reveals the rest. Add a cursor if a user keeps a long backlog.
  listPending(userId: string): Promise<PendingSuggestion[]>;
  resolve(userId: string, id: string, resolution: Resolution): Promise<ResolveResult>;
}

const STATUS = { accept: "accepted", correct: "corrected", dismiss: "dismissed" } as const;
const LIST_LIMIT = 100;

export function createSuggestionRepository(db: PrismaClient): SuggestionRepository {
  return {
    async listPending(userId) {
      const rows = await db.categorySuggestion.findMany({
        // A suggestion whose transaction was categorised by hand or voided is stale, so it is hidden, not deleted.
        where: { userId, status: "pending", transaction: { status: "posted", categoryId: null } },
        include: {
          category: { select: { id: true, name: true } },
          transaction: { select: { kind: true, amountMinor: true, effectiveDate: true, description: true, merchant: true } },
        },
        orderBy: [{ transaction: { effectiveDate: "desc" } }, { id: "desc" }],
        take: LIST_LIMIT,
      });
      return rows.map((row) => ({
        id: row.id,
        transactionId: row.transactionId,
        category: row.category,
        confidence: row.confidence,
        reason: row.reason,
        model: row.model,
        modelVersion: row.modelVersion,
        transaction: { ...row.transaction, effectiveDate: row.transaction.effectiveDate.toISOString().slice(0, 10) },
      }));
    },

    async resolve(userId, id, resolution): Promise<ResolveResult> {
      // One database transaction: the suggestion's new status and the category change are saved together or not at all.
      return db.$transaction(async (tx): Promise<ResolveResult> => {
        const found = await tx.categorySuggestion.findFirst({
          where: { id, userId },
          include: { transaction: { select: { kind: true } } },
        });
        if (!found) return { outcome: "not_found" };
        if (found.status !== "pending") return { outcome: "already_resolved" };

        // Lock the transaction row, then look at it: a manual change in flight finishes first, so it is never overwritten.
        const [current] = await tx.$queryRaw<{ status: string; category_id: string | null }[]>`
          SELECT status, category_id FROM transactions WHERE id = ${found.transactionId}::uuid FOR UPDATE`;
        if (!current || current.status !== "posted" || current.category_id !== null) {
          return { outcome: "transaction_changed" };
        }

        const chosenCategoryId = resolution.action === "correct" ? resolution.categoryId : null;
        if (chosenCategoryId) {
          const kind = found.transaction.kind as CategoryKind;
          const category = await tx.category.findFirst({ where: { id: chosenCategoryId, userId, kind }, select: { id: true } });
          if (!category) return { outcome: "bad_category" };
        }

        // The claim: only one caller can move a suggestion out of "pending", so a double tap cannot apply twice.
        const resolvedAt = new Date();
        const status = STATUS[resolution.action];
        const claimed = await tx.categorySuggestion.updateMany({
          where: { id, userId, status: "pending" },
          data: { status, chosenCategoryId, resolvedAt },
        });
        if (claimed.count === 0) return { outcome: "already_resolved" };

        if (resolution.action !== "dismiss") {
          const changed = await setCategoryIn(tx, userId, found.transactionId, chosenCategoryId ?? found.categoryId);
          // The row is locked and was checked above, so this only fails if the invariant breaks; throwing undoes the claim.
          if (!changed) throw new Error("locked transaction could not be updated");
        }
        return {
          outcome: "done",
          suggestion: { id, transactionId: found.transactionId, status, categoryId: found.categoryId, chosenCategoryId, resolvedAt },
        };
      });
    },
  };
}
