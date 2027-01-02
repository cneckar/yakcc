#ifndef CORE_H
#define CORE_H

#include <stddef.h>
#include <stdint.h>

#define DRV_EFAULT (-14)
#define DRV_EINVAL (-22)
#define DRV_ENOTTY (-25)
#define DRV_ERANGE (-34)

/* Register bit fields */
int drv_field_get(uint32_t reg, unsigned high, unsigned low, uint32_t *out);
int drv_field_set(uint32_t reg, unsigned high, unsigned low, uint32_t value,
                  uint32_t *out);

/* Receive FIFO */
#define DRV_FIFO_MAX 64

typedef struct {
    uint8_t data[DRV_FIFO_MAX];
    size_t capacity;
    size_t head;
    size_t count;
    uint32_t overruns;
} drv_fifo;

int drv_fifo_init(drv_fifo *f, size_t capacity);
size_t drv_fifo_push(drv_fifo *f, const uint8_t *src, size_t len);
size_t drv_fifo_pop(drv_fifo *f, uint8_t *dst, size_t len);

/* read() with a file position */
long drv_read_at(const void *src, size_t src_len, void *dst, size_t count,
                 long long *pos);

/* sysfs store parsing */
int drv_parse_u32(const char *buf, size_t len, uint32_t *out);

/* ioctl */
#define DRV_IOC_NONE 0u
#define DRV_IOC_WRITE 1u
#define DRV_IOC_READ 2u
#define DRV_IOC_MAGIC 0x6Bu

typedef struct {
    uint32_t rate;
    uint32_t mode;
} drv_dev;

uint32_t drv_ioc(unsigned dir, unsigned type, unsigned nr, unsigned size);
int drv_ioctl(drv_dev *dev, uint32_t cmd, uint32_t *arg);

/* Interrupts */
#define DRV_IRQ_RX 0x1u
#define DRV_IRQ_TX 0x2u
#define DRV_IRQ_ERR 0x4u
#define DRV_IRQ_NONE 0
#define DRV_IRQ_HANDLED 1

typedef struct {
    uint32_t rx;
    uint32_t tx;
    uint32_t err;
    uint32_t spurious;
} drv_irq_stats;

int drv_irq_handle(uint32_t status, uint32_t enable, drv_irq_stats *stats,
                   uint32_t *ack);

/* Clock divider */
int drv_clk_divider(uint32_t parent_hz, uint32_t target_hz, uint32_t max_div,
                    uint32_t *div, uint32_t *actual_hz);

#endif
