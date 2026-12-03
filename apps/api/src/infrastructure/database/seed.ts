import type { CategoryKind, PrismaClient } from "./generated/client.ts";

// shortcut: one fixed stand-in user, replace with real login before any real data.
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
  await db.user.upsert({ where: { id: DEV_USER_ID }, update: {}, create: { id: DEV_USER_ID } });
  await db.category.createMany({
    data: DEFAULT_CATEGORIES.map((c) => ({ ...c, userId: DEV_USER_ID })),
    skipDuplicates: true,
  });
}
