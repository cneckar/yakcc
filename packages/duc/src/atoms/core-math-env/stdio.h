/* The Math library's C environment (#1332): CORE-MATH prints only a report of a worst case its
   proofs exclude, before exit(); there is no output to print to, so the report is nothing. */
#ifndef YK_CORE_MATH_STDIO_H
#define YK_CORE_MATH_STDIO_H
#define printf(...) ((void)0)
#endif
