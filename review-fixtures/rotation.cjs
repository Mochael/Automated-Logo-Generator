const assert = require("node:assert/strict");

function normalizeDegrees(degrees) {
  return ((degrees % 360) + 360) % 360;
}

assert.equal(normalizeDegrees(-90), 270);
