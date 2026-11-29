// Undeclared-name scan — no network to the portal, no credentials.
//
// When the AI actions moved from portal-api to portal-ai (2026-09-16) the
// constants they used stayed behind. Nothing failed at deploy: an edge function
// bundles without type-checking, so a name that is neither declared nor imported
// only throws ReferenceError when the line that uses it runs. Seven actions
// were broken in production that way until 2026-11-28.
//
// This test asks the TypeScript compiler for exactly that class of error
// (TS2304 "Cannot find name", TS2552 "Cannot find name, did you mean") across
// every .ts file under supabase/functions. It runs with --noResolve, so remote
// imports are not fetched and no other kind of type error is considered.
//
// The compiler is not a dependency of this repo. It is taken from
// node_modules if present, otherwise through npx (cached after the first run).
// Where neither can supply it the test SKIPS — it never passes unexercised.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function tsFiles(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...tsFiles(p));
    else if (e.name.endsWith(".ts")) out.push(p);
  }
  return out;
}

const local = join(root, "node_modules", ".bin", "tsc");
const TSC = existsSync(local)
  ? [local]
  : ["npx", "--prefer-offline", "-y", "-p", "typescript", "tsc"];

function tsc(args) {
  const r = spawnSync(TSC[0], [...TSC.slice(1), ...args], {
    cwd: root, encoding: "utf8", timeout: 240_000, maxBuffer: 64 * 1024 * 1024,
  });
  return { ok: !r.error && r.status !== null, out: `${r.stdout || ""}${r.stderr || ""}` };
}

const version = tsc(["--version"]);
const available = version.ok && /^Version \d/m.test(version.out);
const skip = available ? false : "TypeScript compiler not available (no node_modules, npx could not fetch it)";

const FLAGS = [
  "--noEmit", "--skipLibCheck", "--noResolve",
  "--target", "esnext", "--module", "esnext", "--allowImportingTsExtensions",
];

/** Undeclared-name errors for the given files. `Deno` is the runtime's global. */
function undeclared(files) {
  const { out } = tsc([...FLAGS, ...files]);
  return out.split("\n")
    .filter((l) => /error TS(2304|2552):/.test(l))
    .filter((l) => !/Cannot find name 'Deno'/.test(l));
}

test("the scan sees an undeclared name when there is one", { skip }, () => {
  const dir = mkdtempSync(join(tmpdir(), "undeclared-names-"));
  try {
    const f = join(dir, "probe.ts");
    writeFileSync(f, "export const a = { schema: NOT_DECLARED_ANYWHERE };\nexport const b = Deno.env.get(\"X\");\n");
    const hits = undeclared([f]);
    assert.equal(hits.length, 1, `expected exactly one hit, got:\n${hits.join("\n")}`);
    assert.match(hits[0], /NOT_DECLARED_ANYWHERE/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("no edge function file uses a name it neither declares nor imports", { skip }, () => {
  const files = tsFiles(join(root, "supabase", "functions")).map((f) => relative(root, f));
  for (const fn of ["portal-api", "portal-ai", "portal-cellar"]) {
    assert.ok(files.includes(join("supabase", "functions", fn, "index.ts")), `${fn}/index.ts not found`);
  }
  const hits = undeclared(files);
  assert.deepEqual(hits, [],
    `These would throw ReferenceError when the line runs. Declare the name, or move it to supabase/functions/_shared/ and import it:\n${hits.join("\n")}`);
});
