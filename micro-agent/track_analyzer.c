/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * TT-DR, BS.1770-4 LUFS, and DP beat-tracker formulas adapted from
 * NereaFantasia/foo-webview-default-theme v0.4.0 (AGPL-3.0-only).
 * Implemented in pure Win32 C & modified 2026-12 for Wallpaper Engine offline analysis companion.
 *
 * track_analyzer.c — Pure Win32 C whole-track & .cue subsong audio analyzer
 * Zero Python / Zero external scripts: spawns ffmpeg.exe via CreateProcessW(CREATE_NO_WINDOW)
 * and streams decoded stereo float32 PCM @ 44100 Hz straight through an anonymous pipe.
 */

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <ctype.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "track_analyzer.h"

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

#define AN_SR        44100
#define WF_BUCKETS   640
#define FINE_MAX     48000 /* up to 80 min @ 10Hz fine bins for exact duration-free rebinning */
#define ONSET_HZ     100   /* 441 samples/frame @ 44100 Hz */
#define ONSET_HOP    (AN_SR / ONSET_HZ)
#define ONSET_MAX    120000 /* cap BPM DP beat tracking at first 20 min to avoid stalls on huge whole-track files */

/* ---------- Biquad helpers ---------- */
typedef struct {
    double b0, b1, b2, a1, a2, z1, z2;
} AnBiquad;

static inline double an_bq_step(AnBiquad *q, double x) {
    double y = q->b0 * x + q->z1;
    double z1 = q->b1 * x - q->a1 * y + q->z2;
    double z2 = q->b2 * x - q->a2 * y;
    q->z1 = (fabs(z1) < 1e-25) ? 0.0 : z1;
    q->z2 = (fabs(z2) < 1e-25) ? 0.0 : z2;
    return y;
}

static void an_build_kw(double fs, AnBiquad *s1, AnBiquad *s2) {
    memset(s1, 0, sizeof(*s1));
    memset(s2, 0, sizeof(*s2));
    double k1 = tan(M_PI * 1681.974450955533 / fs);
    double q1 = 0.7071752369554196;
    double vh = pow(10.0, 3.999843853973347 / 20.0);
    double vb = pow(vh, 0.4996667741545416);
    double a0 = 1.0 + k1 / q1 + k1 * k1;
    s1->b0 = (vh + vb * k1 / q1 + k1 * k1) / a0;
    s1->b1 = 2.0 * (k1 * k1 - vh) / a0;
    s1->b2 = (vh - vb * k1 / q1 + k1 * k1) / a0;
    s1->a1 = 2.0 * (k1 * k1 - 1.0) / a0;
    s1->a2 = (1.0 - k1 / q1 + k1 * k1) / a0;

    double k2 = tan(M_PI * 38.13547087602444 / fs);
    double q2 = 0.5003270373238773;
    double a0_2 = 1.0 + k2 / q2 + k2 * k2;
    s2->b0 = 1.0 / a0_2;
    s2->b1 = -2.0 / a0_2;
    s2->b2 = 1.0 / a0_2;
    s2->a1 = 2.0 * (k2 * k2 - 1.0) / a0_2;
    s2->a2 = (1.0 - k2 / q2 + k2 * k2) / a0_2;
}

static void an_build_lowpass(double fs, double fc, AnBiquad *q) {
    memset(q, 0, sizeof(*q));
    double k = tan(M_PI * fc / fs);
    double norm = 1.0 / (1.0 + M_SQRT2 * k + k * k);
    q->b0 = k * k * norm;
    q->b1 = 2.0 * q->b0;
    q->b2 = q->b0;
    q->a1 = 2.0 * (k * k - 1.0) * norm;
    q->a2 = (1.0 - M_SQRT2 * k + k * k) * norm;
}

static void an_build_highpass(double fs, double fc, AnBiquad *q) {
    memset(q, 0, sizeof(*q));
    double k = tan(M_PI * fc / fs);
    double norm = 1.0 / (1.0 + M_SQRT2 * k + k * k);
    q->b0 = norm;
    q->b1 = -2.0 * norm;
    q->b2 = norm;
    q->a1 = 2.0 * (k * k - 1.0) * norm;
    q->a2 = (1.0 - M_SQRT2 * k + k * k) * norm;
}

/* ---------- UTF-8 / Wide conversion & Cache helpers ---------- */
static wchar_t *utf8_to_wide(const char *s) {
    if (!s) return NULL;
    int len = MultiByteToWideChar(CP_UTF8, 0, s, -1, NULL, 0);
    if (len <= 0) return NULL;
    wchar_t *w = (wchar_t *)malloc((size_t)len * sizeof(wchar_t));
    if (w) MultiByteToWideChar(CP_UTF8, 0, s, -1, w, len);
    return w;
}

static void get_cache_file_w(const char *track_id, wchar_t *out_path, size_t cap) {
    wchar_t base[MAX_PATH];
    DWORD n = GetEnvironmentVariableW(L"LOCALAPPDATA", base, MAX_PATH - 64);
    if (n == 0 || n >= MAX_PATH - 64) {
        GetTempPathW(MAX_PATH - 64, base);
    }
    wchar_t dir[MAX_PATH];
    _snwprintf(dir, MAX_PATH, L"%ls\\ImmersiveHudCache", base);
    CreateDirectoryW(dir, NULL);

    wchar_t safe_id[128];
    size_t j = 0;
    for (size_t i = 0; track_id && track_id[i] && j + 1 < 120; i++) {
        unsigned char c = (unsigned char)track_id[i];
        if (isalnum(c) || c == '_' || c == '-') safe_id[j++] = (wchar_t)c;
        else safe_id[j++] = L'_';
    }
    if (j == 0) { wcscpy(safe_id, L"track"); }
    else safe_id[j] = L'\0';
    _snwprintf(out_path, cap, L"%ls\\%ls_v5.json", dir, safe_id);
}

static char *read_file_all_w(const wchar_t *path, size_t *out_len) {
    HANDLE h = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (h == INVALID_HANDLE_VALUE) return NULL;
    LARGE_INTEGER sz;
    if (!GetFileSizeEx(h, &sz) || sz.QuadPart <= 0 || sz.QuadPart > 8 * 1024 * 1024) {
        CloseHandle(h);
        return NULL;
    }
    size_t len = (size_t)sz.QuadPart;
    char *buf = (char *)malloc(len + 1);
    if (!buf) { CloseHandle(h); return NULL; }
    DWORD got = 0;
    BOOL ok = ReadFile(h, buf, (DWORD)len, &got, NULL);
    CloseHandle(h);
    if (!ok || got == 0) { free(buf); return NULL; }
    buf[got] = '\0';
    if (out_len) *out_len = (size_t)got;
    return buf;
}

static void write_file_all_w(const wchar_t *path, const char *data, size_t len) {
    HANDLE h = CreateFileW(path, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (h == INVALID_HANDLE_VALUE) return;
    DWORD written = 0;
    WriteFile(h, data, (DWORD)len, &written, NULL);
    CloseHandle(h);
}

/* ---------- Pure C .CUE Sheet Parser ---------- */
typedef struct {
    wchar_t audio_path[MAX_PATH * 2];
    double start_sec;
    double duration_sec; /* <= 0 means to EOF */
    int has_start;
} CueTarget;

static int parse_cue_sheet(const wchar_t *cue_path_w, int subsong, CueTarget *out) {
    memset(out, 0, sizeof(*out));
    if (subsong < 1) subsong = 1;

    size_t raw_len = 0;
    char *raw = read_file_all_w(cue_path_w, &raw_len);
    if (!raw) return 0;

    /* Decode CUE bytes to wide string (UTF-8 BOM -> UTF-8 -> GBK/CP936 -> ACP) */
    const char *src = raw;
    size_t slen = raw_len;
    UINT cp = CP_UTF8;
    if (slen >= 3 && (unsigned char)src[0] == 0xEF && (unsigned char)src[1] == 0xBB && (unsigned char)src[2] == 0xBF) {
        src += 3; slen -= 3;
    } else {
        int test = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, src, (int)slen, NULL, 0);
        if (test <= 0) cp = 936; /* GBK / GB18030 common for Chinese CUE rips */
    }
    int wlen = MultiByteToWideChar(cp, 0, src, (int)slen, NULL, 0);
    if (wlen <= 0) {
        cp = CP_ACP;
        wlen = MultiByteToWideChar(cp, 0, src, (int)slen, NULL, 0);
    }
    if (wlen <= 0) { free(raw); return 0; }

    wchar_t *wtxt = (wchar_t *)malloc(((size_t)wlen + 1) * sizeof(wchar_t));
    if (!wtxt) { free(raw); return 0; }
    MultiByteToWideChar(cp, 0, src, (int)slen, wtxt, wlen);
    wtxt[wlen] = L'\0';
    free(raw);

    /* Extract directory of .cue file */
    wchar_t cue_dir[MAX_PATH * 2];
    wcsncpy(cue_dir, cue_path_w, MAX_PATH * 2 - 1);
    cue_dir[MAX_PATH * 2 - 1] = L'\0';
    wchar_t *slash = wcsrchr(cue_dir, L'\\');
    wchar_t *fslash = wcsrchr(cue_dir, L'/');
    if (fslash && (!slash || fslash > slash)) slash = fslash;
    if (slash) *(slash + 1) = L'\0';
    else cue_dir[0] = L'\0';

    wchar_t cur_file[MAX_PATH] = {0};
    wchar_t target_file[MAX_PATH] = {0};
    int cur_track = 0;
    int found_start = 0;
    int found_end = 0;
    double start_sec = 0.0;
    double end_sec = -1.0;

    wchar_t *line = wtxt;
    while (line && *line) {
        wchar_t *nl = wcspbrk(line, L"\r\n");
        if (nl) *nl = L'\0';
        wchar_t *p = line;
        while (*p == L' ' || *p == L'\t') p++;

        if (_wcsnicmp(p, L"FILE ", 5) == 0) {
            wchar_t *q1 = wcschr(p + 5, L'"');
            if (q1) {
                wchar_t *q2 = wcschr(q1 + 1, L'"');
                if (q2 && q2 > q1 + 1) {
                    size_t fl = (size_t)(q2 - (q1 + 1));
                    if (fl >= MAX_PATH) fl = MAX_PATH - 1;
                    wcsncpy(cur_file, q1 + 1, fl);
                    cur_file[fl] = L'\0';
                    if (found_start && !found_end) {
                        /* Next track switched to a different audio file -> target ends at EOF of its file */
                        found_end = 1;
                        end_sec = -1.0;
                    }
                }
            }
        } else if (_wcsnicmp(p, L"TRACK ", 6) == 0) {
            cur_track = _wtoi(p + 6);
        } else if (_wcsnicmp(p, L"INDEX 01 ", 9) == 0) {
            int mm = 0, ss = 0, ff = 0;
            if (swscanf(p + 9, L"%d:%d:%d", &mm, &ss, &ff) == 3) {
                double t = (double)mm * 60.0 + (double)ss + (double)ff / 75.0;
                if (cur_track == subsong && !found_start) {
                    start_sec = t;
                    found_start = 1;
                    wcsncpy(target_file, cur_file, MAX_PATH - 1);
                    target_file[MAX_PATH - 1] = L'\0';
                } else if (found_start && !found_end && cur_track > subsong) {
                    if (wcscmp(cur_file, target_file) == 0) {
                        end_sec = t;
                    }
                    found_end = 1;
                }
            }
        }

        if (!nl) break;
        line = nl + 1;
        while (*line == L'\r' || *line == L'\n') line++;
    }
    free(wtxt);

    if (!found_start || target_file[0] == L'\0') return 0;
    _snwprintf(out->audio_path, MAX_PATH * 2, L"%ls%ls", cue_dir, target_file);
    out->start_sec = start_sec;
    out->has_start = 1;
    out->duration_sec = (end_sec > start_sec) ? (end_sec - start_sec) : 0.0;
    return 1;
}

/* ---------- Sorting & Stats ---------- */
static int cmp_double_desc(const void *a, const void *b) {
    double da = *(const double *)a;
    double db = *(const double *)b;
    return (da < db) ? 1 : (da > db) ? -1 : 0;
}

static int cmp_double_asc(const void *a, const void *b) {
    double da = *(const double *)a;
    double db = *(const double *)b;
    return (da > db) ? 1 : (da < db) ? -1 : 0;
}

/* Verbatim `Is(rmsList, peakList)` from foo-webview-default-theme v0.4.0 */
static double calc_channel_dr(const double *rms_list, const double *peak_list, int count) {
    if (count < 2) return 0.0;
    double *sr = (double *)malloc((size_t)count * sizeof(double));
    double *sp = (double *)malloc((size_t)count * sizeof(double));
    if (!sr || !sp) { free(sr); free(sp); return 0.0; }
    memcpy(sr, rms_list, (size_t)count * sizeof(double));
    memcpy(sp, peak_list, (size_t)count * sizeof(double));
    qsort(sr, (size_t)count, sizeof(double), cmp_double_desc);
    qsort(sp, (size_t)count, sizeof(double), cmp_double_desc);

    int top_n = (int)floor((double)count * 0.2);
    if (top_n < 1) top_n = 1;
    double sum_sq = 0.0;
    for (int i = 0; i < top_n; i++) sum_sq += sr[i] * sr[i];
    double top_rms = sqrt(sum_sq / (double)top_n);
    double second_peak = sp[1];
    free(sr);
    free(sp);
    return (top_rms > 1e-12 && second_peak > 1e-12) ? (20.0 * log10(second_peak / top_rms)) : 0.0;
}

/* Verbatim `Ds(blocks)` BS.1770-4 Integrated LUFS from 100ms sub-blocks */
static int calc_integrated_lufs(const double *sub100, int count, double *out_lufs) {
    int n4 = count - 3;
    if (n4 <= 0) return 0;
    double *b400 = (double *)malloc((size_t)n4 * sizeof(double));
    if (!b400) return 0;
    double run = 0.0;
    for (int i = 0; i < count; i++) {
        run += sub100[i];
        if (i >= 4) run -= sub100[i - 4];
        if (i >= 3) b400[i - 3] = run * 0.25;
    }
    double abs_gate = pow(10.0, (-70.0 + 0.691) / 10.0);
    double s1 = 0.0; int c1 = 0;
    for (int i = 0; i < n4; i++) {
        if (b400[i] > abs_gate) { s1 += b400[i]; c1++; }
    }
    if (c1 == 0) { free(b400); return 0; }
    double mean1 = s1 / (double)c1;
    double l1 = -0.691 + 10.0 * log10(mean1);
    double rel_gate = pow(10.0, (l1 - 10.0 + 0.691) / 10.0);
    double gate = (rel_gate > abs_gate) ? rel_gate : abs_gate;
    double s2 = 0.0; int c2 = 0;
    for (int i = 0; i < n4; i++) {
        if (b400[i] > gate) { s2 += b400[i]; c2++; }
    }
    free(b400);
    if (c2 == 0) {
        *out_lufs = l1;
        return 1;
    }
    *out_lufs = -0.691 + 10.0 * log10(s2 / (double)c2);
    return 1;
}

/* ---------- Verbatim `wo / Do / xo` DP Beat Tracker + Harmonic Disambiguation ---------- */
static double sample_peak3(const float *e, int n, double t) {
    int i = (int)llround(t);
    double best = 0.0;
    for (int d = -1; d <= 1; d++) {
        int idx = i + d;
        if (idx >= 0 && idx < n && e[idx] > best) best = e[idx];
    }
    return best;
}

static double eval_beat_conf(const float *e, int n, const int *beats, int nb) {
    double on = 0.0, off = 0.0;
    for (int i = 0; i + 1 < nb; i++) {
        double a = (double)beats[i];
        double b = (double)beats[i + 1];
        on += sample_peak3(e, n, a);
        off += sample_peak3(e, n, 0.5 * (a + b));
    }
    return (off > 1e-9) ? (on / off) : (on > 0.0 ? 10.0 : 0.0);
}

static double eval_beat_fit(const float *e, int n, const int *beats, int nb) {
    double on = 0.0, off = 0.0;
    for (int i = 0; i + 1 < nb; i++) {
        double a = (double)beats[i];
        double step = (double)(beats[i + 1] - beats[i]);
        for (int k = 0; k < 4; k++) {
            on += sample_peak3(e, n, a + step * (double)k / 4.0);
            off += sample_peak3(e, n, a + step * (double)(2 * k + 1) / 8.0);
        }
    }
    return (off > 1e-9) ? (on / off) : 0.0;
}

static double eval_beat_strength(const float *e, int n, const int *beats, int nb) {
    if (nb <= 0) return 0.0;
    double s = 0.0;
    for (int i = 0; i < nb; i++) s += sample_peak3(e, n, (double)beats[i]);
    return s / (double)nb;
}

static int dp_track_beats(const float *e, int n, double period, int *out_beats) {
    int lag_min = (int)llround(period * 0.5);
    if (lag_min < 1) lag_min = 1;
    int lag_max = (int)llround(period * 2.0);
    if (lag_max < lag_min) lag_max = lag_min;
    if (lag_max > 600) lag_max = 600;

    double *pen = (double *)malloc((size_t)(lag_max + 1) * sizeof(double));
    double *dp = (double *)malloc((size_t)n * sizeof(double));
    int *prev = (int *)malloc((size_t)n * sizeof(int));
    if (!pen || !dp || !prev) { free(pen); free(dp); free(prev); return 0; }

    for (int d = lag_min; d <= lag_max; d++) {
        double lr = log((double)d / period);
        pen[d] = -200.0 * lr * lr;
    }

    for (int t = 0; t < n; t++) {
        double best = 0.0;
        int best_p = -1;
        int lim = (lag_max < t) ? lag_max : t;
        for (int d = lag_min; d <= lim; d++) {
            double v = dp[t - d] + pen[d];
            if (v > best) { best = v; best_p = t - d; }
        }
        dp[t] = (double)e[t] + best;
        prev[t] = best_p;
    }

    /* Find ending peak (`So`) */
    int end_idx = n - 1;
    double max_dp = dp[n - 1];
    for (int t = (n * 3) / 4; t < n; t++) {
        if (dp[t] > max_dp) { max_dp = dp[t]; end_idx = t; }
    }

    int count = 0;
    for (int cur = end_idx; cur >= 0 && count < n; cur = prev[cur]) {
        out_beats[count++] = cur;
    }
    /* Reverse to chronological order */
    for (int i = 0; i < count / 2; i++) {
        int tmp = out_beats[i];
        out_beats[i] = out_beats[count - 1 - i];
        out_beats[count - 1 - i] = tmp;
    }

    free(pen);
    free(dp);
    free(prev);
    return count;
}

static int run_original_beat_tracker(
    const float *onset_raw, int n, double *out_bpm, double *out_conf,
    float **out_beats_sec, int *out_num_beats
) {
    *out_bpm = 0.0;
    *out_conf = 0.0;
    *out_beats_sec = NULL;
    *out_num_beats = 0;
    if (n < ONSET_HZ * 5) return 0;

    /* Local-mean subtraction + RMS normalization (matches original onset conditioning) */
    float *e = (float *)calloc((size_t)n, sizeof(float));
    double *pref = (double *)calloc((size_t)(n + 1), sizeof(double));
    if (!e || !pref) { free(e); free(pref); return 0; }
    for (int i = 0; i < n; i++) pref[i + 1] = pref[i] + (double)onset_raw[i];
    int win_r = 25; /* 0.5s sliding mean */
    double sq = 0.0;
    for (int i = 0; i < n; i++) {
        int a = (i - win_r > 0) ? (i - win_r) : 0;
        int b = (i + win_r + 1 < n) ? (i + win_r + 1) : n;
        double mu = (pref[b] - pref[a]) / (double)(b - a);
        double v = (double)onset_raw[i] - mu;
        if (v < 0.0) v = 0.0;
        e[i] = (float)v;
        sq += v * v;
    }
    free(pref);
    double rms = sqrt(sq / (double)n);
    if (rms < 1e-8) { free(e); return 0; }
    for (int i = 0; i < n; i++) e[i] = (float)(e[i] / rms);

    /* Autocorrelation `po` over lags 0..4s (400 frames @ 100Hz) */
    int max_lag = ONSET_HZ * 4;
    if (max_lag > n / 2) max_lag = n / 2;
    double *ac = (double *)calloc((size_t)(max_lag + 1), sizeof(double));
    if (!ac) { free(e); return 0; }
    for (int lag = 1; lag <= max_lag; lag++) {
        double s = 0.0;
        int cnt = n - lag;
        for (int i = 0; i < cnt; i++) s += (double)e[i] * (double)e[i + lag];
        ac[lag] = s / (double)cnt;
    }

    /* Tempo prior around 120 BPM (`mo`), search 55..210 BPM */
    int lag_lo = (int)floor((double)ONSET_HZ * 60.0 / 210.0);
    int lag_hi = (int)ceil((double)ONSET_HZ * 60.0 / 55.0);
    if (lag_hi > max_lag - 1) lag_hi = max_lag - 1;
    if (lag_lo < 2) lag_lo = 2;

    double best_score = -1.0;
    int best_lag = lag_lo;
    for (int lag = lag_lo; lag <= lag_hi; lag++) {
        double bpm = 60.0 * (double)ONSET_HZ / (double)lag;
        double log_dist = log2(bpm / 120.0) / 0.85;
        double prior = exp(-0.5 * log_dist * log_dist);
        /* Multi-harmonic comb reinforcement (1x + 2x + 3x lag) */
        double h = ac[lag];
        if (lag * 2 <= max_lag) h += 0.5 * ac[lag * 2];
        if (lag * 3 <= max_lag) h += 0.25 * ac[lag * 3];
        double sc = h * prior;
        if (sc > best_score) { best_score = sc; best_lag = lag; }
    }
    if (best_score <= 0.0) { free(ac); free(e); return 0; }

    /* Parabolic interpolation */
    double y0 = ac[best_lag - 1], y1 = ac[best_lag], y2 = ac[best_lag + 1];
    double den = y0 - 2.0 * y1 + y2;
    double shift = (den < 0.0) ? (0.5 * (y0 - y2) / den) : 0.0;
    if (shift < -0.5) shift = -0.5;
    if (shift > 0.5) shift = 0.5;
    double base_period = (double)best_lag + shift;

    /* Run DP beat tracker + exact `go = [3/4, 4/3, 2/3, 3/2]` harmonic disambiguation (`wo`) */
    int *best_beats = (int *)malloc((size_t)n * sizeof(int));
    int *cand_beats = (int *)malloc((size_t)n * sizeof(int));
    if (!best_beats || !cand_beats) {
        free(best_beats); free(cand_beats); free(ac); free(e); return 0;
    }

    int best_nb = dp_track_beats(e, n, base_period, best_beats);
    double best_fit = eval_beat_fit(e, n, best_beats, best_nb);
    double best_str = eval_beat_strength(e, n, best_beats, best_nb);
    double cur_period = base_period;

    const double ratios[4] = { 0.75, 4.0 / 3.0, 2.0 / 3.0, 1.5 };
    double min_p = (double)ONSET_HZ * 60.0 / 220.0;
    double max_p = (double)ONSET_HZ * 60.0 / 50.0;
    double fit_thresh = best_fit * 1.45;

    for (int r = 0; r < 4; r++) {
        double cp = base_period * ratios[r];
        if (cp < min_p || cp > max_p) continue;
        int nb = dp_track_beats(e, n, cp, cand_beats);
        if (nb < 8) continue;
        double c_fit = eval_beat_fit(e, n, cand_beats, nb);
        double c_str = eval_beat_strength(e, n, cand_beats, nb);
        if (c_fit > fit_thresh && c_str >= best_str * 0.8) {
            fit_thresh = c_fit;
            best_fit = c_fit;
            cur_period = cp;
            best_nb = nb;
            memcpy(best_beats, cand_beats, (size_t)nb * sizeof(int));
        }
    }

    /* Halve period (double BPM) if half-beat confidence < 1.8 (`ko(e, s) < bo`) */
    while (cur_period * 0.5 >= min_p && best_nb >= 8 && eval_beat_conf(e, n, best_beats, best_nb) < 1.8) {
        double hp = cur_period * 0.5;
        int nb = dp_track_beats(e, n, hp, cand_beats);
        if (nb < 8) break;
        cur_period = hp;
        best_nb = nb;
        memcpy(best_beats, cand_beats, (size_t)nb * sizeof(int));
    }

    int ok = 0;
    if (best_nb >= 8) {
        double first_s = ((double)best_beats[0] + 0.5) / (double)ONSET_HZ;
        double last_s = ((double)best_beats[best_nb - 1] + 0.5) / (double)ONSET_HZ;
        double avg_i = (last_s - first_s) / (double)(best_nb - 1);
        if (avg_i > 0.0) {
            *out_bpm = 60.0 / avg_i;
            *out_conf = eval_beat_conf(e, n, best_beats, best_nb);
            /* Cap exported beat timestamps to <= 2000 points for compact JSON */
            int out_n = best_nb;
            if (out_n > 2000) out_n = 2000;
            float *bs = (float *)malloc((size_t)out_n * sizeof(float));
            if (bs) {
                for (int i = 0; i < out_n; i++) {
                    bs[i] = (float)(((double)best_beats[i] + 0.5) / (double)ONSET_HZ);
                }
                *out_beats_sec = bs;
                *out_num_beats = out_n;
                ok = 1;
            }
        }
    }

    free(best_beats);
    free(cand_beats);
    free(ac);
    free(e);
    return ok;
}

/* ---------- Main Entry Point ---------- */
char *track_analyze_json(const char *path_utf8, int subsong, const char *track_id) {
    if (!path_utf8 || !path_utf8[0]) return NULL;

    /* 1. Check disk cache first (< 2ms hit!) */
    wchar_t cache_w[MAX_PATH];
    get_cache_file_w(track_id && track_id[0] ? track_id : path_utf8, cache_w, MAX_PATH);
    size_t cached_len = 0;
    char *cached = read_file_all_w(cache_w, &cached_len);
    if (cached && cached_len > 32) {
        return cached;
    }
    free(cached);

    wchar_t *path_w = utf8_to_wide(path_utf8);
    if (!path_w) return NULL;

    /* 2. Resolve .cue sheet subsong if applicable */
    wchar_t audio_w[MAX_PATH * 2];
    double ss_sec = 0.0;
    double dur_sec = 0.0;
    int has_ss = 0;

    size_t plen = wcslen(path_w);
    if (plen >= 4 && _wcsicmp(path_w + plen - 4, L".cue") == 0) {
        CueTarget ct;
        if (!parse_cue_sheet(path_w, subsong > 0 ? subsong : 1, &ct)) {
            free(path_w);
            return NULL;
        }
        wcsncpy(audio_w, ct.audio_path, MAX_PATH * 2 - 1);
        audio_w[MAX_PATH * 2 - 1] = L'\0';
        ss_sec = ct.start_sec;
        dur_sec = ct.duration_sec;
        has_ss = ct.has_start;
    } else {
        wcsncpy(audio_w, path_w, MAX_PATH * 2 - 1);
        audio_w[MAX_PATH * 2 - 1] = L'\0';
    }
    free(path_w);

    /* 3. Build headless ffmpeg command line */
    wchar_t cmd[MAX_PATH * 4];
    if (has_ss && dur_sec > 0.1) {
        _snwprintf(cmd, MAX_PATH * 4,
            L"ffmpeg.exe -v error -ss %.4f -t %.4f -i \"%ls\" -f f32le -ac 2 -ar %d -",
            ss_sec, dur_sec, audio_w, AN_SR);
    } else if (has_ss) {
        _snwprintf(cmd, MAX_PATH * 4,
            L"ffmpeg.exe -v error -ss %.4f -i \"%ls\" -f f32le -ac 2 -ar %d -",
            ss_sec, audio_w, AN_SR);
    } else {
        _snwprintf(cmd, MAX_PATH * 4,
            L"ffmpeg.exe -v error -i \"%ls\" -f f32le -ac 2 -ar %d -",
            audio_w, AN_SR);
    }

    SECURITY_ATTRIBUTES sa;
    ZeroMemory(&sa, sizeof(sa));
    sa.nLength = sizeof(sa);
    sa.bInheritHandle = TRUE;

    HANDLE hRead = NULL, hWrite = NULL;
    if (!CreatePipe(&hRead, &hWrite, &sa, 1 << 20)) return NULL;
    SetHandleInformation(hRead, HANDLE_FLAG_INHERIT, 0);

    HANDLE hNullErr = CreateFileW(L"NUL", GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE,
                                  &sa, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);

    STARTUPINFOW si;
    PROCESS_INFORMATION pi;
    ZeroMemory(&si, sizeof(si));
    ZeroMemory(&pi, sizeof(pi));
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdOutput = hWrite;
    si.hStdError = (hNullErr != INVALID_HANDLE_VALUE) ? hNullErr : NULL;
    si.hStdInput = NULL;

    BOOL started = CreateProcessW(
        NULL, cmd, NULL, NULL, TRUE,
        CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS,
        NULL, NULL, &si, &pi
    );
    CloseHandle(hWrite);
    if (hNullErr != INVALID_HANDLE_VALUE) CloseHandle(hNullErr);
    if (!started) {
        CloseHandle(hRead);
        return NULL;
    }

    /* 4. Streaming single-pass DSP accumulators */
    AnBiquad kw_l1, kw_l2, kw_r1, kw_r2;
    an_build_kw((double)AN_SR, &kw_l1, &kw_l2);
    an_build_kw((double)AN_SR, &kw_r1, &kw_r2);

    AnBiquad bq_low, bq_mid_hp, bq_mid_lp, bq_high;
    an_build_lowpass((double)AN_SR, 250.0, &bq_low);
    an_build_highpass((double)AN_SR, 250.0, &bq_mid_hp);
    an_build_lowpass((double)AN_SR, 4000.0, &bq_mid_lp);
    an_build_highpass((double)AN_SR, 4000.0, &bq_high);

    /* 3-second TT-DR block arrays */
    int dr_cap = 512, dr_n = 0;
    double *dr_rms_l = (double *)malloc((size_t)dr_cap * sizeof(double));
    double *dr_rms_r = (double *)malloc((size_t)dr_cap * sizeof(double));
    double *dr_pk_l  = (double *)malloc((size_t)dr_cap * sizeof(double));
    double *dr_pk_r  = (double *)malloc((size_t)dr_cap * sizeof(double));
    double blk_sq_l = 0.0, blk_sq_r = 0.0, blk_pk_l = 0.0, blk_pk_r = 0.0;
    int blk_cnt = 0;
    const int blk_target = AN_SR * 3;

    /* 100ms BS.1770 sub-blocks */
    int lufs_cap = 4096, lufs_n = 0;
    double *sub100 = (double *)malloc((size_t)lufs_cap * sizeof(double));
    double sub_sq = 0.0;
    int sub_cnt = 0;
    const int sub_target = AN_SR / 10; /* 4410 */

    /* 100Hz Onset envelope for exact DP Beat Tracker */
    int onset_cap = 32768, onset_n = 0;
    float *onset_env = (float *)malloc((size_t)onset_cap * sizeof(float));
    double hop_low = 0.0, hop_mid = 0.0, hop_high = 0.0;
    double prev_low = 0.0, prev_mid = 0.0, prev_high = 0.0;
    int hop_cnt = 0;

    /* 10Hz fine waveform frames (rebinned to exact 640 buckets at EOF!) */
    int fine_cap = 4096, fine_n = 0;
    float *f_low  = (float *)malloc((size_t)fine_cap * sizeof(float));
    float *f_mid  = (float *)malloc((size_t)fine_cap * sizeof(float));
    float *f_high = (float *)malloc((size_t)fine_cap * sizeof(float));
    float *f_rms  = (float *)malloc((size_t)fine_cap * sizeof(float));
    double w_sq_l = 0.0, w_sq_m = 0.0, w_sq_h = 0.0, w_sq_r = 0.0;
    double w_pk_l = 0.0, w_pk_m = 0.0, w_pk_h = 0.0, w_pk_r = 0.0;
    int w_cnt = 0;
    const int w_target = AN_SR / 10; /* 100ms fine frames */

    int alloc_err = (!dr_rms_l || !dr_rms_r || !dr_pk_l || !dr_pk_r ||
                     !sub100 || !onset_env || !f_low || !f_mid || !f_high || !f_rms);

    uint8_t pipe_buf[65536];
    uint8_t rem_buf[8];
    int rem_bytes = 0;
    int64_t total_frames = 0;

    for (; !alloc_err;) {
        DWORD got = 0;
        BOOL ok = ReadFile(hRead, pipe_buf, sizeof(pipe_buf), &got, NULL);
        if (!ok || got == 0) break;

        size_t pos = 0;
        /* Handle unaligned tail from previous chunk */
        if (rem_bytes > 0) {
            size_t need = (size_t)(8 - rem_bytes);
            if (got < need) {
                memcpy(rem_buf + rem_bytes, pipe_buf, got);
                rem_bytes += (int)got;
                continue;
            }
            memcpy(rem_buf + rem_bytes, pipe_buf, need);
            pos = need;
            rem_bytes = 0;
            float lr[2];
            memcpy(lr, rem_buf, 8);
            double l = isfinite(lr[0]) ? lr[0] : 0.0;
            double r = isfinite(lr[1]) ? lr[1] : 0.0;
            double mono = 0.5 * (l + r);
            double al = fabs(l), ar = fabs(r);
            blk_sq_l += l * l; blk_sq_r += r * r;
            if (al > blk_pk_l) blk_pk_l = al;
            if (ar > blk_pk_r) blk_pk_r = ar;
            blk_cnt++;
            double kl = an_bq_step(&kw_l2, an_bq_step(&kw_l1, l));
            double kr = an_bq_step(&kw_r2, an_bq_step(&kw_r1, r));
            sub_sq += kl * kl + kr * kr;
            sub_cnt++;
            double bl = an_bq_step(&bq_low, mono);
            double bm = an_bq_step(&bq_mid_lp, an_bq_step(&bq_mid_hp, mono));
            double bh = an_bq_step(&bq_high, mono);
            hop_low += bl * bl; hop_mid += bm * bm; hop_high += bh * bh; hop_cnt++;
            w_sq_l += bl * bl; w_sq_m += bm * bm; w_sq_h += bh * bh; w_sq_r += mono * mono;
            if (fabs(bl) > w_pk_l) w_pk_l = fabs(bl);
            if (fabs(bm) > w_pk_m) w_pk_m = fabs(bm);
            if (fabs(bh) > w_pk_h) w_pk_h = fabs(bh);
            if (fabs(mono) > w_pk_r) w_pk_r = fabs(mono);
            w_cnt++;
            total_frames++;
        }

        size_t avail = (size_t)got - pos;
        size_t n_frames = avail / 8;
        const float *fp = (const float *)(pipe_buf + pos);

        for (size_t i = 0; i < n_frames; i++) {
            double l = isfinite(fp[i * 2]) ? fp[i * 2] : 0.0;
            double r = isfinite(fp[i * 2 + 1]) ? fp[i * 2 + 1] : 0.0;
            double mono = 0.5 * (l + r);

            /* TT-DR 3s block */
            double al = fabs(l), ar = fabs(r);
            blk_sq_l += l * l; blk_sq_r += r * r;
            if (al > blk_pk_l) blk_pk_l = al;
            if (ar > blk_pk_r) blk_pk_r = ar;
            if (++blk_cnt >= blk_target) {
                if (dr_n >= dr_cap) {
                    int ncap = dr_cap * 2;
                    double *n1 = (double *)realloc(dr_rms_l, (size_t)ncap * sizeof(double));
                    double *n2 = (double *)realloc(dr_rms_r, (size_t)ncap * sizeof(double));
                    double *n3 = (double *)realloc(dr_pk_l,  (size_t)ncap * sizeof(double));
                    double *n4 = (double *)realloc(dr_pk_r,  (size_t)ncap * sizeof(double));
                    if (n1) dr_rms_l = n1;
                    if (n2) dr_rms_r = n2;
                    if (n3) dr_pk_l  = n3;
                    if (n4) dr_pk_r  = n4;
                    if (!n1 || !n2 || !n3 || !n4) { alloc_err = 1; break; }
                    dr_cap = ncap;
                }
                dr_rms_l[dr_n] = sqrt(2.0 * blk_sq_l / (double)blk_cnt);
                dr_rms_r[dr_n] = sqrt(2.0 * blk_sq_r / (double)blk_cnt);
                dr_pk_l[dr_n] = blk_pk_l;
                dr_pk_r[dr_n] = blk_pk_r;
                dr_n++;
                blk_sq_l = blk_sq_r = blk_pk_l = blk_pk_r = 0.0;
                blk_cnt = 0;
            }

            /* BS.1770 100ms sub-block */
            double kl = an_bq_step(&kw_l2, an_bq_step(&kw_l1, l));
            double kr = an_bq_step(&kw_r2, an_bq_step(&kw_r1, r));
            sub_sq += kl * kl + kr * kr;
            if (++sub_cnt >= sub_target) {
                if (lufs_n >= lufs_cap) {
                    int ncap = lufs_cap * 2;
                    double *ns = (double *)realloc(sub100, (size_t)ncap * sizeof(double));
                    if (!ns) { alloc_err = 1; break; }
                    sub100 = ns;
                    lufs_cap = ncap;
                }
                sub100[lufs_n++] = sub_sq / (double)sub_cnt;
                sub_sq = 0.0;
                sub_cnt = 0;
            }

            /* 3-band filters for both Onset and Waveform */
            double bl = an_bq_step(&bq_low, mono);
            double bm = an_bq_step(&bq_mid_lp, an_bq_step(&bq_mid_hp, mono));
            double bh = an_bq_step(&bq_high, mono);

            hop_low += bl * bl; hop_mid += bm * bm; hop_high += bh * bh;
            if (++hop_cnt >= ONSET_HOP) {
                if (onset_n < ONSET_MAX) {
                    double el = log(1.0 + 100.0 * sqrt(hop_low / (double)hop_cnt));
                    double em = log(1.0 + 100.0 * sqrt(hop_mid / (double)hop_cnt));
                    double eh = log(1.0 + 100.0 * sqrt(hop_high / (double)hop_cnt));
                    double flux = (el > prev_low ? el - prev_low : 0.0) * 1.4
                                + (em > prev_mid ? em - prev_mid : 0.0) * 1.0
                                + (eh > prev_high ? eh - prev_high : 0.0) * 0.5;
                    prev_low = el; prev_mid = em; prev_high = eh;
                    if (onset_n >= onset_cap) {
                        int ncap = onset_cap * 2;
                        float *no = (float *)realloc(onset_env, (size_t)ncap * sizeof(float));
                        if (!no) { alloc_err = 1; break; }
                        onset_env = no;
                        onset_cap = ncap;
                    }
                    onset_env[onset_n++] = (float)flux;
                }
                hop_low = hop_mid = hop_high = 0.0;
                hop_cnt = 0;
            }

            w_sq_l += bl * bl; w_sq_m += bm * bm; w_sq_h += bh * bh; w_sq_r += mono * mono;
            double abl = fabs(bl), abm = fabs(bm), abh = fabs(bh), am = fabs(mono);
            if (abl > w_pk_l) w_pk_l = abl;
            if (abm > w_pk_m) w_pk_m = abm;
            if (abh > w_pk_h) w_pk_h = abh;
            if (am  > w_pk_r) w_pk_r = am;
            if (++w_cnt >= w_target && fine_n < FINE_MAX) {
                if (fine_n >= fine_cap) {
                    int ncap = fine_cap * 2;
                    float *nl = (float *)realloc(f_low,  (size_t)ncap * sizeof(float));
                    float *nm = (float *)realloc(f_mid,  (size_t)ncap * sizeof(float));
                    float *nh = (float *)realloc(f_high, (size_t)ncap * sizeof(float));
                    float *nr = (float *)realloc(f_rms,  (size_t)ncap * sizeof(float));
                    if (nl) f_low  = nl;
                    if (nm) f_mid  = nm;
                    if (nh) f_high = nh;
                    if (nr) f_rms  = nr;
                    if (!nl || !nm || !nh || !nr) { alloc_err = 1; break; }
                    fine_cap = ncap;
                }
                double inv_w = 1.0 / (double)w_cnt;
                f_low[fine_n]  = (float)(0.55 * w_pk_l + 0.45 * sqrt(w_sq_l * inv_w));
                f_mid[fine_n]  = (float)(0.55 * w_pk_m + 0.45 * sqrt(w_sq_m * inv_w));
                f_high[fine_n] = (float)(0.55 * w_pk_h + 0.45 * sqrt(w_sq_h * inv_w));
                f_rms[fine_n]  = (float)(0.55 * w_pk_r + 0.45 * sqrt(w_sq_r * inv_w));
                fine_n++;
                w_sq_l = w_sq_m = w_sq_h = w_sq_r = 0.0;
                w_pk_l = w_pk_m = w_pk_h = w_pk_r = 0.0;
                w_cnt = 0;
            }
        }

        total_frames += (int64_t)n_frames;
        size_t leftover = avail - n_frames * 8;
        if (leftover > 0) {
            memcpy(rem_buf, pipe_buf + pos + n_frames * 8, leftover);
            rem_bytes = (int)leftover;
        }
    }

    CloseHandle(hRead);
    WaitForSingleObject(pi.hProcess, 5000);
    CloseHandle(pi.hProcess);
    CloseHandle(pi.hThread);

    /* Flush final partial TT-DR block (exact `Ls.finish()` behavior!) */
    if (blk_cnt > 0) {
        if (dr_n >= dr_cap) {
            dr_cap += 4;
            dr_rms_l = (double *)realloc(dr_rms_l, (size_t)dr_cap * sizeof(double));
            dr_rms_r = (double *)realloc(dr_rms_r, (size_t)dr_cap * sizeof(double));
            dr_pk_l  = (double *)realloc(dr_pk_l,  (size_t)dr_cap * sizeof(double));
            dr_pk_r  = (double *)realloc(dr_pk_r,  (size_t)dr_cap * sizeof(double));
        }
        dr_rms_l[dr_n] = sqrt(2.0 * blk_sq_l / (double)blk_cnt);
        dr_rms_r[dr_n] = sqrt(2.0 * blk_sq_r / (double)blk_cnt);
        dr_pk_l[dr_n] = blk_pk_l;
        dr_pk_r[dr_n] = blk_pk_r;
        dr_n++;
    }

    if (alloc_err || total_frames < AN_SR) {
        free(dr_rms_l); free(dr_rms_r); free(dr_pk_l); free(dr_pk_r);
        free(sub100); free(onset_env);
        free(f_low); free(f_mid); free(f_high); free(f_rms);
        return NULL;
    }

    double duration = (double)total_frames / (double)AN_SR;

    /* Exact TT-DR (requires >= 3 blocks, `Fs = 3`) */
    int has_dr = 0;
    int dr_val = 0;
    if (dr_n >= 3) {
        double dr_l = calc_channel_dr(dr_rms_l, dr_pk_l, dr_n);
        double dr_r = calc_channel_dr(dr_rms_r, dr_pk_r, dr_n);
        dr_val = (int)llround(0.5 * (dr_l + dr_r));
        has_dr = 1;
    }

    /* Exact Integrated LUFS */
    double i_lufs = -14.0;
    int has_lufs = calc_integrated_lufs(sub100, lufs_n, &i_lufs);

    /* Exact DP Beat Tracker BPM & beats[] */
    double bpm_val = 0.0, bpm_conf = 0.0;
    float *beats_sec = NULL;
    int num_beats = 0;
    int has_bpm = run_original_beat_tracker(onset_env, onset_n, &bpm_val, &bpm_conf, &beats_sec, &num_beats);

    /* Rebin fine waveform frames into exact 640 normalized buckets */
    float wf_low[WF_BUCKETS], wf_mid[WF_BUCKETS], wf_high[WF_BUCKETS], wf_rms[WF_BUCKETS];
    memset(wf_low, 0, sizeof(wf_low));
    memset(wf_mid, 0, sizeof(wf_mid));
    memset(wf_high, 0, sizeof(wf_high));
    memset(wf_rms, 0, sizeof(wf_rms));

    if (fine_n > 0) {
        for (int b = 0; b < WF_BUCKETS; b++) {
            int i0 = (int)((int64_t)b * fine_n / WF_BUCKETS);
            int i1 = (int)((int64_t)(b + 1) * fine_n / WF_BUCKETS);
            if (i1 <= i0) i1 = i0 + 1;
            if (i1 > fine_n) i1 = fine_n;
            float ml = 0, mm = 0, mh = 0, mr = 0;
            for (int i = i0; i < i1; i++) {
                if (f_low[i]  > ml) ml = f_low[i];
                if (f_mid[i]  > mm) mm = f_mid[i];
                if (f_high[i] > mh) mh = f_high[i];
                if (f_rms[i]  > mr) mr = f_rms[i];
            }
            wf_low[b] = ml; wf_mid[b] = mm; wf_high[b] = mh; wf_rms[b] = mr;
        }
        /* Normalize each band against 99th percentile */
        float *bands[4] = { wf_low, wf_mid, wf_high, wf_rms };
        double tmp[WF_BUCKETS];
        for (int c = 0; c < 4; c++) {
            for (int i = 0; i < WF_BUCKETS; i++) tmp[i] = bands[c][i];
            qsort(tmp, WF_BUCKETS, sizeof(double), cmp_double_asc);
            double norm = tmp[(int)(WF_BUCKETS * 0.99)];
            if (norm < 1e-6) norm = 1e-6;
            for (int i = 0; i < WF_BUCKETS; i++) {
                double v = bands[c][i] / norm;
                if (v > 1.0) v = 1.0;
                bands[c][i] = (float)v;
            }
        }
    }

    free(dr_rms_l); free(dr_rms_r); free(dr_pk_l); free(dr_pk_r);
    free(sub100); free(onset_env);
    free(f_low); free(f_mid); free(f_high); free(f_rms);

    /* 5. Serialize JSON response with strict bounds checks (never overflows or wraps size_t) */
    size_t cap = 96 * 1024 + (size_t)num_beats * 16;
    char *json = (char *)malloc(cap);
    if (!json) { free(beats_sec); return NULL; }
    size_t off = 0;

#define APPEND_FMT(...) do { \
    if (off + 1 < cap) { \
        int _w = snprintf(json + off, cap - off, __VA_ARGS__); \
        if (_w > 0) { \
            if ((size_t)_w >= cap - off) off = cap - 1; \
            else off += (size_t)_w; \
        } \
    } \
} while (0)

    char safe_tid[128] = {0};
    if (track_id) {
        size_t j = 0;
        for (size_t i = 0; track_id[i] && j + 2 < sizeof(safe_tid); i++) {
            if (track_id[i] == '"' || track_id[i] == '\\') safe_tid[j++] = '\\';
            safe_tid[j++] = track_id[i];
        }
    }

    APPEND_FMT("{\"ok\":true,\"trackId\":\"%s\",\"status\":\"ready\",\"duration\":%.3f,", safe_tid, duration);
    if (has_dr) APPEND_FMT("\"dynamicRange\":%d,", dr_val);
    else        APPEND_FMT("\"dynamicRange\":null,");
    if (has_lufs && isfinite(i_lufs)) APPEND_FMT("\"integratedLufs\":%.2f,", i_lufs);
    else                              APPEND_FMT("\"integratedLufs\":null,");
    if (has_bpm && isfinite(bpm_val)) APPEND_FMT("\"bpm\":%.1f,\"bpmConfidence\":%.3f,", bpm_val, isfinite(bpm_conf) ? bpm_conf : 0.0);
    else                              APPEND_FMT("\"bpm\":null,\"bpmConfidence\":0,");

    APPEND_FMT("\"beats\":[");
    for (int i = 0; i < num_beats; i++) {
        APPEND_FMT("%s%.3f", i ? "," : "", isfinite(beats_sec[i]) ? beats_sec[i] : 0.0f);
    }
    free(beats_sec);

    const char *w_names[4] = { "low", "mid", "high", "rms" };
    const float *w_arrs[4] = { wf_low, wf_mid, wf_high, wf_rms };
    APPEND_FMT("],\"waveform\":{");
    for (int c = 0; c < 4; c++) {
        APPEND_FMT("%s\"%s\":[", c ? "," : "", w_names[c]);
        for (int i = 0; i < WF_BUCKETS; i++) {
            APPEND_FMT("%s%.3f", i ? "," : "", isfinite(w_arrs[c][i]) ? w_arrs[c][i] : 0.0f);
        }
        APPEND_FMT("]");
    }
    APPEND_FMT("}}");
#undef APPEND_FMT

    write_file_all_w(cache_w, json, off);
    return json;
}
