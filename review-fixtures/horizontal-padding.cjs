const assert = require("node:assert/strict");

function innerWidth(width, padding) {
  return Math.max(0, width - 2 * padding);
}

assert.equal(innerWidth(64, 8), 48);
