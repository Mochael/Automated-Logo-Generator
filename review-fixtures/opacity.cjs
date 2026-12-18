const assert = require("node:assert/strict");

function clampOpacity(value) {
  return Math.min(1, Math.max(0, value));
}

assert.equal(clampOpacity(1.2), 1);
