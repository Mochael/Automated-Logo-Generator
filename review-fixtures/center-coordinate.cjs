const assert = require("node:assert/strict");

function midpoint(start, end) {
  return (start + end) / 2;
}

assert.equal(midpoint(10, 30), 20);
