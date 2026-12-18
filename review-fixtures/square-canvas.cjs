const assert = require("node:assert/strict");

function isSquare(width, height) {
  return width === height;
}

assert.equal(isSquare(96, 96), true);
