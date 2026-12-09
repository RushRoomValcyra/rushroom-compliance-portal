// What the fix agent writes for people: its run report and a pull request's text.
import { LIMITS } from "./guard.mjs";

const STATUS = { fixed: "Repaired, waiting for review", needs_person: "Needs a person", fixing: "Repairing", judging: "Being checked", waiting: "Waiting" };

export function fixReportMarkdown({ run, cases, left }) {
  const lines = [`# BOM fix agent`, ``, `Run ${run.started_at?.slice(0, 16).replace("T", " ")} UTC on ${String(run.commit).slice(0, 7)}${run.dry ? " (dry: nothing pushed)" : ""}. ${run.phase}.`, ``];
  for (const c of cases) {
    lines.push(`## ${c.title}`, ``, `- **${STATUS[c.status] || c.status}** (${c.severity}, ${c.gaps.length} gap${c.gaps.length === 1 ? "" : "s"}, ${c.round} round${c.round === 1 ? "" : "s"})`);
    if (c.pull_url) lines.push(`- Pull request: ${c.pull_url}`);
    if (c.patch) lines.push(`- Patch: ${c.patch}`);
    if (c.why) lines.push(`- Why: ${c.why}`);
    for (const r of c.rounds) lines.push(`- Round ${r.round}: fixer ${r.fixer}; ${(r.verdict || []).join("; ")}${r.violations?.length ? `; refused: ${r.violations.map((v) => `${v.path} (${v.why})`).join(", ")}` : ""}`);
    if (c.notes) lines.push(``, `The fixer's notes:`, ``, ...c.notes.trim().split("\n").map((l) => `> ${l}`));
    lines.push(``);
  }
  if (left?.length) { lines.push(`## Not for the fix agent`, ``); for (const l of left) lines.push(`- ${l.title}: ${l.why}`); lines.push(``); }
  return lines.join("\n");
}

export function pullBody(c, { before, base, run }) {
  return [
    `The BOM fix agent repaired a gap the BOM test agent found. **Draft on purpose: a person reviews, deploys and merges. The agent can do none of those.**`, ``,
    `## The gap${c.gaps.length === 1 ? "" : "s"}`, ...c.gaps.flatMap((g) => [`- **${g.title}** (${g.severity})`, `  - expected: ${g.expected}`, `  - was: ${g.actual}`, `  - rule from: ${g.source || "not stated"}`]), ``,
    `## The test agent's verdict`,
    `- Base ${String(base).slice(0, 7)}: ${before.summary?.gaps ?? "?"} gaps, ${before.summary?.pass ?? "?"} checks passed.`,
    `- With this change: ${c.after?.gaps ?? "?"} gaps, ${c.after?.pass ?? "?"} checks passed. Every gap above now passes, nothing that passed fails, no gap is new, and no unit test fails that did not before.`,
    `- Judged on a throwaway Gateway with a copy of the live rows. Nothing ran against the hosted Gateway.`,
    `- Rounds: ${c.round} of at most ${LIMITS.maxRoundsPerCase}.${c.rounds.filter((r) => r.verdict?.[0] !== "accepted").map((r) => ` Round ${r.round} was not accepted: ${(r.verdict || []).join("; ")}.`).join("")}`, ``,
    `## What changed`, `${c.files.length} files, ${c.lines} lines: ${c.files.map((f) => `\`${f}\``).join(", ")}`, ``,
    c.notes ? `## The fixer's notes\n${c.notes.trim()}\n` : ``,
    `## Before merging`,
    `- Read the change: the test agent proves the gap is closed, not that the design is the one you want.`,
    c.files.some((f) => f.startsWith("supabase/migrations/")) ? `- The migration is numbered ${c.migration}. Check the number is still free on main, then \`supabase db push --remote\`.` : null,
    c.files.some((f) => f.startsWith("supabase/functions/_shared/")) ? `- \`_shared/\` changed: deploy portal-ai, portal-cellar and portal-api.` : c.files.some((f) => f.startsWith("supabase/functions/")) ? `- Deploy portal-api.` : null,
    c.files.some((f) => f.startsWith("assets/")) ? `- Assets changed: check the cache version in index.html and CLAUDE.md.` : null,
    ``, run.url ? `Run: ${run.url}` : ``,
  ].filter((l) => l !== null).join("\n");
}
