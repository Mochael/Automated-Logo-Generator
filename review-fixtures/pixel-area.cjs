const assert = require("node:assert/strict");

function pixelArea(width, height) {
  return width * height;
}

assert.equal(pixelArea(24, 32), 768);
