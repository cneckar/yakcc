# Core logic of a character device driver

Implement the pure logic behind a driver for a small serial-like peripheral. This is ordinary user-space C11, not a kernel module: no kernel headers, hardware access, I/O or global state. Create `src/core.h` and `src/core.c`, using only the C standard library.

`src/core.h` must contain exactly this:

```c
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
```

Errors are the negative `DRV_E*` constants. A call that returns an error changes nothing: neither its outputs nor any state. Pointers are valid unless a section says otherwise.

## 1. Register bit fields

A field is the inclusive bit range `high..low` of a 32-bit register (bit 0 is the least significant). It is valid when `low <= high <= 31`; the full range 31..0 is allowed.

- `drv_field_get` stores the field's value, shifted down to bit 0, in `*out` and returns 0.
- `drv_field_set` stores in `*out` a copy of `reg` with the field replaced by `value` (other bits unchanged) and returns 0.
- Both return `DRV_EINVAL` for an invalid range. `drv_field_set` returns `DRV_ERANGE` if `value` does not fit in the field. The range is checked first.

Examples:
- get(0xABCD1234, 15, 8) returns 0, out = 0x12
- get(0xF0000000, 31, 28) returns 0, out = 0xF
- set(0xFFFFFFFF, 7, 4, 0x2) returns 0, out = 0xFFFFFF2F
- set(0, 3, 0, 16) returns DRV_ERANGE

## 2. Receive FIFO

A byte queue with a capacity chosen at init, from 1 to `DRV_FIFO_MAX` inclusive.

- `drv_fifo_init` empties the queue, zeroes `overruns` and returns 0. A capacity outside the range returns `DRV_EINVAL`.
- `drv_fifo_push` appends bytes from `src` in order while there is room and returns how many were stored. Bytes that do not fit are dropped (queued data is never overwritten), and each dropped byte adds 1 to `overruns`.
- `drv_fifo_pop` removes up to `len` of the oldest bytes into `dst`, in order, and returns how many. An empty queue gives 0.
- `count` is always the number of queued bytes. Space freed by popping is reusable indefinitely. How `data` and `head` are used is up to you.

Examples, in sequence:
- init(f, 4) returns 0
- push "abcdef" (6 bytes) returns 4; count = 4, overruns = 2
- pop 2 returns 2, giving "ab"
- push "XYZ" (3 bytes) returns 2; overruns = 3
- pop 80 returns 4, giving "cdXY"
- init(f, 65) returns DRV_EINVAL

## 3. Reading with a file position

`drv_read_at` serves a `read()` from a buffer of `src_len` bytes, starting at offset `*pos`.

- If `*pos` is negative, return `DRV_EINVAL` (even if `count` is 0).
- If `*pos >= src_len` or `count` is 0, return 0 and leave `*pos` unchanged.
- Otherwise copy the smaller of `count` and the remaining bytes into `dst`, advance `*pos` by that number and return it.

Examples, with src = "hello", src_len = 5:
- pos 0, count 3: returns 3, copies "hel", pos = 3
- pos 3, count 10: returns 2, copies "lo", pos = 5
- pos 100, count 10: returns 0, pos = 100

## 4. Parsing a sysfs store

`drv_parse_u32` parses exactly `len` bytes of `buf` (not necessarily NUL-terminated) as an unsigned 32-bit number.

- The accepted form is: an optional `+`, then either decimal digits, or `0x`/`0X` followed by hex digits (either case), then optionally one newline. At least one digit is required.
- Leading zeros are allowed and do not mean octal.
- Anything else returns `DRV_EINVAL`: spaces, `-`, a second newline, a NUL byte within `len`, or other characters.
- A well-formed number above 4294967295 returns `DRV_ERANGE`. Malformed input returns `DRV_EINVAL` even if its digits would also overflow.
- On success store the value in `*out` and return 0.

Examples (`\n` is a newline character):
- "42\n" returns 0, out = 42
- "+0x1aF" returns 0, out = 431
- "010" returns 0, out = 10
- "4294967296" returns DRV_ERANGE
- "-1" returns DRV_EINVAL

## 5. ioctl

`drv_ioc` builds a 32-bit command number: `dir` in bits 31-30, `size` in bits 29-16, `type` in bits 15-8, `nr` in bits 7-0. Each argument is truncated to its field's width. It cannot fail.

`drv_ioctl` recognizes exactly these commands, all with type `DRV_IOC_MAGIC`. The whole command number must match, including direction and size.

| Command | dir | nr | size | Behaviour |
|---|---|---|---|---|
| set rate | WRITE | 1 | 4 | `rate = *arg`; valid values 1 to 1000000 |
| get rate | READ | 2 | 4 | `*arg = rate` |
| reset | NONE | 3 | 0 | `rate = 9600`, `mode = 0`; `arg` is ignored and may be NULL |
| exchange mode | READ and WRITE | 4 | 4 | `mode = *arg`, and `*arg` receives the previous mode; valid values 0 to 3 |

It returns 0 on success. Checks happen in this order: an unrecognized command returns `DRV_ENOTTY`; a NULL `arg` on a command that uses it returns `DRV_EFAULT`; an invalid value returns `DRV_EINVAL`.

Examples:
- drv_ioc(DRV_IOC_WRITE, 0x6B, 1, 4) = 0x40046B01
- drv_ioc(DRV_IOC_READ, 0x6B, 2, 4) = 0x80046B02
- dev {rate 9600, mode 1}, exchange mode with *arg = 3: returns 0, *arg = 1, mode = 3
- set rate with *arg = 0: returns DRV_EINVAL
- get rate with arg = NULL: returns DRV_EFAULT

## 6. Interrupt handling

`drv_irq_handle` decides what a shared interrupt handler does with a status register value. Here `DRV_IRQ_NONE` is a normal result, not an error: it does update `*ack` and `stats`.

- The pending events are the bits set in both `status` and `enable`, limited to RX, TX and ERR.
- A `status` of 0xFFFFFFFF means the device has gone away: treat it as nothing pending.
- If nothing is pending: set `*ack = 0`, add 1 to `stats->spurious` and return `DRV_IRQ_NONE`.
- Otherwise: set `*ack` to the pending bits, add 1 to the counter of each pending event (`rx`, `tx`, `err`) and return `DRV_IRQ_HANDLED`.

Examples:
- status 0x0D, enable 0xFF: returns DRV_IRQ_HANDLED, ack = 0x05, rx and err each increase by 1
- status 0x02, enable 0x01: returns DRV_IRQ_NONE, ack = 0, spurious increases by 1

## 7. Clock divider

`drv_clk_divider` picks the smallest integer divider `d >= 1` such that the exact quotient `parent_hz / d` does not exceed `target_hz`.

- If any of `parent_hz`, `target_hz` or `max_div` is 0, return `DRV_EINVAL`.
- If the required divider is greater than `max_div`, return `DRV_ERANGE`.
- Otherwise set `*div = d`, set `*actual_hz` to `parent_hz / d` rounded down, and return 0.
- It must be correct for all 32-bit inputs.

Examples:
- (48000000, 10000000, 16) returns 0, div = 5, actual = 9600000
- (1000, 5000, 1) returns 0, div = 1, actual = 1000
- (1000, 10, 99) returns DRV_ERANGE
