/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * DSP formulas adapted from NereaFantasia/foo-webview-default-theme v0.4.0 (AGPL-3.0-only).
 * Implemented in pure Win32 C & modified 2026-12 for Wallpaper Engine WASAPI Loopback companion.
 *
 * dsp_wasapi.c — Pure Win32 C WASAPI Loopback + verbatim foo-webview-default-theme v0.4.0 DSP:
 *   - Native COM IMMDeviceEnumerator / IAudioClient / IAudioCaptureClient (AUDCLNT_STREAMFLAGS_LOOPBACK)
 *   - Automatic default device hot-swap recovery (44.1k / 48k / 96k / 192kHz, IEEE_FLOAT & PCM16)
 *   - Dual adaptive Hann FFTs: 8192/16384 (<=50kHz) or 16384/32768 (>50kHz) via iterative Radix-2 FFT
 *   - Exact 200-bar `sm`/`Tm` hybrid linear-log band power spectrum (-60..0 dBFS, 5 subbands/log bar)
 *   - Exact 384-pt `yu` terrain contour (+3dB/oct tilt, 5-pt smooth, `lu` position gamma)
 *   - Exact 720-pt (30ms) true signed stereo PCM vectorscope + 300ms `ph`/`mh`/`hh` stereo meters
 *   - Exact ITU-R BS.1770-4 two-stage K-weighted Momentary (400ms) & Short-Term (3.0s) LUFS
 *   - Packs directly into 8136-byte IAUD v2 binary frame
 */

#define WIN32_LEAN_AND_MEAN
#define COBJMACROS
#define INITGUID
#include <windows.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <ksmedia.h>
#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "dsp_wasapi.h"

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

/* Fallback GUID definitions for MinGW-w64 environments */
static const CLSID LOCAL_CLSID_MMDeviceEnumerator =
    {0xBCDE0395, 0xE52F, 0x467C, {0x8E, 0x3D, 0xC4, 0x57, 0x92, 0x91, 0x69, 0x2E}};
static const IID LOCAL_IID_IMMDeviceEnumerator =
    {0xA95664D2, 0x9614, 0x4F35, {0xA7, 0x46, 0xDE, 0x8D, 0xB6, 0x36, 0x17, 0xE6}};
static const IID LOCAL_IID_IAudioClient =
    {0x1CB9AD4C, 0xDBFA, 0x4C32, {0xB1, 0x78, 0xC2, 0xF5, 0x68, 0xA7, 0x03, 0xB2}};
static const IID LOCAL_IID_IAudioCaptureClient =
    {0xC8ADBD64, 0xE71E, 0x48A0, {0xA4, 0xDE, 0x18, 0x5C, 0x39, 0x5C, 0xD3, 0x17}};
static const GUID LOCAL_KSDATAFORMAT_SUBTYPE_IEEE_FLOAT =
    {0x00000003, 0x0000, 0x0010, {0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71}};
static const GUID LOCAL_KSDATAFORMAT_SUBTYPE_PCM =
    {0x00000001, 0x0000, 0x0010, {0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71}};

typedef struct {
    double b0, b1, b2, a1, a2;
    double z1, z2;
} Biquad;

static void biquad_reset(Biquad *q) {
    q->z1 = 0.0;
    q->z2 = 0.0;
}

static inline double biquad_step(Biquad *q, double x) {
    double y = q->b0 * x + q->z1;
    double z1 = q->b1 * x - q->a1 * y + q->z2;
    double z2 = q->b2 * x - q->a2 * y;
    /* Flush IEEE-754 subnormals to zero so silence never triggers ~100x x86 denormal microcode traps */
    q->z1 = (fabs(z1) < 1e-25) ? 0.0 : z1;
    q->z2 = (fabs(z2) < 1e-25) ? 0.0 : z2;
    return y;
}

static void build_k_weighting(double fs, Biquad *stage1, Biquad *stage2) {
    /* Stage 1: ITU-R BS.1770-4 High-shelf pre-filter (+4 dB above 1681.97 Hz) */
    double f0 = 1681.974450955533;
    double g_db = 3.999843853973347;
    double q1 = 0.7071752369554196;
    double k1 = tan(M_PI * f0 / fs);
    double vh = pow(10.0, g_db / 20.0);
    double vb = pow(vh, 0.4996667741545416);
    double a0 = 1.0 + k1 / q1 + k1 * k1;
    stage1->b0 = (vh + vb * k1 / q1 + k1 * k1) / a0;
    stage1->b1 = 2.0 * (k1 * k1 - vh) / a0;
    stage1->b2 = (vh - vb * k1 / q1 + k1 * k1) / a0;
    stage1->a1 = 2.0 * (k1 * k1 - 1.0) / a0;
    stage1->a2 = (1.0 - k1 / q1 + k1 * k1) / a0;
    biquad_reset(stage1);

    /* Stage 2: RLB high-pass filter (~38.135 Hz, verbatim ImmersivePage.js xs()) */
    double f_hp = 38.13547087602444;
    double q2 = 0.5003270373238773;
    double k2 = tan(M_PI * f_hp / fs);
    double a0_hp = 1.0 + k2 / q2 + k2 * k2;
    stage2->b0 = 1.0;
    stage2->b1 = -2.0;
    stage2->b2 = 1.0;
    stage2->a1 = 2.0 * (k2 * k2 - 1.0) / a0_hp;
    stage2->a2 = (1.0 - k2 / q2 + k2 * k2) / a0_hp;
    biquad_reset(stage2);
}

/* Iterative in-place Radix-2 Cooley-Tukey FFT on (re[], im[]) of power-of-2 length n */
static void fft_radix2(float *re, float *im, int n) {
    int j = 0;
    for (int i = 1; i < n; i++) {
        int bit = n >> 1;
        while (j & bit) {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if (i < j) {
            float tr = re[i]; re[i] = re[j]; re[j] = tr;
            float ti = im[i]; im[i] = im[j]; im[j] = ti;
        }
    }
    for (int len = 2; len <= n; len <<= 1) {
        double ang = -2.0 * M_PI / (double)len;
        double wlen_r = cos(ang);
        double wlen_i = sin(ang);
        int half = len >> 1;
        for (int i = 0; i < n; i += len) {
            double wr = 1.0, wi = 0.0;
            for (int k = 0; k < half; k++) {
                int u = i + k;
                int v = u + half;
                double vr = re[v] * wr - im[v] * wi;
                double vi = re[v] * wi + im[v] * wr;
                re[v] = (float)(re[u] - vr);
                im[v] = (float)(im[u] - vi);
                re[u] = (float)(re[u] + vr);
                im[u] = (float)(im[u] + vi);
                double nwr = wr * wlen_r - wi * wlen_i;
                wi = wr * wlen_i + wi * wlen_r;
                wr = nwr;
            }
        }
    }
}

typedef struct {
    int b0, b1;
} BinSlice;

typedef struct {
    int count;
    BinSlice slices[5];
    int fallback_bin;
} SpecBarMap;

typedef struct {
    int sample_rate;
    int spec_fft;
    int terr_fft;
    int ring_len;
    int ring_pos;
    int ring_filled;
    float *ring_l;
    float *ring_r;

    /* BS.1770 K-weighted squared sum ring (3.0s) */
    Biquad kw_l1, kw_l2, kw_r1, kw_r2;
    int kw_len;
    int kw_pos;
    int kw_filled;
    int m_samples;
    int s_samples;
    float *kw_sq;

    /* Precomputed Hann windows + FFT scratch buffers */
    float *win_spec;
    double spec_win_norm;
    float *win_terr;
    double terr_win_norm;
    float *fft_re;
    float *fft_im;
    float *power_buf;
    float *terr_db_buf;

    /* Precomputed 200-bar `sm`/`Tm` hybrid axis & 384-pt `yu` terrain bins */
    SpecBarMap bar_map[IAUD_NUM_BINS];
    int terr_bin_idx[IAUD_NUM_TERRAIN];
    float terr_tilt_db[IAUD_NUM_TERRAIN];
    float terr_gamma[IAUD_NUM_TERRAIN];

    /* 300ms stereo smoothing state (`dh/fh`) */
    double smooth_ll;
    double smooth_rr;
    double smooth_lr;
    double last_stereo_ms;
    uint32_t seq;
} DspState;

static CRITICAL_SECTION g_dsp_cs;
static int g_cs_init = 0;
static volatile LONG g_running = 0;
static HANDLE g_thread = NULL;
static DspState g_dsp;
static volatile LONG g_wasapi_ready = 0;
static volatile LONG g_wasapi_sr = 0;
static volatile LONG g_wasapi_channels = 2;
static volatile LONG g_last_active = 0;
static volatile LONG g_frame_seq = 0;
static double g_comp_gain_db = 0.0;
static float g_comp_gain_lin = 1.0f;

void dsp_wasapi_set_comp_gain_db(double gain_db) {
    if (!isfinite(gain_db) || gain_db < 0.0) gain_db = 0.0;
    if (gain_db > 36.0) gain_db = 36.0;
    float lin = (gain_db > 0.01) ? (float)pow(10.0, gain_db / 20.0) : 1.0f;
    if (g_cs_init) EnterCriticalSection(&g_dsp_cs);
    g_comp_gain_db = gain_db;
    g_comp_gain_lin = lin;
    if (g_cs_init) LeaveCriticalSection(&g_dsp_cs);
}

double dsp_wasapi_get_comp_gain_db(void) {
    double v = 0.0;
    if (g_cs_init) EnterCriticalSection(&g_dsp_cs);
    v = g_comp_gain_db;
    if (g_cs_init) LeaveCriticalSection(&g_dsp_cs);
    return v;
}

static void dsp_free_buffers(DspState *d) {
    free(d->ring_l); d->ring_l = NULL;
    free(d->ring_r); d->ring_r = NULL;
    free(d->kw_sq);  d->kw_sq = NULL;
    free(d->win_spec); d->win_spec = NULL;
    free(d->win_terr); d->win_terr = NULL;
    free(d->fft_re); d->fft_re = NULL;
    free(d->fft_im); d->fft_im = NULL;
    free(d->power_buf); d->power_buf = NULL;
    free(d->terr_db_buf); d->terr_db_buf = NULL;
}

static void dsp_init_for_rate(DspState *d, int sr) {
    if (sr < 8000 || sr > 384000) sr = 48000;
    dsp_free_buffers(d);
    memset(d, 0, sizeof(*d));

    d->sample_rate = sr;
    if (sr > 100000) {
        d->spec_fft = 32768;
        d->terr_fft = 65536;
    } else if (sr > 50000) {
        d->spec_fft = 16384;
        d->terr_fft = 32768;
    } else {
        d->spec_fft = 8192;
        d->terr_fft = 16384;
    }

    d->ring_len = d->terr_fft * 2;
    if (d->ring_len < sr * 2) d->ring_len = sr * 2;
    d->ring_l = (float *)calloc((size_t)d->ring_len, sizeof(float));
    d->ring_r = (float *)calloc((size_t)d->ring_len, sizeof(float));

    d->kw_len = sr * 3;
    d->m_samples = (int)(sr * 0.4);
    if (d->m_samples < 1) d->m_samples = 1;
    d->s_samples = d->kw_len;
    d->kw_sq = (float *)calloc((size_t)d->kw_len, sizeof(float));

    build_k_weighting((double)sr, &d->kw_l1, &d->kw_l2);
    build_k_weighting((double)sr, &d->kw_r1, &d->kw_r2);

    d->win_spec = (float *)malloc((size_t)d->spec_fft * sizeof(float));
    double wsum = 0.0;
    for (int i = 0; i < d->spec_fft; i++) {
        double w = 0.5 * (1.0 - cos(2.0 * M_PI * i / (double)(d->spec_fft - 1)));
        d->win_spec[i] = (float)w;
        wsum += w;
    }
    d->spec_win_norm = wsum * 0.5;

    d->win_terr = (float *)malloc((size_t)d->terr_fft * sizeof(float));
    double twsum = 0.0;
    for (int i = 0; i < d->terr_fft; i++) {
        double w = 0.5 * (1.0 - cos(2.0 * M_PI * i / (double)(d->terr_fft - 1)));
        d->win_terr[i] = (float)w;
        twsum += w;
    }
    d->terr_win_norm = twsum * 0.5;

    d->fft_re = (float *)malloc((size_t)d->terr_fft * sizeof(float));
    d->fft_im = (float *)malloc((size_t)d->terr_fft * sizeof(float));
    d->power_buf = (float *)malloc((size_t)(d->spec_fft / 2 + 1) * sizeof(float));
    d->terr_db_buf = (float *)malloc((size_t)(d->terr_fft / 2 + 1) * sizeof(float));

    if (!d->ring_l || !d->ring_r || !d->kw_sq || !d->win_spec || !d->win_terr ||
        !d->fft_re || !d->fft_im || !d->power_buf || !d->terr_db_buf) {
        dsp_free_buffers(d);
        return;
    }

    /* Exact `sm(sampleRate, spec_fft, 200, 20)` hybrid linear-log frequency axis */
    double bin_hz = (double)sr / (double)d->spec_fft;
    double nyquist = (double)sr * 0.5;
    double min_freq = 20.0;
    int first_bin = (int)ceil(min_freq / bin_hz);
    if (first_bin < 1) first_bin = 1;

    int bin_bars = 0;
    while (bin_bars < (int)IAUD_NUM_BINS - 1) {
        double next_e = (first_bin + bin_bars + 1 - 0.5) * bin_hz;
        if (next_e >= nyquist) break;
        double f = (bin_bars == 0) ? min_freq : (first_bin + bin_bars - 0.5) * bin_hz;
        if (f * (pow(nyquist / f, 1.0 / (double)(IAUD_NUM_BINS - bin_bars)) - 1.0) >= bin_hz) break;
        bin_bars++;
    }

    double edges[IAUD_NUM_BINS + 1];
    for (int i = 0; i <= bin_bars; i++) {
        edges[i] = (i == 0) ? min_freq : (first_bin + i - 0.5) * bin_hz;
    }
    int log_bars = (int)IAUD_NUM_BINS - bin_bars;
    double log_start = edges[bin_bars];
    for (int i = 1; i <= log_bars; i++) {
        edges[bin_bars + i] = log_start * pow(nyquist / log_start, (double)i / (double)log_bars);
    }
    edges[IAUD_NUM_BINS] = nyquist;

    int max_spec_bin = d->spec_fft / 2 + 1;
    for (int i = 0; i < (int)IAUD_NUM_BINS; i++) {
        double s = edges[i];
        double e = edges[i + 1];
        int subs = (i < bin_bars) ? 1 : 5;
        d->bar_map[i].count = 0;
        for (int k = 0; k < subs; k++) {
            double f0 = (k == 0) ? s : s * pow(e / s, (double)k / (double)subs);
            double f1 = (k + 1 == subs) ? e : s * pow(e / s, (double)(k + 1) / (double)subs);
            int b0 = (int)ceil(f0 / bin_hz);
            int b1 = (int)ceil(f1 / bin_hz);
            if (b0 < 0) b0 = 0;
            if (b0 > max_spec_bin) b0 = max_spec_bin;
            if (b1 < 0) b1 = 0;
            if (b1 > max_spec_bin) b1 = max_spec_bin;
            if (b0 < b1 && d->bar_map[i].count < 5) {
                int idx = d->bar_map[i].count++;
                d->bar_map[i].slices[idx].b0 = b0;
                d->bar_map[i].slices[idx].b1 = b1;
            }
        }
        int fb = (int)llround(sqrt(s * e) / bin_hz);
        if (fb < 0) fb = 0;
        if (fb >= max_spec_bin) fb = max_spec_bin - 1;
        d->bar_map[i].fallback_bin = fb;
    }

    /* Exact `yu` 384-pt terrain log-power mapping (20Hz..20kHz, `f = 20 * 1000^(u^1.2)`) */
    double terr_bin_hz = (double)sr / (double)d->terr_fft;
    int max_terr_bin = d->terr_fft / 2;
    for (int i = 0; i < (int)IAUD_NUM_TERRAIN; i++) {
        double u = (double)i / (double)(IAUD_NUM_TERRAIN - 1);
        double f_hz = 20.0 * pow(1000.0, pow(u, 1.2));
        if (f_hz > nyquist) f_hz = nyquist;
        int tb = (int)llround(f_hz / terr_bin_hz);
        if (tb < 1) tb = 1;
        if (tb > max_terr_bin) tb = max_terr_bin;
        d->terr_bin_idx[i] = tb;
        d->terr_tilt_db[i] = (f_hz > 1000.0) ? (float)(3.0 * log2(f_hz / 1000.0)) : 0.0f;
        double u_pos = (double)i / (double)IAUD_NUM_TERRAIN;
        d->terr_gamma[i] = (float)(3.0 + 3.0 * (1.0 - u_pos * u_pos));
    }
}

static void dsp_push_stereo(DspState *d, const float *l, const float *r, int n) {
    if (!d->ring_l || !d->ring_r || !d->kw_sq || n <= 0) return;
    int rl = d->ring_len;
    int kl = d->kw_len;
    int rp = d->ring_pos;
    int kp = d->kw_pos;
    float gain = g_comp_gain_lin;
    for (int i = 0; i < n; i++) {
        float fl = isfinite(l[i]) ? (l[i] * gain) : 0.0f;
        float fr = isfinite(r[i]) ? (r[i] * gain) : 0.0f;
        d->ring_l[rp] = fl;
        d->ring_r[rp] = fr;
        if (++rp >= rl) rp = 0;

        double yl = biquad_step(&d->kw_l2, biquad_step(&d->kw_l1, (double)fl));
        double yr = biquad_step(&d->kw_r2, biquad_step(&d->kw_r1, (double)fr));
        d->kw_sq[kp] = (float)(yl * yl + yr * yr);
        if (++kp >= kl) kp = 0;
    }
    d->ring_pos = rp;
    d->kw_pos = kp;
    d->ring_filled += n;
    if (d->ring_filled > rl) d->ring_filled = rl;
    d->kw_filled += n;
    if (d->kw_filled > kl) d->kw_filled = kl;
}

static void dsp_push_silence(DspState *d, int n) {
    if (!d->ring_l || !d->ring_r || !d->kw_sq || n <= 0) return;
    int rl = d->ring_len;
    int kl = d->kw_len;
    int rp = d->ring_pos;
    int kp = d->kw_pos;
    int bq_zero = (d->kw_l1.z1 == 0.0 && d->kw_l1.z2 == 0.0 &&
                   d->kw_l2.z1 == 0.0 && d->kw_l2.z2 == 0.0 &&
                   d->kw_r1.z1 == 0.0 && d->kw_r1.z2 == 0.0 &&
                   d->kw_r2.z1 == 0.0 && d->kw_r2.z2 == 0.0);
    for (int i = 0; i < n; i++) {
        d->ring_l[rp] = 0.0f;
        d->ring_r[rp] = 0.0f;
        if (++rp >= rl) rp = 0;
        if (bq_zero) {
            d->kw_sq[kp] = 0.0f;
        } else {
            double yl = biquad_step(&d->kw_l2, biquad_step(&d->kw_l1, 0.0));
            double yr = biquad_step(&d->kw_r2, biquad_step(&d->kw_r1, 0.0));
            d->kw_sq[kp] = (float)(yl * yl + yr * yr);
            if (d->kw_l1.z1 == 0.0 && d->kw_l1.z2 == 0.0 &&
                d->kw_l2.z1 == 0.0 && d->kw_l2.z2 == 0.0 &&
                d->kw_r1.z1 == 0.0 && d->kw_r1.z2 == 0.0 &&
                d->kw_r2.z1 == 0.0 && d->kw_r2.z2 == 0.0) {
                bq_zero = 1;
            }
        }
        if (++kp >= kl) kp = 0;
    }
    d->ring_pos = rp;
    d->kw_pos = kp;
    d->ring_filled += n;
    if (d->ring_filled > rl) d->ring_filled = rl;
    d->kw_filled += n;
    if (d->kw_filled > kl) d->kw_filled = kl;
}

static void ring_copy_tail(const float *ring, int ring_len, int ring_pos, float *dst, int count) {
    int start = ring_pos - count;
    while (start < 0) start += ring_len;
    int first = ring_len - start;
    if (first >= count) {
        memcpy(dst, ring + start, (size_t)count * sizeof(float));
    } else {
        memcpy(dst, ring + start, (size_t)first * sizeof(float));
        memcpy(dst + first, ring, (size_t)(count - first) * sizeof(float));
    }
}

static void write_u16_le(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFF);
    p[1] = (uint8_t)((v >> 8) & 0xFF);
}
static void write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFF);
    p[1] = (uint8_t)((v >> 8) & 0xFF);
    p[2] = (uint8_t)((v >> 16) & 0xFF);
    p[3] = (uint8_t)((v >> 24) & 0xFF);
}
static void write_f32_le(uint8_t *p, float v) {
    uint32_t u = 0;
    memcpy(&u, &v, 4);
    write_u32_le(p, u);
}

int dsp_wasapi_build_frame(uint8_t out_buf[IAUD_FRAME_BYTES], uint32_t *out_seq) {
    EnterCriticalSection(&g_dsp_cs);
    DspState *d = &g_dsp;

    float spec_db[IAUD_NUM_BINS];
    float terrain_row[IAUD_NUM_TERRAIN];
    float scope_l[IAUD_NUM_SCOPE];
    float scope_r[IAUD_NUM_SCOPE];

    for (int i = 0; i < (int)IAUD_NUM_BINS; i++) spec_db[i] = -60.0f;
    memset(terrain_row, 0, sizeof(terrain_row));
    memset(scope_l, 0, sizeof(scope_l));
    memset(scope_r, 0, sizeof(scope_r));

    float sample_rate = (float)(d->sample_rate > 0 ? d->sample_rate : 48000);
    float correlation = 0.0f;
    float width = 0.0f;
    float balance_db = 0.0f;
    float m_lufs = -70.0f;
    float s_lufs = -70.0f;
    int active = 0;

    if (d->ring_l && d->ring_filled >= d->spec_fft) {
        int sfft = d->spec_fft;
        int tfft = d->terr_fft;

        /* Copy latest spec_fft samples (use fft_re / fft_im temporarily for L/R) */
        float *wl = (float *)malloc((size_t)tfft * sizeof(float));
        float *wr = (float *)malloc((size_t)tfft * sizeof(float));
        if (wl && wr) {
            ring_copy_tail(d->ring_l, d->ring_len, d->ring_pos, wl, tfft);
            ring_copy_tail(d->ring_r, d->ring_len, d->ring_pos, wr, tfft);

            const float *sl_tail = wl + (tfft - sfft);
            const float *sr_tail = wr + (tfft - sfft);

            double sum_sq = 0.0;
            for (int i = 0; i < sfft; i++) {
                sum_sq += (double)sl_tail[i] * sl_tail[i] + (double)sr_tail[i] * sr_tail[i];
            }
            double rms_total = sqrt(sum_sq / (2.0 * (double)sfft));
            active = (rms_total > 1e-5) ? 1 : 0;

            if (active) {
                /* 1. Stereo Spectrum FFT (pack real L + j*R into single complex FFT! Exact L/R power separation!) */
                for (int i = 0; i < sfft; i++) {
                    float w = d->win_spec[i];
                    d->fft_re[i] = sl_tail[i] * w;
                    d->fft_im[i] = sr_tail[i] * w;
                }
                fft_radix2(d->fft_re, d->fft_im, sfft);

                double inv_norm2 = 1.0 / (d->spec_win_norm * d->spec_win_norm + 1e-18);
                int half_s = sfft / 2;
                /* For z = L + jR: |L[k]|^2 + |R[k]|^2 = 0.5 * (|Z[k]|^2 + |Z[N-k]|^2) */
                double z0_p = (double)d->fft_re[0] * d->fft_re[0] + (double)d->fft_im[0] * d->fft_im[0];
                d->power_buf[0] = (float)(0.5 * z0_p * inv_norm2);
                for (int k = 1; k < half_s; k++) {
                    double r1 = d->fft_re[k], i1 = d->fft_im[k];
                    double r2 = d->fft_re[sfft - k], i2 = d->fft_im[sfft - k];
                    double p_avg = 0.25 * (r1 * r1 + i1 * i1 + r2 * r2 + i2 * i2) * inv_norm2;
                    d->power_buf[k] = (float)p_avg;
                }
                double zn_p = (double)d->fft_re[half_s] * d->fft_re[half_s] + (double)d->fft_im[half_s] * d->fft_im[half_s];
                d->power_buf[half_s] = (float)(0.5 * zn_p * inv_norm2);

                /* Exact `Tm()` 200-bar band power (5 subbands per log bar -> max of subband power sum) */
                for (int i = 0; i < (int)IAUD_NUM_BINS; i++) {
                    const SpecBarMap *bm = &d->bar_map[i];
                    double db = -160.0;
                    if (bm->count > 0) {
                        double best_p = 0.0;
                        for (int k = 0; k < bm->count; k++) {
                            double sp = 0.0;
                            for (int b = bm->slices[k].b0; b < bm->slices[k].b1; b++) {
                                sp += (double)d->power_buf[b];
                            }
                            if (sp > best_p) best_p = sp;
                        }
                        db = (best_p > 1e-16) ? (10.0 * log10(best_p)) : -160.0;
                    } else {
                        double p = (double)d->power_buf[bm->fallback_bin];
                        db = (p > 1e-16) ? (10.0 * log10(p)) : -160.0;
                    }
                    if (db < -60.0) db = -60.0;
                    if (db > 0.0) db = 0.0;
                    spec_db[i] = (float)db;
                }

                /* 2. Exact `yu()` 384-pt long-window Terrain FFT (16384/32768 Hann) */
                for (int i = 0; i < tfft; i++) {
                    float w = d->win_terr[i];
                    d->fft_re[i] = wl[i] * w;
                    d->fft_im[i] = wr[i] * w;
                }
                fft_radix2(d->fft_re, d->fft_im, tfft);

                double t_inv_norm2 = 1.0 / (d->terr_win_norm * d->terr_win_norm + 1e-18);
                int half_t = tfft / 2;
                d->terr_db_buf[0] = -160.0f;
                for (int k = 1; k < half_t; k++) {
                    double r1 = d->fft_re[k], i1 = d->fft_im[k];
                    double r2 = d->fft_re[tfft - k], i2 = d->fft_im[tfft - k];
                    double p_avg = 0.25 * (r1 * r1 + i1 * i1 + r2 * r2 + i2 * i2) * t_inv_norm2;
                    d->terr_db_buf[k] = (p_avg > 1e-16) ? (float)(10.0 * log10(p_avg)) : -160.0f;
                }
                d->terr_db_buf[half_t] = -160.0f;

                float raw_t[IAUD_NUM_TERRAIN];
                for (int i = 0; i < (int)IAUD_NUM_TERRAIN; i++) {
                    double db = (double)d->terr_db_buf[d->terr_bin_idx[i]] + (double)d->terr_tilt_db[i];
                    double norm = (db + 100.0) / 90.0;
                    if (norm < 0.0) norm = 0.0;
                    if (norm > 1.0) norm = 1.0;
                    raw_t[i] = (float)norm;
                }
                for (int i = 0; i < (int)IAUD_NUM_TERRAIN; i++) {
                    float s = 0.0f;
                    for (int off = -2; off <= 2; off++) {
                        int idx = i + off;
                        if (idx < 0) idx = 0;
                        if (idx >= (int)IAUD_NUM_TERRAIN) idx = (int)IAUD_NUM_TERRAIN - 1;
                        s += raw_t[idx];
                    }
                    double sm = (double)s / 5.0;
                    terrain_row[i] = (float)pow(sm, (double)d->terr_gamma[i]);
                }

                /* 3. Exact 30ms (`Sh = 0.03`) 720-pt true signed stereo PCM vectorscope + 300ms `ph`/`mh`/`hh` */
                int scope_src_n = (int)llround((double)d->sample_rate * 0.03);
                if (scope_src_n < 64) scope_src_n = 64;
                if (scope_src_n > tfft) scope_src_n = tfft;
                const float *sc_l = wl + (tfft - scope_src_n);
                const float *sc_r = wr + (tfft - scope_src_n);

                double ll = 0.0, rr = 0.0, lr = 0.0;
                for (int i = 0; i < scope_src_n; i++) {
                    double fl = (double)sc_l[i];
                    double fr = (double)sc_r[i];
                    ll += fl * fl;
                    rr += fr * fr;
                    lr += fl * fr;
                }
                for (int i = 0; i < (int)IAUD_NUM_SCOPE; i++) {
                    int src_i = (int)((int64_t)i * (scope_src_n - 1) / (IAUD_NUM_SCOPE - 1));
                    scope_l[i] = sc_l[src_i];
                    scope_r[i] = sc_r[src_i];
                }

                double now_ms = (double)GetTickCount64();
                double dt_ms = (d->last_stereo_ms > 0.0) ? (now_ms - d->last_stereo_ms) : 16.67;
                if (dt_ms < 1.0) dt_ms = 1.0;
                if (dt_ms > 250.0) dt_ms = 250.0;
                d->last_stereo_ms = now_ms;

                double decay = exp(-dt_ms / 300.0);
                d->smooth_ll = d->smooth_ll * decay + ll;
                d->smooth_rr = d->smooth_rr * decay + rr;
                d->smooth_lr = d->smooth_lr * decay + lr;

                double denom = sqrt(d->smooth_ll * d->smooth_rr);
                if (denom > 1e-12) {
                    double c = d->smooth_lr / denom;
                    if (c < -1.0) c = -1.0;
                    if (c > 1.0) c = 1.0;
                    correlation = (float)c;
                }
                double mid_p = d->smooth_ll + d->smooth_rr + 2.0 * d->smooth_lr;
                if (mid_p > 1e-12) {
                    double side_p = d->smooth_ll + d->smooth_rr - 2.0 * d->smooth_lr;
                    if (side_p < 0.0) side_p = 0.0;
                    double w = side_p / mid_p;
                    if (w > 2.0) w = 2.0;
                    width = (float)w;
                }
                if (d->smooth_ll > 1e-12 && d->smooth_rr > 1e-12) {
                    double b = 10.0 * log10(d->smooth_rr / d->smooth_ll);
                    if (b < -24.0) b = -24.0;
                    if (b > 24.0) b = 24.0;
                    balance_db = (float)b;
                }
            } else {
                d->smooth_ll *= 0.85;
                d->smooth_rr *= 0.85;
                d->smooth_lr *= 0.85;
            }

            /* 4. Exact ITU-R BS.1770-4 Momentary (400ms) & Short-Term (3.0s) LUFS */
            if (d->kw_filled > 0) {
                int m_n = (d->kw_filled < d->m_samples) ? d->kw_filled : d->m_samples;
                int s_n = (d->kw_filled < d->s_samples) ? d->kw_filled : d->s_samples;
                double m_sum = 0.0, s_sum = 0.0;
                int p = d->kw_pos;
                for (int i = 0; i < s_n; i++) {
                    if (--p < 0) p = d->kw_len - 1;
                    double v = (double)d->kw_sq[p];
                    s_sum += v;
                    if (i < m_n) m_sum += v;
                }
                double m_mean = m_sum / (double)m_n;
                double s_mean = s_sum / (double)s_n;
                if (m_mean > 1e-12) {
                    double ml = -0.691 + 10.0 * log10(m_mean);
                    if (ml < -70.0) ml = -70.0;
                    if (ml > 0.0) ml = 0.0;
                    m_lufs = (float)ml;
                }
                if (s_mean > 1e-12) {
                    double sl = -0.691 + 10.0 * log10(s_mean);
                    if (sl < -70.0) sl = -70.0;
                    if (sl > 0.0) sl = 0.0;
                    s_lufs = (float)sl;
                }
            }
        }
        free(wl);
        free(wr);
    }

    d->seq++;
    if (out_seq) *out_seq = d->seq;
    InterlockedExchange(&g_last_active, active ? 1 : 0);
    InterlockedExchange(&g_frame_seq, (LONG)d->seq);
    LeaveCriticalSection(&g_dsp_cs);

    /* Pack exact IAUD v2 header (40 bytes) + float32 arrays (8096 bytes) = 8136 bytes */
    write_u32_le(out_buf + 0,  IAUD_MAGIC);
    write_u16_le(out_buf + 4,  (uint16_t)IAUD_VERSION);
    write_u16_le(out_buf + 6,  (uint16_t)IAUD_NUM_BINS);
    write_u16_le(out_buf + 8,  (uint16_t)IAUD_NUM_TERRAIN);
    write_u16_le(out_buf + 10, (uint16_t)IAUD_NUM_SCOPE);
    write_u16_le(out_buf + 12, (uint16_t)(active ? 1 : 0));
    write_u16_le(out_buf + 14, 0u);
    write_f32_le(out_buf + 16, sample_rate);
    write_f32_le(out_buf + 20, correlation);
    write_f32_le(out_buf + 24, width);
    write_f32_le(out_buf + 28, balance_db);
    write_f32_le(out_buf + 32, m_lufs);
    write_f32_le(out_buf + 36, s_lufs);

    uint8_t *dst = out_buf + IAUD_HEADER_SIZE;
    memcpy(dst, spec_db, sizeof(spec_db)); dst += sizeof(spec_db);
    memcpy(dst, terrain_row, sizeof(terrain_row)); dst += sizeof(terrain_row);
    memcpy(dst, scope_l, sizeof(scope_l)); dst += sizeof(scope_l);
    memcpy(dst, scope_r, sizeof(scope_r));

    return active;
}

static int check_default_device_changed(IMMDeviceEnumerator *enm, const wchar_t *cur_id) {
    if (!enm || !cur_id) return 0;
    IMMDevice *chk = NULL;
    HRESULT hr = IMMDeviceEnumerator_GetDefaultAudioEndpoint(enm, eRender, eConsole, &chk);
    if (FAILED(hr) || !chk) return 1; /* Default endpoint disappeared */
    LPWSTR chk_id = NULL;
    hr = IMMDevice_GetId(chk, &chk_id);
    IMMDevice_Release(chk);
    if (FAILED(hr) || !chk_id) return 0;
    int changed = (wcscmp(cur_id, chk_id) != 0) ? 1 : 0;
    CoTaskMemFree(chk_id);
    return changed;
}

static DWORD WINAPI wasapi_capture_thread(LPVOID param) {
    (void)param;
    CoInitializeEx(NULL, COINIT_MULTITHREADED);

    float *tmp_l = (float *)malloc(65536 * sizeof(float));
    float *tmp_r = (float *)malloc(65536 * sizeof(float));

    while (InterlockedCompareExchange(&g_running, 1, 1) == 1) {
        IMMDeviceEnumerator *enm = NULL;
        IMMDevice *dev = NULL;
        IAudioClient *client = NULL;
        IAudioCaptureClient *cap = NULL;
        WAVEFORMATEX *pwfx = NULL;
        LPWSTR cur_dev_id = NULL;

        HRESULT hr = CoCreateInstance(
            &LOCAL_CLSID_MMDeviceEnumerator, NULL, CLSCTX_ALL,
            &LOCAL_IID_IMMDeviceEnumerator, (void **)&enm
        );
        if (FAILED(hr) || !enm) { Sleep(1000); continue; }

        hr = IMMDeviceEnumerator_GetDefaultAudioEndpoint(enm, eRender, eConsole, &dev);
        if (FAILED(hr) || !dev) {
            IMMDeviceEnumerator_Release(enm);
            Sleep(1000);
            continue;
        }
        IMMDevice_GetId(dev, &cur_dev_id);

        hr = IMMDevice_Activate(dev, &LOCAL_IID_IAudioClient, CLSCTX_ALL, NULL, (void **)&client);
        if (FAILED(hr) || !client) {
            if (cur_dev_id) CoTaskMemFree(cur_dev_id);
            IMMDevice_Release(dev);
            IMMDeviceEnumerator_Release(enm);
            Sleep(1000);
            continue;
        }

        hr = IAudioClient_GetMixFormat(client, &pwfx);
        if (FAILED(hr) || !pwfx) {
            IAudioClient_Release(client);
            if (cur_dev_id) CoTaskMemFree(cur_dev_id);
            IMMDevice_Release(dev);
            IMMDeviceEnumerator_Release(enm);
            Sleep(1000);
            continue;
        }

        int is_float = 0;
        int is_pcm16 = 0;
        int is_pcm32 = 0;
        if (pwfx->wFormatTag == WAVE_FORMAT_IEEE_FLOAT) {
            is_float = 1;
        } else if (pwfx->wFormatTag == WAVE_FORMAT_PCM && pwfx->wBitsPerSample == 16) {
            is_pcm16 = 1;
        } else if (pwfx->wFormatTag == WAVE_FORMAT_PCM && pwfx->wBitsPerSample == 32) {
            is_pcm32 = 1;
        } else if (pwfx->wFormatTag == WAVE_FORMAT_EXTENSIBLE && pwfx->cbSize >= 22) {
            const WAVEFORMATEXTENSIBLE *ex = (const WAVEFORMATEXTENSIBLE *)pwfx;
            if (IsEqualGUID(&ex->SubFormat, &LOCAL_KSDATAFORMAT_SUBTYPE_IEEE_FLOAT)) is_float = 1;
            else if (IsEqualGUID(&ex->SubFormat, &LOCAL_KSDATAFORMAT_SUBTYPE_PCM) && pwfx->wBitsPerSample == 16) is_pcm16 = 1;
            else if (IsEqualGUID(&ex->SubFormat, &LOCAL_KSDATAFORMAT_SUBTYPE_PCM) && pwfx->wBitsPerSample == 32) is_pcm32 = 1;
        }

        int sr = (int)pwfx->nSamplesPerSec;
        int ch = (int)pwfx->nChannels;
        if (ch < 1) ch = 2;

        /* 100ms shared-mode loopback buffer */
        REFERENCE_TIME buf_dur = 1000000;
        hr = IAudioClient_Initialize(
            client, AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK,
            buf_dur, 0, pwfx, NULL
        );
        if (SUCCEEDED(hr)) {
            hr = IAudioClient_GetService(client, &LOCAL_IID_IAudioCaptureClient, (void **)&cap);
        }
        if (SUCCEEDED(hr) && cap) {
            hr = IAudioClient_Start(client);
        }

        if (SUCCEEDED(hr) && cap && (is_float || is_pcm16 || is_pcm32)) {
            EnterCriticalSection(&g_dsp_cs);
            if (g_dsp.sample_rate != sr || !g_dsp.ring_l) {
                dsp_init_for_rate(&g_dsp, sr);
            }
            LeaveCriticalSection(&g_dsp_cs);
            InterlockedExchange(&g_wasapi_sr, sr);
            InterlockedExchange(&g_wasapi_channels, ch);
            InterlockedExchange(&g_wasapi_ready, 1);
            agent_logf("WASAPI connected: sr=%d ch=%d fmt=%s",
                       sr, ch, is_float ? "f32" : (is_pcm16 ? "s16" : "s32"));

            int silent_polls = 0;
            ULONGLONG last_dev_check = GetTickCount64();
            while (InterlockedCompareExchange(&g_running, 1, 1) == 1) {
                /* Poll default audio endpoint every 800ms so output device switches reconnect automatically */
                ULONGLONG now_ms = GetTickCount64();
                if (now_ms - last_dev_check >= 800) {
                    last_dev_check = now_ms;
                    if (check_default_device_changed(enm, cur_dev_id)) {
                        agent_logf("WASAPI default audio device changed -> reconnecting");
                        break;
                    }
                }

                UINT32 pkt_frames = 0;
                hr = IAudioCaptureClient_GetNextPacketSize(cap, &pkt_frames);
                if (FAILED(hr)) {
                    agent_logf("WASAPI GetNextPacketSize failed hr=0x%08lx -> reconnecting", (unsigned long)hr);
                    break; /* Device invalidated / unplugged -> reconnect cleanly */
                }

                if (pkt_frames == 0) {
                    silent_polls++;
                    /* Push silence zeros after ~80ms with no WASAPI packets so meters & spectrum decay smoothly */
                    if (silent_polls >= 10) {
                        int z_n = sr / 60;
                        if (z_n > 4096) z_n = 4096;
                        EnterCriticalSection(&g_dsp_cs);
                        dsp_push_silence(&g_dsp, z_n);
                        LeaveCriticalSection(&g_dsp_cs);
                        Sleep(16);
                    } else {
                        Sleep(8);
                    }
                    continue;
                }

                silent_polls = 0;
                while (pkt_frames > 0 && InterlockedCompareExchange(&g_running, 1, 1) == 1) {
                    BYTE *data = NULL;
                    UINT32 num_frames = 0;
                    DWORD flags = 0;
                    hr = IAudioCaptureClient_GetBuffer(cap, &data, &num_frames, &flags, NULL, NULL);
                    if (FAILED(hr)) break;

                    if (num_frames > 0 && tmp_l && tmp_r) {
                        UINT32 n = (num_frames > 65536u) ? 65536u : num_frames;
                        if ((flags & AUDCLNT_BUFFERFLAGS_SILENT) || !data) {
                            EnterCriticalSection(&g_dsp_cs);
                            dsp_push_silence(&g_dsp, (int)n);
                            LeaveCriticalSection(&g_dsp_cs);
                        } else {
                            if (is_float) {
                                const float *fp = (const float *)data;
                                if (ch == 1) {
                                    for (UINT32 i = 0; i < n; i++) { tmp_l[i] = fp[i]; tmp_r[i] = fp[i]; }
                                } else {
                                    for (UINT32 i = 0; i < n; i++) {
                                        tmp_l[i] = fp[i * (UINT32)ch];
                                        tmp_r[i] = fp[i * (UINT32)ch + 1];
                                    }
                                }
                            } else if (is_pcm16) {
                                const int16_t *sp = (const int16_t *)data;
                                const float inv = 1.0f / 32768.0f;
                                if (ch == 1) {
                                    for (UINT32 i = 0; i < n; i++) { float v = sp[i] * inv; tmp_l[i] = v; tmp_r[i] = v; }
                                } else {
                                    for (UINT32 i = 0; i < n; i++) {
                                        tmp_l[i] = sp[i * (UINT32)ch] * inv;
                                        tmp_r[i] = sp[i * (UINT32)ch + 1] * inv;
                                    }
                                }
                            } else if (is_pcm32) {
                                const int32_t *sp = (const int32_t *)data;
                                const float inv = 1.0f / 2147483648.0f;
                                if (ch == 1) {
                                    for (UINT32 i = 0; i < n; i++) { float v = (float)sp[i] * inv; tmp_l[i] = v; tmp_r[i] = v; }
                                } else {
                                    for (UINT32 i = 0; i < n; i++) {
                                        tmp_l[i] = (float)sp[i * (UINT32)ch] * inv;
                                        tmp_r[i] = (float)sp[i * (UINT32)ch + 1] * inv;
                                    }
                                }
                            }
                            EnterCriticalSection(&g_dsp_cs);
                            dsp_push_stereo(&g_dsp, tmp_l, tmp_r, (int)n);
                            LeaveCriticalSection(&g_dsp_cs);
                        }
                    }
                    IAudioCaptureClient_ReleaseBuffer(cap, num_frames);
                    hr = IAudioCaptureClient_GetNextPacketSize(cap, &pkt_frames);
                    if (FAILED(hr)) break;
                }
                if (FAILED(hr)) {
                    agent_logf("WASAPI capture loop hr=0x%08lx -> reconnecting", (unsigned long)hr);
                    break;
                }
            }
            IAudioClient_Stop(client);
        } else {
            agent_logf("WASAPI init failed hr=0x%08lx sr=%d ch=%d tag=%u bits=%u",
                       (unsigned long)hr, sr, ch, (unsigned)pwfx->wFormatTag, (unsigned)pwfx->wBitsPerSample);
        }

        InterlockedExchange(&g_wasapi_ready, 0);

        if (cap) IAudioCaptureClient_Release(cap);
        if (pwfx) CoTaskMemFree(pwfx);
        if (client) IAudioClient_Release(client);
        if (cur_dev_id) CoTaskMemFree(cur_dev_id);
        if (dev) IMMDevice_Release(dev);
        if (enm) IMMDeviceEnumerator_Release(enm);

        if (InterlockedCompareExchange(&g_running, 1, 1) == 1) Sleep(300);
    }

    free(tmp_l);
    free(tmp_r);
    CoUninitialize();
    return 0;
}

void dsp_wasapi_start(void) {
    if (!g_cs_init) {
        InitializeCriticalSection(&g_dsp_cs);
        g_cs_init = 1;
    }
    if (InterlockedExchange(&g_running, 1) == 1) return;
    g_thread = CreateThread(NULL, 0, wasapi_capture_thread, NULL, 0, NULL);
}

void dsp_wasapi_stop(void) {
    if (InterlockedExchange(&g_running, 0) == 0) return;
    if (g_thread) {
        WaitForSingleObject(g_thread, 2500);
        CloseHandle(g_thread);
        g_thread = NULL;
    }
    InterlockedExchange(&g_wasapi_ready, 0);
    if (g_cs_init) {
        EnterCriticalSection(&g_dsp_cs);
        dsp_free_buffers(&g_dsp);
        LeaveCriticalSection(&g_dsp_cs);
    }
}

void dsp_wasapi_get_status(DspStatus *st) {
    if (!st) return;
    /* Lock-free atomic snapshot so /health responds immediately even during FFT */
    st->ready = (int)InterlockedCompareExchange(&g_wasapi_ready, 0, 0);
    st->active = (int)InterlockedCompareExchange(&g_last_active, 0, 0);
    st->sample_rate = (int)InterlockedCompareExchange(&g_wasapi_sr, 0, 0);
    st->channels = (int)InterlockedCompareExchange(&g_wasapi_channels, 2, 2);
    st->frame_seq = (uint32_t)InterlockedCompareExchange(&g_frame_seq, 0, 0);
}
