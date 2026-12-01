// suggestPartTypes (DRAWING_TEMPLATES §4.6, phase 7; STEP 9 contract Q25):
// a part type per untyped part, proposed from its name, description and part
// number, one of the organisation's non-retired types or none. Classification,
// so haiku (META_MODEL), one call, no thinking, JSON schema with the types as
// an enum, every answer checked against that enum on the server.
//
// Nothing is written here. The page shows the suggestions unticked in the
// untyped list; the owner's Assign (portal-api setComponentPartType) is the
// only writer of a part's type. Metered in ai_usage_events (meterAi).
// Imports only the envelope and the pure core, never env.ts (node loads it in the tests).
import { json } from "../../_shared/http.ts";
import { SUGGEST_MAX_PARTS, SANDBOX_ASK_SENTENCES, partTypeSuggestSchema, shapeTypeSuggestions } from "../../_shared/sandbox-ask-core.mjs";

type Ctx = {
  role: string;
  tdb: (table: string) => any;
  apiKey: string;
  model: string;
  meterAi: (aj: any) => Promise<void>;
};

export const MODEL_URL = "https://api.anthropic.com/v1/messages";
/** Members named per type, so the model reads each type by its parts, not by its name alone. */
const EXAMPLES_PER_TYPE = 5;
const cut = (v: unknown, n: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);

export const PART_TYPE_SUGGEST_PROMPT = `You sort furniture parts of Rushroom (Swedish LED furniture) into part types for their drawing templates.
For each part (ref P1, P2, ...) choose the ONE type it is (its key), by its name, description and part number, or "NONE" when no type fits or you cannot tell. Part names are unreliable: the same panel can be named differently in two documents, so read the description too and prefer "NONE" to a guess.
Each type is listed with its key, its name and some of its parts. reason: at most one short sentence.`;

export async function suggestPartTypes(body: any, ctx: Ctx): Promise<Response> {
  const { role, tdb, apiKey, model, meterAi } = ctx;
  if (role !== "rushroom") return json({ error: "Rushroom only" }, 403);
  if (!apiKey) return json({ error: "AI is not configured — set ANTHROPIC_API_KEY in the function secrets." }, 400);
  const raw = Array.isArray(body.component_ids) ? body.component_ids : [];
  const ids = [...new Set(raw.map((v: unknown) => String(v ?? "").trim()).filter(Boolean))] as string[];
  if (!ids.length) return json({ error: "component_ids required" }, 400);
  if (ids.length > SUGGEST_MAX_PARTS) return json({ error: `At most ${SUGGEST_MAX_PARTS} parts per call` }, 400);

  const [{ data: typeRows }, { data: compRows }] = await Promise.all([
    tdb("part_types").select("id, key, name, retired_at").is("retired_at", null),
    tdb("bom_components").select("id, part_number, name, description, part_type_id").in("id", ids),
  ]);
  const types = ((typeRows || []) as any[]).filter((t) => !t.retired_at && typeof t.key === "string");
  if (!types.length) return json({ error: SANDBOX_ASK_SENTENCES.no_types }, 409);
  const found = new Map(((compRows || []) as any[]).map((c) => [c.id, c]));
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length) return json({ error: "Part not found", missing }, 404);
  // Only an untyped part is suggested for; a typed one is answered as skipped.
  const untyped = ids.map((id) => found.get(id)).filter((c) => !c.part_type_id);
  const skipped = ids.filter((id) => !!found.get(id).part_type_id);
  if (!untyped.length) return json({ suggestions: [], skipped, usage: null });
  const { data: memberRows } = await tdb("bom_components").select("id, name, part_type_id").in("part_type_id", types.map((t) => t.id));
  const membersOf = new Map<string, string[]>();
  for (const m of (memberRows || []) as any[]) {
    const list = membersOf.get(m.part_type_id) || [];
    if (list.length < EXAMPLES_PER_TYPE) list.push(cut(m.name, 80));
    membersOf.set(m.part_type_id, list);
  }
  const parts = untyped.map((c, i) => ({ ref: `P${i + 1}`, id: c.id, c }));
  const typeLines = types.map((t) => `- ${t.key}: ${cut(t.name, 80)}${(membersOf.get(t.id) || []).length ? ` (parts: ${(membersOf.get(t.id) || []).join("; ")})` : ""}`);
  const partLines = parts.map((p) => `${p.ref}. ${cut(p.c.part_number, 60)} · ${cut(p.c.name, 120)}${p.c.description ? ` · ${cut(p.c.description, 300)}` : ""}`);
  const user = `TYPES:\n${typeLines.join("\n")}\n\nPARTS:\n${partLines.join("\n")}`;
  const schema = partTypeSuggestSchema(types.map((t) => t.key));

  let apiJson: any;
  try {
    const res = await fetch(MODEL_URL, {
      method: "POST",
      headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model, max_tokens: 4000,
        output_config: { format: { type: "json_schema", schema } },
        system: PART_TYPE_SUGGEST_PROMPT,
        messages: [{ role: "user", content: [{ type: "text", text: user }] }],
      }),
    });
    apiJson = await res.json().catch(() => null);
    if (!res.ok) return json({ error: `AI error (${res.status}): ${apiJson?.error?.message ?? "unknown"}` }, 502);
  } catch (e) {
    return json({ error: `AI request failed: ${(e as Error).message}` }, 502);
  }
  await meterAi(apiJson);
  if (apiJson?.stop_reason === "refusal") return json({ error: "The model declined this request" }, 502);
  if (apiJson?.stop_reason === "max_tokens") return json({ error: "The answer was cut off; suggest for fewer parts" }, 502);
  let parsed: any;
  try {
    const txt = (apiJson?.content || []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
    parsed = JSON.parse(txt);
  } catch {
    return json({ error: "The AI reply could not be read; ask again" }, 502);
  }
  return json({
    suggestions: shapeTypeSuggestions(parsed, parts.map((p) => ({ ref: p.ref, id: p.id })), types),
    skipped,
    usage: {
      model: apiJson?.model || model,
      input_tokens: apiJson?.usage?.input_tokens ?? 0, output_tokens: apiJson?.usage?.output_tokens ?? 0,
    },
  });
}
