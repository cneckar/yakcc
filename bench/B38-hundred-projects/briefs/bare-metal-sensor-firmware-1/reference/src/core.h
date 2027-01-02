#ifndef CORE_H
#define CORE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define RB_CAPACITY 8
#define MEDIAN_MAX 15
#define FRAME_MAX_PAYLOAD 32

typedef struct {
    uint16_t data[RB_CAPACITY];
    uint8_t head;
    uint8_t count;
    uint32_t dropped;
} ring_t;

typedef struct {
    int32_t state;   /* filtered value times 256 */
    uint8_t shift;
    bool primed;
} ema_t;

typedef struct {
    uint16_t raw;
    int32_t value;
} calib_point_t;

typedef struct {
    bool has_sent;
    int32_t last_value;
    uint32_t last_ms;
} report_t;

typedef enum { POWER_RUN, POWER_IDLE, POWER_DEEP } power_mode_t;

typedef struct {
    power_mode_t mode;
    uint32_t sleep_ms;
} sleep_plan_t;

void ring_init(ring_t *rb);
void ring_push(ring_t *rb, uint16_t sample);
bool ring_pop(ring_t *rb, uint16_t *out);
size_t ring_count(const ring_t *rb);

int median_filter(const uint16_t *samples, size_t n, uint16_t *out);

int ema_init(ema_t *f, uint8_t shift);
int16_t ema_update(ema_t *f, int16_t sample);

int calib_convert(const calib_point_t *table, size_t n, uint16_t raw, int32_t *out);

int frame_encode(uint8_t seq, const uint8_t *payload, size_t len,
                 uint8_t *out, size_t cap);

void report_init(report_t *r);
bool report_should_send(report_t *r, int32_t value, uint32_t now_ms,
                        uint32_t deadband, uint32_t min_interval_ms,
                        uint32_t max_interval_ms);

sleep_plan_t power_plan(const uint32_t *deadlines_ms, size_t n,
                        uint32_t now_ms, bool tx_busy);

#endif
