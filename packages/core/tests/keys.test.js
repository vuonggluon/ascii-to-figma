import { test } from "node:test";
import assert from "node:assert/strict";
import { assignKeys, explicitKeyMask, slugKey } from "../keys.js";

test("derived keys count siblings of the same kind and name; explicit keys don't shift them", () => {
  // Vietnamese names are slugged, so every derived key can be written in ASCII
  const { keys, duplicates } = assignKeys([
    { componentName: "StatCard" },
    { type: "TEXT", text: "a" },
    { componentName: "statcard", key: "revenue" },
    { componentName: "StatCard" },
    { type: "ROW", children: [] },
    { type: "CONTAINER", name: "Main  Content" },
    "oops"
  ]);
  assert.deepEqual(keys, ["c.statcard.0", "t.0", "revenue", "c.statcard.1", "f.0", "f.main-content.0", null]);
  assert.deepEqual(duplicates, []);
});

test("duplicate keys are reported and made unique", () => {
  const { keys, duplicates } = assignKeys([{ componentName: "A", key: "x" }, { componentName: "B", key: "x" }]);
  assert.deepEqual(keys, ["x", "x.dup1"]);
  assert.deepEqual(duplicates, ["x"]);
});

test("explicitKeyMask marks only keys that re-deriving would not reproduce", () => {
  const derivedOnly = [{ componentName: "Card", key: "c.card.0" }, { componentName: "Card", key: "c.card.1" }];
  assert.deepEqual(explicitKeyMask(derivedOnly), [false, false]);
  const mixed = [{ componentName: "Card", key: "a" }, { componentName: "Card", key: "c.card.0" }, { componentName: "Card" }];
  assert.deepEqual(explicitKeyMask(mixed), [true, false, false]);
});

test("slugKey makes readable screen keys from Vietnamese names", () => {
  assert.equal(slugKey("Quản lý Đơn hàng — 1440"), "quan-ly-don-hang-1440");
  assert.equal(slugKey("   "), "");
});
