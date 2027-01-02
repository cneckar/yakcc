# Device driver core: registers, attributes, clocks, interrupts and DMA

Implement the hardware-facing logic of a Linux peripheral driver as plain, portable C (C11). It is pure logic: no kernel headers, no real hardware, no I/O.

Create `src/core.h` (exactly as below) and `src/core.c` (you may add further `.c` files under `src/`). Use only the C standard library.

```c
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
```

General rules: functions returning a status return `DRV_OK` on success or a negative `DRV_E*` code. Argument validity (`DRV_EINVAL`) is checked before anything else. Unless stated otherwise, output arguments are left untouched when an error is returned.

## 1. Register field update: `drv_field_update`

Replaces the bit field `high..low` (inclusive, bit 0 is least significant) of `reg` with `value` and stores the result in `*out`. All other bits keep their values. A field may be 1 to 32 bits wide.

- `DRV_EINVAL`: `out` is NULL, `high > 31`, or `low > high`.
- `DRV_ERANGE`: `value` does not fit in the field (it is never truncated).

Examples:
- `reg=0xFFFF0000, high=7, low=4, value=0xA` → `DRV_OK`, `*out = 0xFFFF00A0`
- `reg=0x12345678, high=15, low=8, value=0` → `DRV_OK`, `*out = 0x12340078`
- `reg=0, high=3, low=0, value=16` → `DRV_ERANGE`

## 2. Attribute store parsing: `drv_parse_u32`

Parses what a user wrote to a sysfs-style attribute. `buf` holds exactly `len` bytes and is not necessarily NUL-terminated; nothing past `len` may affect the result.

- One trailing `'\n'`, if present, is ignored. Only one.
- A `0x` or `0X` prefix means hexadecimal (digits in either case). Otherwise the number is decimal; leading zeros do not mean octal.
- No signs, spaces or other characters are allowed. A NUL byte within `len` is an invalid character.
- `DRV_EINVAL`: `buf` or `out` is NULL, there are no digits (empty, only a newline, or only a prefix), or any character is invalid.
- `DRV_ERANGE`: the text is well formed but the number is greater than `max` (however large, including beyond 32 or 64 bits). `max` itself is accepted. Invalid characters take priority over range: `"999z"` with `max=10` is `DRV_EINVAL`.

Examples:
- `"42\n", len=3, max=100` → `DRV_OK`, `42`
- `"0x1F", len=4, max=255` → `DRV_OK`, `31`
- `"010", len=3, max=100` → `DRV_OK`, `10`
- `"101", len=3, max=100` → `DRV_ERANGE`

## 3. Temperature conversion: `drv_temp_millic`

The sensor register `raw` contains a two's-complement field `bits` wide whose least significant bit is bit `shift`. Bits outside the field are ignored. The field value times `step_uc` (micro-degrees Celsius per count) is the temperature; store it in `*out` in milli-degrees Celsius, rounded to nearest, with exact halves rounded away from zero.

- `DRV_EINVAL`: `out` is NULL, `bits` is outside 2..16, `shift + bits > 32` (for any `shift`, however large), or `step_uc <= 0`.
- `DRV_ERANGE`: the rounded result does not fit in `int32_t`.

Examples:
- `raw=0x1900, bits=12, shift=4, step_uc=62500` → field is 400 → `25000`
- `raw=0xE700, bits=12, shift=4, step_uc=62500` → field is -400 → `-25000`
- `raw=0x001, bits=12, shift=0, step_uc=62500` → 62.5 milli-degrees → `63`

## 4. Clock divider: `drv_clk_divider`

The output clock is `parent_hz / d` (integer division, rounding down). The hardware accepts a divider `d` that is either 1 or an even number, no larger than `max_div`. Choose the smallest permitted `d` whose output clock is less than or equal to `target_hz`; store it in `*div` and the resulting output clock in `*actual_hz`. The whole 32-bit range of the inputs must work.

- `DRV_EINVAL`: `parent_hz`, `target_hz` or `max_div` is 0, or an output pointer is NULL.
- `DRV_ERANGE`: no permitted divider up to `max_div` satisfies the target.

Examples:
- `parent=48000000, target=12000000, max_div=256` → `div=4, actual=12000000`
- `parent=100, target=33, max_div=16` → `div=4, actual=25` (3 is odd, so not permitted)
- `parent=100, target=200, max_div=16` → `div=1, actual=100`

## 5. Interrupt handling: `drv_irq_handle`

Called once per interrupt with the value read from the status register. It returns `DRV_IRQ_HANDLED` or `DRV_IRQ_NONE`, and sets `*ack` to the bits to write back to acknowledge.

- `DRV_EINVAL`: `irq` or `ack` is NULL.
- If `irq->disabled` is nonzero: `*ack = 0`, return `DRV_IRQ_NONE`, and leave `*irq` unchanged.
- A status of `0xFFFFFFFF` means the device has disappeared from the bus: it counts as unhandled, whatever is enabled.
- Otherwise the pending sources are those set in both `status` and `irq->enabled`. If there are any: `*ack` is exactly those bits, `irq->unhandled` is reset to 0, and the return value is `DRV_IRQ_HANDLED`.
- An unhandled interrupt: `*ack = 0`, `irq->unhandled` goes up by one, return `DRV_IRQ_NONE`. When the count reaches `DRV_IRQ_MAX_UNHANDLED`, also set `irq->disabled = 1`.

`irq->enabled` is never modified.

Examples:
- `enabled=0x0F, unhandled=3`, `status=0x35` → `DRV_IRQ_HANDLED`, `ack=0x05`, `unhandled=0`
- `enabled=0x0F, unhandled=4`, `status=0x30` → `DRV_IRQ_NONE`, `ack=0`, `unhandled=5`, `disabled=1`

## 6. DMA descriptor splitting: `drv_dma_split`

Splits the transfer of `len` bytes starting at bus address `addr` into contiguous segments, written in address order to `segs` (room for `cap` entries). Returns the number of segments.

- No segment is longer than `max_seg`.
- If `boundary` is nonzero, no segment may cross an address that is a multiple of `boundary` (ending exactly at one is fine).
- Each segment is as long as these limits and the remaining length allow.
- `DRV_EINVAL`: `segs` is NULL; `len` or `max_seg` is 0; `addr`, `len` or `max_seg` is not a multiple of 4; `boundary` is neither 0 nor a power of two of at least 4; or the last byte of the transfer would lie beyond `UINT64_MAX` (a transfer whose last byte is exactly at `UINT64_MAX` is valid).
- `DRV_ENOSPC`: more than `cap` segments are needed. The contents of `segs[0..cap-1]` are then unspecified, and nothing may be written past them.

Examples:
- `addr=0x1000, len=10000, max_seg=4096, boundary=0, cap=8` → returns 3: `{0x1000,4096} {0x2000,4096} {0x3000,1808}`
- `addr=0x0FF0, len=0x40, max_seg=4096, boundary=0x1000, cap=8` → returns 2: `{0x0FF0,0x10} {0x1000,0x30}`
- the first example with `cap=2` → `DRV_ENOSPC`
