#include <stdio.h>
#include <string.h>
#include "core.h"

static int total, failed;
#define CHECK(c) do { total++; if (!(c)) { failed++; printf("FAIL line %d: %s\n", __LINE__, #c); } } while (0)

static int field(uint32_t reg, unsigned h, unsigned l, uint32_t v, uint32_t want)
{
    uint32_t o = 0;
    return drv_field_update(reg, h, l, v, &o) == DRV_OK && o == want;
}

static int parse(const char *s, size_t n, uint32_t max, int rc, uint32_t want)
{
    uint32_t o = 777;
    int r = drv_parse_u32(s, n, max, &o);
    return r == rc && o == (rc == DRV_OK ? want : 777);
}
#define P(s, max, rc, want) parse(s, sizeof(s) - 1, max, rc, want)

static int temp(uint32_t raw, unsigned b, unsigned s, int32_t step, int rc, int32_t want)
{
    int32_t o = 777;
    int r = drv_temp_millic(raw, b, s, step, &o);
    return r == rc && o == (rc == DRV_OK ? want : 777);
}

static int clk(uint32_t p, uint32_t t, uint32_t m, int rc, uint32_t wd, uint32_t wa)
{
    uint32_t d = 777, a = 777;
    int r = drv_clk_divider(p, t, m, &d, &a);
    if (rc != DRV_OK)
        return r == rc && d == 777 && a == 777;
    return r == rc && d == wd && a == wa;
}

static int seg(const struct drv_seg *s, uint64_t a, uint32_t l)
{
    return s->addr == a && s->len == l;
}

int main(void)
{
    uint32_t o = 5, ack = 99;
    struct drv_seg s[9];
    int i, n;

    CHECK(field(0xFFFF0000u, 7, 4, 0xA, 0xFFFF00A0u) && field(0x12345678u, 15, 8, 0, 0x12340078u));
    CHECK(field(0x12345678u, 31, 0, 0xFFFFFFFFu, 0xFFFFFFFFu) && field(0, 31, 31, 1, 0x80000000u));
    CHECK(drv_field_update(0, 3, 0, 16, &o) == DRV_ERANGE && o == 5);
    CHECK(drv_field_update(0, 32, 0, 0, &o) == DRV_EINVAL && drv_field_update(0, 3, 4, 0, &o) == DRV_EINVAL && o == 5);
    CHECK(drv_field_update(0, 3, 0, 0, NULL) == DRV_EINVAL);

    CHECK(P("42\n", 100, DRV_OK, 42) && P("0x1F", 255, DRV_OK, 31) && P("0Xab", 255, DRV_OK, 171));
    CHECK(P("010", 100, DRV_OK, 10) && P("100", 100, DRV_OK, 100) && P("101", 100, DRV_ERANGE, 0));
    CHECK(P("", 9, DRV_EINVAL, 0) && P("\n", 9, DRV_EINVAL, 0) && P("0x", 9, DRV_EINVAL, 0));
    CHECK(P("1\n\n", 9, DRV_EINVAL, 0) && P(" 1", 9, DRV_EINVAL, 0) && P("+1", 9, DRV_EINVAL, 0) && P("-1", 9, DRV_EINVAL, 0));
    CHECK(P("1\0", 9, DRV_EINVAL, 0) && P("999z", 10, DRV_EINVAL, 0) && P("1a", 100, DRV_EINVAL, 0));
    CHECK(P("99999999999999999999999", UINT32_MAX, DRV_ERANGE, 0) && P("4294967295", UINT32_MAX, DRV_OK, UINT32_MAX));
    CHECK(parse("123", 2, 1000, DRV_OK, 12));
    CHECK(parse(NULL, 1, 9, DRV_EINVAL, 0) && drv_parse_u32("1", 1, 9, NULL) == DRV_EINVAL);

    CHECK(temp(0x1900, 12, 4, 62500, DRV_OK, 25000) && temp(0xE700, 12, 4, 62500, DRV_OK, -25000));
    CHECK(temp(0x001, 12, 0, 62500, DRV_OK, 63) && temp(0xFFF, 12, 0, 62500, DRV_OK, -63));
    CHECK(temp(0xABCD190Fu, 12, 4, 62500, DRV_OK, 25000));
    CHECK(temp(1, 8, 0, 1499, DRV_OK, 1) && temp(0x80000000u, 2, 30, 1000, DRV_OK, -2));
    CHECK(temp(0, 1, 0, 1, DRV_EINVAL, 0) && temp(0, 17, 0, 1, DRV_EINVAL, 0) && temp(0, 12, 21, 1, DRV_EINVAL, 0));
    CHECK(temp(0, 12, UINT32_MAX, 1, DRV_EINVAL, 0) && temp(0, 12, 0, 0, DRV_EINVAL, 0));
    CHECK(temp(0x7FFF, 16, 0, INT32_MAX, DRV_ERANGE, 0) && temp(0x8000, 16, 0, INT32_MAX, DRV_ERANGE, 0));

    CHECK(clk(48000000, 12000000, 256, DRV_OK, 4, 12000000) && clk(100, 33, 16, DRV_OK, 4, 25));
    CHECK(clk(100, 200, 16, DRV_OK, 1, 100) && clk(100, 100, 1, DRV_OK, 1, 100));
    CHECK(clk(100, 10, 10, DRV_OK, 10, 10) && clk(100, 10, 9, DRV_ERANGE, 0, 0));
    CHECK(clk(UINT32_MAX, UINT32_MAX, 4, DRV_OK, 1, UINT32_MAX) && clk(UINT32_MAX, 1, UINT32_MAX, DRV_OK, 2147483648u, 1));
    CHECK(clk(0, 1, 1, DRV_EINVAL, 0, 0) && clk(1, 0, 1, DRV_EINVAL, 0, 0) && clk(1, 1, 0, DRV_EINVAL, 0, 0));

    struct drv_irq q = { 0x0F, 3, 0 };
    CHECK(drv_irq_handle(&q, 0x35, &ack) == DRV_IRQ_HANDLED && ack == 5 && q.unhandled == 0 && q.enabled == 0x0F);
    for (i = 0; i < 4; i++)
        drv_irq_handle(&q, 0x30, &ack);
    CHECK(q.unhandled == 4 && !q.disabled && ack == 0);
    CHECK(drv_irq_handle(&q, 0xFFFFFFFFu, &ack) == DRV_IRQ_NONE && ack == 0 && q.unhandled == 5 && q.disabled == 1);
    ack = 99;
    CHECK(drv_irq_handle(&q, 0x01, &ack) == DRV_IRQ_NONE && ack == 0 && q.unhandled == 5 && q.disabled);
    CHECK(drv_irq_handle(NULL, 1, &ack) == DRV_EINVAL && drv_irq_handle(&q, 1, NULL) == DRV_EINVAL);

    n = drv_dma_split(0x1000, 10000, 4096, 0, s, 8);
    CHECK(n == 3 && seg(&s[0], 0x1000, 4096) && seg(&s[1], 0x2000, 4096) && seg(&s[2], 0x3000, 1808));
    n = drv_dma_split(0x0FF0, 0x40, 4096, 0x1000, s, 8);
    CHECK(n == 2 && seg(&s[0], 0x0FF0, 0x10) && seg(&s[1], 0x1000, 0x30));
    n = drv_dma_split(0x0C, 24, 8, 16, s, 8);
    CHECK(n == 4 && seg(&s[0], 12, 4) && seg(&s[1], 16, 8) && seg(&s[2], 24, 8) && seg(&s[3], 32, 4));
    memset(s, 0, sizeof s);
    s[2].len = 1234;
    CHECK(drv_dma_split(0x1000, 10000, 4096, 0, s, 2) == DRV_ENOSPC && s[2].len == 1234);
    CHECK(drv_dma_split(2, 8, 8, 0, s, 8) == DRV_EINVAL && drv_dma_split(0, 6, 8, 0, s, 8) == DRV_EINVAL
          && drv_dma_split(0, 8, 6, 0, s, 8) == DRV_EINVAL && drv_dma_split(0, 0, 8, 0, s, 8) == DRV_EINVAL);
    CHECK(drv_dma_split(0, 8, 0, 0, s, 8) == DRV_EINVAL && drv_dma_split(0, 8, 8, 2, s, 8) == DRV_EINVAL
          && drv_dma_split(0, 8, 8, 24, s, 8) == DRV_EINVAL && drv_dma_split(0, 8, 8, 0, NULL, 8) == DRV_EINVAL);
    n = drv_dma_split(UINT64_MAX - 7, 8, 16, 16, s, 8);
    CHECK(n == 1 && seg(&s[0], UINT64_MAX - 7, 8) && drv_dma_split(UINT64_MAX - 7, 12, 16, 0, s, 8) == DRV_EINVAL);

    printf("%d tests, %d failed\n", total, failed);
    return failed != 0;
}
