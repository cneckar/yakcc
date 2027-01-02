#include <stdio.h>
#include <string.h>
#include "core.h"

static int total, failed;
#define CHECK(c) do { total++; if (!(c)) { failed++; printf("FAIL line %d: %s\n", __LINE__, #c); } } while (0)

static int parse(const char *s, uint32_t *v) { return drv_parse_u32(s, strlen(s), v); }

int main(void)
{
    uint32_t v = 0, w = 0;

    /* fields */
    CHECK(drv_field_get(0xABCD1234u, 15, 8, &v) == 0 && v == 0x12);
    CHECK(drv_field_get(0xDEADBEEFu, 31, 0, &v) == 0 && v == 0xDEADBEEFu &&drv_field_set(0xFFFFFFFFu, 7, 4, 0x2, &v) == 0 && v == 0xFFFFFF2Fu && drv_field_set(0, 31, 31, 1, &v) == 0 && v == 0x80000000u);
    v = 77;
    CHECK(drv_field_set(0, 3, 0, 16, &v) == DRV_ERANGE && v == 77);
    CHECK(drv_field_get(0, 32, 0, &v) == DRV_EINVAL && drv_field_set(0, 2, 3, 99, &v) == DRV_EINVAL && v == 77);

    /* fifo */
    drv_fifo f;
    uint8_t out[80] = {0};
    CHECK(drv_fifo_init(&f, 0) == DRV_EINVAL && drv_fifo_init(&f, 65) == DRV_EINVAL && drv_fifo_init(&f, 64) == 0 && drv_fifo_init(&f, 1) == 0);
    CHECK(drv_fifo_init(&f, 4) == 0 && f.count == 0 && f.overruns == 0);
    CHECK(drv_fifo_push(&f, (const uint8_t *)"abcdef", 6) == 4 && f.count == 4 && f.overruns == 2);
    CHECK(drv_fifo_pop(&f, out, 2) == 2 && memcmp(out, "ab", 2) == 0 && f.count == 2);
    CHECK(drv_fifo_push(&f, (const uint8_t *)"XYZ", 3) == 2 && f.overruns == 3);
    CHECK(drv_fifo_pop(&f, out, 80) == 4 && memcmp(out, "cdXY", 4) == 0);
    CHECK(drv_fifo_pop(&f, out, 1) == 0 && f.count == 0);

    /* read_at */
    char d[16] = {0};
    long long pos = 0;
    CHECK(drv_read_at("hello", 5, d, 3, &pos) == 3 && pos == 3 && memcmp(d, "hel", 3) == 0);
    CHECK(drv_read_at("hello", 5, d, 10, &pos) == 2 && pos == 5 && memcmp(d, "lo", 2) == 0);
    CHECK(drv_read_at("hello", 5, d, 10, &pos) == 0 && pos == 5);
    pos = 100;
    CHECK(drv_read_at("hello", 5, d, 10, &pos) == 0 && pos == 100);
    pos = -1;
    CHECK(drv_read_at("hello", 5, d, 0, &pos) == DRV_EINVAL && pos == -1);

    /* parse */
    CHECK(parse("42\n", &v) == 0 && v == 42);
    CHECK(parse("+0x1aF", &v) == 0 && v == 431);
    CHECK(parse("010", &v) == 0 && v == 10);
    CHECK(parse("4294967295", &v) == 0 && v == 4294967295u);
    v = 5;
    CHECK(parse("4294967296", &v) == DRV_ERANGE && v == 5);
    CHECK(parse("", &v) == DRV_EINVAL && parse("\n", &v) == DRV_EINVAL && parse("0x", &v) == DRV_EINVAL);
    CHECK(parse(" 1", &v) == DRV_EINVAL && parse("-1", &v) == DRV_EINVAL && parse("1\n\n", &v) == DRV_EINVAL);
    CHECK(parse("99999999999z", &v) == DRV_EINVAL && drv_parse_u32("1\0", 2, &v) == DRV_EINVAL && v == 5);
    CHECK(drv_parse_u32("123456", 3, &v) == 0 && v == 123);

    /* ioctl */
    uint32_t set = drv_ioc(DRV_IOC_WRITE, DRV_IOC_MAGIC, 1, 4);
    uint32_t get = drv_ioc(DRV_IOC_READ, DRV_IOC_MAGIC, 2, 4);
    uint32_t rst = drv_ioc(DRV_IOC_NONE, DRV_IOC_MAGIC, 3, 0);
    uint32_t xch = drv_ioc(DRV_IOC_READ | DRV_IOC_WRITE, DRV_IOC_MAGIC, 4, 4);
    CHECK(set == 0x40046B01u && drv_ioc(7, 0x16B, 0x102, 0x4004) == 0xC0046B02u);
    drv_dev dev = {9600, 1};
    v = 115200;
    CHECK(drv_ioctl(&dev, set, &v) == 0 && drv_ioctl(&dev, get, &w) == 0 && w == 115200);
    v = 0;
    w = 1000001;
    CHECK(drv_ioctl(&dev, set, &v) == DRV_EINVAL && drv_ioctl(&dev, set, &w) == DRV_EINVAL && dev.rate == 115200);
    v = 3;
    CHECK(drv_ioctl(&dev, xch, &v) == 0 && v == 1 && dev.mode == 3);
    v = 4;
    CHECK(drv_ioctl(&dev, xch, &v) == DRV_EINVAL && v == 4 && dev.mode == 3);
    CHECK(drv_ioctl(&dev, get, NULL) == DRV_EFAULT && drv_ioctl(&dev, drv_ioc(DRV_IOC_READ, DRV_IOC_MAGIC, 1, 4), NULL) == DRV_ENOTTY);
    CHECK(drv_ioctl(&dev, rst, NULL) == 0 && dev.rate == 9600 && dev.mode == 0);

    /* irq */
    drv_irq_stats s = {0, 0, 0, 0};
    CHECK(drv_irq_handle(0x0Du, 0xFFu, &s, &v) == DRV_IRQ_HANDLED && v == 5 && s.rx == 1 && s.tx == 0 && s.err == 1 && s.spurious == 0);
    CHECK(drv_irq_handle(DRV_IRQ_TX, DRV_IRQ_RX, &s, &v) == DRV_IRQ_NONE && v == 0 && s.tx == 0 && s.spurious == 1);
    CHECK(drv_irq_handle(0xFFFFFFFFu, 7, &s, &v) == DRV_IRQ_NONE && v == 0 && s.rx == 1 && s.spurious == 2);

    /* divider */
    CHECK(drv_clk_divider(48000000, 10000000, 16, &v, &w) == 0 && v == 5 && w == 9600000);
    CHECK(drv_clk_divider(1000, 5000, 1, &v, &w) == 0 && v == 1 && w == 1000);
    CHECK(drv_clk_divider(4294967295u, 2, 4294967295u, &v, &w) == 0 && v == 2147483648u && w == 1);
    v = 8;
    w = 9;
    CHECK(drv_clk_divider(1000, 10, 99, &v, &w) == DRV_ERANGE && v == 8 && w == 9);
    CHECK(drv_clk_divider(1000, 0, 99, &v, &w) == DRV_EINVAL && drv_clk_divider(0, 1, 1, &v, &w) == DRV_EINVAL && drv_clk_divider(1, 1, 0, &v, &w) == DRV_EINVAL && v == 8 && w == 9);

    printf("%d tests, %d failed\n", total, failed);
    return failed ? 1 : 0;
}
