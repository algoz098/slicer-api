'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const addon = require('..');

function createCubeStl(filePath) {
  const stl = `solid cube
  facet normal 0 0 -1
    outer loop
      vertex 0 0 0
      vertex 10 10 0
      vertex 10 0 0
    endloop
  endfacet
  facet normal 0 0 -1
    outer loop
      vertex 0 0 0
      vertex 0 10 0
      vertex 10 10 0
    endloop
  endfacet
  facet normal 0 0 1
    outer loop
      vertex 0 0 10
      vertex 10 0 10
      vertex 10 10 10
    endloop
  endfacet
  facet normal 0 0 1
    outer loop
      vertex 0 0 10
      vertex 10 10 10
      vertex 0 10 10
    endloop
  endfacet
  facet normal 0 -1 0
    outer loop
      vertex 0 0 0
      vertex 10 0 0
      vertex 10 0 10
    endloop
  endfacet
  facet normal 0 -1 0
    outer loop
      vertex 0 0 0
      vertex 10 0 10
      vertex 0 0 10
    endloop
  endfacet
  facet normal 1 0 0
    outer loop
      vertex 10 0 0
      vertex 10 10 0
      vertex 10 10 10
    endloop
  endfacet
  facet normal 1 0 0
    outer loop
      vertex 10 0 0
      vertex 10 10 10
      vertex 10 0 10
    endloop
  endfacet
  facet normal 0 1 0
    outer loop
      vertex 0 10 0
      vertex 10 10 10
      vertex 10 10 0
    endloop
  endfacet
  facet normal 0 1 0
    outer loop
      vertex 0 10 0
      vertex 0 10 10
      vertex 10 10 10
    endloop
  endfacet
  facet normal -1 0 0
    outer loop
      vertex 0 0 0
      vertex 0 0 10
      vertex 0 10 10
    endloop
  endfacet
  facet normal -1 0 0
    outer loop
      vertex 0 0 0
      vertex 0 10 10
      vertex 0 10 0
    endloop
  endfacet
endsolid cube
`;
  fs.writeFileSync(filePath, stl, 'utf8');
}

async function main() {
  assert.equal(typeof addon, 'function', 'default export should be Koa middleware function');
  for (const fn of ['initialize', 'shutdown', 'version', 'getModelInfo', 'slice', 'setLoggingSilenced', 'loadVendor']) {
    assert.equal(typeof addon[fn], 'function', `addon.${fn} should be a function`);
  }
  assert.equal(typeof addon.KlipperClient, 'function', 'KlipperClient should be exported');
  assert.equal(typeof addon.SliceAndSend, 'function', 'SliceAndSend should be exported');

  // Toggle logging before initialize (should be safe no-op)
  addon.setLoggingSilenced(true);
  addon.setLoggingSilenced(false);

  const defaultResources = path.resolve(__dirname, '../../../../OrcaSlicer/resources');
  const resourcesPath = process.env.ORCACLI_RESOURCES || (fs.existsSync(defaultResources) ? defaultResources : undefined);

  addon.initialize({ resourcesPath, strict: true });

  const ver = addon.version();
  assert.equal(typeof ver, 'string');
  assert.ok(ver.length > 0, 'version() should return non-empty string');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orcaslicer-smoke-'));
  const stlPath = path.join(tmpDir, 'cube.stl');
  const outPath = path.join(tmpDir, 'cube.gcode');

  try {
    createCubeStl(stlPath);

    const info = await addon.getModelInfo(stlPath);
    assert.equal(typeof info, 'object');
    assert.ok(info.objectCount >= 1, 'objectCount should be >= 1');
    assert.ok(info.triangleCount >= 12, 'triangleCount should be >= 12');
    assert.equal(info.isValid, true, 'cube.stl should be valid');

    const res = await addon.slice({
      input: stlPath,
      output: outPath,
      center: true,
      options: {
        layer_height: 0.2,
        wall_loops: 2
      }
    });
    assert.equal(res.output, outPath);
    assert.ok(fs.existsSync(outPath), 'output gcode should exist');
    assert.ok(fs.statSync(outPath).size > 0, 'output gcode should be non-empty');

    addon.shutdown();
    addon.initialize({ resourcesPath, strict: true });
    assert.equal(typeof addon.version(), 'string');

    console.log('smoke.js: all checks passed');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
