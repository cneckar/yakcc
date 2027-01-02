#include <string.h>
#include "core.h"

static uint32_t mask_of(unsigned high, unsigned low)
{
    return 0xFFFFFFFFu >> (31 - (high - low));
}

int drv_field_get(uint32_t reg, unsigned high, unsigned low, uint32_t *out)
{
    if (high > 31 || low > high)
        return DRV_EINVAL;
    *out = (reg >> low) & mask_of(high, low);
    return 0;
}

int drv_field_set(uint32_t reg, unsigned high, unsigned low, uint32_t value,
                  uint32_t *out)
{
    if (high > 31 || low > high)
        return DRV_EINVAL;
    uint32_t m = mask_of(high, low);
    if (value > m)
        return DRV_ERANGE;
    *out = (reg & ~(m << low)) | (value << low);
    return 0;
}

int drv_fifo_init(drv_fifo *f, size_t capacity)
{
    if (capacity < 1 || capacity > DRV_FIFO_MAX)
        return DRV_EINVAL;
    memset(f, 0, sizeof(*f));
    f->capacity = capacity;
    return 0;
}

size_t drv_fifo_push(drv_fifo *f, const uint8_t *src, size_t len)
{
    size_t n = 0;
    while (n < len && f->count < f->capacity) {
        f->data[(f->head + f->count) % f->capacity] = src[n++];
        f->count++;
    }
    f->overruns += (uint32_t)(len - n);
    return n;
}

size_t drv_fifo_pop(drv_fifo *f, uint8_t *dst, size_t len)
{
    size_t n = 0;
    while (n < len && f->count) {
        dst[n++] = f->data[f->head];
        f->head = (f->head + 1) % f->capacity;
        f->count--;
    }
    return n;
}

long drv_read_at(const void *src, size_t src_len, void *dst, size_t count,
                 long long *pos)
{
    if (*pos < 0)
        return DRV_EINVAL;
    if ((unsigned long long)*pos >= src_len || count == 0)
        return 0;
    size_t n = src_len - (size_t)*pos;
    if (count < n)
        n = count;
    memcpy(dst, (const char *)src + *pos, n);
    *pos += (long long)n;
    return (long)n;
}

int drv_parse_u32(const char *buf, size_t len, uint32_t *out)
{
    size_t i = 0;
    unsigned base = 10;
    uint64_t v = 0;
    int over = 0;

    if (len && buf[len - 1] == '\n')
        len--;
    if (i < len && buf[i] == '+')
        i++;
    if (len - i >= 2 && buf[i] == '0' && (buf[i + 1] == 'x' || buf[i + 1] == 'X')) {
        base = 16;
        i += 2;
    }
    if (i >= len)
        return DRV_EINVAL;
    for (; i < len; i++) {
        char c = buf[i];
        unsigned d;
        if (c >= '0' && c <= '9')
            d = (unsigned)(c - '0');
        else if (c >= 'a' && c <= 'f')
            d = (unsigned)(c - 'a' + 10);
        else if (c >= 'A' && c <= 'F')
            d = (unsigned)(c - 'A' + 10);
        else
            return DRV_EINVAL;
        if (d >= base)
            return DRV_EINVAL;
        if (!over) {
            v = v * base + d;
            over = v > 0xFFFFFFFFu;
        }
    }
    if (over)
        return DRV_ERANGE;
    *out = (uint32_t)v;
    return 0;
}

uint32_t drv_ioc(unsigned dir, unsigned type, unsigned nr, unsigned size)
{
    return ((uint32_t)(dir & 3u) << 30) | ((uint32_t)(size & 0x3FFFu) << 16) |
           ((uint32_t)(type & 0xFFu) << 8) | (uint32_t)(nr & 0xFFu);
}

int drv_ioctl(drv_dev *dev, uint32_t cmd, uint32_t *arg)
{
    if (cmd == drv_ioc(DRV_IOC_NONE, DRV_IOC_MAGIC, 3, 0)) {
        dev->rate = 9600;
        dev->mode = 0;
        return 0;
    }
    int set = cmd == drv_ioc(DRV_IOC_WRITE, DRV_IOC_MAGIC, 1, 4);
    int get = cmd == drv_ioc(DRV_IOC_READ, DRV_IOC_MAGIC, 2, 4);
    int xchg = cmd == drv_ioc(DRV_IOC_READ | DRV_IOC_WRITE, DRV_IOC_MAGIC, 4, 4);
    if (!set && !get && !xchg)
        return DRV_ENOTTY;
    if (!arg)
        return DRV_EFAULT;
    if (get) {
        *arg = dev->rate;
    } else if (set) {
        if (*arg < 1 || *arg > 1000000)
            return DRV_EINVAL;
        dev->rate = *arg;
    } else {
        if (*arg > 3)
            return DRV_EINVAL;
        uint32_t old = dev->mode;
        dev->mode = *arg;
        *arg = old;
    }
    return 0;
}

int drv_irq_handle(uint32_t status, uint32_t enable, drv_irq_stats *stats,
                   uint32_t *ack)
{
    uint32_t p = status & enable & 7u;
    if (status == 0xFFFFFFFFu)
        p = 0;
    *ack = p;
    if (!p) {
        stats->spurious++;
        return DRV_IRQ_NONE;
    }
    if (p & DRV_IRQ_RX)
        stats->rx++;
    if (p & DRV_IRQ_TX)
        stats->tx++;
    if (p & DRV_IRQ_ERR)
        stats->err++;
    return DRV_IRQ_HANDLED;
}

int drv_clk_divider(uint32_t parent_hz, uint32_t target_hz, uint32_t max_div,
                    uint32_t *div, uint32_t *actual_hz)
{
    if (!parent_hz || !target_hz || !max_div)
        return DRV_EINVAL;
    uint32_t d = parent_hz / target_hz + (parent_hz % target_hz != 0);
    if (d > max_div)
        return DRV_ERANGE;
    *div = d;
    *actual_hz = parent_hz / d;
    return 0;
}
