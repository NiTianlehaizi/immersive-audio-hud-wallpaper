#ifndef DSP_WASAPI_H
#define DSP_WASAPI_H

#include <stdint.h>

#define IAUD_MAGIC        0x44554149u /* "IAUD" little-endian */
#define IAUD_VERSION      2u
#define IAUD_NUM_BINS     200u
#define IAUD_NUM_TERRAIN  384u
#define IAUD_NUM_SCOPE    1440u
#define IAUD_HEADER_SIZE  40u
#define IAUD_PAYLOAD_FLOATS (IAUD_NUM_BINS + IAUD_NUM_TERRAIN + IAUD_NUM_SCOPE * 2u)
#define IAUD_FRAME_BYTES  (IAUD_HEADER_SIZE + IAUD_PAYLOAD_FLOATS * 4u) /* 13896 bytes */

typedef struct {
    int ready;
    int active;
    int sample_rate;
    int channels;
    uint32_t frame_seq;
} DspStatus;

/* Start background WASAPI Loopback capture + DSP thread. Safe to call once. */
void dsp_wasapi_start(void);

/* Stop background capture thread cleanly. */
void dsp_wasapi_stop(void);

/* Compute latest IAUD v2 binary frame (8136 bytes) into out_buf. Returns 1 if active audio, 0 if silent. */
int dsp_wasapi_build_frame(uint8_t out_buf[IAUD_FRAME_BYTES], uint32_t *out_seq);

/* Read current WASAPI device status safely. */
void dsp_wasapi_get_status(DspStatus *st);

/* Set/get pre-volume gain compensation in dB (0..36 dB) to undo player software volume attenuation. */
void dsp_wasapi_set_comp_gain_db(double gain_db);
double dsp_wasapi_get_comp_gain_db(void);

/* Lightweight thread-safe diagnostic log (implemented in hud_media_keys.c) */
void agent_logf(const char *fmt, ...);

#endif /* DSP_WASAPI_H */
