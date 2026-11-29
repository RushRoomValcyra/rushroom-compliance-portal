// HOUSE STYLE contract §4.5: at callout and drawing scope an ask about arrow size, text size or
// line weights is refused house_style / base_house_style, naming Drawing Templates → Base → House
// style. No proposal ever sets the style. portal-ai is run under node with `fetch` stubbed: nothing
// reaches api.anthropic.com.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as Sim from "./helpers/ask-thread-sim.mjs";

const skip = Sim.canRunTs ? false : "this node cannot import .ts (type stripping)";
const LINE = 'Arrow size, text size and line weights are the Base\'s House style. At callout and drawing scope refuse any ask to change them: category house_style, lives_in base_house_style, detail "Drawing Templates → Base → House style".';
const REFUSAL = { request: "bigger arrows", category: "house_style", lives_in: "base_house_style", detail: "Drawing Templates → Base → House style" };

test("the prompt carries the House style rule, the schema takes base_house_style, and a refusal naming it survives as given", { skip }, async () => {
  const H = await Sim.loadAskHandlers();
  const m = Sim.installModel([{ answer: { reply: "That is the Base's House style.", summary: "Refused", operations: [], refusals: [REFUSAL], questions: [] } }]);
  try {
    for (const scope of ["callout", "drawing"]) {
      const { db, files } = Sim.makeDb();
      const ids = await Sim.seedDrawing(db, files, { spec: "tpl" });
      const ctx = {
        role: "rushroom", tdb: Sim.tdbOf(db, Sim.ORG), db, apiKey: "test-key", model: "claude-opus-4-8", docBucket: "documents",
        meterAi: async () => {}, session: { uid: "u1" },
        timer: { mark() {}, async track(_a, _b, p) { return await p; }, done() {} },
        waitUntil: () => {},
      };
      const res = await H.proposeDrawingSpecOps({ drawing_id: ids.drawing, prompt: "make the arrows bigger", scope, threaded: true, selection: { sheet: 2, entities: scope === "callout" ? [Sim.mark(Sim.DIMS[1])] : [] } }, ctx);
      const body = await res.json();
      assert.equal(res.status, 200, JSON.stringify(body));
      assert.deepEqual(body.proposal.refusals, [REFUSAL], `${scope}: the refusal as the model gave it`);
      assert.deepEqual(body.proposal.operations, []);
    }
    const req = m.requests[0];
    assert.ok(JSON.stringify(req.system).includes(JSON.stringify(LINE).slice(1, -1)), "the house rule is in the system prompt");
    const schema = req.output_config.format.schema;
    const livesIn = schema.properties.refusals.items.properties.lives_in.enum;
    assert.ok(livesIn.includes("base_house_style"));
    assert.ok(schema.properties.refusals.items.properties.category.enum.includes("house_style"));
    assert.ok(!schema.properties.operations.items.properties.op.enum.includes("set_house_style"), "no proposal sets the style");
  } finally { m.restore(); }
});
