// Fills the scale database with made-up users and about 212 transactions each. Run: npm run bench:scale:seed -- --users 50000
// It truncates every table, so it only runs against the finosa_scale database (see scale-common.ts).
// The data is invented by the author, so scores on it flatter the detector (doc 07, section 5).
import { createPool } from "./scale-common.ts";

const arg = (name: string, fallback: number) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : Number(process.argv[i + 1]);
};
const USERS = arg("users", 50_000);
const BATCH = arg("batch", 2_500);
const END = "2026-12-10";

const pool = createPool(4);
const run = (sql: string) => pool.query(sql);
const started = performance.now();
const log = (msg: string) => console.log(`[${((performance.now() - started) / 1000).toFixed(0)}s] ${msg}`);

// kind, template ({n} becomes random digits), base amount in paise, how far each payment may stray (0.1 = 10%)
const MONTHLY: [string, string, number, number][] = [
  ["expense", "NETFLIX COM {n} MUMBAI", 64900, 0], ["expense", "SPOTIFY INDIA {n}", 11900, 0],
  ["expense", "AIRTEL POSTPAID {n}", 59900, 0.03], ["expense", "JIO RECHARGE {n}", 29900, 0],
  ["expense", "ACT FIBERNET BROADBAND {n} BLR", 79900, 0], ["expense", "BESCOM ELECTRICITY {n}", 118000, 0.08],
  ["expense", "HOUSE RENT {n}", 2500000, 0], ["expense", "LIC PREMIUM {n}", 350000, 0],
  ["expense", "HDFC CREDIT CARD PYMT {n}", 1500000, 0.4], ["expense", "ZERODHA SIP {n}", 500000, 0],
  ["expense", "CULT FIT GYM {n}", 199900, 0], ["expense", "YOUTUBE PREMIUM {n}", 12900, 0],
  ["expense", "AMAZON PRIME {n}", 29900, 0], ["expense", "HOTSTAR {n}", 14900, 0],
  ["expense", "TATA POWER {n} MUMBAI", 210000, 0.12], ["expense", "PIPED GAS MGL {n}", 65000, 0.1],
  ["expense", "SCHOOL FEES {n}", 1200000, 0], ["expense", "MAID SALARY UPI/{n}", 350000, 0],
  ["expense", "WATER BOARD BWSSB {n}", 45000, 0.05], ["expense", "PPF DEPOSIT {n}", 1000000, 0],
  ["expense", "GOOGLE ONE {n}", 13000, 0], ["expense", "ICLOUD {n}", 7500, 0],
  ["income", "ACME PAYROLL {n} SALARY", 8500000, 0], ["income", "GLOBEX PAYROLL SALARY {n}", 12000000, 0],
  ["income", "RENT RECEIVED FLAT {n}", 2000000, 0],
];
const WEEKLY: [string, number, number][] = [
  ["MILK BASKET {n}", 7000, 0.15], ["DAILY NINJA {n}", 9000, 0.05], ["FRESH VEGGIES UPI/{n}", 25000, 0.2],
  ["DABBAWALA TIFFIN {n}", 35000, 0], ["NEWSPAPER HINDU {n}", 6000, 0], ["CAR WASH {n}", 20000, 0],
];
const SHOPS = ["SWIGGY BLR {n}", "ZOMATO ORDER {n}", "BIGBASKET {n}", "BLINKIT {n}", "ZEPTO {n} MUMBAI", "D MART {n}", "UBER INDIA {n}",
  "OLA CABS {n}", "RAPIDO {n}", "IRCTC E-TICKET {n}", "AMAZON PAY {n}", "FLIPKART {n}", "MYNTRA DESIGNS {n}", "APOLLO PHARMACY {n}",
  "1MG ORDER {n}", "PRACTO CONSULT {n}", "RELIANCE SMART {n}", "BARISTA {n}", "STARBUCKS {n} DELHI", "PVR CINEMAS {n}",
  "BOOKMYSHOW {n}", "DECATHLON {n}", "IKEA {n} HYDERABAD", "PETROL BPCL {n}", "INDIAN OIL {n}", "MAKEMYTRIP {n}", "CROMA {n}", "LENSKART {n}"];
const PEOPLE = ["RAMESH KUMAR", "SURESH", "ANITA SHARMA", "PRIYA", "VIKRAM SINGH", "MEERA IYER", "ARJUN", "KAVITA", "RAHUL VERMA", "SANJAY",
  "DEEPA", "MANISH GUPTA", "NEHA", "AMIT PATEL", "POOJA", "KIRAN", "ROHIT", "LAKSHMI", "FAIZAL", "GURPREET"];
const q = (s: string) => `'${s.replaceAll("'", "''")}'`;

async function main() {
  log(`seeding ${USERS} users in batches of ${BATCH}`);
  await run("TRUNCATE users, outbox_events, processed_events CASCADE");
  await run("DROP TABLE IF EXISTS bench_users, bench_monthly, bench_weekly, bench_oneoff");

  await run(`CREATE TABLE bench_monthly (id serial PRIMARY KEY, kind text, template text, base bigint, variance float8)`);
  await run(`INSERT INTO bench_monthly (kind, template, base, variance) VALUES ${MONTHLY.map(([k, t, b, v]) => `(${q(k)}, ${q(t)}, ${b}, ${v})`).join(",")}`);
  await run(`CREATE TABLE bench_weekly (id serial PRIMARY KEY, template text, base bigint, variance float8)`);
  await run(`INSERT INTO bench_weekly (template, base, variance) VALUES ${WEEKLY.map(([t, b, v]) => `(${q(t)}, ${b}, ${v})`).join(",")}`);
  await run(`CREATE TABLE bench_oneoff (id serial PRIMARY KEY, template text)`);
  await run(`INSERT INTO bench_oneoff (template) VALUES ${[...SHOPS, ...PEOPLE.map((p) => `UPI/{n}/${p}`)].map((t) => `(${q(t)})`).join(",")}`);

  await run(`INSERT INTO users (id) SELECT uuidv7() FROM generate_series(1, ${USERS})`);
  await run(`INSERT INTO accounts (user_id, name, type, opening_balance_minor, opening_balance_date)
             SELECT id, 'Main', 'bank', 0, date '2025-01-01' FROM users`);
  await run(`INSERT INTO categories (user_id, name, kind)
             SELECT u.id, c.name, c.kind::category_kind FROM users u CROSS JOIN (VALUES
               ('Food and groceries','expense'),('Rent','expense'),('Transport','expense'),('Bills and utilities','expense'),
               ('Shopping','expense'),('Health','expense'),('Salary','income'),('Other income','income')) AS c(name, kind)`);
  await run(`CREATE TABLE bench_users AS
             SELECT row_number() OVER (ORDER BY u.id)::int AS seq, u.id, a.id AS account_id
             FROM users u JOIN accounts a ON a.user_id = u.id`);
  await run("CREATE UNIQUE INDEX ON bench_users (seq)");
  log("users, accounts and categories done");

  const noise = `(1000 + floor(random() * 9000))::int::text`;
  for (let from = 1; from <= USERS; from += BATCH) {
    const to = Math.min(USERS, from + BATCH - 1);
    const who = `su.seq BETWEEN ${from} AND ${to}`;
    // Each user pays 5 of the monthly bills and gets 1 income, all 12 months, on a day of the month that is theirs
    await run(`INSERT INTO transactions (user_id, account_id, kind, amount_minor, effective_date, description, status, origin)
      SELECT su.id, su.account_id, p.kind::transaction_kind,
             greatest(100, round(p.base * (1 + p.variance * (random() * 2 - 1))))::bigint,
             (date '${END}' - interval '12 months' + m * interval '1 month'
               + (((hashtext(su.seq::text || p.id::text) & 2147483647) % 28) * interval '1 day')
               + (round(random() * 4 - 2) * interval '1 day'))::date,
             replace(p.template, '{n}', ${noise}), 'posted', 'manual'
      FROM bench_users su
      CROSS JOIN LATERAL (SELECT * FROM bench_monthly WHERE kind = 'expense' ORDER BY hashtext(id::text || su.seq::text) LIMIT 5) p
      CROSS JOIN generate_series(0, 11) m WHERE ${who}`);
    await run(`INSERT INTO transactions (user_id, account_id, kind, amount_minor, effective_date, description, status, origin)
      SELECT su.id, su.account_id, 'income', p.base, (date '${END}' - interval '12 months' + m * interval '1 month' + interval '24 days')::date,
             replace(p.template, '{n}', ${noise}), 'posted', 'manual'
      FROM bench_users su
      CROSS JOIN LATERAL (SELECT * FROM bench_monthly WHERE kind = 'income' ORDER BY hashtext(id::text || su.seq::text) LIMIT 1) p
      CROSS JOIN generate_series(0, 11) m WHERE ${who}`);
    // One weekly payee per user, 52 weeks, each payment a day early or late now and then
    await run(`INSERT INTO transactions (user_id, account_id, kind, amount_minor, effective_date, description, status, origin)
      SELECT su.id, su.account_id, 'expense', greatest(100, round(p.base * (1 + p.variance * (random() * 2 - 1))))::bigint,
             (date '${END}' - w * 7 + round(random() * 2 - 1)::int)::date, replace(p.template, '{n}', ${noise}), 'posted', 'manual'
      FROM bench_users su
      CROSS JOIN LATERAL (SELECT * FROM bench_weekly ORDER BY hashtext(id::text || su.seq::text) LIMIT 1) p
      CROSS JOIN generate_series(1, 52) w WHERE ${who}`);
    // 88 one-off purchases and payments to people, anywhere in the year
    await run(`INSERT INTO transactions (user_id, account_id, kind, amount_minor, effective_date, description, status, origin)
      SELECT su.id, su.account_id, 'expense', 5000 + floor(random() * 395000)::bigint,
             (date '${END}' - floor(random() * 365)::int)::date,
             replace(o.template, '{n}', ${noise}), 'posted', 'manual'
      FROM bench_users su
      CROSS JOIN generate_series(1, 88) k
      JOIN LATERAL (SELECT template FROM bench_oneoff ORDER BY hashtext(id::text || su.seq::text || k::text) LIMIT 1) o ON true
      WHERE ${who}`);
    log(`users ${from} to ${to} done`);
  }
  await run("ANALYZE");
  const { rows } = await pool.query(`SELECT (SELECT count(*) FROM users) AS users, (SELECT count(*) FROM transactions) AS transactions,
    (SELECT count(*) FROM transactions WHERE payee_key IS NOT NULL) AS keyed, pg_size_pretty(pg_database_size(current_database())) AS size`);
  log(`done: ${JSON.stringify(rows[0])}`);
}

main().finally(() => pool.end());
