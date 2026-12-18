const assert = require("node:assert/strict");

function cleanFontFamily(name) {
  return name.trim();
}

assert.equal(cleanFontFamily('  Arial  '), 'Arial');
