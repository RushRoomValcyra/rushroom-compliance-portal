// HOUSE STYLE contract §4.5 (and WORDS + LEGEND §4.5): at callout and drawing scope an ask about
// arrow size, text size, line weights, a printed word or the legend is refused house_style / base_house_style, naming Drawing Templates → Base → House
// style. No proposal ever sets the style. portal-ai is run under node with `fetch` stubbed: nothing
// reaches api.anthropic.com.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as Sim from "./helpers/ask-thread-sim.mjs";

const skip = Sim.canRunTs ? false : "this node cannot import .ts (type stripping)";
const LINE = 'Arrow size, text size, line weights and the printed words (the House style words such as "depth", "through", "c/c" and the count sign in "4x", and the legend that explains a renamed word) are the Base\'s House style. At callout and drawing scope refuse any ask to change them, or to add, move or remove a legend: category house_style, lives_in base_house_style, detail "Drawing Templates → Base → House style".';
const NOTES_LINE = "No hole table, no NOTES block; only the House style legend of the words the Base renames, filled arrows";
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
    assert.ok(JSON.stringify(req.system).includes(JSON.stringify(NOTES_LINE).slice(1, -1)), "no NOTES block; only the House style legend");
    const schema = req.output_config.format.schema;
    const livesIn = schema.properties.refusals.items.properties.lives_in.enum;
    assert.ok(livesIn.includes("base_house_style"));
    assert.ok(schema.properties.refusals.items.properties.category.enum.includes("house_style"));
    assert.ok(!schema.properties.operations.items.properties.op.enum.includes("set_house_style"), "no proposal sets the style");
  } finally { m.restore(); }
});

// WORDS + LEGEND §4.5: a printed word is the Base's House style too.
test("'write d instead of depth' at callout scope is refused house_style / base_house_style", { skip }, async () => {
  const H = await Sim.loadAskHandlers();
  const WORD = { request: "write d instead of depth", category: "house_style", lives_in: "base_house_style", detail: "Drawing Templates → Base → House style" };
  const m = Sim.installModel([{ answer: { reply: "That is the Base's House style.", summary: "Refused", operations: [], refusals: [WORD], questions: [] } }]);
  try {
    const { db, files } = Sim.makeDb();
    const ids = await Sim.seedDrawing(db, files, { spec: "tpl" });
    const ctx = {
      role: "rushroom", tdb: Sim.tdbOf(db, Sim.ORG), db, apiKey: "test-key", model: "claude-opus-4-8", docBucket: "documents",
      meterAi: async () => {}, session: { uid: "u1" },
      timer: { mark() {}, async track(_a, _b, p) { return await p; }, done() {} },
      waitUntil: () => {},
    };
    const res = await H.proposeDrawingSpecOps({ drawing_id: ids.drawing, prompt: "write d instead of depth", scope: "callout", threaded: true, selection: { sheet: 2, entities: [Sim.mark(Sim.DIMS[1])] } }, ctx);
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.deepEqual(body.proposal.refusals, [WORD]);
    assert.deepEqual(body.proposal.operations, []);
    assert.equal(m.requests.length, 1);
    assert.ok(JSON.stringify(m.requests[0].system).includes(JSON.stringify(LINE).slice(1, -1)), "the words rule is in the system prompt");
  } finally { m.restore(); }
});
