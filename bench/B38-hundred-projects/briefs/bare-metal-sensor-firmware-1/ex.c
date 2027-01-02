#include <stdio.h>
#include "core.h"
static void f(uint8_t s, const uint8_t *p, size_t n) {
    uint8_t o[80];
    int r = frame_encode(s, p, n, o, 80);
    printf("%d:", r);
    for (int i = 0; i < r; i++) printf(" %02X", o[i]);
    puts("");
}
int main(void) {
    uint8_t a[] = {1, 2}, b[] = {0x7E};
    f(1, a, 2);
    f(5, b, 1);
}
