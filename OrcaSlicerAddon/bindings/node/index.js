"use strict";

// Try to load the addon from prebuilt/artifact and common build locations.
const path = require("path");
const fs = require("fs");
const tryRequire = (p) => {
  try { return { mod: require(p), err: null }; }
  catch (err) { return { mod: null, err }; }
};
const isSilent = (String(process.env.ORCA_ADDON_LOG || '').toLowerCase() === 'off') || process.env.ORCACLI_SILENT === '1';
const log = isSilent ? (...a) => {} : (...a) => { try { console.error("DEBUG: [addon-js]", ...a); } catch (_) {} };
const withSilencedIO = (fn) => {
  if (!isSilent) return fn();
  const out = process.stdout.write, err = process.stderr.write;
  // @ts-ignore
  process.stdout.write = () => true; // no-op
  // @ts-ignore
  process.stderr.write = () => true; // no-op
  try { return fn(); } finally {
    // @ts-ignore
    process.stdout.write = out;
    // @ts-ignore
    process.stderr.write = err;
  }
};

// Wrap native addon into a Koa-compatible no-op middleware function and attach API
function wrapAsMiddleware(native) {
  const mw = async function orcaMiddleware(ctx, next) {
    if (typeof next === 'function') return await next();
  };
  // Copy also non-enumerable properties so functions defined via N-API are preserved
  for (const k of Object.getOwnPropertyNames(native)) {
    const d = Object.getOwnPropertyDescriptor(native, k);
    try { Object.defineProperty(mw, k, d); } catch {}
  }
  log("exporting middleware wrapper with API names:", Object.getOwnPropertyNames(native));
  return mw;
}

log("__dirname=", __dirname, "node=", process.versions && process.versions.node);

// 0) Prebuilt artifact bundled in npm: prebuilds/<platform>-<arch>/orcaslicer_node.node
const prebuilt = path.join(__dirname, "prebuilds", `${process.platform}-${process.arch}`, "orcaslicer_node.node");

// 1) cmake-js default output during local dev
const mod1 = path.join(__dirname, "build", "Release", "orcaslicer_node.node");
// 1b) cmake-js with custom LIBRARY_OUTPUT_DIRECTORY (our CMake places under build/bindings/node)
const mod1b = path.join(__dirname, "build", "bindings", "node", "orcaslicer_node.node");
// 1c) Windows MSVC multi-config cmake-js output under build/bindings/node/Release
const mod1c = path.join(__dirname, "build", "bindings", "node", "Release", "orcaslicer_node.node");
// 2) top-level CMake output copied next to addon by src/CMakeLists during mono-repo builds
const mod2 = path.join(__dirname, "../../build/bindings/node/orcaslicer_node.node");
// 2b) Windows MSVC multi-config top-level CMake output
const mod2b = path.join(__dirname, "../../build/bindings/node/Release/orcaslicer_node.node");
// 3) package-root fallback
const mod3 = path.join(__dirname, "orcaslicer_node.node");

// In this monorepo we default to local-first to avoid stale prebuild binaries
// producing outdated behavior (for example invalid .3mf output format).
// Set ORCACLI_PREFER_PREBUILT=1 to force prebuilt-first resolution.
const preferPrebuilt = process.env.ORCACLI_PREFER_PREBUILT === "1";
const candidatesLocalFirst = [mod1, mod1b, mod1c, mod2, mod2b, prebuilt, mod3];
const candidatesDefault = [prebuilt, mod1, mod1b, mod1c, mod2, mod2b, mod3];
const candidatePaths = preferPrebuilt ? candidatesDefault : candidatesLocalFirst;

let addon = null;
let lastLoadError = null;
let lastFailedPath = null;

for (const p of candidatePaths) {
  if (fs.existsSync(p)) {
    log("trying", p);
    const res = withSilencedIO(() => tryRequire(p));
    if (res.mod) { log("loaded", p); addon = wrapAsMiddleware(res.mod); break; }
    lastLoadError = res.err;
    lastFailedPath = p;
    log("failed to load", p, res.err && res.err.message);
  }
}

if (!addon) {
  // Check if prebuilt exists but for different platform (when no local build failed)
  const prebuildsDir = path.join(__dirname, "prebuilds");
  if (!lastLoadError && fs.existsSync(prebuildsDir)) {
    const available = fs.readdirSync(prebuildsDir).filter(d => {
      try {
        const dirPath = path.join(prebuildsDir, d);
        return fs.statSync(dirPath).isDirectory() && fs.existsSync(path.join(dirPath, "orcaslicer_node.node"));
      } catch (_) {
        return false;
      }
    });
    if (available.length > 0 && !available.includes(`${process.platform}-${process.arch}`)) {
      const msg = `Prebuilt binaries available for: ${available.join(", ")} but not for current platform: ${process.platform}-${process.arch}`;
      log(msg);
      throw new Error(msg);
    }
  }

  if (lastLoadError) {
    const err = new Error(`Failed to load native addon from ${lastFailedPath}: ${lastLoadError.message}`);
    err.cause = lastLoadError;
    throw err;
  }

  // Fall back to mod1 error for clearer message in dev
  log("falling back to require(mod1)", mod1);
  addon = wrapAsMiddleware(withSilencedIO(() => require(mod1)));
}

// Attach Klipper client and high-level API
try {
  addon.KlipperClient = require('./lib/klipper-client');
  addon.SliceAndSend = require('./lib/slice-and-send');
  log("Klipper integration loaded");
} catch (err) {
  log("Klipper integration not available:", err.message);
}

module.exports = addon;
