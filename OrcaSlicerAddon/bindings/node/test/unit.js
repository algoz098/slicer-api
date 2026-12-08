'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const addon = require('..');
const { KlipperClient, SliceAndSend } = addon;

async function testMiddlewareExport() {
  let called = false;
  const out = await addon({}, async () => {
    called = true;
    return 'ok';
  });
  assert.equal(called, true);
  assert.equal(out, 'ok');
  await addon({}, undefined);
}

async function testAddonValidation() {
  assert.throws(() => addon.initialize('bad'), TypeError);
  assert.throws(() => addon.initialize({ resourcesPath: 123 }), TypeError);
  assert.throws(() => addon.initialize({ strict: 'yes' }), TypeError);

  assert.throws(() => addon.getModelInfo(), TypeError);
  assert.throws(() => addon.getModelInfo(123), TypeError);
  assert.throws(() => addon.getModelInfo(''), TypeError);
  assert.throws(() => addon.getModelInfo('a\0b'), /null byte/);

  assert.throws(() => addon.slice(), TypeError);
  assert.throws(() => addon.slice(null), TypeError);
  assert.throws(() => addon.slice('bad'), TypeError);
  assert.throws(() => addon.slice({}), TypeError);
  assert.throws(() => addon.slice({ input: 'in.stl' }), TypeError);
  assert.throws(() => addon.slice({ input: 'a\0b', output: 'out.gcode' }), /null byte/);
  assert.throws(() => addon.slice({ input: 'in.stl', output: 'out.gcode', options: { 'k\0': 1 } }), /null byte/);

  assert.throws(() => addon.loadVendor(), TypeError);
  assert.throws(() => addon.loadVendor(123), TypeError);
  assert.throws(() => addon.loadVendor(''), TypeError);

  assert.throws(() => addon.setLoggingSilenced(), TypeError);
  assert.throws(() => addon.setLoggingSilenced('yes'), TypeError);

  // Undefined optional fields in initialize must not throw TypeError
  const defaultResources = path.resolve(__dirname, '../../../../OrcaSlicer/resources');
  const resourcesPath = process.env.ORCACLI_RESOURCES || (fs.existsSync(defaultResources) ? defaultResources : undefined);
  addon.initialize({ resourcesPath, strict: undefined });

  // Async rejections must return Error instances (not raw strings)
  await assert.rejects(
    () => addon.getModelInfo('/nonexistent/path/does_not_exist_12345.stl'),
    (err) => err instanceof Error && typeof err.message === 'string' && err.message.length > 0
  );

  await assert.rejects(
    () => addon.slice({
      input: '/nonexistent/path/does_not_exist_12345.stl',
      output: path.join(os.tmpdir(), 'unused_out.gcode')
    }),
    (err) => err instanceof Error && typeof err.message === 'string' && err.message.length > 0
  );
}

async function testKlipperClient() {
  assert.throws(() => new KlipperClient(), /host is required/);
  assert.throws(() => new KlipperClient({ host: '' }), /host is required/);
  assert.throws(() => new KlipperClient({ host: 'localhost', port: 99999 }), /port/);
  assert.throws(() => new KlipperClient({ host: 'localhost', timeout: -1 }), /timeout/);

  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url });
    res.setHeader('Content-Type', 'application/json');

    if (req.url === '/api/version') {
      res.end(JSON.stringify({ result: { version: 'v0.12.0', klippy_connected: true, klippy_state: 'ready' } }));
      return;
    }
    if (req.url.startsWith('/api/printer/objects/query')) {
      res.end(JSON.stringify({
        result: {
          status: {
            heater_bed: { temperature: 0, target: 60 },
            extruder: { temperature: 25.5, target: 0 },
            print_stats: { state: 'standby', filename: '', print_duration: 0, progress: 0 },
            toolhead: { position: [0, 0, 0] }
          }
        }
      }));
      return;
    }
    if (req.url.startsWith('/api/server/files/gcodes/')) {
      res.end(JSON.stringify({ result: { item: { path: 'deleted' } } }));
      return;
    }
    if (req.url === '/api/files/local') {
      req.resume();
      req.on('end', () => {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: { message: 'Disk full' } }));
      });
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: { message: 'Not found' } }));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'klipper-unit-'));

  try {
    const client = new KlipperClient({ host: '127.0.0.1', port, timeout: 5000 });

    const ver = await client.test();
    assert.equal(ver.success, true);
    assert.equal(ver.version, 'v0.12.0');

    const status = await client.getStatus();
    assert.equal(status.success, true);
    assert.equal(status.bed.temperature, 0);
    assert.equal(status.bed.target, 60);

    const v6Client = new KlipperClient({ host: '::1', port });
    assert.equal(v6Client.baseURL, `http://[::1]:${port}`);

    const del = await client.deleteFile('/sub dir/my model #1.gcode');
    assert.equal(del.success, true);
    const delReq = requests.find((r) => r.method === 'DELETE');
    assert.equal(delReq.url, '/api/server/files/gcodes/sub%20dir/my%20model%20%231.gcode');

    // Directory passed to uploadFile must fail cleanly
    const dirGcode = path.join(tmpDir, 'dir.gcode');
    fs.mkdirSync(dirGcode);
    const dirUpload = await client.uploadFile(dirGcode);
    assert.equal(dirUpload.success, false);
    assert.match(dirUpload.error, /not a file/i);

    // Server error during upload must extract Moonraker error message cleanly
    const gcodeFile = path.join(tmpDir, 'test.gcode');
    fs.writeFileSync(gcodeFile, 'G28\n');
    const failedUpload = await client.uploadFile(gcodeFile);
    assert.equal(failedUpload.success, false);
    assert.match(failedUpload.error, /Disk full/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await new Promise((resolve) => server.close(resolve));
  }
}

async function testSliceAndSend() {
  const seenCalls = [];
  const fakeAddon = {
    slice: async (opts) => {
      seenCalls.push(opts);
      fs.writeFileSync(opts.output, 'G28\n');
      return { output: opts.output, estimatedTimeSec: 12, filamentUsedGrams: 1.5 };
    }
  };

  const mgr = new SliceAndSend(fakeAddon);
  assert.throws(() => mgr.addPrinter('', { host: '127.0.0.1' }), /printer name/i);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slice-send-unit-'));
  const stl = path.join(tmpDir, 'part.stl');
  fs.writeFileSync(stl, 'solid s\nendsolid s\n');

  const createdOutputs = [];
  try {
    // Two concurrent slices with same input name must produce distinct output paths
    // and options.config.output must not clobber outputPath
    const [r1, r2] = await Promise.all([
      mgr.slice(stl, { config: { output: '/tmp/clobber.gcode', layer_height: 0.2 } }),
      mgr.slice(stl, null)
    ]);
    assert.equal(r1.success, true);
    assert.equal(r2.success, true);
    assert.notEqual(r1.outputPath, '/tmp/clobber.gcode');
    assert.notEqual(r1.outputPath, r2.outputPath);
    createdOutputs.push(r1.outputPath, r2.outputPath);

    // Failed upload in sliceAndSend must clean up temporary sliced output
    let generatedOutput = null;
    const trackingAddon = {
      slice: async (opts) => {
        generatedOutput = opts.output;
        fs.writeFileSync(opts.output, 'G28\n');
        return { output: opts.output };
      }
    };
    const mgr2 = new SliceAndSend(trackingAddon);
    mgr2.addPrinter('p1', { host: '127.0.0.1', port: 7125 });
    const printer = mgr2.getPrinter('p1');
    printer.test = async () => ({ success: true, version: 'mock' });
    printer.uploadFile = async () => ({ success: false, error: 'Simulated upload error' });

    const failSend = await mgr2.sliceAndSend(stl, 'p1', { keepLocal: false });
    assert.equal(failSend.success, false);
    assert.match(failSend.error, /Simulated upload error/);
    assert.ok(generatedOutput, 'slice should have generated output path');
    assert.equal(fs.existsSync(generatedOutput), false, 'temp gcode must be cleaned up on upload failure');
  } finally {
    for (const p of createdOutputs) {
      try { fs.unlinkSync(p); } catch (_) {}
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main() {
  await testMiddlewareExport();
  await testAddonValidation();
  await testKlipperClient();
  await testSliceAndSend();
  console.log('unit.js: all checks passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
