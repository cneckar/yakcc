#ifndef CORE_H
#define CORE_H

#include <stddef.h>
#include <stdint.h>

#define DRV_OK      0
#define DRV_EINVAL  (-22)
#define DRV_ENOSPC  (-28)
#define DRV_ERANGE  (-34)

#define DRV_IRQ_NONE          0
#define DRV_IRQ_HANDLED       1
#define DRV_IRQ_MAX_UNHANDLED 5

struct drv_irq {
    uint32_t enabled;    /* mask of interrupt sources the driver services */
    uint32_t unhandled;  /* consecutive unhandled interrupts */
    int disabled;        /* nonzero once the line has been shut off */
};

struct drv_seg {
    uint64_t addr;
    uint32_t len;
};

int drv_field_update(uint32_t reg, unsigned high, unsigned low,
                     uint32_t value, uint32_t *out);
int drv_parse_u32(const char *buf, size_t len, uint32_t max, uint32_t *out);
int drv_temp_millic(uint32_t raw, unsigned bits, unsigned shift,
                    int32_t step_uc, int32_t *out);
int drv_clk_divider(uint32_t parent_hz, uint32_t target_hz, uint32_t max_div,
                    uint32_t *div, uint32_t *actual_hz);
int drv_irq_handle(struct drv_irq *irq, uint32_t status, uint32_t *ack);
int drv_dma_split(uint64_t addr, uint32_t len, uint32_t max_seg,
                  uint32_t boundary, struct drv_seg *segs, size_t cap);

#endif
