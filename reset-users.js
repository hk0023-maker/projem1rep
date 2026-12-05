#!/usr/bin/env node
const { Pool } = require("pg");

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSL === "true" ? { rejectUnauthorized: false } : false,
});

async function main() {
  const confirm = process.argv.includes("--yes") || process.env.CONFIRM_RESET_USERS === "true";
  if (!confirm) {
    console.error("Guvenlik kilidi aktif: Tum kullanicilari silmek icin '--yes' bayragini ekleyin.");
    console.error("Ornek: node scripts/reset-users.js --yes");
    process.exit(1);
  }

  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL ortam degiskeni bulunamadi. Once .env dosyasini yukleyin.");
    process.exit(1);
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const beforeRes = await client.query("SELECT COUNT(*)::int AS cnt FROM users");
    const beforeCount = beforeRes.rows[0]?.cnt ?? 0;

    await client.query("TRUNCATE TABLE users RESTART IDENTITY CASCADE");

    const afterRes = await client.query("SELECT COUNT(*)::int AS cnt FROM users");
    const afterCount = afterRes.rows[0]?.cnt ?? 0;

    await client.query("COMMIT");
    console.log(`Temizlik tamamlandi. Silinen kullanici sayisi: ${beforeCount}, kalan kullanici: ${afterCount}`);
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("Kullanici temizleme hatasi:", err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main();