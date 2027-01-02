#include "core.h"

int drv_field_update(uint32_t reg, unsigned high, unsigned low,
                     uint32_t value, uint32_t *out)
{
    if (!out || high > 31 || low > high)
        return DRV_EINVAL;
    uint32_t max = UINT32_MAX >> (31 - (high - low));
    if (value > max)
        return DRV_ERANGE;
    *out = (reg & ~(max << low)) | (value << low);
    return DRV_OK;
}

int drv_parse_u32(const char *buf, size_t len, uint32_t max, uint32_t *out)
{
    size_t i = 0;
    unsigned base = 10;
    uint64_t v = 0;
    int over = 0;

    if (!buf || !out)
        return DRV_EINVAL;
    if (len && buf[len - 1] == '\n')
        len--;
    if (len >= 2 && buf[0] == '0' && (buf[1] == 'x' || buf[1] == 'X')) {
        base = 16;
        i = 2;
    }
    if (i == len)
        return DRV_EINVAL;
    for (; i < len; i++) {
        char c = buf[i];
        unsigned d;
        if (c >= '0' && c <= '9') d = c - '0';
        else if (c >= 'a' && c <= 'f') d = c - 'a' + 10;
        else if (c >= 'A' && c <= 'F') d = c - 'A' + 10;
        else return DRV_EINVAL;
        if (d >= base)
            return DRV_EINVAL;
        if (!over) {
            v = v * base + d;
            over = v > max;
        }
    }
    if (over)
        return DRV_ERANGE;
    *out = (uint32_t)v;
    return DRV_OK;
}

int drv_temp_millic(uint32_t raw, unsigned bits, unsigned shift,
                    int32_t step_uc, int32_t *out)
{
    if (!out || bits < 2 || bits > 16 || shift > 32 - bits || step_uc <= 0)
        return DRV_EINVAL;
    int64_t v = (raw >> shift) & ((1u << bits) - 1);
    if (v >= (1 << (bits - 1)))
        v -= 1 << bits;
    int64_t uc = v * step_uc;
    int64_t mc = (uc + (uc < 0 ? -500 : 500)) / 1000;
    if (mc < INT32_MIN || mc > INT32_MAX)
        return DRV_ERANGE;
    *out = (int32_t)mc;
    return DRV_OK;
}

int drv_clk_divider(uint32_t parent_hz, uint32_t target_hz, uint32_t max_div,
                    uint32_t *div, uint32_t *actual_hz)
{
    if (!parent_hz || !target_hz || !max_div || !div || !actual_hz)
        return DRV_EINVAL;
    uint64_t d = parent_hz / ((uint64_t)target_hz + 1) + 1;
    if (d > 1 && (d & 1))
        d++;
    if (d > max_div)
        return DRV_ERANGE;
    *div = (uint32_t)d;
    *actual_hz = (uint32_t)(parent_hz / d);
    return DRV_OK;
}

int drv_irq_handle(struct drv_irq *irq, uint32_t status, uint32_t *ack)
{
    if (!irq || !ack)
        return DRV_EINVAL;
    *ack = 0;
    if (irq->disabled)
        return DRV_IRQ_NONE;
    uint32_t pending = status == UINT32_MAX ? 0 : status & irq->enabled;
    if (pending) {
        *ack = pending;
        irq->unhandled = 0;
        return DRV_IRQ_HANDLED;
    }
    if (++irq->unhandled >= DRV_IRQ_MAX_UNHANDLED)
        irq->disabled = 1;
    return DRV_IRQ_NONE;
}

int drv_dma_split(uint64_t addr, uint32_t len, uint32_t max_seg,
                  uint32_t boundary, struct drv_seg *segs, size_t cap)
{
    size_t n = 0;

    if (!segs || !len || !max_seg || (addr & 3) || (len & 3) || (max_seg & 3))
        return DRV_EINVAL;
    if (boundary && (boundary < 4 || (boundary & (boundary - 1))))
        return DRV_EINVAL;
    if (addr > UINT64_MAX - (len - 1))
        return DRV_EINVAL;
    while (len) {
        uint32_t chunk = len < max_seg ? len : max_seg;
        if (boundary) {
            uint32_t room = boundary - (uint32_t)(addr & (boundary - 1));
            if (chunk > room)
                chunk = room;
        }
        if (n == cap)
            return DRV_ENOSPC;
        segs[n].addr = addr;
        segs[n].len = chunk;
        n++;
        addr += chunk;
        len -= chunk;
    }
    return (int)n;
}
