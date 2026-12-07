/*
 * hud_media_keys.c — Zero-dependency single-file Win32 Native Audio Micro-Engine
 * for Immersive Audio Telemetry HUD (Wallpaper Engine Web Wallpaper).
 *
 * Zero Python, zero .NET, zero console window (-mwindows), zero external DLLs
 * (links only Windows system libs: ws2_32, user32, comdlg32, ole32, uuid).
 *
 * Capabilities (v2.0):
 *   - Real-time WASAPI Loopback DSP (8192/32768 FFT, 200-bar spectrum, 384-pt terrain,
 *     720-pt true signed stereo PCM vectorscope, BS.1770 LUFS) streamed at 60 FPS
 *     over RFC 6455 WebSocket `GET /ws` as 8136-byte `IAUD v2` binary frames.
 *   - Whole-track & .cue subsong offline analyzer (`POST /api/analyze`) via headless
 *     ffmpeg.exe pipe with exact foo-webview-default-theme v0.4.0 TT-DR, I-LUFS,
 *     DP Beat Tracker BPM & beats[], and 640-bucket 3-band waveform + disk cache.
 *   - Global Win32 media keys & custom hotkeys (`POST /api/control`).
 *   - Native Windows Fonts directory picker (`POST /api/pick-font`).
 *
 * Endpoints (loopback 127.0.0.1 only, default port 28766):
 *   GET  /health        -> status JSON (wasapiReady, sampleRate, hasAnalyzer, version)
 *   GET  /ws            -> RFC 6455 WebSocket binary stream (IAUD v2, 8136 bytes/frame)
 *   POST /api/analyze   -> {"path":"...","subsong":0,"trackId":"..."} -> OfflineAnalysis JSON
 *   POST /api/control   -> {"action":"playPause"|"next"|"previous","hotkey":"Alt+Space"}
 *   POST /api/pick-font -> opens Win32 file picker at C:\Windows\Fonts
 *   POST /api/shutdown  -> gracefully terminates the running micro-engine
 *
 * CLI flags:
 *   --port <N>          -> override loopback port (default 28766)
 *   --stop              -> ask an already running instance on <port> to exit cleanly
 */

#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <commdlg.h>
#include <mmsystem.h>
#include <ctype.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "dsp_wasapi.h"
#include "track_analyzer.h"

#define DEFAULT_PORT  28766
#define RECV_BUF_SIZE 16384

static volatile LONG g_running = 1;
static volatile LONG g_ws_clients = 0;
static CRITICAL_SECTION g_analyze_cs;
static CRITICAL_SECTION g_log_cs;
static int g_log_cs_init = 0;

/* =========================================================================
 * Lightweight Rotating Diagnostic Log (%LOCALAPPDATA%\ImmersiveHudCache\agent.log)
 * ========================================================================= */

static void get_agent_log_path(wchar_t *out, size_t cap) {
    wchar_t base[MAX_PATH];
    DWORD n = GetEnvironmentVariableW(L"LOCALAPPDATA", base, MAX_PATH - 64);
    if (n == 0 || n >= MAX_PATH - 64) {
        GetTempPathW(MAX_PATH - 64, base);
    }
    wchar_t dir[MAX_PATH];
    _snwprintf(dir, MAX_PATH, L"%ls\\ImmersiveHudCache", base);
    CreateDirectoryW(dir, NULL);
    _snwprintf(out, cap, L"%ls\\agent.log", dir);
}

void agent_logf(const char *fmt, ...) {
    if (!fmt) return;
    if (g_log_cs_init) EnterCriticalSection(&g_log_cs);

    wchar_t log_path[MAX_PATH];
    get_agent_log_path(log_path, MAX_PATH);

    HANDLE h = CreateFileW(log_path, FILE_APPEND_DATA | GENERIC_READ,
                           FILE_SHARE_READ | FILE_SHARE_WRITE, NULL,
                           OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (h != INVALID_HANDLE_VALUE) {
        LARGE_INTEGER sz;
        if (GetFileSizeEx(h, &sz) && sz.QuadPart > 262144) {
            CloseHandle(h);
            h = CreateFileW(log_path, GENERIC_WRITE,
                            FILE_SHARE_READ | FILE_SHARE_WRITE, NULL,
                            CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
        }
    }
    if (h != INVALID_HANDLE_VALUE) {
        SYSTEMTIME st;
        GetLocalTime(&st);
        char line[768];
        int p = snprintf(line, sizeof(line), "[%04u-%02u-%02u %02u:%02u:%02u.%03u pid=%lu] ",
                         st.wYear, st.wMonth, st.wDay,
                         st.wHour, st.wMinute, st.wSecond, st.wMilliseconds,
                         (unsigned long)GetCurrentProcessId());
        if (p < 0) p = 0;
        if ((size_t)p < sizeof(line) - 4) {
            va_list ap;
            va_start(ap, fmt);
            int m = vsnprintf(line + p, sizeof(line) - (size_t)p - 3, fmt, ap);
            va_end(ap);
            if (m > 0) {
                p += m;
                if ((size_t)p > sizeof(line) - 3) p = (int)(sizeof(line) - 3);
            }
        }
        line[p++] = '\r';
        line[p++] = '\n';
        DWORD written = 0;
        WriteFile(h, line, (DWORD)p, &written, NULL);
        CloseHandle(h);
    }

    if (g_log_cs_init) LeaveCriticalSection(&g_log_cs);
}

static LONG WINAPI unhandled_exception_logger(EXCEPTION_POINTERS *ep) {
    DWORD code = ep && ep->ExceptionRecord ? ep->ExceptionRecord->ExceptionCode : 0;
    void *addr = ep && ep->ExceptionRecord ? ep->ExceptionRecord->ExceptionAddress : NULL;
    agent_logf("FATAL unhandled exception code=0x%08lx addr=%p tid=%lu",
               (unsigned long)code, addr, (unsigned long)GetCurrentThreadId());
    return EXCEPTION_EXECUTE_HANDLER;
}

/* =========================================================================
 * Minimal RFC 3174 SHA-1 + Base64 for RFC 6455 WebSocket Handshake
 * ========================================================================= */

static uint32_t sha1_rol(uint32_t v, int bits) {
    return (v << bits) | (v >> (32 - bits));
}

static void sha1_hash(const uint8_t *data, size_t len, uint8_t out[20]) {
    uint32_t h0 = 0x67452301u;
    uint32_t h1 = 0xEFCDAB89u;
    uint32_t h2 = 0x98BADCFEu;
    uint32_t h3 = 0x10325476u;
    uint32_t h4 = 0xC3D2E1F0u;

    uint64_t bit_len = (uint64_t)len * 8u;
    size_t padded_len = ((len + 9u + 63u) / 64u) * 64u;
    uint8_t *msg = (uint8_t *)calloc(padded_len, 1);
    if (!msg) return;
    memcpy(msg, data, len);
    msg[len] = 0x80u;
    for (int i = 0; i < 8; i++) {
        msg[padded_len - 1 - i] = (uint8_t)((bit_len >> (i * 8)) & 0xFFu);
    }

    for (size_t chunk = 0; chunk < padded_len; chunk += 64) {
        uint32_t w[80];
        for (int i = 0; i < 16; i++) {
            w[i] = ((uint32_t)msg[chunk + i * 4] << 24) |
                   ((uint32_t)msg[chunk + i * 4 + 1] << 16) |
                   ((uint32_t)msg[chunk + i * 4 + 2] << 8) |
                   ((uint32_t)msg[chunk + i * 4 + 3]);
        }
        for (int i = 16; i < 80; i++) {
            w[i] = sha1_rol(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
        }

        uint32_t a = h0, b = h1, c = h2, d = h3, e = h4;
        for (int i = 0; i < 80; i++) {
            uint32_t f, k;
            if (i < 20)      { f = (b & c) | ((~b) & d); k = 0x5A827999u; }
            else if (i < 40) { f = b ^ c ^ d;            k = 0x6ED9EBA1u; }
            else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8F1BBCDCu; }
            else             { f = b ^ c ^ d;            k = 0xCA62C1D6u; }
            uint32_t temp = sha1_rol(a, 5) + f + e + k + w[i];
            e = d; d = c; c = sha1_rol(b, 30); b = a; a = temp;
        }
        h0 += a; h1 += b; h2 += c; h3 += d; h4 += e;
    }

    free(msg);
    uint32_t hs[5] = { h0, h1, h2, h3, h4 };
    for (int i = 0; i < 5; i++) {
        out[i * 4 + 0] = (uint8_t)((hs[i] >> 24) & 0xFFu);
        out[i * 4 + 1] = (uint8_t)((hs[i] >> 16) & 0xFFu);
        out[i * 4 + 2] = (uint8_t)((hs[i] >> 8) & 0xFFu);
        out[i * 4 + 3] = (uint8_t)(hs[i] & 0xFFu);
    }
}

static void base64_encode(const uint8_t *in, size_t len, char *out) {
    static const char tbl[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    size_t j = 0;
    for (size_t i = 0; i < len; i += 3) {
        uint32_t v = ((uint32_t)in[i]) << 16;
        if (i + 1 < len) v |= ((uint32_t)in[i + 1]) << 8;
        if (i + 2 < len) v |= ((uint32_t)in[i + 2]);
        out[j++] = tbl[(v >> 18) & 0x3Fu];
        out[j++] = tbl[(v >> 12) & 0x3Fu];
        out[j++] = (i + 1 < len) ? tbl[(v >> 6) & 0x3Fu] : '=';
        out[j++] = (i + 2 < len) ? tbl[v & 0x3Fu] : '=';
    }
    out[j] = '\0';
}

/* =========================================================================
 * Keyboard / Media-Key Helpers
 * ========================================================================= */

static int is_extended_vk(WORD vk) {
    switch (vk) {
        case VK_LEFT: case VK_RIGHT: case VK_UP: case VK_DOWN:
        case VK_INSERT: case VK_DELETE: case VK_HOME: case VK_END:
        case VK_PRIOR: case VK_NEXT:
        case VK_MEDIA_PLAY_PAUSE: case VK_MEDIA_NEXT_TRACK:
        case VK_MEDIA_PREV_TRACK: case VK_MEDIA_STOP:
        case VK_VOLUME_UP: case VK_VOLUME_DOWN: case VK_VOLUME_MUTE:
        case VK_LWIN: case VK_RWIN: case VK_RCONTROL: case VK_RMENU:
            return 1;
        default:
            return 0;
    }
}

static INPUT make_key_input(WORD vk, int key_up) {
    INPUT inp;
    ZeroMemory(&inp, sizeof(inp));
    inp.type = INPUT_KEYBOARD;
    inp.ki.wVk = vk;
    inp.ki.wScan = (WORD)MapVirtualKeyW(vk, MAPVK_VK_TO_VSC);
    DWORD flags = 0;
    if (is_extended_vk(vk)) flags |= KEYEVENTF_EXTENDEDKEY;
    if (key_up) flags |= KEYEVENTF_KEYUP;
    inp.ki.dwFlags = flags;
    return inp;
}

static int ieq(const char *a, const char *b) {
    while (*a && *b) {
        if (tolower((unsigned char)*a) != tolower((unsigned char)*b)) return 0;
        a++;
        b++;
    }
    return *a == '\0' && *b == '\0';
}

static WORD parse_token_vk(const char *tok, int *is_mod) {
    *is_mod = 0;
    if (ieq(tok, "ctrl") || ieq(tok, "control")) { *is_mod = 1; return VK_CONTROL; }
    if (ieq(tok, "alt") || ieq(tok, "menu"))     { *is_mod = 1; return VK_MENU; }
    if (ieq(tok, "shift"))                       { *is_mod = 1; return VK_SHIFT; }
    if (ieq(tok, "win") || ieq(tok, "meta") || ieq(tok, "super")) { *is_mod = 1; return VK_LWIN; }

    if (ieq(tok, "space") || ieq(tok, " "))            return VK_SPACE;
    if (ieq(tok, "left") || ieq(tok, "arrowleft"))     return VK_LEFT;
    if (ieq(tok, "right") || ieq(tok, "arrowright"))   return VK_RIGHT;
    if (ieq(tok, "up") || ieq(tok, "arrowup"))         return VK_UP;
    if (ieq(tok, "down") || ieq(tok, "arrowdown"))     return VK_DOWN;
    if (ieq(tok, "enter") || ieq(tok, "return"))       return VK_RETURN;
    if (ieq(tok, "tab"))                               return VK_TAB;
    if (ieq(tok, "esc") || ieq(tok, "escape"))         return VK_ESCAPE;
    if (ieq(tok, "backspace"))                         return VK_BACK;
    if (ieq(tok, "delete") || ieq(tok, "del"))         return VK_DELETE;
    if (ieq(tok, "insert") || ieq(tok, "ins"))         return VK_INSERT;
    if (ieq(tok, "home"))                              return VK_HOME;
    if (ieq(tok, "end"))                               return VK_END;
    if (ieq(tok, "pageup") || ieq(tok, "pgup"))        return VK_PRIOR;
    if (ieq(tok, "pagedown") || ieq(tok, "pgdn"))      return VK_NEXT;

    if (ieq(tok, "mediaplaypause") || ieq(tok, "playpause")) return VK_MEDIA_PLAY_PAUSE;
    if (ieq(tok, "medianext") || ieq(tok, "mediatracknext")) return VK_MEDIA_NEXT_TRACK;
    if (ieq(tok, "mediaprev") || ieq(tok, "mediatrackprevious")) return VK_MEDIA_PREV_TRACK;
    if (ieq(tok, "mediastop"))                               return VK_MEDIA_STOP;

    if ((tok[0] == 'F' || tok[0] == 'f') && tok[1] >= '1' && tok[1] <= '9') {
        int fnum = atoi(tok + 1);
        if (fnum >= 1 && fnum <= 24) return (WORD)(VK_F1 + (fnum - 1));
    }
    if (tok[0] != '\0' && tok[1] == '\0') {
        unsigned char c = (unsigned char)toupper((unsigned char)tok[0]);
        if ((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')) return (WORD)c;
    }
    return 0;
}

static int send_hotkey_combo(const char *combo) {
    WORD mods[4];
    int n_mods = 0;
    WORD main_vk = 0;

    char copy[128];
    strncpy(copy, combo, sizeof(copy) - 1);
    copy[sizeof(copy) - 1] = '\0';

    char *p = copy;
    while (*p) {
        char *plus = strchr(p, '+');
        if (plus) *plus = '\0';
        while (*p && isspace((unsigned char)*p)) p++;
        char *end = p + strlen(p);
        while (end > p && isspace((unsigned char)*(end - 1))) *(--end) = '\0';

        if (*p) {
            int is_mod = 0;
            WORD vk = parse_token_vk(p, &is_mod);
            if (vk == 0) return 0;
            if (is_mod) {
                int dup = 0;
                for (int i = 0; i < n_mods; i++) if (mods[i] == vk) dup = 1;
                if (!dup && n_mods < 4) mods[n_mods++] = vk;
            } else {
                main_vk = vk;
            }
        }
        if (!plus) break;
        p = plus + 1;
    }

    if (main_vk == 0) return 0;

    INPUT down_seq[5];
    int n_down = 0;
    for (int i = 0; i < n_mods; i++) down_seq[n_down++] = make_key_input(mods[i], 0);
    down_seq[n_down++] = make_key_input(main_vk, 0);

    UINT sent1 = SendInput((UINT)n_down, down_seq, sizeof(INPUT));
    Sleep(18);

    INPUT up_seq[5];
    int n_up = 0;
    up_seq[n_up++] = make_key_input(main_vk, 1);
    for (int i = n_mods - 1; i >= 0; i--) up_seq[n_up++] = make_key_input(mods[i], 1);

    UINT sent2 = SendInput((UINT)n_up, up_seq, sizeof(INPUT));
    if (sent1 == (UINT)n_down && sent2 == (UINT)n_up) return 1;

    for (int i = 0; i < n_mods; i++) {
        keybd_event((BYTE)mods[i], (BYTE)MapVirtualKeyW(mods[i], MAPVK_VK_TO_VSC),
                    is_extended_vk(mods[i]) ? KEYEVENTF_EXTENDEDKEY : 0, 0);
    }
    keybd_event((BYTE)main_vk, (BYTE)MapVirtualKeyW(main_vk, MAPVK_VK_TO_VSC),
                is_extended_vk(main_vk) ? KEYEVENTF_EXTENDEDKEY : 0, 0);
    Sleep(18);
    keybd_event((BYTE)main_vk, (BYTE)MapVirtualKeyW(main_vk, MAPVK_VK_TO_VSC),
                KEYEVENTF_KEYUP | (is_extended_vk(main_vk) ? KEYEVENTF_EXTENDEDKEY : 0), 0);
    for (int i = n_mods - 1; i >= 0; i--) {
        keybd_event((BYTE)mods[i], (BYTE)MapVirtualKeyW(mods[i], MAPVK_VK_TO_VSC),
                    KEYEVENTF_KEYUP | (is_extended_vk(mods[i]) ? KEYEVENTF_EXTENDEDKEY : 0), 0);
    }
    return 1;
}

static int send_single_vk(WORD vk) {
    INPUT seq[2];
    seq[0] = make_key_input(vk, 0);
    seq[1] = make_key_input(vk, 1);
    if (SendInput(2, seq, sizeof(INPUT)) == 2) return 1;
    DWORD ext = is_extended_vk(vk) ? KEYEVENTF_EXTENDEDKEY : 0;
    BYTE scan = (BYTE)MapVirtualKeyW(vk, MAPVK_VK_TO_VSC);
    keybd_event((BYTE)vk, scan, ext, 0);
    Sleep(12);
    keybd_event((BYTE)vk, scan, ext | KEYEVENTF_KEYUP, 0);
    return 1;
}

/* =========================================================================
 * Minimal JSON Parsing & HTTP Helpers
 * ========================================================================= */

static int hex_val(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

static size_t append_utf8(uint32_t cp, char *out, size_t idx, size_t out_sz) {
    if (cp < 0x80u) {
        if (idx + 1 < out_sz) out[idx++] = (char)cp;
    } else if (cp < 0x800u) {
        if (idx + 2 < out_sz) {
            out[idx++] = (char)(0xC0u | (cp >> 6));
            out[idx++] = (char)(0x80u | (cp & 0x3Fu));
        }
    } else if (cp < 0x10000u) {
        if (idx + 3 < out_sz) {
            out[idx++] = (char)(0xE0u | (cp >> 12));
            out[idx++] = (char)(0x80u | ((cp >> 6) & 0x3Fu));
            out[idx++] = (char)(0x80u | (cp & 0x3Fu));
        }
    } else {
        if (idx + 4 < out_sz) {
            out[idx++] = (char)(0xF0u | (cp >> 18));
            out[idx++] = (char)(0x80u | ((cp >> 12) & 0x3Fu));
            out[idx++] = (char)(0x80u | ((cp >> 6) & 0x3Fu));
            out[idx++] = (char)(0x80u | (cp & 0x3Fu));
        }
    }
    return idx;
}

/* Safe flat JSON string extractor supporting escapes & \uXXXX */
static int extract_json_string(const char *json, const char *key, char *out, size_t out_sz) {
    out[0] = '\0';
    char pat[64];
    snprintf(pat, sizeof(pat), "\"%s\"", key);
    const char *k = strstr(json, pat);
    if (!k) return 0;
    k += strlen(pat);
    while (*k && (isspace((unsigned char)*k) || *k == ':')) k++;
    if (*k != '"') return 0;
    k++;
    size_t idx = 0;
    while (*k && *k != '"' && idx + 1 < out_sz) {
        if (*k == '\\' && *(k + 1)) {
            k++;
            char esc = *k++;
            if (esc == '"' || esc == '\\' || esc == '/') {
                out[idx++] = esc;
            } else if (esc == 'n') {
                out[idx++] = '\n';
            } else if (esc == 'r') {
                out[idx++] = '\r';
            } else if (esc == 't') {
                out[idx++] = '\t';
            } else if (esc == 'u' && k[0] && k[1] && k[2] && k[3]) {
                int h0 = hex_val(k[0]), h1 = hex_val(k[1]), h2 = hex_val(k[2]), h3 = hex_val(k[3]);
                if (h0 >= 0 && h1 >= 0 && h2 >= 0 && h3 >= 0) {
                    uint32_t cp = (uint32_t)((h0 << 12) | (h1 << 8) | (h2 << 4) | h3);
                    k += 4;
                    if (cp >= 0xD800u && cp <= 0xDBFFu && k[0] == '\\' && k[1] == 'u' &&
                        k[2] && k[3] && k[4] && k[5]) {
                        int l0 = hex_val(k[2]), l1 = hex_val(k[3]), l2 = hex_val(k[4]), l3 = hex_val(k[5]);
                        if (l0 >= 0 && l1 >= 0 && l2 >= 0 && l3 >= 0) {
                            uint32_t lo = (uint32_t)((l0 << 12) | (l1 << 8) | (l2 << 4) | l3);
                            if (lo >= 0xDC00u && lo <= 0xDFFFu) {
                                cp = 0x10000u + (((cp - 0xD800u) << 10) | (lo - 0xDC00u));
                                k += 6;
                            }
                        }
                    }
                    idx = append_utf8(cp, out, idx, out_sz);
                }
            } else {
                out[idx++] = esc;
            }
        } else {
            out[idx++] = *k++;
        }
    }
    out[idx] = '\0';
    return 1;
}

static double extract_json_double(const char *json, const char *key, double default_val) {
    char pat[64];
    snprintf(pat, sizeof(pat), "\"%s\"", key);
    const char *k = strstr(json, pat);
    if (!k) return default_val;
    k += strlen(pat);
    while (*k && (isspace((unsigned char)*k) || *k == ':')) k++;
    if (*k == '"') k++;
    if (*k == '-' || *k == '+' || *k == '.' || isdigit((unsigned char)*k)) {
        return atof(k);
    }
    return default_val;
}

static int extract_json_int(const char *json, const char *key, int default_val) {
    char pat[64];
    snprintf(pat, sizeof(pat), "\"%s\"", key);
    const char *k = strstr(json, pat);
    if (!k) return default_val;
    k += strlen(pat);
    while (*k && (isspace((unsigned char)*k) || *k == ':')) k++;
    if (*k == '"') k++;
    if (*k == '-' || isdigit((unsigned char)*k)) {
        return atoi(k);
    }
    return default_val;
}

static void json_escape(const char *src, char *dst, size_t dst_sz) {
    size_t j = 0;
    for (size_t i = 0; src[i] && j + 2 < dst_sz; i++) {
        if (src[i] == '"' || src[i] == '\\') {
            dst[j++] = '\\';
        }
        dst[j++] = src[i];
    }
    dst[j] = '\0';
}

static int send_all(SOCKET s, const void *data, size_t len) {
    const char *p = (const char *)data;
    size_t rem = len;
    while (rem > 0) {
        int chunk = rem > 65536u ? 65536 : (int)rem;
        int n = send(s, p, chunk, 0);
        if (n <= 0) return 0;
        p += n;
        rem -= (size_t)n;
    }
    return 1;
}

static void send_http_response(SOCKET client, int status, const char *status_text, const char *json_body) {
    size_t body_len = json_body ? strlen(json_body) : 0;
    char hdr[512];
    int hdr_len = snprintf(
        hdr, sizeof(hdr),
        "HTTP/1.1 %d %s\r\n"
        "Content-Type: application/json; charset=utf-8\r\n"
        "Content-Length: %zu\r\n"
        "Access-Control-Allow-Origin: *\r\n"
        "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
        "Access-Control-Allow-Headers: Content-Type\r\n"
        "Access-Control-Allow-Private-Network: true\r\n"
        "Connection: close\r\n"
        "\r\n",
        status, status_text, body_len
    );
    if (hdr_len > 0) {
        send_all(client, hdr, (size_t)hdr_len);
        if (body_len > 0) {
            send_all(client, json_body, body_len);
        }
    }
}

static int parse_header_value(const char *headers, const char *name, char *out, size_t out_sz) {
    out[0] = '\0';
    size_t nlen = strlen(name);
    const char *p = headers;
    while (*p) {
        const char *nl = strstr(p, "\r\n");
        size_t line_len = nl ? (size_t)(nl - p) : strlen(p);
        if (line_len == 0) break;
        if (line_len > nlen && _strnicmp(p, name, nlen) == 0 && p[nlen] == ':') {
            const char *v = p + nlen + 1;
            const char *end = p + line_len;
            while (v < end && (*v == ' ' || *v == '\t')) v++;
            while (end > v && (*(end - 1) == ' ' || *(end - 1) == '\t')) end--;
            size_t copy_len = (size_t)(end - v);
            if (copy_len >= out_sz) copy_len = out_sz - 1;
            memcpy(out, v, copy_len);
            out[copy_len] = '\0';
            return 1;
        }
        if (!nl) break;
        p = nl + 2;
    }
    return 0;
}

static int parse_content_length(const char *headers) {
    char val[32];
    if (parse_header_value(headers, "Content-Length", val, sizeof(val))) {
        return atoi(val);
    }
    return 0;
}

/* =========================================================================
 * RFC 6455 WebSocket Handler (`GET /ws`)
 * ========================================================================= */

static void handle_websocket(SOCKET client, const char *headers) {
    char ws_key[128];
    if (!parse_header_value(headers, "Sec-WebSocket-Key", ws_key, sizeof(ws_key)) || !ws_key[0]) {
        send_http_response(client, 400, "Bad Request", "{\"ok\":false,\"error\":\"missing Sec-WebSocket-Key\"}");
        return;
    }

    char concat[256];
    snprintf(concat, sizeof(concat), "%s258EAFA5-E914-47DA-95CA-C5AB0DC85B11", ws_key);
    uint8_t digest[20];
    sha1_hash((const uint8_t *)concat, strlen(concat), digest);
    char accept_b64[64];
    base64_encode(digest, 20, accept_b64);

    char resp[512];
    int rlen = snprintf(
        resp, sizeof(resp),
        "HTTP/1.1 101 Switching Protocols\r\n"
        "Upgrade: websocket\r\n"
        "Connection: Upgrade\r\n"
        "Sec-WebSocket-Accept: %s\r\n"
        "\r\n",
        accept_b64
    );
    if (rlen <= 0 || !send_all(client, resp, (size_t)rlen)) return;

    BOOL nodelay = TRUE;
    setsockopt(client, IPPROTO_TCP, TCP_NODELAY, (const char *)&nodelay, sizeof(nodelay));
    DWORD snd_tv = 2000;
    setsockopt(client, SOL_SOCKET, SO_SNDTIMEO, (const char *)&snd_tv, sizeof(snd_tv));

    InterlockedIncrement(&g_ws_clients);

    uint8_t *pkt = (uint8_t *)malloc(4 + IAUD_FRAME_BYTES);
    if (pkt) {
        pkt[0] = 0x82u; /* FIN=1, binary frame */
        pkt[1] = 0x7Eu; /* 16-bit extended payload length (unmasked server->client) */
        pkt[2] = (uint8_t)((IAUD_FRAME_BYTES >> 8) & 0xFFu);
        pkt[3] = (uint8_t)(IAUD_FRAME_BYTES & 0xFFu);

        uint32_t seq = 0;
        LARGE_INTEGER qpf, next_tick, now_tick;
        QueryPerformanceFrequency(&qpf);
        QueryPerformanceCounter(&next_tick);
        double frame_ticks = (double)qpf.QuadPart / 60.0; /* exact 16.6667 ms @ 60.0 FPS */

        while (InterlockedCompareExchange(&g_running, 1, 1) == 1) {
            /* Non-blocking check for client close / ping frames */
            fd_set rfds;
            FD_ZERO(&rfds);
            FD_SET(client, &rfds);
            struct timeval tv0 = { 0, 0 };
            if (select(0, &rfds, NULL, NULL, &tv0) > 0) {
                uint8_t inbuf[256];
                int rn = recv(client, (char *)inbuf, sizeof(inbuf), 0);
                if (rn <= 0) break;
                uint8_t opcode = inbuf[0] & 0x0Fu;
                if (opcode == 0x08u) {
                    /* Close frame: echo close and disconnect */
                    uint8_t close_f[2] = { 0x88u, 0x00u };
                    send_all(client, close_f, 2);
                    break;
                } else if (opcode == 0x09u) {
                    /* Ping -> Pong */
                    uint8_t pong_f[2] = { 0x8Au, 0x00u };
                    send_all(client, pong_f, 2);
                }
            }

            int active = dsp_wasapi_build_frame(pkt + 4, &seq);
            if (!send_all(client, pkt, 4 + IAUD_FRAME_BYTES)) {
                break;
            }
            if (active) {
                next_tick.QuadPart += (LONGLONG)frame_ticks;
                QueryPerformanceCounter(&now_tick);
                double rem_ms = (double)(next_tick.QuadPart - now_tick.QuadPart) * 1000.0 / (double)qpf.QuadPart;
                if (rem_ms > 25.0 || rem_ms < -50.0) {
                    next_tick = now_tick;
                    Sleep(16);
                } else if (rem_ms >= 1.0) {
                    Sleep((DWORD)rem_ms);
                }
            } else {
                Sleep(150);
                QueryPerformanceCounter(&next_tick);
            }
        }
        free(pkt);
    }

    InterlockedDecrement(&g_ws_clients);
}

/* =========================================================================
 * Native Font Picker Dialog
 * ========================================================================= */

static int pick_font_dialog_utf8(char *out_utf8, size_t out_sz) {
    wchar_t file_buf[MAX_PATH * 2];
    ZeroMemory(file_buf, sizeof(file_buf));

    wchar_t init_dir[MAX_PATH];
    UINT wlen = GetWindowsDirectoryW(init_dir, MAX_PATH - 10);
    if (wlen > 0 && wlen < MAX_PATH - 10) {
        wcscat(init_dir, L"\\Fonts");
    } else {
        wcscpy(init_dir, L"C:\\Windows\\Fonts");
    }

    OPENFILENAMEW ofn;
    ZeroMemory(&ofn, sizeof(ofn));
    ofn.lStructSize = sizeof(ofn);
    ofn.hwndOwner = NULL;
    ofn.lpstrFilter = L"Font Files (*.ttf;*.otf;*.ttc;*.woff;*.woff2)\0*.ttf;*.otf;*.ttc;*.woff;*.woff2\0All Files (*.*)\0*.*\0";
    ofn.lpstrFile = file_buf;
    ofn.nMaxFile = (DWORD)(sizeof(file_buf) / sizeof(file_buf[0]));
    ofn.lpstrInitialDir = init_dir;
    ofn.lpstrTitle = L"\x9009\x62E9\x5B57\x4F53\x6587\x4EF6 (Windows Fonts)";
    ofn.Flags = OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR | OFN_EXPLORER;

    if (!GetOpenFileNameW(&ofn)) return 0;
    int n = WideCharToMultiByte(CP_UTF8, 0, file_buf, -1, out_utf8, (int)out_sz, NULL, NULL);
    return n > 1 ? 1 : 0;
}

/* =========================================================================
 * Per-Connection Worker Thread
 * ========================================================================= */

typedef struct {
    SOCKET client;
    int port;
} ClientCtx;

static DWORD WINAPI client_thread_proc(LPVOID arg) {
    ClientCtx *ctx = (ClientCtx *)arg;
    SOCKET client = ctx->client;
    int port = ctx->port;
    free(ctx);

    DWORD tv = 2000;
    setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, (const char *)&tv, sizeof(tv));
    setsockopt(client, SOL_SOCKET, SO_SNDTIMEO, (const char *)&tv, sizeof(tv));

    char *buf = (char *)malloc(RECV_BUF_SIZE);
    if (!buf) {
        closesocket(client);
        return 0;
    }

    int total = 0;
    char *hdr_end = NULL;
    while (total < RECV_BUF_SIZE - 1) {
        int n = recv(client, buf + total, RECV_BUF_SIZE - 1 - total, 0);
        if (n <= 0) break;
        total += n;
        buf[total] = '\0';
        hdr_end = strstr(buf, "\r\n\r\n");
        if (hdr_end) {
            int cl = parse_content_length(buf);
            int body_have = total - (int)((hdr_end + 4) - buf);
            if (body_have >= cl) break;
        }
    }

    if (total <= 0) {
        free(buf);
        closesocket(client);
        return 0;
    }

    char method[16] = {0};
    char path[256] = {0};
    sscanf(buf, "%15s %255s", method, path);
    /* Strip query string if present */
    char *qmark = strchr(path, '?');
    if (qmark) *qmark = '\0';

    const char *body = hdr_end ? (hdr_end + 4) : "";

    if (strcmp(method, "OPTIONS") == 0) {
        send_http_response(client, 204, "No Content", "");
    } else if (strcmp(method, "GET") == 0 && strcmp(path, "/ws") == 0) {
        handle_websocket(client, buf);
    } else if (strcmp(method, "GET") == 0 && strcmp(path, "/health") == 0) {
        DspStatus st;
        dsp_wasapi_get_status(&st);
        LONG ws_n = InterlockedCompareExchange(&g_ws_clients, 0, 0);
        double comp_db = dsp_wasapi_get_comp_gain_db();
        char j[512];
        snprintf(
            j, sizeof(j),
            "{\"ok\":true,\"agent\":\"hud-media-keys\",\"version\":\"2.2\",\"port\":%d,"
            "\"wasapiReady\":%s,\"active\":%s,\"sampleRate\":%d,\"channels\":%d,"
            "\"hasAnalyzer\":true,\"wsClients\":%ld,\"compGainDb\":%.2f}",
            port,
            st.ready ? "true" : "false",
            st.active ? "true" : "false",
            st.sample_rate,
            st.channels,
            ws_n,
            comp_db
        );
        send_http_response(client, 200, "OK", j);
    } else if (strcmp(method, "POST") == 0 && strcmp(path, "/api/gain") == 0) {
        double gdb = extract_json_double(body, "gainDb", -9999.0);
        if (gdb < -1000.0) {
            double vdb = extract_json_double(body, "volumeDb", 0.0);
            gdb = (vdb < 0.0) ? -vdb : 0.0;
        }
        dsp_wasapi_set_comp_gain_db(gdb);
        double applied = dsp_wasapi_get_comp_gain_db();
        char j[128];
        snprintf(j, sizeof(j), "{\"ok\":true,\"compGainDb\":%.2f}", applied);
        send_http_response(client, 200, "OK", j);
    } else if (strcmp(method, "POST") == 0 && strcmp(path, "/api/shutdown") == 0) {
        agent_logf("Received POST /api/shutdown -> stopping cleanly");
        send_http_response(client, 200, "OK", "{\"ok\":true,\"stopping\":true}");
        InterlockedExchange(&g_running, 0);
    } else if (strcmp(method, "POST") == 0 && strcmp(path, "/api/analyze") == 0) {
        char file_path[2048] = {0};
        char track_id[256] = {0};
        extract_json_string(body, "path", file_path, sizeof(file_path));
        extract_json_string(body, "trackId", track_id, sizeof(track_id));
        int subsong = extract_json_int(body, "subsong", 0);

        if (!file_path[0]) {
            send_http_response(client, 400, "Bad Request", "{\"ok\":false,\"error\":\"missing path\"}");
        } else {
            DWORD long_tv = 20000;
            setsockopt(client, SOL_SOCKET, SO_SNDTIMEO, (const char *)&long_tv, sizeof(long_tv));

            EnterCriticalSection(&g_analyze_cs);
            char *res_json = track_analyze_json(file_path, subsong, track_id);
            LeaveCriticalSection(&g_analyze_cs);

            if (res_json) {
                send_http_response(client, 200, "OK", res_json);
                free(res_json);
            } else {
                send_http_response(client, 500, "Internal Server Error",
                                   "{\"ok\":false,\"error\":\"ffmpeg or file decode failed\"}");
            }
        }
    } else if (strcmp(method, "POST") == 0 && strcmp(path, "/api/pick-font") == 0) {
        char picked[1024] = {0};
        if (pick_font_dialog_utf8(picked, sizeof(picked))) {
            char esc[2048];
            json_escape(picked, esc, sizeof(esc));
            char j[2300];
            snprintf(j, sizeof(j), "{\"ok\":true,\"path\":\"%s\"}", esc);
            send_http_response(client, 200, "OK", j);
        } else {
            send_http_response(client, 200, "OK", "{\"ok\":false,\"cancelled\":true}");
        }
    } else if (strcmp(method, "POST") == 0 && strcmp(path, "/api/control") == 0) {
        char action[64] = {0};
        char hotkey[128] = {0};
        extract_json_string(body, "action", action, sizeof(action));
        extract_json_string(body, "hotkey", hotkey, sizeof(hotkey));

        if (hotkey[0] != '\0') {
            int ok = send_hotkey_combo(hotkey);
            char esc[256];
            json_escape(hotkey, esc, sizeof(esc));
            char j[384];
            snprintf(
                j, sizeof(j),
                "{\"ok\":%s,\"method\":\"hotkey\",\"detail\":\"%s\"}",
                ok ? "true" : "false", esc
            );
            send_http_response(client, ok ? 200 : 400, ok ? "OK" : "Bad Request", j);
        } else {
            WORD vk = 0;
            const char *name = "";
            if (ieq(action, "playPause") || ieq(action, "play_pause")) {
                vk = VK_MEDIA_PLAY_PAUSE; name = "VK_MEDIA_PLAY_PAUSE";
            } else if (ieq(action, "next")) {
                vk = VK_MEDIA_NEXT_TRACK; name = "VK_MEDIA_NEXT_TRACK";
            } else if (ieq(action, "previous") || ieq(action, "prev")) {
                vk = VK_MEDIA_PREV_TRACK; name = "VK_MEDIA_PREV_TRACK";
            } else if (ieq(action, "stop")) {
                vk = VK_MEDIA_STOP; name = "VK_MEDIA_STOP";
            }
            if (vk != 0) {
                int ok = send_single_vk(vk);
                char j[256];
                snprintf(
                    j, sizeof(j),
                    "{\"ok\":%s,\"method\":\"micro_agent\",\"detail\":\"%s\"}",
                    ok ? "true" : "false", name
                );
                send_http_response(client, 200, "OK", j);
            } else {
                send_http_response(client, 400, "Bad Request",
                                   "{\"ok\":false,\"method\":\"micro_agent\",\"detail\":\"unsupported action\"}");
            }
        }
    } else {
        send_http_response(client, 404, "Not Found", "{\"ok\":false,\"detail\":\"not found\"}");
    }

    free(buf);
    closesocket(client);
    return 0;
}

/* =========================================================================
 * Stop Client & Server Main Loop
 * ========================================================================= */

static int send_stop_request(int port) {
    WSADATA wsa;
    if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) return 1;
    SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (s == INVALID_SOCKET) { WSACleanup(); return 1; }

    DWORD tv = 1200;
    setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, (const char *)&tv, sizeof(tv));
    setsockopt(s, SOL_SOCKET, SO_SNDTIMEO, (const char *)&tv, sizeof(tv));

    struct sockaddr_in addr;
    ZeroMemory(&addr, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = htons((u_short)port);

    int ok = 0;
    if (connect(s, (struct sockaddr *)&addr, sizeof(addr)) == 0) {
        const char *req =
            "POST /api/shutdown HTTP/1.1\r\n"
            "Host: 127.0.0.1\r\n"
            "Content-Length: 2\r\n"
            "Connection: close\r\n\r\n{}";
        send(s, req, (int)strlen(req), 0);
        char buf[256];
        recv(s, buf, sizeof(buf) - 1, 0);
        ok = 1;
    }
    closesocket(s);
    WSACleanup();
    return ok ? 0 : 1;
}

static int run_server(int port) {
    char mutex_name[64];
    snprintf(mutex_name, sizeof(mutex_name), "Local\\ImmersiveHudMediaKeys_%d", port);
    HANDLE hMutex = CreateMutexA(NULL, TRUE, mutex_name);
    if (!hMutex || GetLastError() == ERROR_ALREADY_EXISTS) {
        if (hMutex) CloseHandle(hMutex);
        agent_logf("Startup skipped: instance already running on port %d", port);
        return 0; /* Already running cleanly */
    }

    WSADATA wsa;
    if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) {
        agent_logf("WSAStartup failed");
        CloseHandle(hMutex);
        return 1;
    }

    SOCKET srv = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (srv == INVALID_SOCKET) {
        agent_logf("socket() failed err=%d", WSAGetLastError());
        WSACleanup();
        CloseHandle(hMutex);
        return 1;
    }

    BOOL reuse = TRUE;
    setsockopt(srv, SOL_SOCKET, SO_REUSEADDR, (const char *)&reuse, sizeof(reuse));

    struct sockaddr_in addr;
    ZeroMemory(&addr, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = htons((u_short)port);

    if (bind(srv, (struct sockaddr *)&addr, sizeof(addr)) == SOCKET_ERROR ||
        listen(srv, 32) == SOCKET_ERROR) {
        agent_logf("bind/listen failed on port %d err=%d", port, WSAGetLastError());
        closesocket(srv);
        WSACleanup();
        CloseHandle(hMutex);
        return 1;
    }

    agent_logf("Micro-engine v2.2 started on 127.0.0.1:%d", port);

    timeBeginPeriod(1);
    InitializeCriticalSection(&g_analyze_cs);
    dsp_wasapi_start();

    while (InterlockedCompareExchange(&g_running, 1, 1) == 1) {
        fd_set rfds;
        FD_ZERO(&rfds);
        FD_SET(srv, &rfds);
        struct timeval tv = { 0, 200000 }; /* 200 ms poll for clean shutdown */
        int ready = select(0, &rfds, NULL, NULL, &tv);
        if (ready <= 0) continue;

        SOCKET client = accept(srv, NULL, NULL);
        if (client == INVALID_SOCKET) continue;

        ClientCtx *ctx = (ClientCtx *)malloc(sizeof(ClientCtx));
        if (!ctx) {
            closesocket(client);
            continue;
        }
        ctx->client = client;
        ctx->port = port;
        HANDLE ht = CreateThread(NULL, 0, client_thread_proc, ctx, 0, NULL);
        if (ht) {
            CloseHandle(ht);
        } else {
            free(ctx);
            closesocket(client);
        }
    }

    /* Give active WebSocket threads a moment to observe g_running == 0 */
    Sleep(250);
    dsp_wasapi_stop();
    DeleteCriticalSection(&g_analyze_cs);
    timeEndPeriod(1);

    closesocket(srv);
    WSACleanup();
    ReleaseMutex(hMutex);
    CloseHandle(hMutex);
    agent_logf("Micro-engine exited cleanly");
    return 0;
}

int WINAPI WinMain(HINSTANCE hInst, HINSTANCE hPrev, LPSTR lpCmdLine, int nShowCmd) {
    (void)hInst; (void)hPrev; (void)nShowCmd;
    InitializeCriticalSection(&g_log_cs);
    g_log_cs_init = 1;
    SetUnhandledExceptionFilter(unhandled_exception_logger);

    int port = DEFAULT_PORT;
    int do_stop = 0;

    if (lpCmdLine && *lpCmdLine) {
        char copy[512];
        strncpy(copy, lpCmdLine, sizeof(copy) - 1);
        copy[sizeof(copy) - 1] = '\0';
        char *tok = strtok(copy, " \t");
        while (tok) {
            if (ieq(tok, "--stop")) {
                do_stop = 1;
            } else if (ieq(tok, "--port")) {
                char *val = strtok(NULL, " \t");
                if (val) {
                    int p = atoi(val);
                    if (p >= 1024 && p <= 65535) port = p;
                }
            }
            tok = strtok(NULL, " \t");
        }
    }

    if (do_stop) return send_stop_request(port);
    return run_server(port);
}
