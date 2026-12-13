import type { CategoryKind, PrismaClient } from "./generated/client.ts";

// A stand-in user for development and tests. It has no email or password, so nobody can sign in as it.
export const DEV_USER_ID = "00000000-0000-7000-8000-000000000001";

export const DEFAULT_CATEGORIES: { name: string; kind: CategoryKind }[] = [
  { name: "Food and groceries", kind: "expense" },
  { name: "Rent", kind: "expense" },
  { name: "Transport", kind: "expense" },
  { name: "Bills and utilities", kind: "expense" },
  { name: "Shopping", kind: "expense" },
  { name: "Health", kind: "expense" },
  { name: "Salary", kind: "income" },
  { name: "Other income", kind: "income" },
];

export async function seedDatabase(db: PrismaClient): Promise<void> {
  if (process.env.NODE_ENV === "production") throw new Error("The stand-in user must not be created in production");
  await db.user.upsert({ where: { id: DEV_USER_ID }, update: {}, create: { id: DEV_USER_ID } });
  await db.category.createMany({
    data: DEFAULT_CATEGORIES.map((c) => ({ ...c, userId: DEV_USER_ID })),
    skipDuplicates: true,
  });
}
