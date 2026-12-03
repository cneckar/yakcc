/* The Math library's C environment (#1332, DEC-DUC-MATH-APPROXIMATED-001): CORE-MATH calls exit()
   only after a worst case its proofs exclude, having reported it. An atom does not own a process to
   end, so it traps there instead: a store to address 0, which the memory model refuses on every
   target. */
#ifndef YK_CORE_MATH_STDLIB_H
#define YK_CORE_MATH_STDLIB_H
#define exit(code) (*(volatile int *)0 = (code))
#endif
