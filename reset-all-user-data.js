#!/usr/bin/env node
const { Pool } = require("pg");

const pool = new Pool({
connectionString: process.env.DATABASE_URL,
ssl: process.env.PGSSL === "true" ? { rejectUnauthorized: false } : false,
});

const USER_RELATED_TABLES = [
"poker_table_players",
"poker_tables",
"friend_requests",
"user_friends",
"group_members",
"groups",
"users",
];

async function getExistingTables(client, tableNames) {
const { rows } = await client.query(
`SELECT tablename
 FROM pg_tables
 WHERE schemaname = 'public' AND tablename = ANY($1::text[])`,
[tableNames]
);
const existingSet = new Set(rows.map((r) => r.tablename));
return tableNames.filter((name) => existingSet.has(name));
}

async function main() {
const confirmed =
process.argv.includes("--yes") || process.env.CONFIRM_RESET_ALL_USER_DATA === "true";

if (!confirmed) {
console.error("Guvenlik kilidi aktif: Tum kullanicilari ve verilerini silmek icin '--yes' bayragini ekleyin.");
console.error("Ornek: node reset-all-user-data.js --yes");
process.exit(1);
}

if (!process.env.DATABASE_URL) {
console.error("DATABASE_URL ortam degiskeni bulunamadi. Once .env dosyasini yukleyin.");
process.exit(1);
}

const client = await pool.connect();
try {
await client.query("BEGIN");

const tablesToClean = await getExistingTables(client, USER_RELATED_TABLES);
if (!tablesToClean.includes("users")) {
  throw new Error("'users' tablosu bulunamadi.");
}

const beforeRes = await client.query("SELECT COUNT(*)::int AS cnt FROM users");
const beforeUsers = beforeRes.rows[0]?.cnt ?? 0;

const truncateSql = `TRUNCATE TABLE ${tablesToClean.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY CASCADE`;
await client.query(truncateSql);

const afterRes = await client.query("SELECT COUNT(*)::int AS cnt FROM users");
const afterUsers = afterRes.rows[0]?.cnt ?? 0;

await client.query("COMMIT");
console.log(
  `Temizlik tamamlandi. Temizlenen tablolar: ${tablesToClean.join(", ")} | Silinen kullanici: ${beforeUsers}, kalan kullanici: ${afterUsers}`
);
} catch (err) {
await client.query("ROLLBACK");
console.error("Kullanici ve veri temizleme hatasi:", err.message);
process.exitCode = 1;
} finally {
client.release();
await pool.end();
}
}

main();
