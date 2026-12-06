#ifndef TRACK_ANALYZER_H
#define TRACK_ANALYZER_H

/*
 * Analyze a local audio file (or .cue sheet subsong) via headless ffmpeg pipe
 * using exact verbatim foo-webview-default-theme v0.4.0 algorithms:
 *   - Exact Ls/Is TT Dynamic Range (DR)
 *   - Exact Ts/Ds ITU-R BS.1770-4 Integrated LUFS
 *   - Exact wo/Do/xo DP Beat Tracker + [3/4, 4/3, 2/3, 3/2] harmonic disambiguation BPM & beats[]
 *   - 640-bucket full-track 3-band waveform (low / mid / high / rms)
 *
 * Results are cached on disk under %LOCALAPPDATA%\ImmersiveHudCache\<trackId>.json.
 * Returns a malloc'd UTF-8 JSON string (caller must free()), or NULL on fatal error.
 */
char *track_analyze_json(const char *path_utf8, int subsong, const char *track_id);

#endif /* TRACK_ANALYZER_H */
