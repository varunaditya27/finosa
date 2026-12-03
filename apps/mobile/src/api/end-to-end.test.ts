/**
 * @jest-environment node
 *
 * Runs the phone's real API code against a real server. Skipped unless E2E_API_URL is set:
 *   1. In apps/api: DATABASE_URL=<the finosa_test URL> PORT=3112 npm run dev   (seed that database first)
 *   2. In apps/mobile: E2E_API_URL=http://127.0.0.1:3112 npx jest src/api/end-to-end
 */
import http from "node:http";
import { apiFetch } from "./client";
import { createKeyKeeper } from "./idempotency";
import {
  accountFromJson,
  categoryFromJson,
  pageFromJson,
  summaryFromJson,
  transactionFromJson,
  type AccountJson,
  type CategoryJson,
  type MonthlySummaryJson,
  type TransactionJson,
  type TransactionPageJson,
} from "./mappers";
import { transactionListQuery } from "./transaction-query";

const url = process.env.E2E_API_URL;

// The phone test setup replaces fetch with an empty stub, so this reaches the server with Node's http module.
function realFetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  return new Promise((resolve, reject) => {
    const req = http.request(String(input), { method: init.method, headers: init.headers as Record<string, string> }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () =>
        resolve(new Response(Buffer.concat(chunks), { status: res.statusCode, headers: res.headers as Record<string, string> })),
      );
    });
    req.on("error", reject);
    if (init.body) req.write(init.body);
    req.end();
  });
}

(url ? describe : describe.skip)("phone API code against a real server", () => {
  beforeAll(() => {
    process.env.EXPO_PUBLIC_API_URL = url;
    globalThis.fetch = realFetch as typeof fetch;
  });

  it("records a transaction once, even when the request is repeated, and shows it everywhere", async () => {
    // A far-away random month keeps this run apart from any earlier run's data.
    const month = `${2500 + Math.floor(Math.random() * 500)}-${String(1 + Math.floor(Math.random() * 12)).padStart(2, "0")}`;
    const date = `${month}-15`;

    const account = accountFromJson(
      await apiFetch<AccountJson>("/api/v1/accounts", {
        method: "POST",
        body: { name: `E2E ${Date.now()}`, type: "bank", openingBalanceMinor: "100000", openingBalanceDate: "2000-01-01" },
      }),
    );
    expect(account.balance).toBe(100000n);

    const categories = (await apiFetch<CategoryJson[]>("/api/v1/categories")).map(categoryFromJson);
    const food = categories.find((c) => c.kind === "expense");
    expect(food).toBeDefined();

    const keeper = createKeyKeeper(() => `e2e-${Date.now()}-${Math.random()}`);
    const body = { accountId: account.id, kind: "expense", amountMinor: "12550", effectiveDate: date, categoryId: food!.id };
    const send = () =>
      apiFetch<TransactionJson>("/api/v1/transactions", { method: "POST", body, headers: { "Idempotency-Key": keeper.keyFor(body) } });
    const first = transactionFromJson(await send());
    const retried = transactionFromJson(await send());
    expect(first.amount).toBe(12550n);
    expect(retried.id).toBe(first.id);

    await apiFetch<TransactionJson>("/api/v1/transactions", {
      method: "POST",
      body: { accountId: account.id, kind: "expense", amountMinor: "4500", effectiveDate: date },
      headers: { "Idempotency-Key": `e2e-uncategorized-${Date.now()}-${Math.random()}` },
    });

    const listed = pageFromJson(await apiFetch<TransactionPageJson>(`/api/v1/transactions${transactionListQuery({ month }, null)}`));
    expect(listed.items.map((t) => t.id)).toContain(first.id);
    expect(listed.totals).toEqual({ count: 2, income: 0n, expense: 17050n });

    const uncategorized = pageFromJson(
      await apiFetch<TransactionPageJson>(`/api/v1/transactions${transactionListQuery({ month, category: "none" }, null)}`),
    );
    expect(uncategorized.items.map((t) => t.amount)).toEqual([4500n]);

    const accounts = (await apiFetch<AccountJson[]>("/api/v1/accounts")).map(accountFromJson);
    expect(accounts.find((a) => a.id === account.id)?.balance).toBe(100000n - 17050n);

    const summary = summaryFromJson(await apiFetch<MonthlySummaryJson>(`/api/v1/summaries/monthly?month=${month}`));
    expect(summary.expense).toBe(17050n);
    expect(summary.expenseByCategory).toEqual([
      { categoryId: food!.id, name: food!.name, total: 12550n },
      { categoryId: null, name: "Uncategorized", total: 4500n },
    ]);
  });
});
