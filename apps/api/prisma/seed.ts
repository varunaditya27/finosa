import { createPrismaClient } from "../src/infrastructure/database/client.ts";
import { seedDatabase } from "../src/infrastructure/database/seed.ts";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");

const db = createPrismaClient(url);
try {
  await seedDatabase(db);
} finally {
  await db.$disconnect();
}
