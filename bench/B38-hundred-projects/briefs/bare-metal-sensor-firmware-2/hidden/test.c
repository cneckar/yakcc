#include <stdio.h>
#include <string.h>
#include "core.h"

static int total, failed;
#define CHECK(x) do { total++; if (!(x)) { failed++; printf("FAIL line %d: %s\n", __LINE__, #x); } } while (0)

static long cal(uint16_t a, uint16_t b, int16_t c, int16_t d, uint16_t raw)
{
    calib_t k = {a, b, c, d};
    int16_t o = 1234;
    return calib_apply(&k, raw, &o) == 0 ? o : 99999;
}

static void test_calib(void)
{
    calib_t k = {5, 5, 0, 1};
    int16_t o = 77;
    CHECK(cal(0, 1000, 0, 500, 250) == 125);
    CHECK(cal(0, 2, -10, -9, 1) == -10 && cal(0, 2, 0, 1, 1) == 1);
    CHECK(cal(1000, 0, 0, 500, 250) == 375);
    CHECK(cal(100, 200, 0, 30000, 300) == 32767 && cal(100, 200, 0, 30000, 0) == -30000);
    CHECK(cal(0, 1, -32768, 32767, 65535) == 32767 && cal(0, 1, 32767, -32768, 65535) == -32768);
    CHECK(calib_apply(&k, 5, &o) == -1 && o == 77);
    CHECK(calib_apply(NULL, 5, &o) == -1 && o == 77);
    k.raw_hi = 6;
    CHECK(calib_apply(&k, 5, NULL) == -1);
}

static void test_alarm(void)
{
    alarm_cfg_t c = {100, 80, 2};
    alarm_state_t s = {0, 0};
    CHECK(alarm_update(&c, &s, 100) == 0);
    CHECK(alarm_update(&c, &s, 99) == 0 && s.streak == 0);
    alarm_update(&c, &s, 100);
    CHECK(alarm_update(&c, &s, 120) == 1 && s.active == 1 && s.streak == 0);
    alarm_update(&c, &s, 80);
    alarm_update(&c, &s, 81);
    CHECK(alarm_update(&c, &s, 70) == 0 && s.active == 1);
    CHECK(alarm_update(&c, &s, 60) == 1 && s.active == 0);
    c.count = 0;
    CHECK(alarm_update(&c, &s, 100) == 1 && s.active == 1);
}

static void test_report(void)
{
    report_cfg_t c = {5, 100, 1000};
    report_state_t s = {0, 0, 0};
    CHECK(report_check(&c, &s, 20, 0) == REPORT_FIRST);
    CHECK(report_check(&c, &s, 90, 99) == REPORT_NONE && s.last_value == 20 && s.last_ms == 0);
    CHECK(report_check(&c, &s, 25, 500) == REPORT_NONE);
    CHECK(report_check(&c, &s, 26, 600) == REPORT_CHANGE && s.last_value == 26 && s.last_ms == 600);
    CHECK(report_check(&c, &s, 26, 1600) == REPORT_HEARTBEAT);
    s.last_ms = 0xFFFFFFF0u;
    CHECK(report_check(&c, &s, 100, 10) == REPORT_NONE);
    CHECK(report_check(&c, &s, 100, 100) == REPORT_CHANGE);
    c.heartbeat_ms = 0;
    CHECK(report_check(&c, &s, 100, 900000) == REPORT_NONE);
    c.deadband = 40000;
    s.last_value = -32768;
    CHECK(report_check(&c, &s, 32767, 900000) == REPORT_CHANGE);
}

static void test_sched_sleep(void)
{
    task_t t[] = {{1000, 0, 1}, {300, 200, 1}, {0, 0, 1}, {10, 0, 0}};
    task_t w = {100, 0xFFFFFFF0u, 1};
    CHECK(sched_next_wake(t, 4, 400) == 100);
    CHECK(sched_next_wake(t, 4, 500) == 0 && sched_next_wake(t, 4, 2500) == 0);
    CHECK(sched_next_wake(t + 2, 2, 5) == UINT32_MAX && sched_next_wake(t, 0, 5) == UINT32_MAX);
    CHECK(sched_next_wake(&w, 1, 4) == 80);

    CHECK(sleep_select(1, 0) == POWER_ACTIVE && sleep_select(2, 0) == POWER_IDLE &&
          sleep_select(9, 0) == POWER_IDLE &&sleep_select(10, 0) == POWER_STOP);
    CHECK(sleep_select(999, 0) == POWER_STOP && sleep_select(1000, 0) == POWER_STANDBY);
    CHECK(sleep_select(5000, LOCK_RAM) == POWER_STOP && sleep_select(500, LOCK_ADC) == POWER_IDLE);
    CHECK(sleep_select(5000, LOCK_UART | LOCK_RAM) == POWER_IDLE);
    CHECK(sleep_select(1, LOCK_UART) == POWER_ACTIVE && sleep_select(5000, 0x80u) == POWER_STANDBY);
}

static void test_batt_frame(void)
{
    batt_point_t t[] = {{3000, 0}, {3600, 20}, {4200, 100}};
    batt_point_t bad[] = {{3000, 0}, {3600, 20}, {3600, 30}};
    telemetry_t a = {3, 1, 80, 2150}, b = {18, 0, 200, -1};
    uint8_t buf[6];
    const uint8_t ea[] = {0x31, 0x50, 0x08, 0x66, 0x11};
    const uint8_t eb[] = {0x20, 0x64, 0xFF, 0xFF, 0x7E};

    CHECK(battery_percent(t, 3, 3300) == 10 && battery_percent(t, 3, 3700) == 33 &&
          battery_percent(t, 3, 100) == 0 && battery_percent(t, 3, 5000) == 100);
    CHECK(battery_percent(t + 1, 1, 3000) == 20 && battery_percent(t + 1, 1, 4000) == 20);
    CHECK(battery_percent(NULL, 3, 3300) == -1 && battery_percent(t, 0, 3300) == -1 &&
          battery_percent(bad, 3, 2000) == -1);

    memset(buf, 0xAA, sizeof buf);
    CHECK(frame_pack(&a, buf, 4) == -1 && buf[0] == 0xAA);
    CHECK(frame_pack(NULL, buf, 5) == -1 && frame_pack(&a, NULL, 5) == -1);
    CHECK(frame_pack(&a, buf, 6) == 5 && !memcmp(buf, ea, 5) && buf[5] == 0xAA);
    CHECK(frame_pack(&b, buf, 5) == 5 && !memcmp(buf, eb, 5));
}

int main(void)
{
    test_calib();
    test_alarm();
    test_report();
    test_sched_sleep();
    test_batt_frame();
    printf("%d assertions, %d failed\n", total, failed);
    return failed != 0;
}
