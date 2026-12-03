import type { CategoryKind, PrismaClient } from "../../infrastructure/database/generated/client.ts";

export interface Category {
  id: string;
  name: string;
  kind: CategoryKind;
}

export interface CategoryRepository {
  list(userId: string): Promise<Category[]>;
}

export function createCategoryRepository(db: PrismaClient): CategoryRepository {
  return {
    list: (userId) =>
      db.category.findMany({
        where: { userId },
        select: { id: true, name: true, kind: true },
        orderBy: { name: "asc" },
      }),
  };
}
