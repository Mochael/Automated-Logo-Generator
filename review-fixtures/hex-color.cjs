const assert = require("node:assert/strict");

function normalizeColor(color) {
  return color.trim().toUpperCase();
}

assert.equal(normalizeColor(' #aabbcc '), '#AABBCC');
