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
 *   - Only the modules the sidecar actually loads are kept (ticket 12):
 *     libllama / ggml / ggml-base (all naming variants), every per-ISA
 *     libggml-cpu-* / ggml-cpu-*.dll module, the lane's GPU module
 *     (libggml-vulkan / ggml-vulkan.dll / libggml-metal, plus libggml-blas on
 *     macOS), the OpenMP runtime (libomp.dll on win) and the licenses. The
 *     post-extract pruneStagedDirectory() step removes everything else — the
 *     CLI binaries (llama-cli/llama-server/llama-completion/... and their
 *     *-impl libraries), llama-common, mtmd (vision) and ggml-rpc — none of
 *     which the FFI layer loads. See shouldKeepStagedFile() for the allowlist.
 *     The full official archive is still downloaded and SHA-256-pinned; only
 *     the extracted tree is pruned, so the staged catalog carries 28.3-37.1
 *     MB less per lane (uncompressed, measured: win 37.1, linux x64 30.8,
 *     linux arm64 28.3, macos 29.9 MB — ticket 12 Answer table). Staged-
 *     runtime sanity is the gated black-box smoke
 *     llama-helper/tests/protocol_smoke.rs (ping/prepare/generate/fallback),
 *     not the removed llama-completion --version.
 *   - License: a single flat LICENSE file at the archive root (there is no
 *     licenses/ directory). Exception: the win .zip ships no MIT LICENSE at
 *     all, only LICENSE-LLVM-OpenMP — this script sources the MIT text
 *     itself for the win lane (MIT_LICENSE_URL below, hash-pinned), so the
 *     staged directory is complete for the bundler on every lane.
 *
 * Linux host dependencies (ticket 01): libgomp1 is required; libvulkan1 +
 * GPU ICD only for the Vulkan path (without it the runtime silently falls
 * back to CPU). libssl.so.3/libcrypto.so.3 (openssl 3) were only needed by
 * libllama-common — the CLI-only dependency is gone with the ticket-12 prune.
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

// The win-vulkan zip ships LICENSE-LLVM-OpenMP but not the MIT LICENSE
// (upstream packaging quirk), so the win lane sources the MIT text from the
// pinned v1.1.0 tag, hash-pinned like the runtime archives. One pin, used by
// this script on every Windows staging — CI no longer duplicates it.
export const MIT_LICENSE_URL = 'https://raw.githubusercontent.com/ggml-org/llama.cpp/v1.1.0/LICENSE';
export const MIT_LICENSE_SHA256 =
  '94f29bbed6a22c35b992c5c6ebf0e7c92f13b836b90f36f461c9cf2f0f1d010d';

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
// complete AFTER the ticket-12 prune (see shouldKeepStagedFile). Pinned to
// the actual b12774 archive listings: the FFI core the sidecar loads, the
// lane's GPU module, one representative CPU module and the licenses. The CLI
// binaries, *-impl libraries, llama-common, mtmd and ggml-rpc are pruned and
// deliberately NOT required. Note: the win .zip ships no MIT LICENSE (only
// LICENSE-LLVM-OpenMP) — upstream packaging quirk, see the script header.
const REQUIRED_FILES = {
  'ubuntu-vulkan-x64': [
    'libllama.so.1',
    'libggml.so.1',
    'libggml-base.so.1',
    'libggml-vulkan.so',
    'libggml-cpu-x64.so',
    'LICENSE',
  ],
  'ubuntu-vulkan-arm64': [
    'libllama.so.1',
    'libggml.so.1',
    'libggml-base.so.1',
    'libggml-vulkan.so',
    'libggml-cpu-armv8.0_1.so',
    'LICENSE',
  ],
  // Includes libomp.dll (the LLVM OpenMP runtime the ggml CPU modules load)
  // and LICENSE: upstream ships no MIT LICENSE for this lane (only
  // LICENSE-LLVM-OpenMP), so the staging path sources it via
  // installMitLicense() — completeness (isStagedComplete/verify) treats both
  // as mandatory either way.
  'win-vulkan-x64': [
    'llama.dll',
    'ggml.dll',
    'ggml-base.dll',
    'ggml-vulkan.dll',
    'ggml-cpu-x64.dll',
    'libomp.dll',
    'LICENSE-LLVM-OpenMP',
    'LICENSE',
  ],
  'macos-arm64': [
    'libllama.dylib',
    'libggml.dylib',
    'libggml-base.dylib',
    'libggml-metal.dylib',
    'libggml-cpu.dylib',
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

// ---------------------------------------------------------------------------
// Ticket 12 — the prune filter.
//
// The official archives ship the FULL llama.cpp module set, but the
// llama-helper sidecar (llama-helper/src/ffi.rs, runtime.rs) dlopens only:
//   - the FFI core: libllama, libggml, libggml-base (all naming variants,
//     including the SONAME chains libllama.so.1 / libllama.so.1.1.0 etc.);
//   - every ggml backend module the registry may load: all per-ISA
//     ggml-cpu-* modules (the macos lane spells it plain ggml-cpu) and the
//     lane's GPU modules — Vulkan on win/linux, Metal + BLAS on macOS;
//   - libomp.dll on the win lane (the OpenMP runtime the CPU modules
//     import), plus the license files.
// Everything else is dead weight for the installer: the CLI executables,
// their *-impl libraries, llama-common (CLI-only), mtmd (vision) and
// ggml-rpc (the application never uses the RPC backend; its absence just
// means no RPC device registers). The predicate below is an ALLOWLIST: only
// stems in the protected sets survive, so a fnmatch-style glob overlap can
// never drop a ggml backend module — and ggml-rpc is deliberately absent
// from the protected set even though it is a ggml module.
// ---------------------------------------------------------------------------

/**
 * The file stem with the lane's library extension and any version segments
 * stripped, or null when `name` is not a library for this lane. The naming
 * differs per OS and must cover every variant runtime.rs/ffi.rs resolve:
 *   - win:    `llama.dll`, `ggml-cpu-x64.dll` → `llama`, `ggml-cpu-x64`
 *   - macos:  `libllama.1.1.0.dylib`, `libggml-base.dylib` → version sits
 *             BEFORE the extension → `libllama`, `libggml-base`
 *   - linux:  `libllama.so.1`, `libllama.so.1.1.0`, `libggml-base.so.1` →
 *             version sits AFTER the `.so` → `libllama`, `libggml-base`
 * CLI executables (llama-completion, llama-cli, …) carry none of these
 * extensions, so they return null and are never kept.
 */
export function stagedFileStem(name, lane) {
  if (lane.startsWith('win-')) {
    return name.endsWith('.dll') ? name.slice(0, -'.dll'.length) : null;
  }
  if (lane.startsWith('macos')) {
    if (!name.endsWith('.dylib')) return null;
    return name.slice(0, -'.dylib'.length).replace(/(\.\d+)+$/, '');
  }
  const match = /^(.*?)\.so(?:\.\d+)*$/.exec(name);
  return match ? match[1] : null;
}

/** The FFI core stems ffi.rs resolves through runtime.rs preload_order. */
const CORE_LIBRARY_STEMS = new Set(['llama', 'ggml', 'ggml-base']);

/**
 * The ggml backend module stems `ggml_backend_load_all_from_path` loads and
 * that must therefore survive (their absence = a silent CPU/GPU registry
 * loss). ggml-rpc is NOT protected: the app never uses the RPC backend.
 */
function isGgmlBackendModuleStem(stem, lane) {
  if (stem.startsWith('ggml-cpu')) return true;
  if (lane.startsWith('macos')) return stem === 'ggml-metal' || stem === 'ggml-blas';
  return stem === 'ggml-vulkan';
}

/** Non-library names that always survive the prune. */
const ALWAYS_KEEP_NAMES = new Set(['LICENSE', 'LICENSE-LLVM-OpenMP', STAMP_FILE]);

/** True when `name` must survive the ticket-12 prune in `lane`. */
export function shouldKeepStagedFile(name, lane) {
  if (ALWAYS_KEEP_NAMES.has(name)) return true;
  // libomp.dll is not a ggml module but the CPU modules import it.
  if (lane.startsWith('win-') && name === 'libomp.dll') return true;
  const stem = stagedFileStem(name, lane);
  if (stem === null) return false;
  // Archives name libraries `libggml-…` on unix and `ggml-…` on win;
  // normalize so both spellings hit the same protected stem set.
  const bare = stem.startsWith('lib') ? stem.slice(3) : stem;
  return CORE_LIBRARY_STEMS.has(bare) || isGgmlBackendModuleStem(bare, lane);
}

/** Partition a staged directory listing into {keep, prune} for a lane. */
export function partitionStagedFiles(names, lane) {
  const keep = [];
  const prune = [];
  for (const name of names) {
    (shouldKeepStagedFile(name, lane) ? keep : prune).push(name);
  }
  return { keep, prune };
}

/**
 * Post-extract cleanup (ticket 12): remove every file in the staging
 * directory the sidecar never loads. Returns the pruned names; idempotent
 * (a second run prunes nothing). The full archive is still downloaded and
 * SHA-256-verified — only the extracted tree is pruned.
 */
export function pruneStagedDirectory(dir, lane) {
  const { prune } = partitionStagedFiles(fs.readdirSync(dir), lane);
  for (const name of prune) {
    // recursive:true — pruneStagedDirectory runs right after tar extraction,
    // so a stray subdirectory must not crash the staging path.
    fs.rmSync(path.join(dir, name), { force: true, recursive: true });
  }
  return prune;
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

async function downloadToFile(url, destFile) {
  const res = await getWithRedirects(url);
  await new Promise((resolve, reject) => {
    const out = createWriteStream(destFile);
    res.on('error', (err) => {
      out.destroy();
      reject(err);
    });
    out.on('error', reject);
    out.on('close', resolve);
    res.pipe(out);
  });
}

/** The win lane has no MIT LICENSE in the archive and needs the fetched one. */
export function mitLicenseNeededFor(lane) {
  return lane.startsWith('win-');
}

/**
 * Install a downloaded MIT LICENSE into the staging directory: hash-checked
 * against the pin, fail-closed like verifyHashOrThrow — on mismatch the
 * partial download is deleted and the error carries both digests. The
 * staging directory stays unstamped, so the next run re-stages from scratch.
 */
export async function installMitLicense(licenseFile, dir, expectedSha = MIT_LICENSE_SHA256) {
  const actual = await sha256File(licenseFile);
  if (!shaMatches(actual, expectedSha)) {
    fs.rmSync(licenseFile, { force: true });
    throw new Error(
      `SHA-256 mismatch for the llama.cpp MIT LICENSE:\n` +
        `  expected: ${expectedSha}\n` +
        `  actual:   ${actual}\n` +
        `Partial download deleted.`
    );
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(licenseFile, path.join(dir, 'LICENSE'));
  return actual;
}

/** Sync SHA-256 (hex) of a file — for the --verify path. */
export function sha256FileSync(filePath) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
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

  // What the ARCHIVE must provide: for the win lane the MIT LICENSE is not
  // in the zip — the script sources it afterwards (installMitLicense), so it
  // is excluded from this pre-install check; isStagedComplete/verify still
  // require it, and the stamp is written only after the license lands.
  const archiveProvided = requiredFilesFor(lane).filter(
    (rel) => !(mitLicenseNeededFor(lane) && rel === 'LICENSE')
  );
  const missing = archiveProvided.filter((rel) => !fs.existsSync(path.join(dir, rel)));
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
    // Self-heal catalogs staged before the ticket-12 prune: the stamp cannot
    // tell a full catalog from a pruned one (both carry every sentinel), so
    // re-run the idempotent cleanup before declaring the dir complete.
    const leftover = pruneStagedDirectory(dir, lane);
    if (leftover.length > 0) {
      console.log(
        `Pruned ${leftover.length} files a pre-ticket-12 staging left behind (${lane}).`
      );
    }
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
    if (mitLicenseNeededFor(lane)) {
      const licenseFile = path.join(tmpRoot, 'llama.cpp-LICENSE');
      console.log(`Downloading ${MIT_LICENSE_URL}`);
      await downloadToFile(MIT_LICENSE_URL, licenseFile);
      const licenseSha = await installMitLicense(licenseFile, dir);
      console.log(`MIT LICENSE staged (SHA-256 verified: ${licenseSha})`);
    }
    // Ticket 12: drop everything the sidecar never loads (CLI binaries,
    // *-impl libraries, llama-common, mtmd, ggml-rpc) so the installer
    // carries only the modules ffi.rs/runtime.rs actually dlopen.
    const pruned = pruneStagedDirectory(dir, lane);
    console.log(
      `Pruned ${pruned.length} unneeded files from the staged runtime (${lane}).`
    );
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
  if (mitLicenseNeededFor(lane)) {
    const actual = sha256FileSync(path.join(dir, 'LICENSE'));
    if (!shaMatches(actual, MIT_LICENSE_SHA256)) {
      console.error(
        `Staged MIT LICENSE hash mismatch:\n  expected: ${MIT_LICENSE_SHA256}\n  actual:   ${actual}`
      );
      process.exit(1);
    }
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
