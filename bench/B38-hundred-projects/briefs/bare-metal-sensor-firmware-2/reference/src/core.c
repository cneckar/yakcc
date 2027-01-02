#include "core.h"

int calib_apply(const calib_t *c, uint16_t raw, int16_t *out)
{
    if (!c || !out || c->raw_lo == c->raw_hi) return -1;
    int64_t den = (int64_t)c->raw_hi - c->raw_lo;
    int64_t num = (int64_t)c->val_lo * den +
                  ((int64_t)raw - c->raw_lo) * ((int64_t)c->val_hi - c->val_lo);
    if (den < 0) { den = -den; num = -num; }
    int64_t q = (2 * (num < 0 ? -num : num) + den) / (2 * den);
    if (num < 0) q = -q;
    if (q > INT16_MAX) q = INT16_MAX;
    if (q < INT16_MIN) q = INT16_MIN;
    *out = (int16_t)q;
    return 0;
}

int alarm_update(const alarm_cfg_t *cfg, alarm_state_t *st, int16_t s)
{
    int hit = st->active ? s <= cfg->off_threshold : s >= cfg->on_threshold;
    if (!hit) { st->streak = 0; return 0; }
    st->streak++;
    if (st->streak < (cfg->count ? cfg->count : 1)) return 0;
    st->active = !st->active;
    st->streak = 0;
    return 1;
}

report_reason_t report_check(const report_cfg_t *cfg, report_state_t *st,
                             int16_t value, uint32_t now)
{
    report_reason_t r = REPORT_FIRST;
    if (st->has_sent) {
        uint32_t el = now - st->last_ms;
        int32_t d = (int32_t)value - st->last_value;
        if (d < 0) d = -d;
        if (el < cfg->min_gap_ms) return REPORT_NONE;
        if (d > cfg->deadband) r = REPORT_CHANGE;
        else if (cfg->heartbeat_ms && el >= cfg->heartbeat_ms) r = REPORT_HEARTBEAT;
        else return REPORT_NONE;
    }
    st->has_sent = 1;
    st->last_value = value;
    st->last_ms = now;
    return r;
}

uint32_t sched_next_wake(const task_t *t, size_t n, uint32_t now)
{
    uint32_t best = UINT32_MAX;
    for (size_t i = 0; i < n; i++) {
        if (!t[i].enabled || !t[i].period_ms) continue;
        uint32_t el = now - t[i].last_run_ms;
        uint32_t rem = el >= t[i].period_ms ? 0 : t[i].period_ms - el;
        if (rem < best) best = rem;
    }
    return best;
}

power_mode_t sleep_select(uint32_t idle, uint32_t locks)
{
    power_mode_t m = idle < 2 ? POWER_ACTIVE : idle < 10 ? POWER_IDLE
                   : idle < 1000 ? POWER_STOP : POWER_STANDBY;
    if ((locks & (LOCK_UART | LOCK_ADC)) && m > POWER_IDLE) m = POWER_IDLE;
    if ((locks & LOCK_RAM) && m > POWER_STOP) m = POWER_STOP;
    return m;
}

int battery_percent(const batt_point_t *t, size_t n, uint16_t mv)
{
    if (!t || !n) return -1;
    for (size_t i = 1; i < n; i++)
        if (t[i].mv <= t[i - 1].mv) return -1;
    if (mv <= t[0].mv) return t[0].pct;
    for (size_t i = 1; i < n; i++)
        if (mv <= t[i].mv)
            return t[i - 1].pct + (int)((int64_t)(mv - t[i - 1].mv) *
                   (t[i].pct - t[i - 1].pct) / (t[i].mv - t[i - 1].mv));
    return t[n - 1].pct;
}

int frame_pack(const telemetry_t *t, uint8_t *b, size_t cap)
{
    if (!t || !b || cap < FRAME_LEN) return -1;
    uint16_t temp = (uint16_t)t->temp_centi;
    b[0] = (uint8_t)(((t->seq & 0x0F) << 4) | (t->alarm ? 1 : 0));
    b[1] = t->battery_pct > 100 ? 100 : t->battery_pct;
    b[2] = (uint8_t)(temp >> 8);
    b[3] = (uint8_t)temp;
    b[4] = (uint8_t)(0u - (b[0] + b[1] + b[2] + b[3]));
    return FRAME_LEN;
}
