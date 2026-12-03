import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Pure-logic tests for the llama.cpp native runtime staging script (ticket 02).
 * The real download/extract path is exercised by the manual sanity run; here we
 * pin the release constants, lane resolution, SHA comparison, extraction-command
 * selection and the required-file layout. Hash/stamp behavior is covered with
 * tmp fixtures (no network, no tar).
 */

const {
  LLAMA_CPP_VERSION,
  LLAMA_CPP_TAG,
  LANE_SHA256,
  resolveLane,
  archiveNameFor,
  downloadUrlFor,
  shaMatches,
  tarArgsFor,
  requiredFilesFor,
  sha256File,
  verifyHashOrThrow,
  stagingDir,
  isStagedComplete,
  writeStamp,
  MIT_LICENSE_URL,
  MIT_LICENSE_SHA256,
  mitLicenseNeededFor,
  installMitLicense,
  sha256FileSync,
  shouldKeepStagedFile,
  stagedFileStem,
  partitionStagedFiles,
  pruneStagedDirectory,
} = await import('../../scripts/stage-llama-native.mjs');

async function withTmpDir(fn: (dir: string) => void | Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-llama-test-'));
  try {
    await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('release pins', () => {
  test('version and nightly tag are the v1.1.0 pair', () => {
    expect(LLAMA_CPP_VERSION).toBe('1.1.0');
    expect(LLAMA_CPP_TAG).toBe('b12774');
  });

  test('all four lanes have a 64-hex SHA-256 pin', () => {
    expect(Object.keys(LANE_SHA256).sort()).toEqual([
      'macos-arm64',
      'ubuntu-vulkan-arm64',
      'ubuntu-vulkan-x64',
      'win-vulkan-x64',
    ]);
    for (const lane of Object.keys(LANE_SHA256)) {
      expect(LANE_SHA256[lane]).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  test('ubuntu-vulkan-x64 pin matches the ticket-01 cross-check value', () => {
    expect(LANE_SHA256['ubuntu-vulkan-x64']).toBe(
      '75b7044df1232bd5bc78ffc753f14a5a44d9f3b5c67228b6103705c57084d02d'
    );
  });
});

describe('resolveLane', () => {
  test('maps supported platform/arch pairs to release lanes', () => {
    expect(resolveLane('linux', 'x64')).toBe('ubuntu-vulkan-x64');
    expect(resolveLane('linux', 'arm64')).toBe('ubuntu-vulkan-arm64');
    expect(resolveLane('win32', 'x64')).toBe('win-vulkan-x64');
    expect(resolveLane('darwin', 'arm64')).toBe('macos-arm64');
  });

  test('rejects unsupported platform/arch combinations', () => {
    expect(resolveLane('darwin', 'x64')).toBeNull();
    expect(resolveLane('win32', 'arm64')).toBeNull();
    expect(resolveLane('freebsd', 'x64')).toBeNull();
  });
});

describe('archive names and URLs', () => {
  test('windows lane ships a .zip, the others .tar.gz', () => {
    expect(archiveNameFor('ubuntu-vulkan-x64')).toBe('llama-b12774-bin-ubuntu-vulkan-x64.tar.gz');
    expect(archiveNameFor('ubuntu-vulkan-arm64')).toBe('llama-b12774-bin-ubuntu-vulkan-arm64.tar.gz');
    expect(archiveNameFor('win-vulkan-x64')).toBe('llama-b12774-bin-win-vulkan-x64.zip');
    expect(archiveNameFor('macos-arm64')).toBe('llama-b12774-bin-macos-arm64.tar.gz');
  });

  test('download URLs point at the b12774 GitHub release', () => {
    for (const lane of Object.keys(LANE_SHA256)) {
      expect(downloadUrlFor(lane)).toBe(
        `https://github.com/ggml-org/llama.cpp/releases/download/b12774/${archiveNameFor(lane)}`
      );
    }
  });
});

describe('shaMatches', () => {
  test('accepts case-insensitive equality only', () => {
    const sha = 'a'.repeat(64);
    expect(shaMatches(sha, sha)).toBe(true);
    expect(shaMatches(sha.toUpperCase(), sha)).toBe(true);
    expect(shaMatches(`${sha}0`, sha)).toBe(false);
    expect(shaMatches(undefined as unknown as string, sha)).toBe(false);
    expect(shaMatches(sha, undefined as unknown as string)).toBe(false);
  });
});

describe('tarArgsFor', () => {
  test('.tar.gz lanes extract gzipped with the single top-level dir stripped', () => {
    expect(tarArgsFor('llama-b12774-bin-ubuntu-vulkan-x64.tar.gz', '/dest')).toEqual([
      '-xzf',
      'llama-b12774-bin-ubuntu-vulkan-x64.tar.gz',
      '--strip-components',
      '1',
      '-C',
      '/dest',
    ]);
  });

  test('.zip lane extracts without gzip and without stripping (flat archive)', () => {
    expect(tarArgsFor('llama-b12774-bin-win-vulkan-x64.zip', 'C:\\dest')).toEqual([
      '-xf',
      'llama-b12774-bin-win-vulkan-x64.zip',
      '--strip-components',
      '0',
      '-C',
      'C:\\dest',
    ]);
  });
});

describe('requiredFilesFor (pruned sentinel set — ticket 12)', () => {
  // Sentinel files checked for staging completeness after the ticket-12
  // prune: only the FFI core the sidecar actually loads + the lane's GPU
  // module + one CPU module + licenses. The CLI binaries, *-impl libraries,
  // llama-common, mtmd and ggml-rpc are pruned and no longer required.
  test('ubuntu-vulkan-x64 expects the .so chain, Vulkan module and CPU module (no CLI)', () => {
    expect(requiredFilesFor('ubuntu-vulkan-x64')).toEqual([
      'libllama.so.1',
      'libggml.so.1',
      'libggml-base.so.1',
      'libggml-vulkan.so',
      'libggml-cpu-x64.so',
      'LICENSE',
    ]);
  });

  test('ubuntu-vulkan-arm64 uses the arm baseline CPU module (no CLI)', () => {
    expect(requiredFilesFor('ubuntu-vulkan-arm64')).toEqual([
      'libllama.so.1',
      'libggml.so.1',
      'libggml-base.so.1',
      'libggml-vulkan.so',
      'libggml-cpu-armv8.0_1.so',
      'LICENSE',
    ]);
  });

  test('win-vulkan-x64 uses .dll names, requires libomp.dll and the sourced MIT LICENSE (no CLI)', () => {
    expect(requiredFilesFor('win-vulkan-x64')).toEqual([
      'llama.dll',
      'ggml.dll',
      'ggml-base.dll',
      'ggml-vulkan.dll',
      'ggml-cpu-x64.dll',
      'libomp.dll',
      'LICENSE-LLVM-OpenMP',
      'LICENSE',
    ]);
  });

  test('macos-arm64 uses .dylib names with the Metal GPU module (no CLI)', () => {
    expect(requiredFilesFor('macos-arm64')).toEqual([
      'libllama.dylib',
      'libggml.dylib',
      'libggml-base.dylib',
      'libggml-metal.dylib',
      'libggml-cpu.dylib',
      'LICENSE',
    ]);
  });

  test('no pruned artifact is ever a required sentinel', () => {
    for (const lane of Object.keys(LANE_SHA256)) {
      for (const rel of requiredFilesFor(lane)) {
        expect(shouldKeepStagedFile(rel, lane)).toBe(true);
      }
    }
  });

  test('every pinned lane has a non-empty required-file list', () => {
    for (const lane of Object.keys(LANE_SHA256)) {
      expect(requiredFilesFor(lane).length).toBeGreaterThan(0);
    }
  });
});

describe('sha256File / verifyHashOrThrow', () => {
  // Well-known digest of the 5-byte string "hello" (no newline) — an
  // independent known-answer, not recomputed through the code under test.
  const HELLO_SHA256 = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824';

  test('sha256File hashes file contents', async () => {
    await withTmpDir(async (dir) => {
      const file = path.join(dir, 'fixture.bin');
      fs.writeFileSync(file, 'hello');
      expect(await sha256File(file)).toBe(HELLO_SHA256);
    });
  });

  test('matching hash keeps the file and does not throw', async () => {
    await withTmpDir(async (dir) => {
      const file = path.join(dir, 'fixture.bin');
      fs.writeFileSync(file, 'hello');
      verifyHashOrThrow(file, await sha256File(file), HELLO_SHA256);
      expect(fs.existsSync(file)).toBe(true);
    });
  });

  test('hash mismatch deletes the partial download and throws with both digests', async () => {
    await withTmpDir(async (dir) => {
      const file = path.join(dir, 'fixture.bin');
      fs.writeFileSync(file, 'hello');
      const wrong = '0'.repeat(64);
      expect(() => verifyHashOrThrow(file, HELLO_SHA256, wrong)).toThrow(/SHA-256 mismatch/);
      expect(fs.existsSync(file)).toBe(false);
    });
  });
});

describe('stagingDir', () => {
  test('lives in src-tauri/llama-runtime next to the native sources', () => {
    expect(stagingDir()).toMatch(/src-tauri[/\\]llama-runtime$/);
  });
});

describe('stamp skip logic', () => {
  const LANE = 'ubuntu-vulkan-x64';
  const SHA = LANE_SHA256[LANE];

  function stageFakeRuntime(dir: string) {
    for (const rel of requiredFilesFor(LANE)) {
      fs.writeFileSync(path.join(dir, rel), 'x');
    }
  }

  test('complete staging with a matching stamp counts as staged', () => {
    withTmpDir((dir) => {
      stageFakeRuntime(dir);
      writeStamp(dir, LANE, SHA);
      expect(isStagedComplete(dir, LANE)).toBe(true);
    });
  });

  test('missing stamp file means not staged', () => {
    withTmpDir((dir) => {
      stageFakeRuntime(dir);
      expect(isStagedComplete(dir, LANE)).toBe(false);
    });
  });

  test('stamp with a different sha256 means not staged', () => {
    withTmpDir((dir) => {
      stageFakeRuntime(dir);
      writeStamp(dir, LANE, '0'.repeat(64));
      expect(isStagedComplete(dir, LANE)).toBe(false);
    });
  });

  test('stamp recording a different tag/version means not staged', () => {
    withTmpDir((dir) => {
      stageFakeRuntime(dir);
      writeStamp(dir, LANE, SHA);
      const stampPath = path.join(dir, '.staged');
      const stamp = JSON.parse(fs.readFileSync(stampPath, 'utf8'));
      fs.writeFileSync(stampPath, JSON.stringify({ ...stamp, tag: 'b12773' }));
      expect(isStagedComplete(dir, LANE)).toBe(false);
    });
  });

  test('a missing required file means not staged even with a valid stamp', () => {
    withTmpDir((dir) => {
      stageFakeRuntime(dir);
      writeStamp(dir, LANE, SHA);
      fs.rmSync(path.join(dir, 'libggml-vulkan.so'));
      expect(isStagedComplete(dir, LANE)).toBe(false);
    });
  });

  test('completeness holds AFTER the prune — the full archive, pruned, still verifies (ticket 12)', () => {
    withTmpDir((dir) => {
      // A fresh staging drops the FULL archive listing, then prunes it. The
      // completeness check (isStagedComplete, same predicate --verify uses)
      // must still pass on the pruned catalog, and every surviving file is a
      // keep-file.
      for (const name of UBUNTU_X64_LISTING) fs.writeFileSync(path.join(dir, name), 'x');
      writeStamp(dir, LANE, SHA);
      expect(isStagedComplete(dir, LANE)).toBe(true); // full catalog also verifies
      pruneStagedDirectory(dir, LANE);
      expect(isStagedComplete(dir, LANE)).toBe(true); // pruned catalog verifies too
      // Survivors: the fixture keep-set plus the .staged stamp.
      expect([...fs.readdirSync(dir)].sort()).toEqual(
        [...UBUNTU_X64_KEEP, '.staged'].sort()
      );
    });
  });

  test('a stamp written for another lane does not count', () => {
    withTmpDir((dir) => {
      stageFakeRuntime(dir);
      writeStamp(dir, 'macos-arm64', LANE_SHA256['macos-arm64']);
      expect(isStagedComplete(dir, LANE)).toBe(false);
    });
  });
});

describe('MIT license sourcing (win lane)', () => {
  // The win zip ships no MIT LICENSE; the script itself downloads and
  // hash-verifies it, so the pin lives only here (no CI duplication).
  test('the MIT LICENSE pin is a 64-hex digest pinned to v1.1.0', () => {
    expect(MIT_LICENSE_SHA256).toMatch(/^[0-9a-f]{64}$/);
    expect(MIT_LICENSE_URL).toBe(
      'https://raw.githubusercontent.com/ggml-org/llama.cpp/v1.1.0/LICENSE'
    );
  });

  test('only the win lane needs the sourced license', () => {
    expect(mitLicenseNeededFor('win-vulkan-x64')).toBe(true);
    expect(mitLicenseNeededFor('ubuntu-vulkan-x64')).toBe(false);
    expect(mitLicenseNeededFor('ubuntu-vulkan-arm64')).toBe(false);
    expect(mitLicenseNeededFor('macos-arm64')).toBe(false);
  });

  test('installMitLicense copies a matching license into the staging dir', async () => {
    await withTmpDir(async (dir) => {
      const licenseFile = path.join(dir, 'downloaded-LICENSE');
      fs.writeFileSync(licenseFile, 'MIT text');
      // Inject the fixture's own digest: the copy path is what we test here;
      // the production pin (MIT_LICENSE_SHA256) is covered by the pin test.
      const hash = await sha256File(licenseFile);
      const target = path.join(dir, 'staged');
      await installMitLicense(licenseFile, target, hash);
      const staged = path.join(target, 'LICENSE');
      expect(fs.existsSync(staged)).toBe(true);
      expect(fs.readFileSync(staged, 'utf8')).toBe('MIT text');
    });
  });

  test('hash mismatch deletes the download, throws with both digests, stages nothing', async () => {
    await withTmpDir(async (dir) => {
      const licenseFile = path.join(dir, 'downloaded-LICENSE');
      fs.writeFileSync(licenseFile, 'tampered');
      const target = path.join(dir, 'staged');
      await expect(installMitLicense(licenseFile, target)).rejects.toThrow(
        /SHA-256 mismatch for the llama.cpp MIT LICENSE/
      );
      expect(fs.existsSync(licenseFile)).toBe(false);
      expect(fs.existsSync(path.join(target, 'LICENSE'))).toBe(false);
    });
  });

  test('sha256FileSync agrees with the streaming sha256File', async () => {
    await withTmpDir(async (dir) => {
      const file = path.join(dir, 'fixture.bin');
      fs.writeFileSync(file, 'hello');
      expect(sha256FileSync(file)).toBe(await sha256File(file));
    });
  });
});

/**
 * Ticket 12 — the prune filter. `pnpm run stage:llama` unpacks the FULL
 * official llama.cpp archive, but the sidecar only dlopens a small core (see
 * llama-helper/src/ffi.rs + runtime.rs): libllama / ggml / ggml-base, every
 * per-ISA ggml-cpu module, the lane's GPU module, the OpenMP runtime and the
 * licenses. Everything else (CLI binaries, their *-impl libraries,
 * llama-common, mtmd, ggml-rpc) is dead weight the installer must not carry.
 *
 * The filter is a pure allowlist predicate over the real b12774 archive
 * listings (independently downloaded + SHA-256-verified against LANE_SHA256).
 * Expected keep/prune per lane are EXPLICIT fixtures below — authored by hand
 * from the ticket's denylist wording, never re-derived through the predicate
 * under test — so partition/shouldKeep tests compare against independent
 * expectations instead of the code grading its own homework.
 */

// The full b12774 win-vulkan-x64 zip listing (53 files, 106.2 MB). Sizes are
// from the pinned archive; only the names drive the filter.
const WIN_LISTING = [
  'LICENSE-LLVM-OpenMP',
  'ggml-base.dll',
  'ggml-cpu-alderlake.dll',
  'ggml-cpu-cannonlake.dll',
  'ggml-cpu-cascadelake.dll',
  'ggml-cpu-cooperlake.dll',
  'ggml-cpu-haswell.dll',
  'ggml-cpu-icelake.dll',
  'ggml-cpu-ivybridge.dll',
  'ggml-cpu-piledriver.dll',
  'ggml-cpu-sandybridge.dll',
  'ggml-cpu-sapphirerapids.dll',
  'ggml-cpu-skylakex.dll',
  'ggml-cpu-sse42.dll',
  'ggml-cpu-x64.dll',
  'ggml-cpu-zen4.dll',
  'ggml-rpc-server.exe',
  'ggml-rpc.dll',
  'ggml-vulkan.dll',
  'ggml.dll',
  'libomp.dll',
  'llama-batched-bench-impl.dll',
  'llama-batched-bench.exe',
  'llama-bench-impl.dll',
  'llama-bench.exe',
  'llama-cli-impl.dll',
  'llama-cli.exe',
  'llama-common.dll',
  'llama-completion-impl.dll',
  'llama-completion.exe',
  'llama-connect.exe',
  'llama-fit-params-impl.dll',
  'llama-fit-params.exe',
  'llama-gemma3-cli.exe',
  'llama-gguf-split.exe',
  'llama-imatrix.exe',
  'llama-llava-cli.exe',
  'llama-minicpmv-cli.exe',
  'llama-mtmd-cli.exe',
  'llama-mtmd-debug.exe',
  'llama-perplexity-impl.dll',
  'llama-perplexity.exe',
  'llama-quantize-impl.dll',
  'llama-quantize.exe',
  'llama-qwen2vl-cli.exe',
  'llama-results.exe',
  'llama-server-impl.dll',
  'llama-server.exe',
  'llama-tokenize.exe',
  'llama-tts.exe',
  'llama.dll',
  'llama.exe',
  'mtmd.dll',
];

// The full b12774 ubuntu-vulkan-x64 tar.gz listing (62 entries, symlinks
// included; symlinks extract as real files into the flat staging dir).
const UBUNTU_X64_LISTING = [
  'LICENSE',
  'ggml-rpc-server',
  'libggml-base.so',
  'libggml-base.so.1',
  'libggml-base.so.1.1.1',
  'libggml-cpu-alderlake.so',
  'libggml-cpu-cannonlake.so',
  'libggml-cpu-cascadelake.so',
  'libggml-cpu-cooperlake.so',
  'libggml-cpu-haswell.so',
  'libggml-cpu-icelake.so',
  'libggml-cpu-ivybridge.so',
  'libggml-cpu-piledriver.so',
  'libggml-cpu-sandybridge.so',
  'libggml-cpu-sapphirerapids.so',
  'libggml-cpu-skylakex.so',
  'libggml-cpu-sse42.so',
  'libggml-cpu-x64.so',
  'libggml-cpu-zen4.so',
  'libggml-rpc.so',
  'libggml-vulkan.so',
  'libggml.so',
  'libggml.so.1',
  'libggml.so.1.1.1',
  'libllama-batched-bench-impl.so',
  'libllama-bench-impl.so',
  'libllama-cli-impl.so',
  'libllama-common.so',
  'libllama-common.so.1',
  'libllama-common.so.1.1.0',
  'libllama-completion-impl.so',
  'libllama-fit-params-impl.so',
  'libllama-perplexity-impl.so',
  'libllama-quantize-impl.so',
  'libllama-server-impl.so',
  'libllama.so',
  'libllama.so.1',
  'libllama.so.1.1.0',
  'libmtmd.so',
  'libmtmd.so.1',
  'libmtmd.so.1.1.0',
  'llama',
  'llama-batched-bench',
  'llama-bench',
  'llama-cli',
  'llama-completion',
  'llama-connect',
  'llama-fit-params',
  'llama-gemma3-cli',
  'llama-gguf-split',
  'llama-imatrix',
  'llama-llava-cli',
  'llama-minicpmv-cli',
  'llama-mtmd-cli',
  'llama-mtmd-debug',
  'llama-perplexity',
  'llama-quantize',
  'llama-qwen2vl-cli',
  'llama-results',
  'llama-server',
  'llama-tokenize',
  'llama-tts',
];

// The full b12774 ubuntu-vulkan-arm64 tar.gz listing (56 entries).
const UBUNTU_ARM64_LISTING = [
  'LICENSE',
  'ggml-rpc-server',
  'libggml-base.so',
  'libggml-base.so.1',
  'libggml-base.so.1.1.1',
  'libggml-cpu-armv8.0_1.so',
  'libggml-cpu-armv8.2_1.so',
  'libggml-cpu-armv8.2_2.so',
  'libggml-cpu-armv8.2_3.so',
  'libggml-cpu-armv8.6_1.so',
  'libggml-cpu-armv8.6_2.so',
  'libggml-cpu-armv9.2_1.so',
  'libggml-cpu-armv9.2_2.so',
  'libggml-rpc.so',
  'libggml-vulkan.so',
  'libggml.so',
  'libggml.so.1',
  'libggml.so.1.1.1',
  'libllama-batched-bench-impl.so',
  'libllama-bench-impl.so',
  'libllama-cli-impl.so',
  'libllama-common.so',
  'libllama-common.so.1',
  'libllama-common.so.1.1.0',
  'libllama-completion-impl.so',
  'libllama-fit-params-impl.so',
  'libllama-perplexity-impl.so',
  'libllama-quantize-impl.so',
  'libllama-server-impl.so',
  'libllama.so',
  'libllama.so.1',
  'libllama.so.1.1.0',
  'libmtmd.so',
  'libmtmd.so.1',
  'libmtmd.so.1.1.0',
  'llama',
  'llama-batched-bench',
  'llama-bench',
  'llama-cli',
  'llama-completion',
  'llama-connect',
  'llama-fit-params',
  'llama-gemma3-cli',
  'llama-gguf-split',
  'llama-imatrix',
  'llama-llava-cli',
  'llama-minicpmv-cli',
  'llama-mtmd-cli',
  'llama-mtmd-debug',
  'llama-perplexity',
  'llama-quantize',
  'llama-qwen2vl-cli',
  'llama-results',
  'llama-server',
  'llama-tokenize',
  'llama-tts',
];

// The full b12774 macos-arm64 tar.gz listing (61 entries, symlink chains).
const MACOS_LISTING = [
  'LICENSE',
  'ggml-metal-tuning',
  'ggml-rpc-server',
  'libggml-base.1.1.1.dylib',
  'libggml-base.1.dylib',
  'libggml-base.dylib',
  'libggml-blas.1.1.1.dylib',
  'libggml-blas.1.dylib',
  'libggml-blas.dylib',
  'libggml-cpu.1.1.1.dylib',
  'libggml-cpu.1.dylib',
  'libggml-cpu.dylib',
  'libggml-metal.1.1.1.dylib',
  'libggml-metal.1.dylib',
  'libggml-metal.dylib',
  'libggml-rpc.1.1.1.dylib',
  'libggml-rpc.1.dylib',
  'libggml-rpc.dylib',
  'libggml.1.1.1.dylib',
  'libggml.1.dylib',
  'libggml.dylib',
  'libllama-batched-bench-impl.dylib',
  'libllama-bench-impl.dylib',
  'libllama-cli-impl.dylib',
  'libllama-common.1.1.0.dylib',
  'libllama-common.1.dylib',
  'libllama-common.dylib',
  'libllama-completion-impl.dylib',
  'libllama-fit-params-impl.dylib',
  'libllama-perplexity-impl.dylib',
  'libllama-quantize-impl.dylib',
  'libllama-server-impl.dylib',
  'libllama.1.1.0.dylib',
  'libllama.1.dylib',
  'libllama.dylib',
  'libmtmd.1.1.0.dylib',
  'libmtmd.1.dylib',
  'libmtmd.dylib',
  'llama',
  'llama-batched-bench',
  'llama-bench',
  'llama-cli',
  'llama-completion',
  'llama-connect',
  'llama-cvector-generator',
  'llama-export-lora',
  'llama-fit-params',
  'llama-gemma3-cli',
  'llama-gguf-split',
  'llama-imatrix',
  'llama-llava-cli',
  'llama-minicpmv-cli',
  'llama-mtmd-cli',
  'llama-mtmd-debug',
  'llama-perplexity',
  'llama-quantize',
  'llama-qwen2vl-cli',
  'llama-results',
  'llama-server',
  'llama-tokenize',
  'llama-tts',
];

// Explicit keep/prune fixtures — the ticket-12 answer written out per file:
// keep = FFI core SONAME chains + all per-ISA ggml-cpu + lane GPU modules +
// OpenMP runtime + licenses; prune = CLI executables, *-impl libraries,
// llama-common, mtmd, ggml-rpc (lib + server), macos ggml-metal-tuning.
// Hand-authored from the ticket wording; expectKeptPruned cross-checks them
// against partitionStagedFiles/shouldKeepStagedFile (the code under test).
const WIN_KEEP = [
  'llama.dll',
  'ggml.dll',
  'ggml-base.dll',
  'ggml-vulkan.dll',
  'libomp.dll',
  'LICENSE-LLVM-OpenMP',
  'ggml-cpu-alderlake.dll',
  'ggml-cpu-cannonlake.dll',
  'ggml-cpu-cascadelake.dll',
  'ggml-cpu-cooperlake.dll',
  'ggml-cpu-haswell.dll',
  'ggml-cpu-icelake.dll',
  'ggml-cpu-ivybridge.dll',
  'ggml-cpu-piledriver.dll',
  'ggml-cpu-sandybridge.dll',
  'ggml-cpu-sapphirerapids.dll',
  'ggml-cpu-skylakex.dll',
  'ggml-cpu-sse42.dll',
  'ggml-cpu-x64.dll',
  'ggml-cpu-zen4.dll',
];
const WIN_PRUNE = [
  'llama.exe',
  'llama-cli.exe',
  'llama-server.exe',
  'llama-completion.exe',
  'llama-bench.exe',
  'llama-batched-bench.exe',
  'llama-connect.exe',
  'llama-fit-params.exe',
  'llama-gemma3-cli.exe',
  'llama-gguf-split.exe',
  'llama-imatrix.exe',
  'llama-llava-cli.exe',
  'llama-minicpmv-cli.exe',
  'llama-mtmd-cli.exe',
  'llama-mtmd-debug.exe',
  'llama-perplexity.exe',
  'llama-quantize.exe',
  'llama-qwen2vl-cli.exe',
  'llama-results.exe',
  'llama-tokenize.exe',
  'llama-tts.exe',
  'llama-cli-impl.dll',
  'llama-server-impl.dll',
  'llama-completion-impl.dll',
  'llama-bench-impl.dll',
  'llama-batched-bench-impl.dll',
  'llama-fit-params-impl.dll',
  'llama-perplexity-impl.dll',
  'llama-quantize-impl.dll',
  'llama-common.dll',
  'mtmd.dll',
  'ggml-rpc.dll',
  'ggml-rpc-server.exe',
];

const UBUNTU_X64_KEEP = [
  'LICENSE',
  'libllama.so',
  'libllama.so.1',
  'libllama.so.1.1.0',
  'libggml.so',
  'libggml.so.1',
  'libggml.so.1.1.1',
  'libggml-base.so',
  'libggml-base.so.1',
  'libggml-base.so.1.1.1',
  'libggml-vulkan.so',
  'libggml-cpu-alderlake.so',
  'libggml-cpu-cannonlake.so',
  'libggml-cpu-cascadelake.so',
  'libggml-cpu-cooperlake.so',
  'libggml-cpu-haswell.so',
  'libggml-cpu-icelake.so',
  'libggml-cpu-ivybridge.so',
  'libggml-cpu-piledriver.so',
  'libggml-cpu-sandybridge.so',
  'libggml-cpu-sapphirerapids.so',
  'libggml-cpu-skylakex.so',
  'libggml-cpu-sse42.so',
  'libggml-cpu-x64.so',
  'libggml-cpu-zen4.so',
];
const UBUNTU_X64_PRUNE = [
  'llama',
  'llama-batched-bench',
  'llama-bench',
  'llama-cli',
  'llama-completion',
  'llama-connect',
  'llama-fit-params',
  'llama-gemma3-cli',
  'llama-gguf-split',
  'llama-imatrix',
  'llama-llava-cli',
  'llama-minicpmv-cli',
  'llama-mtmd-cli',
  'llama-mtmd-debug',
  'llama-perplexity',
  'llama-quantize',
  'llama-qwen2vl-cli',
  'llama-results',
  'llama-server',
  'llama-tokenize',
  'llama-tts',
  'libllama-batched-bench-impl.so',
  'libllama-bench-impl.so',
  'libllama-cli-impl.so',
  'libllama-completion-impl.so',
  'libllama-fit-params-impl.so',
  'libllama-perplexity-impl.so',
  'libllama-quantize-impl.so',
  'libllama-server-impl.so',
  'libllama-common.so',
  'libllama-common.so.1',
  'libllama-common.so.1.1.0',
  'libmtmd.so',
  'libmtmd.so.1',
  'libmtmd.so.1.1.0',
  'libggml-rpc.so',
  'ggml-rpc-server',
];

const UBUNTU_ARM64_KEEP = [
  'LICENSE',
  'libllama.so',
  'libllama.so.1',
  'libllama.so.1.1.0',
  'libggml.so',
  'libggml.so.1',
  'libggml.so.1.1.1',
  'libggml-base.so',
  'libggml-base.so.1',
  'libggml-base.so.1.1.1',
  'libggml-vulkan.so',
  'libggml-cpu-armv8.0_1.so',
  'libggml-cpu-armv8.2_1.so',
  'libggml-cpu-armv8.2_2.so',
  'libggml-cpu-armv8.2_3.so',
  'libggml-cpu-armv8.6_1.so',
  'libggml-cpu-armv8.6_2.so',
  'libggml-cpu-armv9.2_1.so',
  'libggml-cpu-armv9.2_2.so',
];
const UBUNTU_ARM64_PRUNE = [
  'llama',
  'llama-batched-bench',
  'llama-bench',
  'llama-cli',
  'llama-completion',
  'llama-connect',
  'llama-fit-params',
  'llama-gemma3-cli',
  'llama-gguf-split',
  'llama-imatrix',
  'llama-llava-cli',
  'llama-minicpmv-cli',
  'llama-mtmd-cli',
  'llama-mtmd-debug',
  'llama-perplexity',
  'llama-quantize',
  'llama-qwen2vl-cli',
  'llama-results',
  'llama-server',
  'llama-tokenize',
  'llama-tts',
  'libllama-batched-bench-impl.so',
  'libllama-bench-impl.so',
  'libllama-cli-impl.so',
  'libllama-completion-impl.so',
  'libllama-fit-params-impl.so',
  'libllama-perplexity-impl.so',
  'libllama-quantize-impl.so',
  'libllama-server-impl.so',
  'libllama-common.so',
  'libllama-common.so.1',
  'libllama-common.so.1.1.0',
  'libmtmd.so',
  'libmtmd.so.1',
  'libmtmd.so.1.1.0',
  'libggml-rpc.so',
  'ggml-rpc-server',
];

const MACOS_KEEP = [
  'LICENSE',
  'libllama.dylib',
  'libllama.1.dylib',
  'libllama.1.1.0.dylib',
  'libggml.dylib',
  'libggml.1.dylib',
  'libggml.1.1.1.dylib',
  'libggml-base.dylib',
  'libggml-base.1.dylib',
  'libggml-base.1.1.1.dylib',
  'libggml-metal.dylib',
  'libggml-metal.1.dylib',
  'libggml-metal.1.1.1.dylib',
  'libggml-blas.dylib',
  'libggml-blas.1.dylib',
  'libggml-blas.1.1.1.dylib',
  'libggml-cpu.dylib',
  'libggml-cpu.1.dylib',
  'libggml-cpu.1.1.1.dylib',
];
const MACOS_PRUNE = [
  'llama',
  'llama-batched-bench',
  'llama-bench',
  'llama-cli',
  'llama-completion',
  'llama-connect',
  'llama-cvector-generator',
  'llama-export-lora',
  'llama-fit-params',
  'llama-gemma3-cli',
  'llama-gguf-split',
  'llama-imatrix',
  'llama-llava-cli',
  'llama-minicpmv-cli',
  'llama-mtmd-cli',
  'llama-mtmd-debug',
  'llama-perplexity',
  'llama-quantize',
  'llama-qwen2vl-cli',
  'llama-results',
  'llama-server',
  'llama-tokenize',
  'llama-tts',
  'libllama-batched-bench-impl.dylib',
  'libllama-bench-impl.dylib',
  'libllama-cli-impl.dylib',
  'libllama-completion-impl.dylib',
  'libllama-fit-params-impl.dylib',
  'libllama-perplexity-impl.dylib',
  'libllama-quantize-impl.dylib',
  'libllama-server-impl.dylib',
  'libllama-common.dylib',
  'libllama-common.1.dylib',
  'libllama-common.1.1.0.dylib',
  'libmtmd.dylib',
  'libmtmd.1.dylib',
  'libmtmd.1.1.0.dylib',
  'libggml-rpc.dylib',
  'libggml-rpc.1.dylib',
  'libggml-rpc.1.1.1.dylib',
  'ggml-rpc-server',
  'ggml-metal-tuning',
];

/**
 * Shared per-lane prune check: the expected keep/prune sets are the explicit
 * fixtures above, NEVER re-derived from partitionStagedFiles or
 * shouldKeepStagedFile (that would be the predicate under test grading its
 * own homework). Asserts: the fixtures split the listing exactly once; the
 * partition matches the fixtures; the per-file predicate agrees with them.
 */
function expectKeptPruned(
  lane: string,
  listing: string[],
  expected: { keep: string[]; prune: string[] }
) {
  // Fixture sanity first: keep ∪ prune must cover the listing exactly once.
  expect([...expected.keep, ...expected.prune].sort()).toEqual([...listing].sort());
  const { keep, prune } = partitionStagedFiles(listing, lane);
  expect([...keep].sort()).toEqual([...expected.keep].sort());
  expect([...prune].sort()).toEqual([...expected.prune].sort());
  for (const name of expected.keep) {
    expect(shouldKeepStagedFile(name, lane)).toBe(true);
  }
  for (const name of expected.prune) {
    expect(shouldKeepStagedFile(name, lane)).toBe(false);
  }
}

describe('stagedFileStem — library stems per lane (SONAME chains)', () => {
  // The stem is what the allowlist matches on, so every SONAME spelling
  // ffi.rs/runtime.rs resolve must map to the bare stem — and nothing else
  // (CLI names, wrong-extension names) may produce one.
  test('linux: strips .so and trailing version segments', () => {
    expect(stagedFileStem('libllama.so', 'ubuntu-vulkan-x64')).toBe('libllama');
    expect(stagedFileStem('libllama.so.1', 'ubuntu-vulkan-x64')).toBe('libllama');
    expect(stagedFileStem('libllama.so.1.1.0', 'ubuntu-vulkan-x64')).toBe('libllama');
    expect(stagedFileStem('libggml-base.so.1', 'ubuntu-vulkan-x64')).toBe('libggml-base');
    // The arm ISA suffix is underscore-spelled, so "_1" is not a version.
    expect(stagedFileStem('libggml-cpu-armv8.0_1.so', 'ubuntu-vulkan-arm64')).toBe(
      'libggml-cpu-armv8.0_1'
    );
  });

  test('win: strips only .dll', () => {
    expect(stagedFileStem('llama.dll', 'win-vulkan-x64')).toBe('llama');
    expect(stagedFileStem('ggml-cpu-x64.dll', 'win-vulkan-x64')).toBe('ggml-cpu-x64');
    expect(stagedFileStem('libomp.dll', 'win-vulkan-x64')).toBe('libomp');
  });

  test('macos: strips .dylib and the version BEFORE the extension', () => {
    expect(stagedFileStem('libllama.dylib', 'macos-arm64')).toBe('libllama');
    expect(stagedFileStem('libllama.1.1.0.dylib', 'macos-arm64')).toBe('libllama');
    expect(stagedFileStem('libggml-base.1.dylib', 'macos-arm64')).toBe('libggml-base');
  });

  test('non-libraries and wrong-lane extensions yield null', () => {
    expect(stagedFileStem('llama-completion', 'ubuntu-vulkan-x64')).toBeNull();
    expect(stagedFileStem('llama', 'ubuntu-vulkan-arm64')).toBeNull();
    expect(stagedFileStem('LICENSE', 'ubuntu-vulkan-x64')).toBeNull();
    expect(stagedFileStem('llama-cli.exe', 'win-vulkan-x64')).toBeNull();
    expect(stagedFileStem('libllama.so.1x', 'ubuntu-vulkan-x64')).toBeNull();
    // A .so name on win/macos or a .dll/.dylib on linux never yields a stem.
    expect(stagedFileStem('libllama.so.1', 'win-vulkan-x64')).toBeNull();
    expect(stagedFileStem('libllama.so.1', 'macos-arm64')).toBeNull();
    expect(stagedFileStem('llama.dll', 'ubuntu-vulkan-x64')).toBeNull();
    expect(stagedFileStem('libllama.1.dylib', 'ubuntu-vulkan-x64')).toBeNull();
  });
});

describe('prune filter — win-vulkan-x64 (allowlist = the sidecar core)', () => {
  test('the real win listing splits into the 20-file core / 33-file dead weight', () => {
    expectKeptPruned('win-vulkan-x64', WIN_LISTING, { keep: WIN_KEEP, prune: WIN_PRUNE });
  });

  test('libomp.dll and LICENSE-LLVM-OpenMP survive although neither is a ggml module', () => {
    // libomp.dll is imported by the ggml-cpu modules; the license must ship.
    expect(shouldKeepStagedFile('libomp.dll', 'win-vulkan-x64')).toBe(true);
    expect(shouldKeepStagedFile('LICENSE-LLVM-OpenMP', 'win-vulkan-x64')).toBe(true);
  });
});

describe('prune filter — ubuntu-vulkan-x64', () => {
  test('the real linux x64 listing splits into the 25-file core / 37-file dead weight', () => {
    expectKeptPruned('ubuntu-vulkan-x64', UBUNTU_X64_LISTING, {
      keep: UBUNTU_X64_KEEP,
      prune: UBUNTU_X64_PRUNE,
    });
  });

  test('the whole SONAME chain ffi.rs probes (so, so.1, so.1.1.0) is kept', () => {
    for (const core of ['libllama.so', 'libllama.so.1', 'libllama.so.1.1.0']) {
      expect(shouldKeepStagedFile(core, 'ubuntu-vulkan-x64')).toBe(true);
    }
  });
});

describe('prune filter — ubuntu-vulkan-arm64', () => {
  test('the real linux arm64 listing splits into the 19-file core / 37-file dead weight', () => {
    expectKeptPruned('ubuntu-vulkan-arm64', UBUNTU_ARM64_LISTING, {
      keep: UBUNTU_ARM64_KEEP,
      prune: UBUNTU_ARM64_PRUNE,
    });
  });

  test('every arm per-ISA module survives (dropping one loses CPU capability)', () => {
    for (const isa of [
      'libggml-cpu-armv8.0_1.so',
      'libggml-cpu-armv8.2_1.so',
      'libggml-cpu-armv8.2_2.so',
      'libggml-cpu-armv8.2_3.so',
      'libggml-cpu-armv8.6_1.so',
      'libggml-cpu-armv8.6_2.so',
      'libggml-cpu-armv9.2_1.so',
      'libggml-cpu-armv9.2_2.so',
    ]) {
      expect(shouldKeepStagedFile(isa, 'ubuntu-vulkan-arm64')).toBe(true);
    }
  });
});

describe('prune filter — macos-arm64', () => {
  test('the real macos listing splits into the 19-file core / 42-file dead weight', () => {
    expectKeptPruned('macos-arm64', MACOS_LISTING, { keep: MACOS_KEEP, prune: MACOS_PRUNE });
  });

  test('Metal and BLAS GPU modules survive while ggml-metal-tuning (a CLI tool) is pruned', () => {
    // Metal kernels are built into libggml-metal; ggml-metal-tuning is a CLI
    // utility, not a runtime resource.
    expect(shouldKeepStagedFile('libggml-metal.1.1.1.dylib', 'macos-arm64')).toBe(true);
    expect(shouldKeepStagedFile('libggml-blas.dylib', 'macos-arm64')).toBe(true);
    expect(shouldKeepStagedFile('ggml-metal-tuning', 'macos-arm64')).toBe(false);
    // macos-only CLI names the other lanes lack are still dead weight.
    expect(shouldKeepStagedFile('llama-cvector-generator', 'macos-arm64')).toBe(false);
    expect(shouldKeepStagedFile('llama-export-lora', 'macos-arm64')).toBe(false);
  });
});

describe('prune filter — negative guards (never prune a loaded file)', () => {
  // These are the files the sidecar's ffi.rs/runtime.rs actually dlopen or
  // register. A filter bug that dropped one would be a silent CPU/Vulkan
  // registry loss, so each lane pins its GPU module, a ggml-cpu module and
  // the three FFI core libraries as NEVER pruned.
  const NEVER_PRUNED = {
    'ubuntu-vulkan-x64': [
      'libllama.so.1',
      'libggml.so.1',
      'libggml-base.so.1',
      'libggml-vulkan.so',
      'libggml-cpu-x64.so',
    ],
    'ubuntu-vulkan-arm64': [
      'libllama.so.1',
      'libggml.so.1',
      'libggml-base.so.1',
      'libggml-vulkan.so',
      'libggml-cpu-armv8.0_1.so',
    ],
    'win-vulkan-x64': [
      'llama.dll',
      'ggml.dll',
      'ggml-base.dll',
      'ggml-vulkan.dll',
      'ggml-cpu-x64.dll',
      'libomp.dll',
    ],
    'macos-arm64': [
      'libllama.dylib',
      'libggml.dylib',
      'libggml-base.dylib',
      'libggml-metal.dylib',
      'libggml-cpu.dylib',
    ],
  };

  for (const [lane, files] of Object.entries(NEVER_PRUNED)) {
    for (const file of files) {
      test(`${lane}: ${file} is always kept`, () => {
        expect(shouldKeepStagedFile(file, lane)).toBe(true);
      });
    }
  }

  test('a ggml-rpc backend module is deliberately pruned (no RPC device)', () => {
    // Unlike the other ggml-* modules, ggml-rpc is NOT protected: the
    // application never uses the RPC backend, so its absence just means no
    // RPC device registers (ffi.rs CPU + ABI gates still pass).
    expect(shouldKeepStagedFile('libggml-rpc.so', 'ubuntu-vulkan-x64')).toBe(false);
    expect(shouldKeepStagedFile('ggml-rpc.dll', 'win-vulkan-x64')).toBe(false);
    expect(shouldKeepStagedFile('libggml-rpc.1.1.1.dylib', 'macos-arm64')).toBe(false);
  });
});

describe('pruneStagedDirectory — post-extract cleanup on tmp fixtures', () => {
  // Expected deletions/survivors are the explicit WIN_/UBUNTU_X64_PRUNE and
  // WIN_/UBUNTU_X64_KEEP fixtures — not a re-run of partitionStagedFiles.
  test('removes every fixture-pruned file, returns them, and leaves the fixture core intact', () => {
    withTmpDir((dir) => {
      for (const name of WIN_LISTING) fs.writeFileSync(path.join(dir, name), 'x');
      const pruned = pruneStagedDirectory(dir, 'win-vulkan-x64');
      expect([...pruned].sort()).toEqual([...WIN_PRUNE].sort());
      for (const name of WIN_PRUNE) expect(fs.existsSync(path.join(dir, name))).toBe(false);
      for (const name of WIN_KEEP) expect(fs.existsSync(path.join(dir, name))).toBe(true);
    });
  });

  test('is idempotent and tolerant of an already-pruned directory', () => {
    withTmpDir((dir) => {
      for (const name of UBUNTU_X64_LISTING) fs.writeFileSync(path.join(dir, name), 'x');
      const first = pruneStagedDirectory(dir, 'ubuntu-vulkan-x64');
      // Directory-entry order is not a contract — compare sets against the fixture.
      expect([...first].sort()).toEqual([...UBUNTU_X64_PRUNE].sort());
      const second = pruneStagedDirectory(dir, 'ubuntu-vulkan-x64');
      expect(second).toEqual([]);
    });
  });
});
