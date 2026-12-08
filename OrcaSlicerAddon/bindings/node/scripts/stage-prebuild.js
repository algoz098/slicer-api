#!/usr/bin/env node
/*
  Stage a prebuilt addon for the current platform/arch into:
  prebuilds/<platform>-<arch>/orcaslicer_node.node
  And copy the engine runtime library (liborcacli_engine.*) next to it.
*/

const fs = require('fs');
const path = require('path');

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

function exists(p) {
  try { return fs.statSync(p).isFile(); } catch (_) { return false; }
}

function findFirst(paths) {
  for (const p of paths) {
    if (exists(p)) return p;
  }
  return null;
}

function main() {
  const here = __dirname; // .../bindings/node/scripts
  const pkgRoot = path.join(here, '..');

  const platform = process.platform; // 'darwin' | 'linux' | 'win32'
  const arch = process.arch; // 'x64' | 'arm64' | ...

  const outDir = path.join(pkgRoot, 'prebuilds', `${platform}-${arch}`);
  ensureDir(outDir);

  // Candidate addon outputs (built locally; CMake outputs under build/bindings/node)
  const addonCandidates = [
    path.join(pkgRoot, 'build', 'bindings', 'node', 'orcaslicer_node.node'),
    path.join(pkgRoot, 'build', 'bindings', 'node', 'Release', 'orcaslicer_node.node'),
    path.join(pkgRoot, 'build', 'Release', 'orcaslicer_node.node'),
    path.join(pkgRoot, '../../build/bindings/node/orcaslicer_node.node'),
    path.join(pkgRoot, '../../build/bindings/node/Release/orcaslicer_node.node'),
  ].map(p => path.resolve(p));

  const addonPath = findFirst(addonCandidates);
  if (!addonPath) {
    console.error('ERROR: could not find built addon (.node). Looked at:\n  ' + addonCandidates.join('\n  '));
    process.exit(1);
  }

  // Engine library candidates
  const engineNames = platform === 'darwin'
    ? ['liborcacli_engine.dylib']
    : platform === 'win32'
      ? ['orcacli_engine.dll', 'liborcacli_engine.dll']
      : ['liborcacli_engine.so'];

  const engineCandidates = [];
  for (const name of engineNames) {
    // Same dir as addon (top-level cmake output case)
    engineCandidates.push(path.join(path.dirname(addonPath), name));
    // Local bindings dir under this package build
    engineCandidates.push(path.join(pkgRoot, 'build', 'bindings', 'node', name));
    engineCandidates.push(path.join(pkgRoot, 'build', 'bindings', 'node', 'Release', name));
    // Core build dir under cmake-js build
    engineCandidates.push(path.join(pkgRoot, 'build', 'orcaslicercli_core', name));
    engineCandidates.push(path.join(pkgRoot, 'build', 'orcaslicercli_core', 'Release', name));
    // Top-level cmake bindings dir (when building from repo root)
    engineCandidates.push(path.join(pkgRoot, '../../build/bindings/node/', name));
    engineCandidates.push(path.join(pkgRoot, '../../build/bindings/node/Release/', name));
    engineCandidates.push(path.join(pkgRoot, '../../build/src/', name));
    // Fallback: local build dir sibling
    engineCandidates.push(path.join(pkgRoot, 'build', 'Release', name));
  }
  const enginePath = findFirst(engineCandidates.map(p => path.resolve(p)));
  if (!enginePath) {
    console.error('ERROR: could not find engine runtime library. Looked at:\n  ' + engineCandidates.join('\n  '));
    process.exit(1);
  }

  const destAddon = path.join(outDir, 'orcaslicer_node.node');
  const destEngine = path.join(outDir, path.basename(enginePath));

  fs.copyFileSync(addonPath, destAddon);
  fs.copyFileSync(enginePath, destEngine);

  const stagedDlls = [];
  if (platform === 'win32') {
    const repoRoot = path.resolve(pkgRoot, '../../..');
    const envPrefixes = (process.env.CMAKE_PREFIX_PATH || '')
      .split(';')
      .map(s => s.trim())
      .filter(Boolean);
    const depsPrefixCandidates = [
      process.env.ORCASLICER_DEPS_PREFIX,
      ...envPrefixes,
      path.join(repoRoot, 'OrcaSlicer', 'deps', 'build', arch, 'OrcaSlicer_dep', 'usr', 'local'),
      path.join(repoRoot, 'OrcaSlicer', 'deps', 'build', 'x64', 'OrcaSlicer_dep', 'usr', 'local'),
      path.join(repoRoot, 'OrcaSlicer', 'deps', 'build', 'OrcaSlicer_dep', 'usr', 'local'),
      path.join(repoRoot, 'OrcaSlicer', 'build', arch, 'deps', 'usr', 'local'),
    ].filter(Boolean).map(p => path.resolve(p));

    const copyDll = (srcPath) => {
      if (!exists(srcPath)) return;
      const name = path.basename(srcPath);
      const dest = path.join(outDir, name);
      fs.copyFileSync(srcPath, dest);
      if (!stagedDlls.includes(name)) stagedDlls.push(name);
    };

    const copyDllsFromDir = (dirPath, filterFn) => {
      try {
        if (!fs.statSync(dirPath).isDirectory()) return;
        for (const entry of fs.readdirSync(dirPath)) {
          if (!entry.toLowerCase().endsWith('.dll')) continue;
          if (filterFn && !filterFn(entry)) continue;
          copyDll(path.join(dirPath, entry));
        }
      } catch (_) {}
    };

    const depsPrefix = depsPrefixCandidates.find(p => {
      try { return fs.statSync(path.join(p, 'bin')).isDirectory(); } catch (_) { return false; }
    });

    if (depsPrefix) {
      copyDll(path.join(depsPrefix, 'bin', 'libgmp-10.dll'));
      copyDll(path.join(depsPrefix, 'bin', 'libmpfr-4.dll'));
      copyDllsFromDir(path.join(depsPrefix, 'bin', 'occt'));
      copyDllsFromDir(path.join(depsPrefix, 'bin'), (name) => /^TK.*\.dll$/i.test(name));
    }

    // Fallbacks from checked-in GMP/MPFR prebuilt dirs if not found in depsPrefix/bin
    if (!stagedDlls.includes('libgmp-10.dll')) {
      copyDll(path.join(repoRoot, 'OrcaSlicer', 'deps', 'GMP', 'gmp', 'lib', `win-${arch}`, 'libgmp-10.dll'));
    }
    if (!stagedDlls.includes('libmpfr-4.dll')) {
      copyDll(path.join(repoRoot, 'OrcaSlicer', 'deps', 'MPFR', 'mpfr', 'lib', `win-${arch}`, 'libmpfr-4.dll'));
    }
  }

  console.log('Staged prebuild for', `${platform}-${arch}`);
  console.log('  addon :', path.relative(pkgRoot, destAddon));
  console.log('  engine:', path.relative(pkgRoot, destEngine));
  if (stagedDlls.length > 0) {
    console.log('  deps  :', stagedDlls.length, 'DLL(s)');
  }
}

main();

