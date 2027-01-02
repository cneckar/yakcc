#include <stdio.h>
#include <string.h>
#include "core.h"

static int total, failed;
#define CHECK(c) do { total++; if (!(c)) { failed++; printf("FAIL line %d\n", __LINE__); } } while (0)

static int frame_is(uint8_t seq, const uint8_t *p, size_t len, const uint8_t *exp, int n) {
    uint8_t out[80];
    return frame_encode(seq, p, len, out, sizeof out) == n && !memcmp(out, exp, (size_t)n);
}

static int plan_is(const uint32_t *d, size_t n, uint32_t now, bool busy, power_mode_t m, uint32_t ms) {
    sleep_plan_t p = power_plan(d, n, now, busy);
    return p.mode == m && p.sleep_ms == ms;
}

int main(void) {
    ring_t rb; uint16_t v = 999;
    ring_init(&rb);
    CHECK(ring_count(&rb) == 0 && rb.dropped == 0);
    CHECK(!ring_pop(&rb, &v) && v == 999);
    for (uint16_t i = 1; i <= 10; i++) ring_push(&rb, i);
    CHECK(ring_count(&rb) == 8 && rb.dropped == 2);
    CHECK(ring_pop(&rb, &v) && v == 3);
    int ok = 1;
    for (uint16_t i = 4; i <= 10; i++) ok &= ring_pop(&rb, &v) && v == i;
    CHECK(ok && ring_count(&rb) == 0);

    uint16_t a[] = {500, 10, 300}, b[] = {65535, 65534}, big[16] = {0};
    CHECK(median_filter(a, 3, &v) == 0 && v == 300 && a[0] == 500 && a[1] == 10);
    CHECK(median_filter(b, 2, &v) == 0 && v == 65534);
    v = 7;
    CHECK(median_filter(a, 0, &v) == -1 && median_filter(big, 16, &v) == -1 && v == 7);
    CHECK(median_filter(big, 15, &v) == 0 && v == 0);

    ema_t f;
    CHECK(ema_init(&f, 9) == -1 && ema_init(&f, 2) == 0);
    CHECK(ema_update(&f, 100) == 100);
    CHECK(ema_update(&f, 200) == 125);
    ema_init(&f, 1); ema_update(&f, 0);
    CHECK(ema_update(&f, -1) == -1);
    ema_init(&f, 0); ema_update(&f, 5);
    CHECK(ema_update(&f, -32768) == -32768);
    ema_init(&f, 8); ema_update(&f, 0);
    CHECK(ema_update(&f, 1) == 0 && f.state == 1);

    calib_point_t t[] = {{100, -400}, {200, 0}, {400, 1001}};
    calib_point_t h[] = {{0, 0}, {2, -5}};
    calib_point_t bad[] = {{10, 0}, {10, 5}};
    int32_t c = 0;
    CHECK(calib_convert(t, 3, 150, &c) == 0 && c == -200);
    CHECK(calib_convert(t, 3, 300, &c) == 0 && c == 501);
    CHECK(calib_convert(h, 2, 1, &c) == 0 && c == -3);
    CHECK(calib_convert(t, 3, 0, &c) == 0 && c == -400 &&
          calib_convert(t, 3, 4095, &c) == 0 && c == 1001);
    c = 42;
    CHECK(calib_convert(t, 1, 150, &c) == -1 && calib_convert(bad, 2, 10, &c) == -1 && c == 42);

    const uint8_t p1[] = {0x01, 0x02}, e1[] = {0x7E, 0x00, 0x00, 0x00, 0x7E};
    uint8_t out[80], big_p[33] = {0};
    CHECK(frame_is(0, NULL, 0, e1, 5));
    int n = frame_encode(1, p1, 2, out, sizeof out);
    CHECK(n == 7 && out[1] == 1 && out[2] == 2 && out[3] == 1 && out[4] == 2);
    const uint8_t p2[] = {0x7E, 0x7D};
    n = frame_encode(0x7E, p2, 2, out, sizeof out);
    const uint8_t head[] = {0x7E, 0x7D, 0x5E, 0x02, 0x7D, 0x5E, 0x7D, 0x5D};
    CHECK(n >= 10 && !memcmp(out, head, sizeof head) && out[n - 1] == 0x7E);
    CHECK(frame_encode(0, NULL, 0, out, 5) == 5 && frame_encode(0, NULL, 0, out, 4) == -1);
    CHECK(frame_encode(0, big_p, 33, out, sizeof out) == -1 &&
          frame_encode(0, big_p, 32, out, sizeof out) == 37);
    const uint8_t e3[] = {0x7E, 0x01, 0x00, 0x15, 0x7E};
    CHECK(frame_is(1, NULL, 0, e3, 5));

    report_t r; report_init(&r);
    CHECK(report_should_send(&r, 100, 5, 10, 1000, 5000));
    CHECK(!report_should_send(&r, 500, 1004, 10, 1000, 5000));
    CHECK(!report_should_send(&r, 110, 1005, 10, 1000, 5000));
    CHECK(report_should_send(&r, 89, 1005, 10, 1000, 5000));
    CHECK(report_should_send(&r, 89, 6005, 10, 1000, 5000));
    CHECK(!report_should_send(&r, 89, 900000, 10, 1000, 0));
    report_init(&r);
    report_should_send(&r, INT32_MIN, 0xFFFFFF00u, 10, 100, 0);
    CHECK(report_should_send(&r, INT32_MAX, 0x00000100u, 10, 100, 0));

    uint32_t d1[] = {5000, 1500}, d2[] = {900, 5000}, d3[] = {1009}, d4[] = {1010}, w[] = {50};
    CHECK(plan_is(d1, 2, 1000, false, POWER_DEEP, 498));
    CHECK(plan_is(d1, 2, 1000, true, POWER_IDLE, 500));
    CHECK(plan_is(d2, 2, 1000, true, POWER_RUN, 0));
    CHECK(plan_is(d3, 1, 1000, false, POWER_IDLE, 9) && plan_is(d4, 1, 1000, false, POWER_DEEP, 8));
    CHECK(plan_is(NULL, 0, 1000, false, POWER_DEEP, 59998));
    CHECK(plan_is(w, 1, 0xFFFFFFCEu, false, POWER_DEEP, 98));

    printf("%d tests, %d failed\n", total, failed);
    return failed != 0;
}
