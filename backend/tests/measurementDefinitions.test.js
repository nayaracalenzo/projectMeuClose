const test = require("node:test");
const assert = require("node:assert/strict");

const {
  generateMeasurementKey,
} = require("../src/utils/measurementDefinitions");

test("generates the same measurement key regardless of letter casing", () => {
  const expectedKey = generateMeasurementKey("Comp. Perna");

  assert.equal(expectedKey, "compPerna");
  assert.equal(generateMeasurementKey("cOMP. PERNA"), expectedKey);
  assert.equal(generateMeasurementKey("COMP. PERNA"), expectedKey);
});
