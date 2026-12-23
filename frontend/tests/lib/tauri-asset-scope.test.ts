import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';

// Guard for the meeting-audio-player asset scope (spec .scratch/meeting-audio-player):
// an unknown `$VARIABLE` in assetProtocol.scope does not fail the build — Tauri
// resolves it to a path that matches nothing, so playback just dies at runtime
// with "asset protocol not configured to allow the path". Pin the variable
// names against the set Tauri actually supports (tauri-utils Protocol Scope
// docs) so typos like the original `$MUSIC`/`$MOVIES` are caught in CI.
const TAURI_SCOPE_VARIABLES = new Set([
  '$AUDIO',
  '$CACHE',
  '$CONFIG',
  '$DATA',
  '$LOCALDATA',
  '$DESKTOP',
  '$DOCUMENT',
  '$DOWNLOAD',
  '$EXE',
  '$FONT',
  '$HOME',
  '$PICTURE',
  '$PUBLIC',
  '$RUNTIME',
  '$TEMPLATE',
  '$VIDEO',
  '$RESOURCE',
  '$TEMP',
  '$APPCONFIG',
  '$APPDATA',
  '$APPLOCALDATA',
  '$APPCACHE',
  '$APPLOG',
]);

function readScope(): string[] {
  const config = JSON.parse(
    readFileSync(new URL('../../src-tauri/tauri.conf.json', import.meta.url), 'utf8'),
  );
  return config.app.security.assetProtocol.scope as string[];
}

describe('tauri.conf.json assetProtocol scope', () => {
  it('only uses $VARIABLES Tauri can resolve', () => {
    for (const pattern of readScope()) {
      if (!pattern.startsWith('$')) continue;
      const variable = pattern.slice(0, pattern.indexOf('/') === -1 ? undefined : pattern.indexOf('/'));
      expect(TAURI_SCOPE_VARIABLES.has(variable)).toBe(true);
    }
  });

  it('covers the platform-default recordings folders per platform', () => {
    // get_default_recordings_folder(): Windows dirs::audio_dir() -> $AUDIO,
    // macOS dirs::video_dir() -> $VIDEO, Linux dirs::document_dir() ->
    // $DOCUMENT, each + samobranka-recordings, recursively.
    const scope = readScope();
    expect(scope).toContain('$DOCUMENT/samobranka-recordings/**');
    expect(scope).toContain('$AUDIO/samobranka-recordings/**');
    expect(scope).toContain('$VIDEO/samobranka-recordings/**');
  });

  it('media CSP allows the asset schemes used by convertFileSrc', () => {
    const config = JSON.parse(
      readFileSync(new URL('../../src-tauri/tauri.conf.json', import.meta.url), 'utf8'),
    );
    const mediaSrc = config.app.security.csp['media-src'] as string;
    expect(mediaSrc).toContain("'self'");
    expect(mediaSrc).toContain('asset:');
    expect(mediaSrc).toContain('http://asset.localhost');
  });
});
