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
