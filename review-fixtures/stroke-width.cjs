const assert = require("node:assert/strict");

function scaleStroke(width, scale) {
  return width * scale;
}

assert.equal(scaleStroke(2, 1.5), 3);
