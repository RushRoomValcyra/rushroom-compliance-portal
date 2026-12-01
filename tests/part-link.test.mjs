// ?part=<component id> opens that part's Cost tab after sign-in (Order Operations' "Set cost" links here).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../assets/app.js", import.meta.url), "utf8");

test("?part= is kept across sign-in and opens the BOM tree on that part's Cost tab", () => {
  assert.match(app, /q\.get\("part"\)/);
  assert.match(app, /sessionStorage\.setItem\(PART_KEY/);
  assert.match(app, /routeToPendingPart\("before"\);\s*onUnlock\(s\);\s*if \(rushroom\) routeToPendingPart\("after"\);/);
  assert.match(app, /paneSubTab\.documents = "bom"; paneSubTab\.product = "bom";/);
  assert.match(app, /nextDetailTab = "cost"; openComponentDetail\(comp\.id/);
  assert.match(app, /activateDetailTab\(openOn && tabPanels\[openOn\] \? openOn : "overview"\)/);
});
