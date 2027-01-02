#include "core.h"

void ring_init(ring_t *rb) { rb->head = 0; rb->count = 0; rb->dropped = 0; }

void ring_push(ring_t *rb, uint16_t s) {
    if (rb->count == RB_CAPACITY) {
        rb->head = (rb->head + 1) % RB_CAPACITY;
        rb->count--;
        rb->dropped++;
    }
    rb->data[(rb->head + rb->count) % RB_CAPACITY] = s;
    rb->count++;
}

bool ring_pop(ring_t *rb, uint16_t *out) {
    if (!rb->count) return false;
    *out = rb->data[rb->head];
    rb->head = (rb->head + 1) % RB_CAPACITY;
    rb->count--;
    return true;
}

size_t ring_count(const ring_t *rb) { return rb->count; }

int median_filter(const uint16_t *s, size_t n, uint16_t *out) {
    uint16_t v[MEDIAN_MAX];
    if (n < 1 || n > MEDIAN_MAX) return -1;
    for (size_t i = 0; i < n; i++) {
        size_t j = i;
        while (j && v[j - 1] > s[i]) { v[j] = v[j - 1]; j--; }
        v[j] = s[i];
    }
    *out = (n & 1) ? v[n / 2] : (uint16_t)(((uint32_t)v[n / 2 - 1] + v[n / 2]) / 2);
    return 0;
}

int ema_init(ema_t *f, uint8_t shift) {
    if (shift > 8) return -1;
    f->state = 0; f->shift = shift; f->primed = false;
    return 0;
}

int16_t ema_update(ema_t *f, int16_t x) {
    int32_t t = (int32_t)x * 256;
    if (!f->primed) { f->state = t; f->primed = true; }
    else f->state += (t - f->state) / (1 << f->shift);
    int32_t s = f->state;
    return (int16_t)(s >= 0 ? (s + 128) / 256 : -((-s + 128) / 256));
}

int calib_convert(const calib_point_t *t, size_t n, uint16_t raw, int32_t *out) {
    if (n < 2) return -1;
    for (size_t i = 1; i < n; i++)
        if (t[i].raw <= t[i - 1].raw) return -1;
    if (raw <= t[0].raw) { *out = t[0].value; return 0; }
    if (raw >= t[n - 1].raw) { *out = t[n - 1].value; return 0; }
    size_t i = 1;
    while (t[i].raw < raw) i++;
    int64_t den = t[i].raw - t[i - 1].raw;
    /* exact result as num/den, rounded once */
    int64_t num = (int64_t)t[i - 1].value * den +
        ((int64_t)t[i].value - t[i - 1].value) * (raw - t[i - 1].raw);
    int64_t mag = num < 0 ? -num : num;
    int64_t q = (2 * mag + den) / (2 * den);
    *out = (int32_t)(num < 0 ? -q : q);
    return 0;
}

static uint8_t crc_step(uint8_t c, uint8_t b) {
    c ^= b;
    for (int i = 0; i < 8; i++)
        c = (uint8_t)((c & 0x80) ? (c << 1) ^ 0x07 : c << 1);
    return c;
}

int frame_encode(uint8_t seq, const uint8_t *p, size_t len, uint8_t *out, size_t cap) {
    uint8_t body[FRAME_MAX_PAYLOAD + 3], crc = 0;
    size_t n = 0, w = 0;
    if (len > FRAME_MAX_PAYLOAD) return -1;
    body[n++] = seq;
    body[n++] = (uint8_t)len;
    for (size_t i = 0; i < len; i++) body[n++] = p[i];
    for (size_t i = 0; i < n; i++) crc = crc_step(crc, body[i]);
    body[n++] = crc;
    size_t need = 2;
    for (size_t i = 0; i < n; i++)
        need += (body[i] == 0x7E || body[i] == 0x7D) ? 2 : 1;
    if (need > cap) return -1;
    out[w++] = 0x7E;
    for (size_t i = 0; i < n; i++) {
        if (body[i] == 0x7E || body[i] == 0x7D) {
            out[w++] = 0x7D;
            out[w++] = body[i] ^ 0x20;
        } else out[w++] = body[i];
    }
    out[w++] = 0x7E;
    return (int)w;
}

void report_init(report_t *r) { r->has_sent = false; r->last_value = 0; r->last_ms = 0; }

bool report_should_send(report_t *r, int32_t v, uint32_t now, uint32_t db,
                        uint32_t mn, uint32_t mx) {
    bool send = !r->has_sent;
    if (!send) {
        uint32_t el = now - r->last_ms;
        int64_t d = (int64_t)v - r->last_value;
        if (d < 0) d = -d;
        send = el >= mn && ((mx && el >= mx) || d > (int64_t)db);
    }
    if (send) { r->has_sent = true; r->last_value = v; r->last_ms = now; }
    return send;
}

sleep_plan_t power_plan(const uint32_t *d, size_t n, uint32_t now, bool busy) {
    uint32_t best = 60000;
    for (size_t i = 0; i < n; i++) {
        uint32_t rem = (now - d[i] < 0x80000000u) ? 0 : d[i] - now;
        if (rem < best) best = rem;
    }
    sleep_plan_t p;
    if (best == 0) { p.mode = POWER_RUN; p.sleep_ms = 0; }
    else if (busy || best < 10) { p.mode = POWER_IDLE; p.sleep_ms = best; }
    else { p.mode = POWER_DEEP; p.sleep_ms = best - 2; }
    return p;
}
