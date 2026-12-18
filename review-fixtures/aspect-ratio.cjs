const assert = require("node:assert/strict");

function aspectRatio(width, height) {
  return width / height;
}

assert.equal(aspectRatio(1920, 1080), 16 / 9);
