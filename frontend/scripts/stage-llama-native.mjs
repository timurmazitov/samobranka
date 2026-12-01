#!/usr/bin/env node
/**
 * Stage the llama.cpp native runtime for the llama-helper summary sidecar.
 *
 * Downloads the release archive for the current platform/arch lane from
 * https://github.com/ggml-org/llama.cpp/releases (nightly tag b12774, the
 * build pinned by release v1.1.0), verifies its SHA-256 against the pin
 * below, and extracts it into frontend/src-tauri/llama-runtime/ (gitignored).
 *
 * Usage:
 *   node scripts/stage-llama-native.mjs            # stage (idempotent)
 *   node scripts/stage-llama-native.mjs --verify   # assert staged files
 *
 * Lanes (asset names follow upstream's llama-<tag>-bin-<lane>.<ext> scheme):
 *   ubuntu-vulkan-x64, ubuntu-vulkan-arm64, win-vulkan-x64 (all .tar.gz,
 *   except win which is .zip), macos-arm64 (Metal). Only Node built-ins are
 *   used; runs on Node >= 20 and Bun. Extraction uses the system `tar`
 *   (GNU/BSD tar on Linux/macOS, the bsdtar shipped with Windows 10+ —
 *   bsdtar also unpacks the .zip lane, so no extra dependency is needed).
 *
 * Archive layout (verified against the b12774 assets):
 *   - The .tar.gz lanes wrap everything in a single llama-b12774/ top-level
 *     directory; extraction strips that one component so the modules land
 *     flat in the staging directory.
 *   - The win .zip is FLAT (files at the archive root) — stripping a
 *     component there would delete the file names, so no strip is applied.
 *   - The full module set is kept: libllama*, libggml*, every per-ISA
 *     libggml-cpu-* module, the lane's GPU module (libggml-vulkan /
 *     ggml-vulkan.dll / libggml-metal), the impl libraries and the CLI
 *     binaries. Binaries are kept deliberately (same "keep everything"
 *     policy as the transcribe.cpp staging): llama-completion --version is
 *     the documented smoke check for the staged runtime.
 *   - License: a single flat LICENSE file at the archive root (there is no
 *     licenses/ directory). Exception: the win .zip ships no MIT LICENSE at
 *     all, only LICENSE-LLVM-OpenMP — Windows packaging must source the
 *     llama.cpp MIT license text separately.
 *
 * Linux host dependencies (ticket 01): libgomp1 is required; libvulkan1 +
 * GPU ICD only for the Vulkan path (without it the runtime silently falls
 * back to CPU). libllama-common (used by the CLI binaries, not by the FFI
 * lib) additionally needs libssl.so.3/libcrypto.so.3 (openssl 3).
 *
 * Upgrading llama.cpp: bump LLAMA_CPP_VERSION, LLAMA_CPP_TAG and every
 * lane's sha256 in one coordinated change (digests come from the `digest`
 * field of each asset in the GitHub Releases API; there is no sha256 file
 * in the release).
 */

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const LLAMA_CPP_VERSION = '1.1.0';
export const LLAMA_CPP_TAG = 'b12774';

// SHA-256 of each lane's release archive, taken from the `digest` field of
// the GitHub Releases API for tag b12774 and cross-checked by downloading
// every lane at staging-script development time (all four matched).
export const LANE_SHA256 = {
  'ubuntu-vulkan-x64': '75b7044df1232bd5bc78ffc753f14a5a44d9f3b5c67228b6103705c57084d02d',
  'ubuntu-vulkan-arm64': 'e5023727501802ee7692396cf2a018790bb2f0acf989d8c8964bb44ea2b25c7b',
  'win-vulkan-x64': 'd29a16265d26ef7598209caaf1a544cbfa6abe2858c24b0ce4ae6bff87a76f22',
  'macos-arm64': '70311c4751ed3221e63f47769327dd088d7400f76dcfb81c66ec843db165814d',
};

const RELEASE_BASE_URL = 'https://github.com/ggml-org/llama.cpp/releases/download';

const STAMP_FILE = '.staged';

/** Map Node platform/arch to a release lane, or null when unsupported. */
export function resolveLane(platform, arch) {
  switch (`${platform}/${arch}`) {
    case 'linux/x64':
      return 'ubuntu-vulkan-x64';
    case 'linux/arm64':
      return 'ubuntu-vulkan-arm64';
    case 'win32/x64':
      return 'win-vulkan-x64';
    case 'darwin/arm64':
      return 'macos-arm64';
    default:
      return null;
  }
}

export function archiveNameFor(lane) {
  const ext = lane.startsWith('win-') ? '.zip' : '.tar.gz';
  return `llama-${LLAMA_CPP_TAG}-bin-${lane}${ext}`;
}

export function downloadUrlFor(lane) {
  return `${RELEASE_BASE_URL}/${LLAMA_CPP_TAG}/${archiveNameFor(lane)}`;
}

/** Compare a hex SHA-256 digest with the lane pin (case-insensitive). */
export function shaMatches(actual, expected) {
  return (
    typeof actual === 'string' &&
    typeof expected === 'string' &&
    actual.toLowerCase() === expected.toLowerCase()
  );
}

/**
 * tar arguments for an archive, chosen by extension. The .tar.gz lanes have
 * a single llama-<tag>/ top-level directory (strip it); the win .zip is flat,
 * so strip nothing. bsdtar (Windows 10+ `tar.exe`) auto-detects zip on `-xf`.
 */
export function tarArgsFor(archiveName, destDir) {
  const isZip = archiveName.endsWith('.zip');
  return [
    isZip ? '-xf' : '-xzf',
    archiveName,
    '--strip-components',
    isZip ? '0' : '1',
    '-C',
    destDir,
  ];
}

// Sentinel files that must exist for the staging directory to count as
// complete. Pinned to the actual b12774 archive listings. Extraction keeps
// the FULL module set (all per-ISA libggml-cpu-* modules, impl libraries,
// every CLI binary); this list is only the completeness check. Note: the
// win .zip ships no MIT LICENSE (only LICENSE-LLVM-OpenMP) — upstream
// packaging quirk, see the script header.
const REQUIRED_FILES = {
  'ubuntu-vulkan-x64': [
    'libllama.so.1',
    'libggml.so.1',
    'libggml-base.so.1',
    'libggml-vulkan.so',
    'libggml-cpu-x64.so',
    'llama-completion',
    'LICENSE',
  ],
  'ubuntu-vulkan-arm64': [
    'libllama.so.1',
    'libggml.so.1',
    'libggml-base.so.1',
    'libggml-vulkan.so',
    'libggml-cpu-armv8.0_1.so',
    'llama-completion',
    'LICENSE',
  ],
  'win-vulkan-x64': [
    'llama.dll',
    'ggml.dll',
    'ggml-base.dll',
    'ggml-vulkan.dll',
    'ggml-cpu-x64.dll',
    'llama-completion.exe',
    'LICENSE-LLVM-OpenMP',
  ],
  'macos-arm64': [
    'libllama.dylib',
    'libggml.dylib',
    'libggml-base.dylib',
    'libggml-metal.dylib',
    'libggml-cpu.dylib',
    'llama-completion',
    'LICENSE',
  ],
};

/** Files that must exist for the staging directory to count as complete. */
export function requiredFilesFor(lane) {
  const files = REQUIRED_FILES[lane];
  if (!files) {
    throw new Error(`No required-file list for unknown lane: ${lane}`);
  }
  return [...files];
}

/** Streaming SHA-256 of a file, hex-encoded. */
export async function sha256File(filePath) {
  const hash = createHash('sha256');
  await new Promise((resolve, reject) => {
    const input = fs.createReadStream(filePath);
    input.on('data', (chunk) => hash.update(chunk));
    input.on('error', reject);
    input.on('end', resolve);
  });
  return hash.digest('hex');
}

/**
 * Fail-closed hash check for a downloaded archive: on mismatch the partial
 * download is deleted and an error with both digests is thrown.
 */
export function verifyHashOrThrow(filePath, actualSha, expectedSha) {
  if (!shaMatches(actualSha, expectedSha)) {
    fs.rmSync(filePath, { force: true });
    throw new Error(
      `SHA-256 mismatch for ${path.basename(filePath)}:\n` +
        `  expected: ${expectedSha}\n` +
        `  actual:   ${actualSha}\n` +
        `Partial download deleted.`
    );
  }
}

export function stagingDir(rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')) {
  return path.join(rootDir, 'src-tauri', 'llama-runtime');
}

function readStamp(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, STAMP_FILE), 'utf8'));
  } catch {
    return null;
  }
}

/** Record tag+lane+sha of a completed staging run (skip marker). */
export function writeStamp(dir, lane, sha256) {
  fs.writeFileSync(
    path.join(dir, STAMP_FILE),
    JSON.stringify({ version: LLAMA_CPP_VERSION, tag: LLAMA_CPP_TAG, lane, sha256 }, null, 2) + '\n'
  );
}

/** True when the dir holds a complete staging for this lane and pin. */
export function isStagedComplete(dir, lane) {
  for (const rel of requiredFilesFor(lane)) {
    if (!fs.existsSync(path.join(dir, rel))) return false;
  }
  const stamp = readStamp(dir);
  return Boolean(
    stamp &&
      stamp.version === LLAMA_CPP_VERSION &&
      stamp.tag === LLAMA_CPP_TAG &&
      stamp.lane === lane &&
      shaMatches(stamp.sha256, LANE_SHA256[lane])
  );
}

function getWithRedirects(url, redirectsLeft = 10) {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('http://') ? http : https;
    const req = client.get(
      url,
      { headers: { 'User-Agent': 'Samobranka/stage-llama-native' } },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error(`Too many redirects fetching ${url}`));
            return;
          }
          resolve(getWithRedirects(new URL(res.headers.location, url).toString(), redirectsLeft - 1));
          return;
        }
        if (status !== 200) {
          res.resume();
          reject(new Error(`HTTP ${status} fetching ${url}`));
          return;
        }
        resolve(res);
      }
    );
    req.on('error', reject);
    req.setTimeout(120_000, () => req.destroy(new Error(`Timeout fetching ${url}`)));
  });
}

async function downloadArchive(url, expectedSha, destFile) {
  const res = await getWithRedirects(url);
  const hash = createHash('sha256');
  await new Promise((resolve, reject) => {
    const out = createWriteStream(destFile);
    res.on('data', (chunk) => hash.update(chunk));
    res.on('error', (err) => {
      out.destroy();
      reject(err);
    });
    out.on('error', reject);
    out.on('close', resolve);
    res.pipe(out);
  });
  const actual = hash.digest('hex');
  verifyHashOrThrow(destFile, actual, expectedSha);
  return actual;
}

function runTar(args) {
  const result = spawnSync('tar', args, { stdio: 'inherit' });
  if (result.error) {
    throw new Error(`Failed to run tar (${result.error.message}). Is tar available on PATH?`);
  }
  if (result.status !== 0) {
    throw new Error(`tar exited with code ${result.status} for args: ${args.join(' ')}`);
  }
}

function extractArchive(archiveFile, dir, lane) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  runTar(tarArgsFor(archiveFile, dir));

  const missing = requiredFilesFor(lane).filter((rel) => !fs.existsSync(path.join(dir, rel)));
  if (missing.length > 0) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw new Error(
      `Archive for ${lane} did not contain the expected runtime files:\n  ${missing.join('\n  ')}`
    );
  }
}

function currentLaneOrExit() {
  const lane = resolveLane(os.platform(), os.arch());
  if (!lane) {
    console.error(
      `stage-llama-native: unsupported platform ${os.platform()}/${os.arch()}. ` +
        `Supported lanes: ${Object.keys(LANE_SHA256).join(', ')}.`
    );
    process.exit(1);
  }
  return lane;
}

export async function stage() {
  const lane = currentLaneOrExit();
  const expectedSha = LANE_SHA256[lane];
  const dir = stagingDir();

  if (isStagedComplete(dir, lane)) {
    console.log(
      `llama.cpp ${LLAMA_CPP_VERSION} (${LLAMA_CPP_TAG}, ${lane}) already staged at ${dir} — skipping.`
    );
    return;
  }

  console.log(`Staging llama.cpp ${LLAMA_CPP_VERSION} (${LLAMA_CPP_TAG}) lane ${lane}...`);
  const url = downloadUrlFor(lane);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-'));
  const archiveFile = path.join(tmpRoot, archiveNameFor(lane));
  try {
    console.log(`Downloading ${url}`);
    const actual = await downloadArchive(url, expectedSha, archiveFile);
    console.log(`SHA-256 verified: ${actual}`);
    extractArchive(archiveFile, dir, lane);
    writeStamp(dir, lane, actual);
    console.log(`Staged to ${dir}`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

export function verify() {
  const lane = currentLaneOrExit();
  const dir = stagingDir();
  const missing = requiredFilesFor(lane)
    .map((rel) => path.join(dir, rel))
    .filter((p) => !fs.existsSync(p));
  if (missing.length > 0) {
    console.error('Missing staged llama.cpp runtime files:');
    for (const p of missing) console.error(`  ${p}`);
    console.error('Run: node scripts/stage-llama-native.mjs');
    process.exit(1);
  }
  if (!isStagedComplete(dir, lane)) {
    console.error(
      `Staging stamp in ${dir} does not match the ${LLAMA_CPP_VERSION} (${LLAMA_CPP_TAG}) pin for ${lane}.`
    );
    process.exit(1);
  }
  console.log(`llama.cpp runtime OK (${lane}) at ${dir}`);
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  if (process.argv[2] === '--verify') {
    verify();
  } else {
    stage().catch((err) => {
      console.error(`stage-llama-native: ${err.message}`);
      process.exit(1);
    });
  }
}
