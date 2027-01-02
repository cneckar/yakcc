# Sensor node firmware core

Implement the hardware-independent core of a battery-powered sensor node: buffering samples from an interrupt, filtering and calibrating them, framing them for transmission, and deciding when to transmit and how to save power.

Create `src/core.h` and `src/core.c` (more `.c` files under `src/` are allowed). Use only the C11 standard library. There is no hardware access, clock or I/O: everything arrives as arguments. Pointer arguments are valid unless a section says they may be NULL.

## Header

`src/core.h` must contain these declarations:

```c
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
```

## 1. Sample ring buffer

A first-in, first-out buffer of up to `RB_CAPACITY` (8) samples, filled by an ADC interrupt and drained by the main loop.

- `ring_init` makes the buffer empty and sets `dropped` to 0.
- `ring_push` appends a sample. If the buffer is full, the oldest sample is discarded to make room and `dropped` increases by 1.
- `ring_pop` removes the oldest sample, stores it in `*out` and returns true. If the buffer is empty it returns false and leaves `*out` unchanged.
- `ring_count` returns the number of samples held.

Examples:

- After `ring_init`: `ring_count` is 0 and `ring_pop` returns false.
- Push 11, then 22: `ring_count` is 2; pop returns true with 11; `ring_count` is then 1.
- From empty, push 1 through 10 in order: `ring_count` is 8, `dropped` is 2, and the next pop yields 3.

## 2. Median filter

`median_filter` computes the median of `n` samples, where `n` is 1 to `MEDIAN_MAX` (15).

- For even `n` the result is the mean of the two middle values, rounded down. It must not overflow for large values.
- The input array must not be modified.
- Returns 0 and stores the result in `*out`. Returns -1, leaving `*out` unchanged, if `n` is 0 or greater than 15.

Examples:

- {500, 10, 300}: returns 0, `*out` = 300.
- {4, 1, 10, 7}: returns 0, `*out` = 5.
- `n` = 0: returns -1.

## 3. Exponential smoothing

An integer low-pass filter. `state` holds the filtered value multiplied by 256.

- `ema_init` returns -1 if `shift` is greater than 8. Otherwise it stores `shift`, marks the filter unprimed and returns 0.
- The first `ema_update` sets `state` to `sample * 256`.
- Each later update adds to `state` the quantity `(sample * 256 - state) / 2^shift`, with that division truncated toward zero.
- Every update returns `state / 256` rounded to the nearest integer, halves away from zero. `state` itself is not rounded.

Examples:

- `shift` 2: update with 100 returns 100; then update with 200 returns 125 (`state` 32000).
- `shift` 1: update with 0 returns 0; then update with -1 returns -1 (`state` -128, which is -0.5).
- `ema_init` with `shift` 9 returns -1.

## 4. Calibration

`calib_convert` turns a raw ADC reading into a physical value by piecewise-linear interpolation over a table of `n` points.

- The table needs `n` >= 2 and strictly increasing `raw` fields; otherwise return -1 and leave `*out` unchanged. The whole table is validated, whatever the reading.
- A reading at or below the first point gives the first value; at or above the last point it gives the last value (no extrapolation).
- Between two points, interpolate linearly and round the final result to the nearest integer, halves away from zero. Values may rise or fall along the table.
- Table values are within -1000000 to 1000000. Intermediate arithmetic must not overflow.
- Returns 0 on success.

Examples with the table {(100, -400), (200, 0), (400, 1001)}, written as (raw, value):

- raw 150 gives -200; raw 300 gives 501 (500.5 rounded); raw 0 gives -400; raw 4095 gives 1001.

With the table {(0, 0), (2, -5)}, raw 1 gives -3.

## 5. Frame encoding

`frame_encode` builds a serial frame in `out`:

1. A start byte 0x7E.
2. The body: `seq` (1 byte), `len` (1 byte), the `len` payload bytes, then a CRC byte.
3. An end byte 0x7E.

Rules:

- The CRC is CRC-8 with polynomial x^8 + x^2 + x + 1 (0x07), initial value 0, most significant bit first, no reflection and no final XOR, computed over `seq`, `len` and the payload before any escaping. (The CRC of the ASCII string "123456789" is 0xF4.)
- Escaping applies to every body byte, including `seq`, `len` and the CRC: a byte equal to 0x7E or 0x7D is written as 0x7D followed by that byte XOR 0x20. The start and end bytes are not escaped.
- Returns the total number of bytes written.
- Returns -1 if `len` is greater than `FRAME_MAX_PAYLOAD` (32) or the complete encoded frame does not fit in `cap` bytes. The contents of `out` are then unspecified, but nothing is written past `cap`.
- `payload` may be NULL when `len` is 0.

Examples:

- `seq` 1, payload {01, 02}: returns 7, bytes `7E 01 02 01 02 DB 7E`.
- `seq` 5, payload {7E}: returns 7, bytes `7E 05 01 7D 5E A8 7E`.
- `seq` 0, empty payload: returns 5, bytes `7E 00 00 00 7E`. With `cap` 4 it returns -1.

## 6. Report decision

Decides whether a new reading is worth transmitting.

- `report_init` resets the state so that nothing has been sent.
- The first call to `report_should_send` after that returns true.
- On later calls, let `elapsed` be `now_ms - last_ms` modulo 2^32 (the millisecond counter wraps).
  - If `elapsed < min_interval_ms`, return false.
  - Otherwise, if `max_interval_ms` is not 0 and `elapsed >= max_interval_ms`, return true (heartbeat).
  - Otherwise return true only if the absolute difference between `value` and the last sent value is strictly greater than `deadband`. This difference must be correct over the full `int32_t` range.
- Only a call that returns true updates `last_value` and `last_ms`.

Examples, in sequence, with deadband 10, min 1000, max 5000:

- value 100 at time 5: true. Value 500 at 1004: false. Value 110 at 1005: false. Value 89 at 1005: true. Value 89 at 6005: true.

With max 0: value 100 sent at time 0, then value 100 at time 900000: false.

## 7. Power planning

`power_plan` looks at the deadlines of the `n` pending tasks and chooses how to wait. `deadlines_ms` may be NULL when `n` is 0.

- A deadline is due if `now_ms - deadline` (modulo 2^32) is less than 0x80000000; this includes a deadline equal to `now_ms`. Its remaining time is 0. Otherwise its remaining time is `deadline - now_ms` modulo 2^32.
- Let `wait` be the smallest remaining time, capped at 60000. With no deadlines, `wait` is 60000.
- If `wait` is 0: `POWER_RUN` with `sleep_ms` 0.
- Else if `tx_busy` is true or `wait` is less than 10: `POWER_IDLE` with `sleep_ms` = `wait`.
- Else: `POWER_DEEP` with `sleep_ms` = `wait - 2` (2 ms wake-up latency).

Examples with `now_ms` 1000:

- Deadlines {5000, 1500}, not busy: `POWER_DEEP`, 498. The same with `tx_busy`: `POWER_IDLE`, 500.
- Deadlines {900, 5000}: `POWER_RUN`, 0.
- No deadlines, not busy: `POWER_DEEP`, 59998.
