import { Prisma, type PrismaClient } from "../../infrastructure/database/generated/client.ts";

export interface Transfer {
  id: string;
  fromAccountId: string;
  toAccountId: string;
  amountMinor: bigint;
  currency: string;
  /** Calendar date, YYYY-MM-DD. */
  effectiveDate: string;
  description: string | null;
  createdAt: Date;
}

export type NewTransfer = Pick<Transfer, "fromAccountId" | "toAccountId" | "amountMinor" | "effectiveDate" | "description">;

export interface TransferRepository {
  findByKey(userId: string, idempotencyKey: string): Promise<Transfer | null>;
  /** Writes the transfer and its two legs together, or nothing. Null when the idempotency key is already taken. */
  create(userId: string, idempotencyKey: string, input: NewTransfer): Promise<Transfer | null>;
}

const UNIQUE_VIOLATION = "P2002";

type Row = Awaited<ReturnType<PrismaClient["transfer"]["findFirstOrThrow"]>>;

const toTransfer = (row: Row): Transfer => ({
  id: row.id,
  fromAccountId: row.fromAccountId,
  toAccountId: row.toAccountId,
  amountMinor: row.amountMinor,
  currency: row.currency,
  effectiveDate: row.effectiveDate.toISOString().slice(0, 10),
  description: row.description,
  createdAt: row.createdAt,
});

export function createTransferRepository(db: PrismaClient): TransferRepository {
  return {
    async findByKey(userId, idempotencyKey) {
      const row = await db.transfer.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey } } });
      return row && toTransfer(row);
    },
    async create(userId, idempotencyKey, input) {
      const effectiveDate = new Date(input.effectiveDate);
      const leg = { userId, amountMinor: input.amountMinor, effectiveDate, description: input.description };
      try {
        // Prisma runs a nested create as one database transaction, so both legs exist or neither does.
        const row = await db.transfer.create({
          data: {
            userId,
            idempotencyKey,
            fromAccountId: input.fromAccountId,
            toAccountId: input.toAccountId,
            amountMinor: input.amountMinor,
            effectiveDate,
            description: input.description,
            legs: {
              create: [
                { ...leg, accountId: input.fromAccountId, kind: "transfer_out" },
                { ...leg, accountId: input.toAccountId, kind: "transfer_in" },
              ],
            },
          },
        });
        return toTransfer(row);
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === UNIQUE_VIOLATION) return null;
        throw err;
      }
    },
  };
}
