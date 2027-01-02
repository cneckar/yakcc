# Sensor node core: calibration, alarms, reporting, sleep and framing

Implement the hardware-independent core of a battery-powered sensor node. Create `src/core.h` and `src/core.c` (you may add more `.c` files under `src/`). Use only the C standard library (C99 or later). There is no hardware access, clock or I/O: every function works only on its arguments. Times are in milliseconds from a free-running 32-bit counter that wraps to zero.

`src/core.h` must contain these declarations:

```c
#ifndef CORE_H
#define CORE_H

#include <stddef.h>
#include <stdint.h>

typedef struct { uint16_t raw_lo, raw_hi; int16_t val_lo, val_hi; } calib_t;

typedef struct { int16_t on_threshold, off_threshold; uint8_t count; } alarm_cfg_t;
typedef struct { uint8_t active, streak; } alarm_state_t;

typedef struct { uint16_t deadband; uint32_t min_gap_ms, heartbeat_ms; } report_cfg_t;
typedef struct { uint8_t has_sent; int16_t last_value; uint32_t last_ms; } report_state_t;
typedef enum {
    REPORT_NONE = 0, REPORT_FIRST = 1, REPORT_CHANGE = 2, REPORT_HEARTBEAT = 3
} report_reason_t;

typedef struct { uint32_t period_ms, last_run_ms; uint8_t enabled; } task_t;

typedef enum {
    POWER_ACTIVE = 0, POWER_IDLE = 1, POWER_STOP = 2, POWER_STANDBY = 3
} power_mode_t;
#define LOCK_UART 0x01u
#define LOCK_ADC  0x02u
#define LOCK_RAM  0x04u

typedef struct { uint16_t mv; uint8_t pct; } batt_point_t;

typedef struct { uint8_t seq, alarm, battery_pct; int16_t temp_centi; } telemetry_t;
#define FRAME_LEN 5

int calib_apply(const calib_t *cal, uint16_t raw, int16_t *out);
int alarm_update(const alarm_cfg_t *cfg, alarm_state_t *st, int16_t sample);
report_reason_t report_check(const report_cfg_t *cfg, report_state_t *st,
                             int16_t value, uint32_t now_ms);
uint32_t sched_next_wake(const task_t *tasks, size_t n, uint32_t now_ms);
power_mode_t sleep_select(uint32_t idle_ms, uint32_t locks);
int battery_percent(const batt_point_t *table, size_t n, uint16_t mv);
int frame_pack(const telemetry_t *t, uint8_t *buf, size_t cap);

#endif
```

Unless a section says otherwise, pointer arguments are valid and need no checking.

## 1. `calib_apply`: two-point calibration

Converts a raw ADC reading to engineering units using the straight line through (`raw_lo`, `val_lo`) and (`raw_hi`, `val_hi`).

- The line extends beyond both points (extrapolation). `raw_lo` may be greater than `raw_hi`, and `val_lo` may be greater than `val_hi`.
- The exact result is rounded to the nearest integer, halves away from zero. Rounding applies to the final value, not to the offset from `val_lo`.
- The rounded value is then clamped to the `int16_t` range. Intermediate arithmetic must not overflow for any inputs.
- Returns 0 and writes `*out` on success. Returns -1, leaving `*out` untouched, if `cal` or `out` is NULL or `raw_lo == raw_hi`.

Examples:

- cal {0, 1000, 0, 500}, raw 250 → returns 0, out 125.
- cal {0, 2, 0, 1}, raw 1 → out 1 (0.5 rounds to 1).
- cal {0, 2, -10, -9}, raw 1 → out -10 (-9.5 rounds to -10).
- cal {100, 200, 0, 30000}, raw 300 → out 32767 (clamped).

## 2. `alarm_update`: threshold alarm with hysteresis

The state starts zeroed (inactive, streak 0). Each call processes one sample.

- While inactive, a sample `>= on_threshold` qualifies. While active, a sample `<= off_threshold` qualifies. Callers guarantee `off_threshold < on_threshold`.
- A qualifying sample adds 1 to `streak`. A non-qualifying sample resets `streak` to 0.
- When `streak` reaches `count`, `active` flips (between 0 and 1) and `streak` resets to 0. A `count` of 0 behaves as 1.
- Returns 1 if this call flipped `active`, otherwise 0.

Examples, cfg {on 100, off 80, count 2}, zeroed state:

- samples 100, 120 → returns 0, 1; then active 1, streak 0.
- continuing with 80, 81, 70, 60 → returns 0, 0, 0, 1; then active 0.

## 3. `report_check`: decide whether to transmit

Decides whether a new value is worth a radio transmission. The state starts zeroed. Apply the first rule that matches:

1. `has_sent` is 0 → `REPORT_FIRST`.
2. Elapsed time since `last_ms` is less than `min_gap_ms` → `REPORT_NONE`.
3. The absolute difference between `value` and `last_value` is strictly greater than `deadband` → `REPORT_CHANGE`.
4. `heartbeat_ms` is not 0 and elapsed time is `>= heartbeat_ms` → `REPORT_HEARTBEAT`.
5. Otherwise `REPORT_NONE`.

Elapsed time must be correct across counter wrap. The difference in rule 3 must not overflow. For any result other than `REPORT_NONE`, set `has_sent` to 1, `last_value` to `value` and `last_ms` to `now_ms`. For `REPORT_NONE`, leave the state unchanged.

Examples, cfg {deadband 5, min_gap 100, heartbeat 1000}, zeroed state:

- (value 20, now 0) → `REPORT_FIRST`; then (value 25, now 500) → `REPORT_NONE`.
- then (value 26, now 600) → `REPORT_CHANGE`; then (value 26, now 1600) → `REPORT_HEARTBEAT`.

## 4. `sched_next_wake`: time until the next task is due

- A task takes part only if `enabled` is nonzero and `period_ms` is not 0.
- A task is due once the time elapsed since `last_run_ms` is `>= period_ms`. Elapsed time must be correct across counter wrap.
- Returns the smallest number of milliseconds until any participating task is due, or 0 if one is already due or overdue.
- Returns `UINT32_MAX` if no task takes part, including when `n` is 0.
- The tasks are not modified.

Examples:

- tasks {{1000, 0, 1}, {300, 200, 1}}, now 400 → 100.
- tasks {{1000, 0, 1}}, now 2500 → 0.
- tasks {{100, 0, 0}}, now 5 → `UINT32_MAX`.

## 5. `sleep_select`: choose a power mode

First pick a mode from the expected idle time: 0–1 ms `POWER_ACTIVE`; 2–9 ms `POWER_IDLE`; 10–999 ms `POWER_STOP`; 1000 ms or more `POWER_STANDBY`.

Then apply the limits from the `locks` bit mask. `LOCK_UART` or `LOCK_ADC` allows nothing deeper than `POWER_IDLE`. `LOCK_RAM` allows nothing deeper than `POWER_STOP`. When several apply, the shallowest limit wins. A limit never makes the mode deeper. Other bits are ignored.

Examples:

- (5000, 0) → `POWER_STANDBY`.
- (5000, `LOCK_RAM`) → `POWER_STOP`.
- (500, `LOCK_ADC`) → `POWER_IDLE`.

## 6. `battery_percent`: voltage to charge level

`table` holds `n` points in strictly ascending `mv` order, with non-decreasing `pct`.

- At or below the first point's voltage, return the first `pct`. At or above the last, return the last `pct`.
- Between two neighbouring points, interpolate linearly and round down.
- A table with one point is valid.
- Returns -1 if `table` is NULL, `n` is 0, or the `mv` values are not strictly ascending anywhere in the table (whatever `mv` was asked for).

Examples, table {{3000, 0}, {3600, 20}, {4200, 100}}:

- mv 3300 → 10.
- mv 3700 → 33.
- mv 5000 → 100.

## 7. `frame_pack`: build the radio frame

Writes a frame of `FRAME_LEN` (5) bytes:

| Byte | Content |
|---|---|
| 0 | bits 7–4: low 4 bits of `seq`; bits 3–1: zero; bit 0: 1 if `alarm` is nonzero, else 0 |
| 1 | `battery_pct`, limited to at most 100 |
| 2 | high byte of `temp_centi` (two's complement) |
| 3 | low byte of `temp_centi` |
| 4 | checksum: the value that makes the sum of all 5 bytes equal 0 modulo 256 |

Returns 5 on success. Returns -1, writing nothing, if `t` or `buf` is NULL or `cap < 5`. Never writes beyond the first 5 bytes.

Examples:

- {seq 3, alarm 1, battery 80, temp 2150} → bytes 31 50 08 66 11 (hex), returns 5.
- {seq 18, alarm 0, battery 200, temp -1} → bytes 20 64 FF FF 7E (hex), returns 5.
