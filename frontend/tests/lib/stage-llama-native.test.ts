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

describe('requiredFilesFor', () => {
  // Sentinel files checked for staging completeness. Lists are pinned to the
  // actual b12774 archive listings (see script header); extraction keeps the
  // full module set, these are just the files whose absence means "broken".
  test('ubuntu-vulkan-x64 expects the .so chain, Vulkan module, CPU module, CLI and LICENSE', () => {
    expect(requiredFilesFor('ubuntu-vulkan-x64')).toEqual([
      'libllama.so.1',
      'libggml.so.1',
      'libggml-base.so.1',
      'libggml-vulkan.so',
      'libggml-cpu-x64.so',
      'llama-completion',
      'LICENSE',
    ]);
  });

  test('ubuntu-vulkan-arm64 uses the arm baseline CPU module', () => {
    expect(requiredFilesFor('ubuntu-vulkan-arm64')).toEqual([
      'libllama.so.1',
      'libggml.so.1',
      'libggml-base.so.1',
      'libggml-vulkan.so',
      'libggml-cpu-armv8.0_1.so',
      'llama-completion',
      'LICENSE',
    ]);
  });

  test('win-vulkan-x64 uses .dll/.exe names and requires the sourced MIT LICENSE', () => {
    expect(requiredFilesFor('win-vulkan-x64')).toEqual([
      'llama.dll',
      'ggml.dll',
      'ggml-base.dll',
      'ggml-vulkan.dll',
      'ggml-cpu-x64.dll',
      'llama-completion.exe',
      'LICENSE-LLVM-OpenMP',
      'LICENSE',
    ]);
  });

  test('macos-arm64 uses .dylib names with the Metal GPU module', () => {
    expect(requiredFilesFor('macos-arm64')).toEqual([
      'libllama.dylib',
      'libggml.dylib',
      'libggml-base.dylib',
      'libggml-metal.dylib',
      'libggml-cpu.dylib',
      'llama-completion',
      'LICENSE',
    ]);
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
