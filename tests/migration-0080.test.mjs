// 0080_replace_part_everywhere.sql: one database function, no new table.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const code = readFileSync(new URL("../supabase/migrations/0080_replace_part_everywhere.sql", import.meta.url), "utf8")
  .split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

test("0080 is the next migration and adds no table", () => {
  const files = readdirSync(new URL("../supabase/migrations/", import.meta.url)).filter((f) => /^\d{4}_/.test(f)).sort();
  const i = files.indexOf("0080_replace_part_everywhere.sql");
  assert.ok(i > 0, "0080_replace_part_everywhere.sql is missing");
  assert.match(files[i - 1], /^0079_/);
  assert.doesNotMatch(code, /CREATE TABLE/i, "no new table, so nothing for TENANT_TABLES");
});
