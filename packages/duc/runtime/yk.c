// SPDX-License-Identifier: Apache-2.0
/*
 * The yakcc native runtime (#1292, DEC-DUC-NATIVE-RUNTIME-001): JavaScript's values and operations
 * for the native lowering of graphs that are not in the typed subset. It is compiled for each target
 * by the same LLVM toolchain (clang) and linked like any C library.
 *
 * Values are NaN-boxed into one 64-bit word, as JavaScript engines box them:
 *   - a double is itself (every NaN canonical: 0x7FF8000000000000);
 *   - every other value has the top 16 bits 0xFFF9..0xFFFC, a space no canonical double uses:
 *       0xFFF9: undefined (0), null (1), false (2), true (3)
 *       0xFFFA: a string  (pointer to yk_string)
 *       0xFFFB: an array  (pointer to yk_array)
 *       0xFFFC: an object (pointer to yk_object: own properties in insertion order)
 *       0xFFFD: a function (pointer to yk_closure: its code and the values it captures)
 *       0xFFFE: the runtime's own (an iterator), never a program's value
 *       0xFFFF: a BigInt  (pointer to yk_bigint: V8's BigInt)
 * Strings are UTF-16 code units, as JavaScript's are. Memory is allocated and not freed: a collector
 * is a later slice.
 *
 * Every operation follows ECMA-262 for the values it covers: ToNumber, ToString (the shortest digits
 * that round-trip), ToPrimitive for arrays (join), +, the arithmetic and relational operators, == and
 * ===, typeof, truthiness, `.length`, indexing, and the string and array methods listed below.
 */
#ifdef YK_NOLIBC
/* No C library: Linux's system calls and the runtime's own functions (#1361 P1). */
#include "nolibc.h"
#define YK_GC 1
#else
#define _GNU_SOURCE /* ucontext: an async function's or a generator's own stack (#1295) */
#include <math.h>
#include <setjmp.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <ucontext.h>
#include <unistd.h>
#if defined(__linux__)
#include <link.h>
#include <pthread.h>
#include <sys/mman.h>
#define YK_GC 1
#else
#define YK_GC 0
#endif
#endif

typedef uint64_t yk;

/*
 * A string, laid out as V8's SeqTwoByteString or SeqOneByteString (#1563, DEC-DUC-V8-VALUES-001
 * stage A): its map, the isolate's seq_two_byte_string_map or seq_one_byte_string_map (0 for a
 * string made before the isolate, two-byte, until it is first hashed); V8's raw hash field, V8's
 * StringHasher's once computed (key_hash), V8's kEmptyHashField until then; its length; its units,
 * UTF-16 (u16) or, a one-byte string's, Latin-1 bytes (U8). A string is read through UNIT and the
 * helpers below, which look at its map; a string being made is two-byte, and is made one-byte
 * (narrow) once it is whole, as V8 makes a string one-byte when all its units fit.
 */
typedef struct {
  uint64_t map;
  uint32_t hash;
  uint32_t len;
  uint16_t u16[];
} yk_string;
#define U8(s) ((uint8_t *)(s)->u16)
/* V8's Name::kEmptyHashField; a raw hash field is computed when its low bit is clear
   (Name::IsHashFieldComputed), and its hash is above its two type bits (Name::kHashShift). */
#define V8_EMPTY_HASH_FIELD 3u
#define V8_HASH_COMPUTED(h) (((h) & 1u) == 0)
static uint64_t v8_string_map_word;
/* The isolate's seq_one_byte_string_map; until it is made, 1, which no map is (a string made before
   it has map 0, and is two-byte). The lowering reads it: a string with this map is one-byte. */
uint64_t yk_v8_one_byte_map_word = 1;

static inline int one_byte(const yk_string *s) { return s->map == yk_v8_one_byte_map_word; }
/* A flat string's unit at i, whichever its encoding. */
static inline uint16_t UNIT(const yk_string *s, uint32_t i) {
  return one_byte(s) ? ((const uint8_t *)s->u16)[i] : s->u16[i];
}
/* n of s's units from `from`, into UTF-16 units at dst. */
static void copy_units(uint16_t *dst, const yk_string *s, uint32_t from, uint32_t n) {
  if (!one_byte(s)) {
    memcpy(dst, s->u16 + from, (size_t)n * 2);
    return;
  }
  const uint8_t *p = (const uint8_t *)s->u16 + from;
  for (uint32_t i = 0; i < n; i++) dst[i] = p[i];
}
/* Whether a's n units from ai are b's from bi. */
static int units_eq(const yk_string *a, uint32_t ai, const yk_string *b, uint32_t bi, uint32_t n) {
  int oa = one_byte(a), ob = one_byte(b);
  if (oa == ob)
    return oa ? memcmp((const uint8_t *)a->u16 + ai, (const uint8_t *)b->u16 + bi, n) == 0
              : memcmp(a->u16 + ai, b->u16 + bi, (size_t)n * 2) == 0;
  for (uint32_t i = 0; i < n; i++)
    if (UNIT(a, ai + i) != UNIT(b, bi + i)) return 0;
  return 1;
}

/* An array's elements, laid out as V8's FixedArray (#1563, DEC-DUC-V8-VALUES-001 stage A,
   src/objects/fixed-array.h): its map, the isolate's fixed_array_map root (0 when made before the
   isolate); its capacity, a Smi (the count in the upper half); its items at 16 (still the runtime's
   words until stage B). */
typedef struct {
  uint64_t map;
  uint32_t smi_low; /* a Smi's lower half: 0 */
  uint32_t cap;
  yk items[];
} yk_fixed;
/* An array, laid out as V8's JSArray (src/objects/js-array.h) up to its size (32): its map (0: an
   array's map is the native context's, which the runtime does not have yet), its properties, its
   elements (a FixedArray, as V8's tagged pointer), its length, a Smi. The runtime's own fields
   follow V8's: the elements' items, as a pointer (what the runtime reads; the lowering reads the
   elements), its holes and its integrity. */
typedef struct {
  uint64_t map;
  yk props; /* its non-index properties (an object: an exec result's index, input, groups), or 0 */
  uint64_t elements;
  uint32_t smi_low; /* the length's Smi's lower half: 0 */
  uint32_t len;
  yk *items;         /* its elements' items */
  uint8_t *holes;    /* a bit per index it does not have ([, a], new Array(n), delete), or NULL */
  uint32_t holes_n;  /* bytes in holes */
  uint32_t integrity; /* Object.preventExtensions / seal / freeze: INTEGRITY_* bits */
} yk_array;
_Static_assert(sizeof(yk_fixed) == 16, "V8's FixedArray: its items at 16");
/* An object's (or array's) integrity, as bits of its accessors (integrity) word. */
#define INTEGRITY_NOEXT 4u
#define INTEGRITY_SEALED 8u
#define INTEGRITY_FROZEN 16u
/* Some own property is not writable (Object.defineProperty's): its key is in the object's readonly
   (an array's in its properties object's), and a write to it is refused (#2060). */
#define INTEGRITY_READONLY 32u

/* An object's rarer parts (#2025): made when one is first set, so a plain object is 56 bytes. */
typedef struct {
  yk *regex;         /* kind 3, a RegExp: its source, flags, matcher, and group names */
  yk_array *entries; /* a Map's [key, value] pairs, a Set's values, in insertion order */
  void *privates;    /* its private members (#1330): a yk_object no enumeration sees, or NULL */
  uint32_t *index;   /* with 8 keys or more: each key's position + 1, by its hash; NULL to rebuild */
  uint32_t index_cap;
  uint32_t cindex_cap;
  uint64_t small_ints[2]; /* the indices below 128 a key was added for (a bit stays when deleted) */
  yk_array *hidden;       /* its non-enumerable own keys (Object.defineProperty's), or NULL */
  yk_array *readonly;     /* its own keys that are not writable (Object.defineProperty's), or NULL */
  uint32_t *cindex;       /* a Map's or Set's: each entry's position + 1, by its key's hash; NULL to rebuild */
} yk_object_more;
typedef struct {
  uint32_t len, cap;
  yk *keys; /* strings */
  yk *values;
  uint8_t error;      /* made by Error / TypeError / …: its ToString is Error.prototype.toString's */
  uint8_t digit_keys; /* 1 once a key starting with a digit was added (an index's may be one); 2
                         too once one was not an index below 128 */
  uint8_t kind;       /* 0 a plain object; 1 a Map, 2 a Set: their entries in `entries`; 3 a RegExp;
                         4 a Promise, 5 a generator: their state in `ext` */
  uint8_t spare;
  uint32_t accessors; /* bit 0: an accessor (or another internal slot) was set on it; bit 1: it is
                         an ECMAScript module's namespace; INTEGRITY_* bits (freeze, seal, …) */
  yk proto;           /* the object it inherits from (a class's prototype), or 0 */
  void *ext;          /* kind 4: its promise state; kind 5: its coroutine */
  yk_object_more *more; /* its rarer parts, or NULL while none is set */
} yk_object;
_Static_assert(sizeof(void *) != 8 || sizeof(yk_object) == 56, "an object's header: 56 bytes");
static void *alloc(size_t n);
/* Its rarer parts to read (none set: all zero), and to write (made when first written). */
static const yk_object_more yk_no_more;
#define MORE(o) ((o)->more != NULL ? (const yk_object_more *)(o)->more : &yk_no_more)
static yk_object_more *more_of(yk_object *o) {
  if (o->more == NULL) o->more = alloc(sizeof(yk_object_more));
  return o->more;
}

/* A BigInt, laid out as V8's (#1563, DEC-DUC-V8-VALUES-001 stage A: src/objects/bigint.h): its map,
   the isolate's bigint_map (0 for one made before the isolate); its bit field, the sign in bit 0
   (BigIntBase::SignBits) and the length in bits 1 to 30 (LengthBits), as a little-endian compiler
   lays out these bit fields; the padding to 8 bytes; its magnitude, 64-bit digits least significant
   first, no zero digit on top. */
typedef struct {
  uint64_t map;
  uint32_t neg : 1;
  uint32_t len : 30;
  uint32_t : 1;
  uint32_t pad;
  uint64_t d[];
} yk_bigint;
_Static_assert(sizeof(yk_bigint) == 16, "V8's BigInt: its digits at 16");
static uint64_t v8_bigint_map_word;

/* Every function has one calling convention: the closure, the receiver, the arguments. */
typedef yk (*yk_code)(void *closure, yk self, uint64_t argc, const yk *argv);
typedef struct {
  yk_code code;
  int32_t has_this;  /* a `function` (1) takes the receiver; an arrow (0) does not */
  int32_t is_class;  /* a class: called only with `new` */
  yk props;          /* its own properties (an object), or 0 until one is written */
  yk class_self;     /* for a class's member (and closures inside it): the class, or 0 */
  yk parent;         /* a derived class: the class it extends (its statics' fallback), or 0 */
  int32_t home_static; /* a static member (or a closure inside one): `super` is the parent itself */
  int32_t mode;      /* 0 a function; 1 async: a call runs it as a coroutine, giving a promise;
                        2 a generator: a call gives the generator object (#1295) */
  uint32_t nfields;  /* a class: its instance fields, defined on each instance it makes (#1330) */
  yk *field_keys;
  yk *field_inits;   /* each a method: run with the instance as its receiver, its result the value */
  uint8_t *field_kind; /* 0 a field, 1 a private field, 2 a private method, 3 a private getter,
                          4 a private setter: the private methods and accessors first */
  yk outer;          /* a class: the class whose member made it, for private names (#1330), or 0 */
  uint32_t npriv;    /* a class: the private names it declares, and its key for each */
  yk *priv_names;
  yk *priv_keys;
  yk fname;          /* its name (a string), or 0: "" — read as its own `name` unless one is written */
  int32_t flen;      /* its parameter count, its own `length` unless one is written */
  uint32_t n;
  yk captures[];
} yk_closure;

#define TAG(v) ((v) >> 48)
#define T_SPECIAL 0xFFF9u
#define T_STRING 0xFFFAu
#define T_ARRAY 0xFFFBu
#define T_OBJECT 0xFFFCu
#define T_CLOSURE 0xFFFDu
#define T_INTERNAL 0xFFFEu
#define T_BIGINT 0xFFFFu
#define PTR(v) ((void *)(uintptr_t)((v) & 0x0000FFFFFFFFFFFFull))
#define BOX(tag, p) (((yk)(tag) << 48) | (yk)(uintptr_t)(p))

const yk YK_UNDEFINED = ((yk)T_SPECIAL << 48) | 0;
const yk YK_NULL = ((yk)T_SPECIAL << 48) | 1;
const yk YK_FALSE = ((yk)T_SPECIAL << 48) | 2;
const yk YK_TRUE = ((yk)T_SPECIAL << 48) | 3;

static int is_number(yk v) { return TAG(v) < T_SPECIAL; }
static int is_string(yk v) { return TAG(v) == T_STRING; }
static int is_array(yk v) { return TAG(v) == T_ARRAY; }
static int is_object(yk v) { return TAG(v) == T_OBJECT; }
static int is_closure(yk v) { return TAG(v) == T_CLOSURE; }
static int is_bigint(yk v) { return TAG(v) == T_BIGINT; }
/* Anything that is not a primitive. */
static int is_reference(yk v) { return is_array(v) || is_object(v) || is_closure(v); }
static int is_bool(yk v) { return v == YK_TRUE || v == YK_FALSE; }
static int is_nullish(yk v) { return v == YK_UNDEFINED || v == YK_NULL; }

static double num(yk v) {
  double d;
  memcpy(&d, &v, 8);
  return d;
}

yk yk_number(double d) {
  yk v;
  if (d != d) return 0x7FF8000000000000ull;
  memcpy(&v, &d, 8);
  return v;
}

yk yk_bool(int b) { return b ? YK_TRUE : YK_FALSE; }

/* Memory the runtime never frees (there is no collector yet): bumped out of zeroed chunks, 16-byte
   aligned. A large request has a chunk of its own. */
/* --- The heap and its collector (#1361 P1) ---------------------------------------------------
 *
 * Every value the runtime makes is allocated here, zeroed. On Linux it is a conservative mark-sweep
 * collector: blocks of size classes in 64 KiB pages of one reserved range (a block of more than
 * half a page takes whole pages); the roots are the native stack (and a suspended main stack while
 * a coroutine runs), the registers, and the writable segments of the program; each marked block is
 * scanned whole. A word is a pointer when it is an address in the heap, or a boxed value (a tag
 * at or above T_STRING) whose payload is one; any address inside a block keeps it (one past its end
 * too: a block is a byte longer than asked). Nothing moves. Elsewhere, memory is never freed.
 */
static void *bump(size_t n) {
  static uint8_t *chunk = NULL;
  static size_t left = 0;
  n = (n + 15) & ~(size_t)15;
  if (n > (1u << 16)) {
    void *p = calloc(1, n);
    if (p == NULL) abort();
    return p;
  }
  if (n > left) {
    chunk = calloc(1, 1u << 20);
    if (chunk == NULL) abort();
    left = 1u << 20;
  }
  void *p = chunk;
  chunk += n;
  left -= n;
  return p;
}
#if YK_GC
#define GC_PAGE_SHIFT 16
#define GC_PAGE ((size_t)1 << GC_PAGE_SHIFT)
#define GC_LARGE (GC_PAGE / 2)
static const uint32_t gc_sizes[] = {16,   32,   48,   64,   80,   96,    112,   128,   160,  192,
                                    224,  256,  320,  384,  448,  512,   640,   768,   896,  1024,
                                    1280, 1536, 1792, 2048, 2560, 3072,  3584,  4096,  5120, 6144,
                                    7168, 8192, 10240, 12288, 16384, 20480, 24576, 32768};
#define GC_NCLASS (sizeof gc_sizes / sizeof gc_sizes[0])
typedef struct {
  uint8_t kind; /* 0 free, 1 a page of small blocks, 2 a large block's first page, 3 its others */
  uint8_t cls;
  uint32_t n;   /* small: its blocks; large, first: its pages; large, other: back to the first */
  uint64_t used[64], mark[64];
  uint64_t noscan[64]; /* blocks that hold no values (a string's units, a buffer's bytes): marked, not scanned */
} gc_page;
typedef struct {
  size_t start, len;
} gc_run;
static uint8_t *gc_heap = NULL;
static gc_page *gc_pages = NULL;
static size_t gc_npages = 0, gc_top = 0;
static gc_run *gc_runs = NULL;
static size_t gc_nruns = 0, gc_capruns = 0;
static void *gc_free[GC_NCLASS];
/* A block's index in its page: the offset times its class's reciprocal (exact below GC_PAGE), not a
   division. */
static uint64_t gc_recip[GC_NCLASS];
static int gc_stress = 0; /* YK_GC_STRESS: a collection every 64 KiB, however much is live */
static size_t gc_since = 0, gc_threshold = (size_t)32 << 20, gc_floor = (size_t)32 << 20;
static int gc_state = 0; /* 0 not yet set up, 1 collecting, 2 allocating only, 3 never (no heap) */
static uintptr_t gc_stack_top = 0;
/* The lowest frame address a call may make on the main stack (#1361 P2): below it, a call throws
   V8's RangeError, as deep recursion does in Node (its library probes for that error's message). */
static uintptr_t yk_stack_low = 0;
/* The lowest frame address a call may make on the stack running now: the main stack's, or the
   running coroutine's. A lowered function that calls another directly compares its frame with it
   (#1961), as call_value does. */
uintptr_t yk_stack_limit = 0;
/* While a coroutine runs, where the main stack was left (its frames above are live). */
static uintptr_t gc_main_sp = 0;
static int gc_in_coroutine(void);
static void gc_report(void);
static uint8_t gc_class_of[GC_LARGE / 16 + 1];

static void gc_setup(void) {
  gc_state = 3;
  size_t sizes[] = {sizeof(void *) == 8 ? (size_t)1 << 36 : (size_t)1 << 30, (size_t)1 << 32,
                    (size_t)1 << 30, (size_t)1 << 28};
  for (int i = 0; i < 4; i++) {
    size_t sz = sizes[i];
    if (sizeof(void *) == 4 && sz > ((size_t)1 << 30)) continue;
    void *h = mmap(NULL, sz, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE, -1, 0);
    if (h == MAP_FAILED) continue;
    size_t np = sz >> GC_PAGE_SHIFT;
    void *d = mmap(NULL, np * sizeof(gc_page), PROT_READ | PROT_WRITE,
                   MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE, -1, 0);
    if (d == MAP_FAILED) {
      munmap(h, sz);
      continue;
    }
    gc_heap = h;
    gc_pages = d;
    gc_npages = np;
    gc_state = 2;
    break;
  }
  for (uint32_t c = 0, sz = 16; sz <= GC_LARGE; sz += 16) {
    while (gc_sizes[c] < sz) c++;
    gc_class_of[sz / 16] = (uint8_t)c;
  }
  for (uint32_t c = 0; c < GC_NCLASS; c++) gc_recip[c] = ((uint64_t)1 << 32) / gc_sizes[c] + 1;
  /* YK_GC_STRESS: collect every 64 KiB, so a value the roots miss is found by the tests. */
  const char *stress = getenv("YK_GC_STRESS");
  if (stress != NULL && stress[0] == '1') gc_threshold = gc_floor = (size_t)1 << 16, gc_stress = 1;
  if (getenv("YK_GC_STATS") != NULL) atexit(gc_report);
#ifdef YK_NOLIBC
  /* The stack _start was entered with: every frame is below it. */
  if (gc_state == 2 && yk_nolibc_stack_top != 0) {
    gc_stack_top = yk_nolibc_stack_top;
    gc_state = 1;
    /* Linux's default main stack, 8 MiB, less a margin to throw in. */
    yk_stack_low = yk_nolibc_stack_top - ((size_t)8 << 20) + ((size_t)256 << 10);
    yk_stack_limit = yk_stack_low;
  }
#else
  pthread_attr_t at;
  void *addr;
  size_t size;
  if (gc_state == 2 && pthread_getattr_np(pthread_self(), &at) == 0) {
    if (pthread_attr_getstack(&at, &addr, &size) == 0) {
      gc_stack_top = (uintptr_t)addr + size;
      gc_state = 1;
      yk_stack_low = (uintptr_t)addr + ((size_t)256 << 10);
      yk_stack_limit = yk_stack_low;
    }
    pthread_attr_destroy(&at);
  }
#endif
}

/* k contiguous pages: a freed run that fits, else new ones. *fresh: never used (zero). */
static size_t gc_get_pages(size_t k, int *fresh) {
  for (size_t i = 0; i < gc_nruns; i++)
    if (gc_runs[i].len >= k) {
      size_t at = gc_runs[i].start;
      gc_runs[i].start += k;
      gc_runs[i].len -= k;
      if (gc_runs[i].len == 0) gc_runs[i] = gc_runs[--gc_nruns];
      *fresh = 0;
      return at;
    }
  if (gc_top + k > gc_npages) {
    fputs("out of memory\n", stderr);
    exit(71);
  }
  size_t at = gc_top;
  gc_top += k;
  *fresh = 1;
  return at;
}
static void gc_put_pages(size_t start, size_t k) {
  for (size_t i = 0; i < k; i++) gc_pages[start + i].kind = 0;
  if (gc_nruns == gc_capruns) {
    gc_capruns = gc_capruns == 0 ? 64 : gc_capruns * 2;
    gc_runs = realloc(gc_runs, gc_capruns * sizeof(gc_run));
    if (gc_runs == NULL) abort();
  }
  gc_runs[gc_nruns++] = (gc_run){start, k};
}
static void gc_collect(void);
static void gc_report(void);

/* Anything but a small block from a free list while no collection is due: set-up, collection, a
   fresh page, a large block. */
static __attribute__((noinline)) void *alloc_slow(size_t n) {
  if (gc_state == 0) gc_setup();
  if (gc_state == 3) return bump(n);
  if (gc_state == 1 && gc_since >= gc_threshold) gc_collect();
  n += 1; /* one past the end is inside */
  if (n > GC_LARGE) {
    size_t k = (n + GC_PAGE - 1) >> GC_PAGE_SHIFT;
    int fresh;
    size_t at = gc_get_pages(k, &fresh);
    gc_page *g = &gc_pages[at];
    g->kind = 2;
    g->n = (uint32_t)k;
    g->used[0] = 1;
    for (size_t i = 1; i < k; i++) {
      gc_pages[at + i].kind = 3;
      gc_pages[at + i].n = (uint32_t)i;
    }
    uint8_t *p = gc_heap + (at << GC_PAGE_SHIFT);
    if (!fresh) memset(p, 0, k << GC_PAGE_SHIFT);
    gc_since += k << GC_PAGE_SHIFT;
    return p;
  }
  uint32_t c = gc_class_of[(n + 15) / 16];
  uint32_t size = gc_sizes[c];
  void *p = gc_free[c];
  if (p == NULL) {
    int fresh;
    size_t at = gc_get_pages(1, &fresh);
    gc_page *g = &gc_pages[at];
    g->kind = 1;
    g->cls = (uint8_t)c;
    g->n = (uint32_t)(GC_PAGE / size);
    memset(g->used, 0, sizeof g->used);
    uint8_t *base = gc_heap + (at << GC_PAGE_SHIFT);
    for (uint32_t b = g->n; b-- > 0;) {
      *(void **)(base + (size_t)b * size) = gc_free[c];
      gc_free[c] = base + (size_t)b * size;
    }
    p = gc_free[c];
  }
  gc_free[c] = *(void **)p;
  size_t off = (uint8_t *)p - gc_heap;
  gc_page *g = &gc_pages[off >> GC_PAGE_SHIFT];
  uint32_t b = (uint32_t)(((off & (GC_PAGE - 1)) * gc_recip[c]) >> 32);
  g->used[b >> 6] |= (uint64_t)1 << (b & 63);
  memset(p, 0, size);
  gc_since += size;
  return p;
}
/* A block of at least n bytes, zeroed: most often a small one from its class's free list, here (a
   leaf, no frame); anything else alloc_slow's. */
/* A block from alloc_slow marked as holding no values (#1370): never scanned for pointers. */
static void *noscan_mark(uint8_t *p) {
  if (p < gc_heap || p >= gc_heap + (gc_top << GC_PAGE_SHIFT)) return p;
  size_t off = (size_t)(p - gc_heap);
  gc_page *g = &gc_pages[off >> GC_PAGE_SHIFT];
  if (g->kind == 2) g->noscan[0] |= 1;
  else if (g->kind == 1) {
    uint32_t b = (uint32_t)(((off & (GC_PAGE - 1)) * gc_recip[g->cls]) >> 32);
    g->noscan[b >> 6] |= (uint64_t)1 << (b & 63);
  }
  return p;
}
/* A block of n bytes, zeroed unless `zero` is 0 (a block its maker writes whole, #2025), holding no
   values if `noscan` (its bit set here, where its page and index are at hand). */
static inline void *alloc_block(size_t n, int zero, int noscan) {
  size_t m = n + 1; /* one past the end is inside */
  if ((gc_state == 2 || (gc_state == 1 && gc_since < gc_threshold)) && m <= GC_LARGE) {
    uint32_t c = gc_class_of[(m + 15) / 16];
    uint8_t *p = gc_free[c];
    if (p != NULL) {
      uint32_t size = gc_sizes[c];
      gc_free[c] = *(void **)p;
      size_t off = (size_t)(p - gc_heap);
      gc_page *g = &gc_pages[off >> GC_PAGE_SHIFT];
      uint32_t b = (uint32_t)(((off & (GC_PAGE - 1)) * gc_recip[c]) >> 32);
      uint64_t bit = (uint64_t)1 << (b & 63);
      g->used[b >> 6] |= bit;
      if (noscan) g->noscan[b >> 6] |= bit;
      if (zero) memset(p, 0, size);
      gc_since += size;
      return p;
    }
  }
  return noscan ? noscan_mark(alloc_slow(n)) : alloc_slow(n);
}
static void *alloc(size_t n) { return alloc_block(n, 1, 0); }
/* The bytes a block asked for with n has room for: its size class's, less the byte past the end
   (#2025). A capacity filled to it costs nothing; a block a byte bigger is a class bigger. */
static size_t alloc_room(size_t n) {
  if ((gc_state != 1 && gc_state != 2) || n + 1 > GC_LARGE) return n;
  return gc_sizes[gc_class_of[(n + 1 + 15) / 16]] - 1;
}

/* Marking: an explicit stack of blocks to scan. */
static struct {
  uint8_t *p;
  size_t n;
} *gc_work = NULL;
static size_t gc_nwork = 0, gc_capwork = 0;
/* A word known to be an address in the heap's span: its block marked, and queued to be scanned. */
static inline __attribute__((always_inline)) void gc_consider_in(uintptr_t x) {
  size_t off = x - (uintptr_t)gc_heap;
  size_t pi = off >> GC_PAGE_SHIFT;
  gc_page *g = &gc_pages[pi];
  uint8_t *p;
  size_t n;
  if (g->kind == 3) {
    pi -= g->n;
    g = &gc_pages[pi];
  }
  if (g->kind == 2) {
    if (g->mark[0] & 1) return;
    g->mark[0] |= 1;
    if (g->noscan[0] & 1) return;
    p = gc_heap + (pi << GC_PAGE_SHIFT);
    n = (size_t)g->n << GC_PAGE_SHIFT;
  } else if (g->kind == 1) {
    uint32_t size = gc_sizes[g->cls];
    uint32_t b = (uint32_t)(((off & (GC_PAGE - 1)) * gc_recip[g->cls]) >> 32);
    if (b >= g->n) return;
    uint64_t bit = (uint64_t)1 << (b & 63);
    if (!(g->used[b >> 6] & bit) || (g->mark[b >> 6] & bit)) return;
    g->mark[b >> 6] |= bit;
    if (g->noscan[b >> 6] & bit) return;
    p = gc_heap + (pi << GC_PAGE_SHIFT) + (size_t)b * size;
    n = size;
  } else
    return;
  if (gc_nwork == gc_capwork) {
    gc_capwork = gc_capwork == 0 ? 4096 : gc_capwork * 2;
    gc_work = realloc(gc_work, gc_capwork * sizeof *gc_work);
    if (gc_work == NULL) abort();
  }
  gc_work[gc_nwork].p = p;
  gc_work[gc_nwork++].n = n;
}
static void gc_consider(uintptr_t x) {
  if (x < (uintptr_t)gc_heap || x >= (uintptr_t)gc_heap + (gc_top << GC_PAGE_SHIFT)) return;
  gc_consider_in(x);
}
static void gc_scan(const void *lo, const void *hi) {
  uintptr_t a = ((uintptr_t)lo + sizeof(uintptr_t) - 1) & ~(uintptr_t)(sizeof(uintptr_t) - 1);
  /* The heap's span, the same while marking: a word outside it is not considered at all. */
  uintptr_t base = (uintptr_t)gc_heap, span = (uintptr_t)gc_top << GC_PAGE_SHIFT;
  const uintptr_t *end = (const uintptr_t *)((uintptr_t)hi & ~(uintptr_t)(sizeof(uintptr_t) - 1));
  for (const uintptr_t *w = (const uintptr_t *)a; w < end; w++) {
    uintptr_t x = *w;
#if UINTPTR_MAX > 0xFFFFFFFFu
    /* Its payload in the heap's span first (most words are not), then whether it is an address or
       a boxed value at all (a number's bits may fall in the span). */
    uintptr_t y = x & 0x0000FFFFFFFFFFFFull;
    if (y - base >= span) continue;
    uint64_t top = (uint64_t)x >> 48;
    if (top != 0 && top < 0xFFFA) continue;
    gc_consider_in(y);
#else
    if (x - base < span) gc_consider_in(x);
#endif
  }
}
static void gc_drain(void) {
  while (gc_nwork > 0) {
    gc_nwork--;
    uint8_t *p = gc_work[gc_nwork].p;
    gc_scan(p, p + gc_work[gc_nwork].n);
  }
}
/* Whether a heap block (the one `q` starts) is marked; one outside the heap is not the collector's. */
static int gc_is_marked(const void *q) {
  uintptr_t x = (uintptr_t)q;
  if (x < (uintptr_t)gc_heap || x >= (uintptr_t)gc_heap + (gc_top << GC_PAGE_SHIFT)) return 1;
  size_t off = x - (uintptr_t)gc_heap;
  size_t pi = off >> GC_PAGE_SHIFT;
  gc_page *g = &gc_pages[pi];
  if (g->kind == 3) {
    pi -= g->n;
    g = &gc_pages[pi];
  }
  if (g->kind == 2) return g->mark[0] & 1;
  if (g->kind != 1) return 0;
  uint32_t b = (uint32_t)(((off & (GC_PAGE - 1)) * gc_recip[g->cls]) >> 32);
  return (int)((g->mark[b >> 6] >> (b & 63)) & 1);
}
/* Coroutines' stacks (mapped, not the heap's): each live one's frames scanned, an unreachable one's
   stack given back (defined with the coroutines). */
static void gc_mark_coroutines(const void *probe);
static void gc_sweep_coroutines(void);
#ifdef YK_NOLIBC
static void gc_scan_segment(uint8_t *lo, uint8_t *hi) {
  gc_scan(lo, hi);
  gc_drain();
}
#else
static int gc_segment(struct dl_phdr_info *info, size_t size, void *data) {
  (void)size;
  (void)data;
  for (int i = 0; i < info->dlpi_phnum; i++) {
    const ElfW(Phdr) *ph = &info->dlpi_phdr[i];
    if (ph->p_type != PT_LOAD || !(ph->p_flags & PF_W)) continue;
    uint8_t *lo = (uint8_t *)(info->dlpi_addr + ph->p_vaddr);
    gc_scan(lo, lo + ph->p_memsz);
    gc_drain();
  }
  return 0;
}
#endif
static __attribute__((noinline)) void gc_mark_roots(void) {
  jmp_buf regs; /* the callee-saved registers, on this frame */
  setjmp(regs);
  gc_scan(&regs, (uint8_t *)&regs + sizeof regs);
  /* The stack from this jmp_buf up: the registers this function's prologue saved (a caller's value
     held in one) are below its frame's address, above its locals. */
  uintptr_t sp = (uintptr_t)&regs;
  uintptr_t from = gc_in_coroutine() ? gc_main_sp : sp;
  if (from != 0 && from < gc_stack_top) gc_scan((void *)from, (void *)gc_stack_top);
  gc_drain();
#ifdef YK_NOLIBC
  yk_writable_segments(gc_scan_segment);
#else
  dl_iterate_phdr(gc_segment, NULL);
#endif
  gc_drain();
  /* The coroutines' stacks: the running one's from this frame up (registers spilled below it are
     in the jmp_buf above), each other's from where it last left it, while more are reached. */
  gc_mark_coroutines(&regs);
}
static size_t gc_count = 0, gc_live_last = 0;
static void gc_report(void) {
  fprintf(stderr, "yk gc: %zu collections, %zu bytes live after the last, %zu pages in use\n",
          gc_count, gc_live_last, gc_top);
}
static void number_string_cache_flush(void);
static void gc_collect(void) {
  gc_count++;
  number_string_cache_flush();
  gc_mark_roots();
  gc_sweep_coroutines();
  for (size_t c = 0; c < GC_NCLASS; c++) gc_free[c] = NULL;
  size_t live = 0;
  for (size_t pi = 0; pi < gc_top; pi++) {
    gc_page *g = &gc_pages[pi];
    if (g->kind == 2) {
      size_t k = g->n;
      if (g->mark[0] & 1) {
        g->mark[0] = 0;
        live += k << GC_PAGE_SHIFT;
      } else {
        g->used[0] = 0;
        g->noscan[0] = 0;
        gc_put_pages(pi, k);
      }
      pi += k - 1;
    } else if (g->kind == 1) {
      uint32_t size = gc_sizes[g->cls];
      int any = 0;
      for (int w = 0; w < 64; w++) {
        g->used[w] &= g->mark[w];
        g->noscan[w] &= g->used[w];
        g->mark[w] = 0;
        if (g->used[w]) any = 1;
      }
      if (!any) {
        gc_put_pages(pi, 1);
        continue;
      }
      uint8_t *base = gc_heap + (pi << GC_PAGE_SHIFT);
      for (uint32_t b = g->n; b-- > 0;) {
        if (g->used[b >> 6] & ((uint64_t)1 << (b & 63))) {
          live += size;
          continue;
        }
        *(void **)(base + (size_t)b * size) = gc_free[g->cls];
        gc_free[g->cls] = base + (size_t)b * size;
      }
    }
  }
  gc_since = 0;
  gc_live_last = live;
  /* The next collection after what is live is allocated again (#2025): the heap is at most twice
     what is live, and each byte live is traced once per its size allocated. (Three times, at twice:
     json's peak 806 MiB against 585, for no time measured.) */
  gc_threshold = gc_stress || live <= gc_floor ? gc_floor : live;
}
/* A block that will hold no values (#1370): marked when reached, never scanned for pointers. Its
   bytes are zero unless `zero` is 0: then only its maker, which writes it whole, reads them. */
static void *alloc_noscan_block(size_t n, int zero) { return alloc_block(n, zero, 1); }
static void *alloc_noscan(size_t n) { return alloc_noscan_block(n, 1); }
/* A block of bytes its maker writes whole (a one-byte string's): not zeroed first. */
static void *alloc_bytes(size_t n) { return alloc_noscan_block(n, 0); }
#else
static void *alloc(size_t n) { return bump(n); }
static void *alloc_bytes(size_t n) { return bump(n); }
static size_t alloc_room(size_t n) { return n; }
static void *alloc_noscan(size_t n) { return bump(n); }
static uintptr_t gc_main_sp = 0;
#endif
/* Memory that is freed and holds no values (scratch buffers): the C library's. */
static void *scratch(size_t n) {
  void *p = calloc(1, n);
  if (p == NULL) abort();
  return p;
}
/* A heap block grown from `old` bytes to `n`: a new block with the old one's bytes. */
static void *grow(void *p, size_t old, size_t n) {
  void *q = alloc(n);
  if (p != NULL && old > 0) memcpy(q, p, old < n ? old : n);
  return q;
}

static yk_string *new_string(uint32_t len) {
  yk_string *s = alloc_noscan(sizeof(yk_string) + (size_t)len * 2);
  s->map = v8_string_map_word;
  s->hash = V8_EMPTY_HASH_FIELD;
  s->len = len;
  return s;
}

static yk string_of(yk_string *s) { return BOX(T_STRING, s); }
/* A two-byte string just made, whole and not yet seen by anything else, made one-byte in place
   when each of its units fits in a byte, as V8 makes a string one-byte (once the isolate gives the
   map; before it, a string is two-byte). Its units are moved down over themselves. */
static yk_string *narrow(yk_string *s) {
  if (yk_v8_one_byte_map_word == 1 || s->map != v8_string_map_word) return s;
  for (uint32_t i = 0; i < s->len; i++)
    if (s->u16[i] > 0xFF) return s;
  uint8_t *b = U8(s);
  for (uint32_t i = 0; i < s->len; i++) b[i] = (uint8_t)s->u16[i];
  s->map = yk_v8_one_byte_map_word;
  return s;
}
/* A string just made, as a value: made one-byte when it can be (narrow). */
static yk fresh_string(yk_string *s) { return string_of(narrow(s)); }
/* A one-byte string of len units, its bytes yet to be written (U8): what a string of one-byte parts
   is made as, with no units widened and narrowed again. Only once the isolate gives the map. */
static yk_string *new_bytes(uint32_t len) {
  /* Its header set here and its bytes written whole by each maker (#2025): not zeroed first. */
  yk_string *s = alloc_bytes(sizeof(yk_string) + (size_t)len);
  s->map = yk_v8_one_byte_map_word;
  s->hash = V8_EMPTY_HASH_FIELD;
  s->len = len;
  return s;
}

/* A string from UTF-8 bytes, as a source literal is written. */
yk yk_string_utf8(const char *p, uint64_t n) {
  if (yk_v8_one_byte_map_word != 1 && n <= 536870888) {
    /* ASCII (as most are): its bytes are its units, one-byte. */
    uint64_t i = 0;
    while (i < n && (unsigned char)p[i] < 0x80) i++;
    if (i == n) {
      yk_string *s = new_bytes((uint32_t)n);
      memcpy(U8(s), p, n);
      return string_of(s);
    }
  }
  uint16_t *tmp = scratch((size_t)n * 2 + 2);
  uint32_t len = 0;
  for (uint64_t i = 0; i < n;) {
    uint32_t c = (unsigned char)p[i];
    int extra = c < 0x80 ? 0 : c < 0xE0 ? 1 : c < 0xF0 ? 2 : 3;
    c &= extra == 0 ? 0x7F : extra == 1 ? 0x1F : extra == 2 ? 0x0F : 0x07;
    for (int k = 1; k <= extra && i + k < n; k++) c = (c << 6) | ((unsigned char)p[i + k] & 0x3F);
    i += extra + 1;
    if (c >= 0x10000) {
      c -= 0x10000;
      tmp[len++] = (uint16_t)(0xD800 + (c >> 10));
      tmp[len++] = (uint16_t)(0xDC00 + (c & 0x3FF));
    } else
      tmp[len++] = (uint16_t)c;
  }
  yk_string *s = new_string(len);
  memcpy(s->u16, tmp, (size_t)len * 2);
  free(tmp);
  return fresh_string(s);
}

static yk ascii(const char *p) { return yk_string_utf8(p, strlen(p)); }

/*
 * A rope (#1370): two strings joined without copying them, for code that builds a long string a
 * piece at a time (`out += piece`, as TypeScript's emitter writes its output), which copying makes
 * quadratic. It is laid out as V8's ConsString (#1563, DEC-DUC-V8-VALUES-001 stage A): its map, the
 * isolate's cons_two_byte_string_map (yk_v8_cons_map_word, which no flat string has, so every
 * inline read of a string's units, the native lowering's, takes its slow path for one); its raw hash
 * field (a rope's is its flat string's); its length; its first and second parts, V8's tagged
 * pointers (the address, plus 1). Its units are made once, when anything first reads them (str), as
 * V8 flattens a ConsString in place: its first part becomes the flat string, its second the empty
 * string (ConsString::IsFlat). The flat string is one-byte when every part is, as V8's flattening of
 * a cons of one-byte parts; else two-byte. (Its map is the two-byte cons map either way: V8's
 * cons_one_byte_string_map is not yet used.)
 */
#define ROPE_MIN 256u
typedef struct {
  uint64_t map;
  uint32_t hash;
  uint32_t len;
  uint64_t first, second;
} yk_rope;
/* RootIndex::kConsTwoByteStringMap and kempty_string. */
#define V8_ROOT_CONS_TWO_BYTE_STRING_MAP 97
#define V8_ROOT_EMPTY_STRING 9
uint64_t yk_v8_cons_map_word;  /* the lowering reads it: a string with this map is a rope */
static uint64_t v8_empty_string_word;
static int is_rope(const yk_string *s) { return yk_v8_cons_map_word != 0 && s->map == yk_v8_cons_map_word; }
/* A V8 tagged pointer's string, and a string's. */
static yk_string *rope_part(uint64_t tagged) { return (yk_string *)(uintptr_t)(tagged - 1); }
static uint64_t tagged_of(const yk_string *s) { return (uint64_t)(uintptr_t)s + 1; }
static int rope_flat(const yk_rope *r) { return rope_part(r->second)->len == 0; }
static void v8_write_to_flat(yk_rope *r, yk_string *into, int bytes);
yk yk_bigint_from_i128(uint64_t lo, uint64_t hi);
static void *scratch(size_t n);
/* Whether every flat part of a rope is one-byte, its parts walked with a stack of its own (a chain
   of appends is as deep as it is long). */
static int rope_leaves(yk_rope *r) {
  size_t cap = 64, top = 0;
  int bytes = 1;
  yk *stack = malloc(cap * sizeof(yk));
  if (stack == NULL) abort();
  stack[top++] = r->second;
  stack[top++] = r->first;
  while (top > 0) {
    yk_string *p = rope_part(stack[--top]);
    if (is_rope(p) && !rope_flat((yk_rope *)p)) {
      if (top + 2 > cap) {
        cap *= 2;
        stack = realloc(stack, cap * sizeof(yk));
        if (stack == NULL) abort();
      }
      stack[top++] = ((yk_rope *)p)->second;
      stack[top++] = ((yk_rope *)p)->first;
      continue;
    }
    if (is_rope(p)) p = rope_part(((yk_rope *)p)->first);
    if (!one_byte(p)) {
      bytes = 0;
      break;
    }
  }
  free(stack);
  return bytes;
}
/* A rope made flat in place, as V8's String::SlowFlatten: a sequential string of its length, its
   units written by V8's String::WriteToFlat (which walks the cons string's parts), then the rope's
   first part that string and its second the empty string. One-byte when every part is (V8's, a cons
   of one-byte parts), else two-byte. */
static yk_string *flatten(yk_rope *r) {
  if (rope_flat(r)) return rope_part(r->first);
  int bytes = rope_leaves(r);
  yk_string *s = bytes ? new_bytes(r->len) : new_string(r->len);
  v8_write_to_flat(r, s, bytes);
  r->first = tagged_of(s);
  r->second = v8_empty_string_word;
  return s;
}
static yk_string *str(yk v) {
  yk_string *s = (yk_string *)PTR(v);
  if (__builtin_expect(is_rope(s), 0)) return flatten((yk_rope *)s);
  return s;
}
/* A string's length, a rope's without making its units. */
static uint32_t str_len(yk v) { return ((yk_string *)PTR(v))->len; }
/* A string's unit at i < its length: a rope's found down its parts when that takes few steps (the
   last unit of a chain of appends is one step away: a writer asking whether its output ends in a
   space, as TypeScript's does after each write), else made flat. */
static uint16_t str_unit(yk v, uint32_t i) {
  uint32_t i0 = i;
  yk_string *s = (yk_string *)PTR(v);
  for (int steps = 0; is_rope(s) && steps < 64; steps++) {
    yk_rope *r = (yk_rope *)s;
    if (rope_flat(r)) {
      s = rope_part(r->first);
      break;
    }
    yk_string *first = rope_part(r->first);
    if (i < first->len) s = first;
    else {
      i -= first->len;
      s = rope_part(r->second);
    }
  }
  /* Too deep: the whole string made flat (once: its every unit is then a step away). */
  if (is_rope(s)) return UNIT(str(v), i0);
  return UNIT(s, i);
}
static yk_array *arr(yk v) { return (yk_array *)PTR(v); }
/* The isolate's fixed_array_map root, once it is made. */
static uint64_t v8_fixed_array_map_word;

/* --- arrays --- */

/* An array's elements of a capacity: a FixedArray, set as its elements and its items. */
static void array_elements(yk_array *a, uint32_t cap) {
  size_t n = sizeof(yk_fixed) + (size_t)cap * sizeof(yk);
  yk_fixed *f = alloc(n);
  cap = (uint32_t)((alloc_room(n) - sizeof(yk_fixed)) / sizeof(yk));
  f->map = v8_fixed_array_map_word;
  f->cap = cap;
  a->elements = (uint64_t)(uintptr_t)f + 1;
  a->items = f->items;
}
/* Its elements' capacity. */
static uint32_t array_cap(const yk_array *a) {
  return ((const yk_fixed *)(uintptr_t)(a->elements - 1))->cap;
}
/* An empty array with room for cap elements (as many more as their block has room for). */
static yk_array *array_sized(uint32_t cap) {
  yk_array *a = alloc(sizeof(yk_array));
  array_elements(a, cap);
  return a;
}
static yk_array *new_array(uint32_t cap) { return array_sized(cap < 4 ? 4 : cap); }
/* Holes (#1330): an index below the length the array does not have. Its item is undefined, so
   whatever reads items without asking sees undefined; HasProperty, the keys and the callback
   methods ask. */
static int array_hole(const yk_array *a, uint32_t i) {
  return a->holes != NULL && (i >> 3) < a->holes_n && ((a->holes[i >> 3] >> (i & 7)) & 1);
}
static void array_mark_hole(yk_array *a, uint32_t i, int on) {
  if ((i >> 3) >= a->holes_n) {
    if (!on) return;
    uint32_t n = (i >> 3) + 1;
    n = n < 8 ? 8 : n * 2;
    uint8_t *h = alloc(n);
    if (a->holes != NULL) memcpy(h, a->holes, a->holes_n);
    a->holes = h;
    a->holes_n = n;
  }
  if (on) a->holes[i >> 3] |= (uint8_t)(1u << (i & 7));
  else a->holes[i >> 3] &= (uint8_t)~(1u << (i & 7));
}
/* Its holes dropped once it has none (`new Array(n).fill(0)`, #2025): the lowering's inline element
   reads and writes take an array with no holes only. */
static void array_holes_settle(yk_array *a) {
  if (a->holes == NULL) return;
  for (uint32_t b = 0; b < a->holes_n; b++)
    if (a->holes[b] != 0) return;
  a->holes = NULL, a->holes_n = 0;
}
yk yk_array_hole(yk v, int64_t i) {
  array_mark_hole(arr(v), (uint32_t)i, 1);
  return v;
}

static void push(yk_array *a, yk v) {
  if (a->holes != NULL) array_mark_hole(a, a->len, 0);
  if (a->len == array_cap(a)) {
    yk *old = a->items;
    array_elements(a, a->len * 2);
    memcpy(a->items, old, (size_t)a->len * sizeof(yk));
  }
  a->items[a->len++] = v;
}

/* An array literal of `n` elements. */
yk yk_array_of(uint64_t n, const yk *items) {
  yk_array *a = new_array((uint32_t)n);
  for (uint64_t i = 0; i < n; i++) push(a, items[i]);
  return BOX(T_ARRAY, a);
}

static yk call_value(yk f, yk self, uint64_t argc, const yk *argv);
static yk async_member(void *o, yk key);
static yk async_call(void *c, yk self, uint64_t argc, const yk *argv);
static yk generator_new(void *c, yk self, uint64_t argc, const yk *argv);
static yk agen_new(void *c, yk self, uint64_t argc, const yk *argv);
static int generator_step(yk gen, yk *out);
static void type_error(const char *what);
yk yk_object_of(uint64_t n, const yk *keys, const yk *values);
yk yk_closure_new(yk_code code, int32_t has_this, uint64_t n, const yk *captures);
static int own_get(yk_object *o, yk key, yk *out);
static int64_t own_find_chars(yk_object *o, const char *p, uint32_t n);
static int chain_get(yk obj, yk key, yk *out);
static yk number_format(double x, int which, yk arg);
static yk substring(yk_string *s, uint32_t a, uint32_t b);
static yk resolve_slot(yk slot, yk receiver);
static int array_callback_method(yk recv, yk key, uint64_t argc, const yk *argv, yk *out);
static int array_more_method(yk recv, yk key, uint64_t argc, const yk *argv, yk *out);
static int collection_method(yk_object *o, yk recv, yk key, uint64_t argc, const yk *argv, yk *out);
static int same_value_zero(yk a, yk b);
static int string_pattern_method(yk recv, yk key, uint64_t argc, const yk *argv, yk *out);
static int is_regexp(yk v);
static yk regexp_exec(yk re, yk s);
static yk_array *iterable_items(yk v);
/* A built-in method's thunk (an intrinsic prototype's): a method call that finds one along the
   receiver's own chain goes on to the runtime's own implementation (the thunk would only come back). */
static yk method_thunk_code(void *c, yk self, uint64_t argc, const yk *argv);
static yk object_thunk_code(void *c, yk self, uint64_t argc, const yk *argv);
static yk builtin_iter_new(yk src, int mode, int type);
static _Noreturn void integrity_refused(const char *a, yk k, const char *b);
/* A primitive's wrapper object (new Number(1), Object('s'); kind 15): its primitive in ext. */
static int is_wrapper(yk v);
static yk wrapper_value(yk v);
static yk make_wrapper(yk prim);
/* Proxies (below): their internal methods. */
static int is_proxy(yk v);
static int is_obj_proxy(yk v);
static int is_fn_proxy(yk v);
static yk proxy_get(yk proxy, yk key, yk receiver);
static void proxy_set(yk proxy, yk key, yk value, yk receiver);
static yk proxy_has(yk proxy, yk key);
static yk proxy_delete(yk proxy, yk key);
static yk_array *proxy_own_keys(yk proxy);
static yk proxy_own_descriptor(yk proxy, yk key);
static yk proxy_prototype(yk proxy);
static yk builtin_proxy(void *c, yk s, uint64_t argc, const yk *argv);
static yk proxy_revocable(void *c, yk s, uint64_t argc, const yk *argv);
static int is_builtin_iter(yk v);
static int builtin_iter_step(yk v, yk *out);
static yk iter_result(yk value, int done);
static int is_thunk(yk f) {
  if (TAG(f) != 0xFFFDu) return 0;
  yk_code code = ((yk_closure *)PTR(f))->code;
  return code == method_thunk_code || code == object_thunk_code;
}
static yk big_to_string_v(yk v);
static yk big_to_radix_v(yk v, uint32_t radix);
static double big_to_double_v(yk v);
static int big_cmp_v(yk a, yk b);
static int big_cmp_double_v(yk a, double y);
static yk big_binary(yk a, yk b, char op);
static int numeric_pair(yk *a, yk *b);
static uint32_t clamp_relative(yk v, uint32_t len, uint32_t dflt);
static yk big_from_string_v(yk s);
static yk big_negate(yk a);
static yk big_add_small(yk a, int64_t k);
static uint32_t to_uint32(yk v);
static int32_t to_int32(yk v);
static int buffer_get(yk obj, yk key, yk *out);
static void range_error(const char *what);
static int program_mode;
yk yk_global(const char *name, uint64_t n);
static yk buffer_primitive(yk v);
static int buffer_set(yk obj, yk key, yk value);
static int buffer_method(yk recv, yk key, uint64_t argc, const yk *argv, yk *out);

/* --- V8's atoms (#1516) ---
 *
 * What the runtime calls of V8's own code, shaved: its atoms' module (native-runtime-atoms.ts:
 * V8's src/bigint, src/numbers/conversions.cc and src/base/numbers, and the C library's they call),
 * evaluated once, each function by its name (a C++ function by its symbol), called with boxed
 * values: a pointer as its address, a C++ object or vector by its address, laid out as x86-64's.
 */
yk yk_get_named(yk obj, const char *name, uint64_t n);
yk yk_call(yk f, yk self, uint64_t argc, const yk *argv);
extern yk YK_V8_BIGINT_ENTRY(void);
static yk v8_lib;
static int v8_lib_loading; /* the atoms' module being evaluated (its names hashed: key_hash) */
static int v8_isolate_state; /* 0: not made; 1: being made; 2: made */
static void v8_isolate_make(void);
static yk v8_call(yk *fn, const char *name, uint64_t argc, const yk *argv) {
  if (*fn == 0) {
    if (v8_lib == 0) {
      v8_lib_loading = 1;
      v8_lib = YK_V8_BIGINT_ENTRY();
      v8_lib_loading = 0;
    }
    /* The isolate made before the module's first name is found: finding one hashes the names, and
       a first hash makes the isolate, which finds names in the same module (key_hash). */
    if (v8_isolate_state == 0) v8_isolate_make();
    *fn = yk_get_named(v8_lib, name, strlen(name));
  }
  return yk_call(*fn, YK_UNDEFINED, argc, argv);
}
#define V8(name, ...)                                                                            \
  ({                                                                                             \
    static yk fn_;                                                                               \
    yk argv_[] = {__VA_ARGS__};                                                                  \
    v8_call(&fn_, #name, sizeof argv_ / sizeof argv_[0], argv_);                                \
  })
/* A name that is a macro (a C++ symbol), expanded first. */
#define V8_(name, ...) V8(name, __VA_ARGS__)
static yk v8p(const void *p) { return yk_number((double)(uintptr_t)p); }
static yk v8i(int64_t k) { return yk_number((double)k); }
static yk v8b(int b) { return b ? YK_TRUE : YK_FALSE; }
static int v8int(yk r) { return (int)num(r); }
static char *v8str(yk r) { return (char *)(uintptr_t)num(r); }
/* base::Vector<T>: { T *start_; size_t length_; }. */
typedef struct {
  uint64_t start;
  uint64_t length;
} v8_vector;
static v8_vector v8v(const void *p, size_t n) { return (v8_vector){(uint64_t)(uintptr_t)p, (uint64_t)n}; }
/* An array V8 made with NewArray (new[]): freed as the atoms free it. */
yk yk_leaf_free(yk addr);
static void v8_delete_array(char *p) { yk_leaf_free(v8p(p)); }

/*
 * The program's isolate (#1563, DEC-DUC-V8-VALUES-001 stage A): V8's, its read-only heap made by
 * V8's own setup (yk_v8_runtime_isolate), once, when the first string is hashed (not when the first
 * is made: the lowered code's names are made while it is loaded, before anything can run). Its
 * read-only roots give strings their map, and its hash seed their hashes. Making it runs the atoms'
 * module, whose names are strings hashed into its exports' index: while the module is evaluated or
 * the isolate made, a hash is not kept (key_hash), and once it is made the module's names are given
 * their V8 words and its index is made again with V8's hashes.
 */
/* RootIndex::kSeqTwoByteStringMap (v8-layout.ts's V8_ROOT_INDEX). */
#define V8_ROOT_SEQ_TWO_BYTE_STRING_MAP 96
/* RootIndex::kSeqOneByteStringMap. */
#define V8_ROOT_SEQ_ONE_BYTE_STRING_MAP 17
/* RootIndex::kBigIntMap. */
#define V8_ROOT_BIGINT_MAP 43
/* RootIndex::kFixedArrayMap. */
#define V8_ROOT_FIXED_ARRAY_MAP 12
static yk v8_isolate;        /* its address, as a BigInt (the atoms take it so) */
static yk v8_hash_fn;        /* yk_v8_string_hash, found once made (finding a name hashes it) */
static yk v8_one_byte_hash_fn; /* yk_v8_one_byte_string_hash: a one-byte string's */
/* The isolate's HashSeed (one pointer, to its read-only roots' hash_seed bytes), made once by
   V8's own constructor (yk_v8_hash_seed) and given to each hash, as V8's callers holding a seed do. */
static uint64_t v8_hash_seed;
static uint64_t big_low64(const yk_bigint *a);
static yk_bigint *big(yk v);
static void narrow_kept(void);
static void v8_isolate_make(void) {
  v8_isolate_state = 1;
  yk isolate = V8(yk_v8_runtime_isolate);
  if (big_low64(big(isolate)) == 0) {
    fputs("yakcc: V8's read-only heap setup failed\n", stderr);
    abort();
  }
  uint64_t roots = big_low64(big(V8(yk_v8_roots, isolate)));
  v8_isolate = isolate;
  v8_hash_fn = yk_get_named(v8_lib, "yk_v8_string_hash", 17);
  v8_one_byte_hash_fn = yk_get_named(v8_lib, "yk_v8_one_byte_string_hash", 26);
  V8(yk_v8_hash_seed, isolate, v8p(&v8_hash_seed));
  v8_string_map_word = ((const uint64_t *)(uintptr_t)roots)[V8_ROOT_SEQ_TWO_BYTE_STRING_MAP];
  yk_v8_one_byte_map_word = ((const uint64_t *)(uintptr_t)roots)[V8_ROOT_SEQ_ONE_BYTE_STRING_MAP];
  yk_v8_cons_map_word = ((const uint64_t *)(uintptr_t)roots)[V8_ROOT_CONS_TWO_BYTE_STRING_MAP];
  v8_empty_string_word = ((const uint64_t *)(uintptr_t)roots)[V8_ROOT_EMPTY_STRING];
  v8_bigint_map_word = ((const uint64_t *)(uintptr_t)roots)[V8_ROOT_BIGINT_MAP];
  v8_fixed_array_map_word = ((const uint64_t *)(uintptr_t)roots)[V8_ROOT_FIXED_ARRAY_MAP];
  v8_isolate_state = 2;
  yk_object *lib = (yk_object *)PTR(v8_lib);
  for (uint32_t i = 0; i < lib->len; i++)
    if (is_string(lib->keys[i])) {
      yk_string *k = (yk_string *)PTR(lib->keys[i]);
      if (!is_rope(k)) k->map = v8_string_map_word, k->hash = V8_EMPTY_HASH_FIELD;
    }
  if (lib->more != NULL) lib->more->index = NULL;
  narrow_kept();
}

/* A rope's units written into a sequential string of its length by V8's String::WriteToFlat. */
static void v8_write_to_flat(yk_rope *r, yk_string *into, int bytes) {
  yk source = yk_bigint_from_i128(tagged_of((yk_string *)r), 0); /* an Address: a BigInt */
  if (bytes)
    V8(yk_v8_write_to_flat_one_byte, source, v8p(U8(into)), v8i(r->len));
  else
    V8(yk_v8_write_to_flat_two_byte, source, v8p(into->u16), v8i(r->len));
}

/* A string made before the isolate (map 0, two-byte) given the isolate's map: one-byte in place when
   each unit fits, as narrow_kept makes the kept ones (#2025: a program's words made before its first
   Map are otherwise two-byte for good, and each string joined from one is widened and narrowed
   again). Its units are read through the map, and no hash is kept on it yet. */
static void v8_mapped(yk_string *s) {
  if (s->map != 0) return;
  s->map = v8_string_map_word, s->hash = V8_EMPTY_HASH_FIELD;
  narrow(s);
}

/* --- ToString --- */

/* Two strings as `+` joins them: one alone when the other is empty; a rope when long (#1370). */
static yk concat(yk_string *a, yk_string *b);
static yk concat_values(yk a, yk b) {
  uint32_t la = str_len(a), lb = str_len(b);
  if (lb == 0) return a;
  if (la == 0) return b;
  if ((uint64_t)la + lb > 536870888) range_error("Invalid string length");
  /* A rope has the isolate's map: the isolate made first (while it is being made, flat). */
  if (la + lb >= ROPE_MIN && v8_isolate_state == 0) v8_isolate_make();
  if (la + lb < ROPE_MIN || v8_isolate_state != 2) return concat(str(a), str(b));
  /* Its parts are V8 strings: one made before the isolate (map 0, two-byte) gets the isolate's map,
     as narrow_kept gives the kept ones, so V8's WriteToFlat reads it when the rope is made flat. */
  v8_mapped((yk_string *)PTR(a));
  v8_mapped((yk_string *)PTR(b));
  yk_rope *r = alloc(sizeof(yk_rope));
  r->map = yk_v8_cons_map_word;
  r->hash = V8_EMPTY_HASH_FIELD;
  r->len = la + lb;
  r->first = tagged_of((yk_string *)PTR(a));
  r->second = tagged_of((yk_string *)PTR(b));
  return BOX(T_STRING, (yk_string *)r);
}
static yk concat(yk_string *a, yk_string *b) {
  if (one_byte(a) && one_byte(b)) {
    yk_string *s = new_bytes(a->len + b->len);
    memcpy(U8(s), U8(a), a->len);
    memcpy(U8(s) + a->len, U8(b), b->len);
    return string_of(s);
  }
  yk_string *s = new_string(a->len + b->len);
  copy_units(s->u16, a, 0, a->len);
  copy_units(s->u16 + a->len, b, 0, b->len);
  return fresh_string(s);
}

/* Number::toString(10): the shortest digits that round-trip, laid out as ECMA-262 says. */
/* Number::toString (V8's NumberToString): an int32's IntToCString, any other's DoubleToCString. */
#define V8_DOUBLE_TO_CSTRING _ZN2v88internal15DoubleToCStringEdNS_4base6VectorIcEE
#define V8_INT_TO_CSTRING _ZN2v88internal12IntToCStringEiNS_4base6VectorIcEE
#define V8_DOUBLE_TO_RADIX_CSTRING _ZN2v88internal20DoubleToRadixCStringEdi
/* V8's number-string cache (Factory::NumberToString, #1369): a number's string at the slot its
   value picks, a Smi's by its value and a heap number's by its bits' halves, as V8's
   NumberToStringCacheHash does, at its largest size (16384 entries), and emptied before each
   collection, as V8 flushes it in a mark-compact's prologue (so it keeps no string alive). */
#define NUMBER_STRING_CACHE 16384
static struct {
  uint64_t bits;
  yk value;
} number_string_cache[NUMBER_STRING_CACHE];
static void number_string_cache_flush(void) { memset(number_string_cache, 0, sizeof number_string_cache); }
static yk number_to_string(double d) {
  char buf[100]; /* V8's kNumberToStringBufferSize */
  v8_vector v = v8v(buf, sizeof buf);
  int32_t i = (int32_t)d;
  uint64_t bits;
  memcpy(&bits, &d, sizeof bits);
  int smi = d == d && d >= -2147483648.0 && d <= 2147483647.0 && (double)i == d && !(d == 0 && signbit(d));
  uint32_t at = (smi ? (uint32_t)i : (uint32_t)bits ^ (uint32_t)(bits >> 32)) & (NUMBER_STRING_CACHE - 1);
  if (number_string_cache[at].value != 0 && number_string_cache[at].bits == bits) return number_string_cache[at].value;
  yk r = smi ? ascii(v8str(V8_(V8_INT_TO_CSTRING, v8i(i), v8p(&v))))
             : ascii(v8str(V8_(V8_DOUBLE_TO_CSTRING, yk_number(d), v8p(&v))));
  number_string_cache[at].bits = bits;
  number_string_cache[at].value = r;
  return r;
}

static yk to_string(yk v);

/* Number::toString(radix) for a radix other than 10 (NumberPrototypeToString): NaN and the
   infinities their names, any other V8's DoubleToRadixCString. */
static yk number_to_radix(double value, int radix) {
  if (value != value) return ascii("NaN");
  if (isinf(value)) return ascii(value < 0 ? "-Infinity" : "Infinity");
  char *p = v8str(V8_(V8_DOUBLE_TO_RADIX_CSTRING, yk_number(value), v8i(radix)));
  yk r = ascii(p);
  v8_delete_array(p);
  return r;
}

static yk array_join(yk_array *a, yk_string *sep) {
  /* Its length when the join starts; each element's ToString in order (undefined and null: ""),
     then one string of them (each kept in a block the collector sees). */
  uint32_t len = a->len;
  if (len == 0) return ascii("");
  if (len == 1) return a->len > 0 && !is_nullish(a->items[0]) ? to_string(a->items[0]) : ascii("");
  yk *parts = alloc((size_t)len * sizeof(yk));
  uint64_t total = (uint64_t)sep->len * (len - 1);
  int bytes = one_byte(sep);
  for (uint32_t i = 0; i < len; i++) {
    yk v = i < a->len ? a->items[i] : YK_UNDEFINED;
    parts[i] = is_nullish(v) ? 0 : to_string(v);
    if (parts[i] != 0) total += str(parts[i])->len, bytes &= one_byte(str(parts[i]));
  }
  if (total > 536870888) range_error("Invalid string length");
  if (bytes) {
    yk_string *r = new_bytes((uint32_t)total);
    uint64_t at = 0;
    for (uint32_t i = 0; i < len; i++) {
      if (i > 0) memcpy(U8(r) + at, U8(sep), sep->len), at += sep->len;
      if (parts[i] != 0) {
        yk_string *t = str(parts[i]);
        memcpy(U8(r) + at, U8(t), t->len);
        at += t->len;
      }
    }
    return string_of(r);
  }
  yk_string *r = new_string((uint32_t)total);
  uint64_t at = 0;
  for (uint32_t i = 0; i < len; i++) {
    if (i > 0) {
      copy_units(r->u16 + at, sep, 0, sep->len);
      at += sep->len;
    }
    if (parts[i] != 0) {
      yk_string *t = str(parts[i]);
      copy_units(r->u16 + at, t, 0, t->len);
      at += t->len;
    }
  }
  return fresh_string(r);
}

static yk to_primitive(yk v);
static yk to_primitive_string(yk v);
static yk to_primitive_hint(yk v, int hint);
yk yk_get(yk obj, yk key);

/* --- symbols (ECMA-262 20.4): an internal value (kind 4) with its description; equal only to itself.
   The well-known ones are made once. A symbol is a property key as it is; ToString of one throws. */
typedef struct {
  int32_t internal; /* 4 */
  int32_t registered;
  yk description; /* a string, or undefined */
} yk_symbol;
static int is_symbol(yk v) { return TAG(v) == T_INTERNAL && *(int32_t *)PTR(v) == 4; }
static yk symbol_new(yk description) {
  yk_symbol *y = alloc(sizeof(yk_symbol));
  y->internal = 4;
  y->description = description;
  return BOX(T_INTERNAL, y);
}
static const char *const well_known_names[] = {"asyncIterator", "hasInstance", "isConcatSpreadable", "iterator",
                                               "match", "matchAll", "replace", "search", "species", "split",
                                               "toPrimitive", "toStringTag", "unscopables", "dispose", "asyncDispose"};
#define N_WELL_KNOWN 15
static yk well_known[N_WELL_KNOWN];
static yk well_known_symbol(int i) {
  if (well_known[i] == 0) {
    char desc[40];
    snprintf(desc, sizeof desc, "Symbol.%s", well_known_names[i]);
    well_known[i] = symbol_new(ascii(desc));
  }
  return well_known[i];
}
static yk symbol_iterator(void) { return well_known_symbol(3); }
static yk symbol_async_iterator(void) { return well_known_symbol(0); }
static int string_equal(yk_string *a, yk_string *b);
static int symbol_member(yk sym, yk key, yk *out);
static yk make_error(const char *name, yk message);
_Noreturn void yk_throw(yk v);
static yk proto_lookup(yk v, yk key);
static yk tail_proto(yk v);
static int has_own(yk v, yk key);
static void set_hidden(yk_object *o, yk key, int hidden);
static int is_hidden(yk_object *o, yk key);
static int is_readonly(yk_object *o, yk key);
static void set_readonly(yk_object *o, yk key, int readonly);
static yk object_to_string(yk v);
static yk method_thunk_code(void *c, yk self, uint64_t argc, const yk *argv);
static yk object_thunk_code(void *c, yk self, uint64_t argc, const yk *argv);
static yk named(yk f, yk name);
static void name_method(yk f, yk key, const char *prefix);
static yk case_convert(yk v, int upper);
static int date_method(yk recv, yk key, uint64_t argc, const yk *argv, yk *out);
static yk date_string(double t, int what);
/* Property keys equal: the same symbol, or strings of the same units. */
static inline int key_equal(yk a, yk b) {
  if (a == b) return 1;
  if (!is_string(a) || !is_string(b)) return 0;
  yk_string *x = (yk_string *)PTR(a), *y = (yk_string *)PTR(b);
  /* Two strings whose lengths or kept hashes differ: not equal, no units compared (a rope's length
     is its own, as V8's ConsString's; it is made flat to compare its units). */
  if (x->len != y->len || (V8_HASH_COMPUTED(x->hash) && V8_HASH_COMPUTED(y->hash) && x->hash != y->hash))
    return 0;
  return string_equal(str(a), str(b));
}
/* ToPropertyKey: a symbol as it is; anything else its string. */
static yk to_property_key(yk v) {
  if (is_object(v) || is_closure(v)) v = to_primitive_string(v);
  return is_symbol(v) ? v : to_string(v);
}
/* SymbolDescriptiveString: Symbol(description). */
static yk symbol_descriptive(yk v) {
  yk d = ((yk_symbol *)PTR(v))->description;
  return concat(str(concat(str(ascii("Symbol(")), str(d == YK_UNDEFINED ? ascii("") : d))), str(ascii(")")));
}

static yk to_string(yk v) {
  if (is_object(v) || is_closure(v)) return to_string(to_primitive_string(v));
  if (is_string(v)) return v;
  if (is_symbol(v)) type_error("Cannot convert a Symbol value to a string");
  if (is_number(v)) return number_to_string(num(v));
  if (v == YK_UNDEFINED) return ascii("undefined");
  if (v == YK_NULL) return ascii("null");
  if (v == YK_TRUE) return ascii("true");
  if (v == YK_FALSE) return ascii("false");
  if (is_bigint(v)) return big_to_string_v(v);
  return array_join(arr(v), str(ascii(",")));
}

/*
 * ToPrimitive (hint default): an array is its join; an object calls its own valueOf, then its own
 * toString, as Object.prototype's would be overridden, else "[object Object]"; a function has no
 * source text here, so it is a fixed string.
 */
static yk to_primitive_hint(yk v, int hint);
static yk to_primitive(yk v) { return to_primitive_hint(v, 0); }
/* OrdinaryToPrimitive with hint string (ToString, ToPropertyKey, a template's substitutions):
   toString before valueOf. Hints: 0 default, 1 string, 2 number (valueOf first, as default). */
static yk to_primitive_string(yk v) { return to_primitive_hint(v, 1); }
/* Function.prototype.toString: the runtime keeps no source text, so a function is V8's form for one
   it has none of, with its name. */
static yk function_source(yk f) {
  yk n = yk_get(f, ascii("name"));
  yk name = is_string(n) ? n : ascii("");
  return concat(str(concat(str(ascii("function ")), str(name))), str(ascii("() { [native code] }")));
}
static yk to_primitive_hint(yk v, int hint) {
  int string_hint = hint == 1;
  if (is_array(v)) return to_string(v);
  if (is_closure(v)) return function_source(v);
  if (!is_object(v)) return v;
  yk_object *self = (yk_object *)PTR(v);
  {
    yk f = YK_UNDEFINED; /* Its own @@toPrimitive (one the program defines), called with the hint. */
    if (chain_get(v, well_known_symbol(10), &f) && !is_nullish(f = resolve_slot(f, v)) && !is_closure(f)) type_error("Symbol.toPrimitive is not a function");
    if (is_closure(f) && !is_thunk(f)) {
      yk h = ascii(hint == 1 ? "string" : hint == 2 ? "number" : "default");
      yk r = call_value(f, v, 1, &h);
      if (is_reference(r)) type_error("Cannot convert object to primitive value");
      return r;
    }
  }
  if (self->kind != 0 && is_object(self->proto)) {
    /* A subclass's (or the program's) own valueOf / toString first (a Buffer's toString). */
    static const char *own_names[2][2] = {{"valueOf", "toString"}, {"toString", "valueOf"}};
    for (int i = 0; i < 2; i++) {
      yk f;
      if (chain_get(v, ascii(own_names[string_hint][i]), &f) && is_closure(f = resolve_slot(f, v)) && !is_thunk(f)) {
        yk r = call_value(f, v, 0, NULL);
        if (!is_reference(r)) return r;
      }
    }
  }
  if (self->kind == 15) return wrapper_value(v); /* a wrapper's primitive, its own valueOf's */
  /* A typed array's toString is its join; a buffer's and a view's, their tag. */
  if (self->kind == 7) return buffer_primitive(v);
  if (self->kind == 6) return ascii("[object ArrayBuffer]");
  /* A Date's default hint is string; hint number its time value. */
  if (self->kind == 10) return hint == 2 ? yk_number(*(double *)self->ext) : date_string(*(double *)self->ext, 0);
  if (self->kind == 8) return ascii("[object DataView]");
  if (self->kind == 3)
    return concat(str(concat(str(concat(str(ascii("/")), str(MORE(self)->regex[0]))), str(ascii("/")))), str(MORE(self)->regex[1]));
  static const char *names[2][2] = {{"valueOf", "toString"}, {"toString", "valueOf"}};
  int builtin = 0; /* A built-in's thunk (an intrinsic prototype's) is the runtime's own conversion, below. */
  for (int i = 0; i < 2; i++) {
    yk f; /* The built-in toString (a thunk, or the intrinsic chain's) found first for hint string is the one. */
    int found = chain_get(v, ascii(names[string_hint][i]), &f);
    if (found && is_closure(f = resolve_slot(f, v)) && !is_thunk(f)) {
      yk r = call_value(f, v, 0, NULL);
      if (!is_reference(r)) return r;
    } else if (names[string_hint][i][0] == 't' && (builtin = found ? is_thunk(f) : tail_proto(v) != 0) && string_hint)
      break;
  }
  if (!builtin) type_error("Cannot convert object to primitive value"); /* neither gave a primitive */
  if (self->error) {
    /* Error.prototype.toString: name, ": ", message (either alone when the other is empty). */
    yk name, message;
    name = yk_get(v, ascii("name"));
    message = yk_get(v, ascii("message"));
    yk n = name != YK_UNDEFINED ? to_string(name) : ascii("Error");
    yk msg = message != YK_UNDEFINED ? to_string(message) : ascii("");
    if (str(msg)->len == 0) return n;
    if (str(n)->len == 0) return msg;
    return concat(str(concat(str(n), str(ascii(": ")))), str(msg));
  }
  return ascii("[object Object]");
}

/* --- ToNumber --- */

static int is_space(uint16_t c) {
  return c == 9 || c == 10 || c == 11 || c == 12 || c == 13 || c == 32 || c == 0xA0 ||
         c == 0x1680 || (c >= 0x2000 && c <= 0x200A) || c == 0x2028 || c == 0x2029 ||
         c == 0x202F || c == 0x205F || c == 0x3000 || c == 0xFEFF;
}

/* ToNumber of a string (V8's String::ToNumber): StringToDouble, hex, octal and binary allowed. */
#define V8_STRING_TO_DOUBLE _ZN2v88internal14StringToDoubleENS_4base6VectorIKtEEid
/* s's n units from `from` as UTF-16, as V8's functions that take a two-byte vector read them: its
   own, or a one-byte string's widened into *owned, which the caller frees (NULL when its own). */
static const uint16_t *wide_units(const yk_string *s, uint32_t from, uint32_t n, uint16_t **owned) {
  *owned = NULL;
  if (!one_byte(s)) return s->u16 + from;
  *owned = scratch((size_t)n * 2 + 2);
  copy_units(*owned, s, from, n);
  return *owned;
}
/* wide_units, into buf (WIDE_SMALL units) when they fit: a number's digits widened with no block. */
#define WIDE_SMALL 64
static const uint16_t *wide_small(const yk_string *s, uint32_t from, uint32_t n, uint16_t *buf, uint16_t **owned) {
  if (!one_byte(s) || n > WIDE_SMALL) return wide_units(s, from, n, owned);
  *owned = NULL;
  for (uint32_t i = 0; i < n; i++) buf[i] = U8(s)[from + i];
  return buf;
}
static double string_to_number(yk_string *s) {
  uint16_t *owned, buf[WIDE_SMALL];
  v8_vector v = v8v(wide_small(s, 0, s->len, buf, &owned), s->len);
  double d = num(V8_(V8_STRING_TO_DOUBLE, v8p(&v), v8i(1 | 2 | 8), yk_number(0)));
  free(owned);
  return d;
}
/* StringToDouble with other flags (16: ALLOW_TRAILING_JUNK) and NaN for no digits, as parseFloat
   (Runtime_StringParseFloat) calls it. */
static double units_to_double(const uint16_t *units, uint32_t n, int flags) {
  v8_vector v = v8v(units, n);
  return num(V8_(V8_STRING_TO_DOUBLE, v8p(&v), v8i(flags), yk_number(NAN)));
}

static double to_number(yk v) {
  if (is_number(v)) return num(v);
  if (v == YK_UNDEFINED) return NAN;
  if (v == YK_NULL || v == YK_FALSE) return 0;
  if (v == YK_TRUE) return 1;
  if (is_string(v)) return string_to_number(str(v));
  if (is_bigint(v) || is_symbol(v)) type_error(is_symbol(v) ? "Cannot convert a Symbol value to a number" : "Cannot convert a BigInt value to a number");
  v = to_primitive_hint(v, 2); /* ToNumber: hint number */
  if (is_bigint(v)) type_error("Cannot convert a BigInt value to a number");
  return to_number(v);
}

/* --- operators --- */

int yk_truthy(yk v) {
  if (is_number(v)) {
    double d = num(v);
    return d == d && d != 0;
  }
  if (is_string(v)) return str_len(v) > 0;
  if (is_reference(v)) return 1;
  if (is_bigint(v)) return ((yk_bigint *)PTR(v))->len != 0;
  if (is_symbol(v)) return 1; /* a symbol is truthy */
  return v == YK_TRUE;
}

yk yk_add(yk a, yk b) {
  if (is_number(a) && is_number(b)) return yk_number(num(a) + num(b));
  if (is_string(a) && is_string(b)) return concat_values(a, b);
  a = to_primitive(a);
  b = to_primitive(b);
  if (is_string(a) || is_string(b)) return concat_values(to_string(a), to_string(b));
  if (numeric_pair(&a, &b)) return big_binary(a, b, '+');
  return yk_number(to_number(a) + to_number(b));
}
yk yk_sub(yk a, yk b) {
  if (is_number(a) && is_number(b)) return yk_number(num(a) - num(b));
  return numeric_pair(&a, &b) ? big_binary(a, b, '-') : yk_number(to_number(a) - to_number(b));
}
yk yk_mul(yk a, yk b) {
  if (is_number(a) && is_number(b)) return yk_number(num(a) * num(b));
  return numeric_pair(&a, &b) ? big_binary(a, b, '*') : yk_number(to_number(a) * to_number(b));
}
yk yk_div(yk a, yk b) {
  if (is_number(a) && is_number(b)) return yk_number(num(a) / num(b));
  return numeric_pair(&a, &b) ? big_binary(a, b, '/') : yk_number(to_number(a) / to_number(b));
}
yk yk_mod(yk a, yk b) { return numeric_pair(&a, &b) ? big_binary(a, b, '%') : yk_number(fmod(to_number(a), to_number(b))); }
yk yk_neg(yk a) {
  a = to_primitive_hint(a, 2);
  return is_bigint(a) ? big_negate(a) : yk_number(-to_number(a));
}
yk yk_pos(yk a) { return yk_number(to_number(a)); }
yk yk_not(yk a) { return yk_bool(!yk_truthy(a)); }
yk yk_inc(yk a) {
  if (is_number(a)) return yk_number(num(a) + 1);
  a = to_primitive_hint(a, 2);
  return is_bigint(a) ? big_add_small(a, 1) : yk_number(to_number(a) + 1);
}
yk yk_dec(yk a) {
  if (is_number(a)) return yk_number(num(a) - 1);
  a = to_primitive_hint(a, 2);
  return is_bigint(a) ? big_add_small(a, -1) : yk_number(to_number(a) - 1);
}
int yk_is_nullish(yk a) { return is_nullish(a); }

static int string_equal(yk_string *a, yk_string *b) {
  if (a->len != b->len ||
      (V8_HASH_COMPUTED(a->hash) && V8_HASH_COMPUTED(b->hash) && a->hash != b->hash))
    return 0;
  return units_eq(a, 0, b, 0, a->len);
}

static int strict_equal(yk a, yk b) {
  if (is_number(a) && is_number(b)) return num(a) == num(b);
  if (is_string(a) && is_string(b)) return string_equal(str(a), str(b));
  if (is_bigint(a) && is_bigint(b)) return big_cmp_v(a, b) == 0;
  return a == b;
}
yk yk_seq(yk a, yk b) { return yk_bool(strict_equal(a, b)); }
yk yk_sne(yk a, yk b) { return yk_bool(!strict_equal(a, b)); }

static int loose_equal(yk a, yk b) {
  /* null and undefined share a tag, and are loosely equal to each other only. */
  if (is_nullish(a) || is_nullish(b)) return is_nullish(a) && is_nullish(b);
  if (TAG(a) == TAG(b) || (is_number(a) && is_number(b))) return strict_equal(a, b);
  if (is_bool(a)) return loose_equal(yk_number(to_number(a)), b);
  if (is_bool(b)) return loose_equal(a, yk_number(to_number(b)));
  if (is_reference(a) && !is_reference(b)) return loose_equal(to_primitive(a), b);
  if (is_reference(b) && !is_reference(a)) return loose_equal(a, to_primitive(b));
  if (is_number(a) && is_string(b)) return num(a) == to_number(b);
  if (is_string(a) && is_number(b)) return to_number(a) == num(b);
  if (is_bigint(a) && is_number(b)) return big_cmp_double_v(a, num(b)) == 0;
  if (is_number(a) && is_bigint(b)) return big_cmp_double_v(b, num(a)) == 0;
  if (is_bigint(a) && is_string(b)) {
    yk n = big_from_string_v(b);
    return n != 0 && big_cmp_v(a, n) == 0;
  }
  if (is_string(a) && is_bigint(b)) return loose_equal(b, a);
  return 0;
}
yk yk_eq(yk a, yk b) { return yk_bool(loose_equal(a, b)); }
yk yk_ne(yk a, yk b) { return yk_bool(!loose_equal(a, b)); }

/* IsLessThan: -1 for undefined (a NaN took part), else 0 or 1. */
static int less_than(yk a, yk b) {
  if (is_number(a) && is_number(b)) {
    double x = num(a), y = num(b);
    return x != x || y != y ? -1 : x < y;
  }
  a = to_primitive_hint(a, 2);
  b = to_primitive_hint(b, 2);
  if (is_string(a) && is_string(b)) {
    yk_string *x = str(a), *y = str(b);
    uint32_t n = x->len < y->len ? x->len : y->len;
    for (uint32_t i = 0; i < n; i++)
      if (UNIT(x, i) != UNIT(y, i)) return UNIT(x, i) < UNIT(y, i);
    return x->len < y->len;
  }
  if (is_bigint(a) || is_bigint(b)) {
    if (is_string(a) && (a = big_from_string_v(a)) == 0) return -1;
    if (is_string(b) && (b = big_from_string_v(b)) == 0) return -1;
    if (is_bigint(a) && is_bigint(b)) return big_cmp_v(a, b) < 0;
    if (is_bigint(a)) {
      int c = big_cmp_double_v(a, to_number(b));
      return c == 2 ? -1 : c < 0;
    }
    int c = big_cmp_double_v(b, to_number(a));
    return c == 2 ? -1 : c > 0;
  }
  double x = to_number(a), y = to_number(b);
  if (x != x || y != y) return -1;
  return x < y;
}
yk yk_lt(yk a, yk b) { return yk_bool(less_than(a, b) == 1); }
yk yk_gt(yk a, yk b) { return yk_bool(less_than(b, a) == 1); }
yk yk_le(yk a, yk b) { return yk_bool(less_than(b, a) == 0); }
yk yk_ge(yk a, yk b) { return yk_bool(less_than(a, b) == 0); }

static yk interned(const char *name, uint64_t n);
/* A string builder (#1369): a loop's variable that the loop only appends to (`out += x`), its value
   kept here while the loop runs. Until the value is a string, an append is +'s (a number's sum, say);
   from then on a string's units, appended in place (each append ToPrimitive then ToString of the
   operand, as + is). The loop's result is yk_sb_finish's. */
typedef struct {
  int32_t internal; /* 5: a string builder */
  uint32_t len, cap;
  yk value;          /* while not yet a string: the value */
  yk_string *buffer; /* once a string: its units (cap of them) */
} yk_sb;
yk yk_sb_new(yk value) {
  yk_sb *b = alloc(sizeof(yk_sb));
  b->internal = 5;
  b->value = value;
  return BOX(T_INTERNAL, b);
}
/* Room for need units, in a buffer of one byte a unit while every part is one-byte (`bytes`), else
   of two: a one-byte buffer widened when a two-byte part comes, never narrowed (#2025: a path made
   of one-byte parts was widened as it was built and narrowed again when finished). */
static void sb_reserve(yk_sb *b, uint64_t need, int bytes) {
  if (need > 536870888) range_error("Invalid string length");
  if (b->buffer != NULL && need <= b->cap && one_byte(b->buffer) == bytes) return;
  uint64_t cap = b->cap < 16 ? 16 : b->cap;
  while (cap < need) cap *= 2;
  if (cap > 536870888) cap = 536870888;
  yk_string *n = bytes ? new_bytes((uint32_t)cap) : new_string((uint32_t)cap);
  if (b->buffer != NULL) {
    if (bytes) memcpy(U8(n), U8(b->buffer), b->len);
    else copy_units(n->u16, b->buffer, 0, b->len);
  }
  b->buffer = n;
  b->cap = (uint32_t)cap;
}
static inline __attribute__((always_inline)) void copy_short(uint8_t *d, const uint8_t *s, size_t n);
/* A builder whose value is a string: its units into its buffer, from then on appended in place. */
static void sb_start(yk_sb *b) {
  yk_string *v = str(b->value);
  int bytes = one_byte(v);
  sb_reserve(b, (uint64_t)v->len * 2, bytes);
  if (bytes) memcpy(U8(b->buffer), U8(v), v->len);
  else copy_units(b->buffer->u16, v, 0, v->len);
  b->len = v->len;
  b->value = YK_UNDEFINED;
}
/* A string's units after the builder's. */
static void sb_put(yk_sb *b, yk_string *t) {
  int bytes = one_byte(b->buffer) && one_byte(t);
  sb_reserve(b, (uint64_t)b->len + t->len, bytes);
  if (bytes) copy_short(U8(b->buffer) + b->len, U8(t), t->len);
  else copy_units(b->buffer->u16 + b->len, t, 0, t->len);
  b->len += t->len;
}
yk yk_sb_append(yk h, yk x) {
  yk_sb *b = (yk_sb *)PTR(h);
  if (b->buffer == NULL) {
    if (!is_string(b->value)) {
      b->value = yk_add(b->value, x);
      return h;
    }
    sb_start(b);
  }
  sb_put(b, str(is_string(x) ? x : to_string(to_primitive(x))));
  return h;
}
yk yk_template(uint64_t n, const yk *strings, const yk *subs);
/* `s += `a${x}b``, the template used nowhere else (#2025): each substitution's ToString first, in
   order, and the length checked, as yk_template does; then its pieces appended, the template's own
   string never made. */
yk yk_sb_append_template(yk h, uint64_t n, const yk *strings, const yk *subs) {
  yk_sb *b = (yk_sb *)PTR(h);
  if ((b->buffer == NULL && !is_string(b->value)) || n > 8) return yk_sb_append(h, yk_template(n, strings, subs));
  /* Each piece in order, a string and a substitution's ToString in turn, flat once (#1369: each was
     made flat again for its length, its width and its copy): the substitutions' strings kept in
     `parts`, where the collector sees them. */
  yk parts[8];
  yk_string *pieces[17];
  uint64_t total = 0;
  int bytes = 1;
  for (uint64_t i = 0; i <= 2 * n; i++) {
    yk_string *t;
    if (i % 2 == 0) t = str(strings[i / 2]);
    else {
      parts[i / 2] = is_string(subs[i / 2]) ? subs[i / 2] : to_string(subs[i / 2]);
      t = str(parts[i / 2]);
    }
    pieces[i] = t;
    total += t->len;
    bytes &= one_byte(t);
  }
  /* (A later piece's ToString can run the program's code and the collector: a string's units never
     change, the collector moves nothing, and it finds these pointers on the stack.) */
  if (total > 536870888) range_error("Invalid string length");
  /* The append's own check, before any piece goes in (as the whole string's would be refused). */
  if ((b->buffer != NULL ? b->len : str(b->value)->len) + total > 536870888) range_error("Invalid string length");
  if (b->buffer == NULL) sb_start(b);
  /* Room for every piece at once, one byte a unit while they all are; then each copied (#1369: the
     room was checked for each piece, an empty one too). */
  bytes &= one_byte(b->buffer);
  sb_reserve(b, (uint64_t)b->len + total, bytes);
  for (uint64_t i = 0; i <= 2 * n; i++) {
    yk_string *t = pieces[i];
    if (t->len == 0) continue;
    if (bytes) copy_short(U8(b->buffer) + b->len, U8(t), t->len);
    else copy_units(b->buffer->u16 + b->len, t, 0, t->len);
    b->len += t->len;
  }
  return h;
}
yk yk_sb_finish(yk h) {
  yk_sb *b = (yk_sb *)PTR(h);
  if (b->buffer == NULL) return b->value;
  if (one_byte(b->buffer)) {
    yk_string *r = new_bytes(b->len);
    memcpy(U8(r), U8(b->buffer), b->len);
    return string_of(r);
  }
  yk_string *r = new_string(b->len);
  copy_units(r->u16, b->buffer, 0, b->len);
  return fresh_string(r);
}

/* typeof's result: one string per type, made once. */
static yk function_prototype_made = 0; /* Function.prototype, once made (intrinsic_proto) */
/* typeof's answer as its index: number, string, boolean, undefined, function, bigint, symbol, object
   (0 to 7); `typeof x === "number"` compares it, making no string (#1369). */
int32_t yk_typeof_index(yk v) {
  if (is_number(v)) return 0;
  if (is_string(v)) return 1;
  if (is_bool(v)) return 2;
  if (v == YK_UNDEFINED) return 3;
  if (is_closure(v)) return 4;
  if (is_bigint(v)) return 5;
  if (is_symbol(v)) return 6;
  if (v != 0 && v == function_prototype_made) return 4; /* Function.prototype is callable */
  return 7;
}
yk yk_typeof(yk v) {
  static yk made[8]; /* each made once (the collector sees this table) */
  static const char *const names[8] = {"number", "string", "boolean", "undefined", "function", "bigint", "symbol", "object"};
  int32_t k = yk_typeof_index(v);
  return made[k] != 0 ? made[k] : (made[k] = interned(names[k], strlen(names[k])));
}

/* Bytes copied where most are a few (#2025: a template's pieces, "/" and a word): inline up to 16,
   by two overlapping loads, else memcpy. */
static inline __attribute__((always_inline)) void copy_short(uint8_t *d, const uint8_t *s, size_t n) {
  if (n >= 8 && n <= 16) {
    uint64_t a, b;
    memcpy(&a, s, 8);
    memcpy(&b, s + n - 8, 8);
    memcpy(d, &a, 8);
    memcpy(d + n - 8, &b, 8);
  } else if (n < 8) {
    for (size_t i = 0; i < n; i++) d[i] = s[i];
  } else
    memcpy(d, s, n);
}
/* A template literal: its strings (n + 1) around its substitutions (n), each by ToString. */
yk yk_template(uint64_t n, const yk *strings, const yk *subs) {
  if (n == 0) return strings[0];
  /* Each substitution's string (in order: a ToString may throw or run code), then one string of
     them all. The strings are kept on this stack or in a block the collector sees. */
  yk small[8];
  yk *parts = n <= 8 ? small : alloc((size_t)n * sizeof(yk));
  uint64_t total = str(strings[0])->len;
  int bytes = one_byte(str(strings[0]));
  for (uint64_t i = 0; i < n; i++) {
    parts[i] = to_string(subs[i]);
    total += str(parts[i])->len + str(strings[i + 1])->len;
    bytes &= one_byte(str(parts[i])) & one_byte(str(strings[i + 1]));
  }
  if (total > 536870888) range_error("Invalid string length");
  if (bytes) {
    yk_string *r = new_bytes((uint32_t)total);
    uint64_t at = 0;
    for (uint64_t i = 0; i <= n; i++) {
      yk_string *a = str(strings[i]);
      copy_short(U8(r) + at, U8(a), a->len);
      at += a->len;
      if (i < n) {
        yk_string *b = str(parts[i]);
        copy_short(U8(r) + at, U8(b), b->len);
        at += b->len;
      }
    }
    return string_of(r);
  }
  yk_string *r = new_string((uint32_t)total);
  uint64_t at = 0;
  for (uint64_t i = 0; i <= n; i++) {
    yk_string *a = str(strings[i]);
    copy_units(r->u16 + at, a, 0, a->len);
    at += a->len;
    if (i < n) {
      yk_string *b = str(parts[i]);
      copy_units(r->u16 + at, b, 0, b->len);
      at += b->len;
    }
  }
  return fresh_string(r);
}

/* --- properties --- */

/* An array index: a key that is a number (or numeric string) naming 0 .. 2^32 - 2. */
static int64_t index_of_key(yk key) {
  double d;
  if (is_number(key))
    d = num(key);
  else if (is_string(key)) {
    yk_string *s = str(key);
    if (s->len == 0 || s->len > 10) return -1;
    if (s->len > 1 && UNIT(s, 0) == '0') return -1;
    d = 0;
    for (uint32_t i = 0; i < s->len; i++) {
      if (UNIT(s, i) < '0' || UNIT(s, i) > '9') return -1;
      d = d * 10 + (UNIT(s, i) - '0');
    }
  } else
    return -1;
  if (d < 0 || d > 4294967294.0 || d != floor(d)) return -1;
  return (int64_t)d;
}

/* Inlined at each use: the name is a literal, its length a constant, so most keys fail at once. */
static inline __attribute__((always_inline)) int key_is(yk key, const char *name) {
  if (!is_string(key)) return 0;
  yk_string *s = str(key);
  size_t n = __builtin_strlen(name);
  if (s->len != n) return 0;
  for (size_t i = 0; i < n; i++)
    if (UNIT(s, i) != (unsigned char)name[i]) return 0;
  return 1;
}

static inline __attribute__((always_inline)) int typed_fast_get(yk obj, uint32_t i, yk *out);
static __attribute__((noinline)) yk yk_get_slow(yk obj, yk key);
static int64_t own_find_chars(yk_object *o, const char *p, uint32_t n);
static yk resolve_slot(yk slot, yk receiver);
/* A key added to an object: whether it starts with a digit (an index's may), and which index below 128
   it is. */
static void note_digit_key(yk_object *o, yk key) {
  if (!is_string(key)) return;
  yk_string *s = str(key);
  if (s->len == 0 || UNIT(s, 0) < '0' || UNIT(s, 0) > '9') return;
  uint32_t v = 0;
  int index = s->len <= 3 && (s->len == 1 || UNIT(s, 0) != '0');
  for (uint32_t i = 0; i < s->len && index; i++) {
    if (UNIT(s, i) < '0' || UNIT(s, i) > '9') index = 0;
    else v = v * 10 + (UNIT(s, i) - '0');
  }
  if (index && v < 128) {
    more_of(o)->small_ints[v >> 6] |= (uint64_t)1 << (v & 63);
    o->digit_keys |= 1;
  } else
    o->digit_keys |= 3;
}
/* Whether an object may have a key for index i (a key starting with a digit, and i's if below 128). */
static int digit_key_maybe(const yk_object *o, uint64_t i) {
  if (o->digit_keys == 0) return 0;
  if (o->digit_keys & 2) return 1;
  return i < 128 && ((MORE(o)->small_ints[i >> 6] >> (i & 63)) & 1);
}
/* An index read of a plain object (a table by code point): by the index's digits along a chain of
   plain objects, no string made; a miss there is undefined (no built-in has such a name). 0 when
   the chain is not all plain objects. */
static int object_index_get(yk obj, uint32_t i, yk *out) {
  char t[12];
  int at = (int)sizeof t; /* the index's digits, made when an object may have them */
  yk v = obj;
  for (; v != 0 && is_object(v); v = ((yk_object *)PTR(v))->proto) {
    yk_object *c = (yk_object *)PTR(v);
    if (c->kind != 0) return 0;
    if (!digit_key_maybe(c, i)) continue;
    if (at == (int)sizeof t) {
      uint32_t u = i;
      do {
        t[--at] = (char)('0' + u % 10);
        u /= 10;
      } while (u != 0);
    }
    int64_t k = own_find_chars(c, t + at, (uint32_t)(sizeof t - at));
    if (k >= 0) return *out = resolve_slot(c->values[k], obj), 1;
  }
  if (v != 0) return 0;
  *out = YK_UNDEFINED;
  return 1;
}
/* One code unit's string: below 256, the one string of it (made once; the collector keeps the table). */
yk yk_units[256]; /* the lowering reads it too (emit-llvm-boxed.ts's indexRead) */
static yk unit_string(uint16_t u) {
  yk *units = yk_units;
  if (u < 256 && units[u] != 0) return units[u];
  yk_string *c = new_string(1);
  c->u16[0] = u;
  yk r = fresh_string(c);
  if (u < 256) units[u] = r;
  return r;
}
static yk interned(const char *name, uint64_t n);
/* The one string "length" (the lowered code's reads of .length use it too). */
static yk length_key(void) {
  static yk k;
  return k != 0 ? k : (k = interned("length", 6));
}
/* The one string "get" (a Map's get, at a method call's site: #2025). */
static yk get_key(void) {
  static yk k;
  return k != 0 ? k : (k = interned("get", 3));
}
/* A property read: its common cases here (a small function, no frame to set up), the rest in
   yk_get_slow. */
yk yk_get(yk obj, yk key) {
  if (is_number(key)) {
    double d = num(key);
    if (d >= 0 && d < 4294967295.0 && d == (double)(uint32_t)d) {
      uint32_t i = (uint32_t)d;
      if (is_array(obj)) {
        yk_array *a = arr(obj);
        if (i < a->len && (a->holes == NULL || !array_hole(a, i))) return a->items[i];
      } else if (is_object(obj) && ((yk_object *)PTR(obj))->kind == 0) {
        yk r;
        if (object_index_get(obj, i, &r)) return r;
      } else if (is_string(obj)) {
        if (i < str_len(obj)) return unit_string(str_unit(obj, (uint32_t)i));
      } else if (is_object(obj) && ((yk_object *)PTR(obj))->kind == 7) {
        yk r;
        if (typed_fast_get(obj, i, &r)) return r;
      }
    }
  } else if (is_object(obj)) {
    yk_object *o = (yk_object *)PTR(obj);
    if (o->kind == 0) {
      uint32_t n = o->len < 32 ? o->len : 32; /* names are made once: the key itself, by pointer */
      for (uint32_t i = 0; i < n; i++)
        if (o->keys[i] == key) {
          yk v = o->values[i];
          /* A data property's value as it is; an accessor (an internal box) through resolve_slot. */
          if (TAG(v) != T_INTERNAL) return v;
          return resolve_slot(v, obj);
        }
    }
  } else if (key == length_key()) {
    /* A string's or an array's length (#2025: an array's took the slow path, a match's every call). */
    if (is_string(obj)) return yk_number(str_len(obj));
    if (is_array(obj)) return yk_number(arr(obj)->len);
  }
  return yk_get_slow(obj, key);
}
/* A named read with its site's cache (#1370): the index of the key in the last object the site
   found it own in, tried first; a plain object's own keys scanned (all of them) else, the index
   kept; anything else yk_get's. */
yk yk_get_ic(yk obj, yk key, uint32_t *site) {
  if (is_object(obj)) {
    yk_object *o = (yk_object *)PTR(obj);
    if (o->kind == 0) {
      uint32_t i = *site;
      if (i < o->len && o->keys[i] == key) {
        yk v = o->values[i];
        return TAG(v) != T_INTERNAL ? v : resolve_slot(v, obj);
      }
      uint32_t n = o->len < 32 ? o->len : 32;
      for (i = 0; i < n; i++)
        if (o->keys[i] == key) {
          *site = i;
          yk v = o->values[i];
          return TAG(v) != T_INTERNAL ? v : resolve_slot(v, obj);
        }
      if (o->len <= 32) return yk_get_slow(obj, key); /* not its own: its chain's */
    }
  }
  return yk_get(obj, key);
}
static __attribute__((noinline)) yk yk_get_slow(yk obj, yk key) {
  if (is_proxy(obj)) return proxy_get(obj, to_property_key(key), obj);
  if (is_wrapper(obj) && is_string(wrapper_value(obj))) {
    /* A String object's length and indexes, its string's. */
    yk sv = wrapper_value(obj);
    if (!is_symbol(key) && key_is(to_string(key), "length")) return yk_number(str_len(sv));
    int64_t i = is_symbol(key) ? -1 : index_of_key(key);
    if (i >= 0 && i < str_len(sv)) return unit_string(str_unit(sv, (uint32_t)i));
  }
  /* An element by an integer index: an array's (not a hole), a typed array's, in range. */
  if (is_number(key)) {
    double d = num(key);
    if (d >= 0 && d < 4294967295.0 && d == (double)(uint32_t)d) {
      uint32_t i = (uint32_t)d;
      if (is_array(obj)) {
        yk_array *a = arr(obj);
        if (i < a->len && !array_hole(a, i)) return a->items[i];
      } else if (is_object(obj) && ((yk_object *)PTR(obj))->kind == 7) {
        yk r;
        if (typed_fast_get(obj, i, &r)) return r;
      }
    }
  }
  /* A plain object's own property by the very key (names are made once, so a read by name finds the
     key the object was made with): its value, before anything else is asked. */
  if (is_object(obj)) {
    yk_object *o = (yk_object *)PTR(obj);
    if (o->kind == 0) {
      uint32_t n = o->len < 8 ? o->len : 8;
      for (uint32_t i = 0; i < n; i++)
        if (o->keys[i] == key) return resolve_slot(o->values[i], obj);
    }
  }
  if (is_nullish(obj)) {
    /* V8's message: the property read, by its key. */
    yk k = is_symbol(key) ? symbol_descriptive(key) : to_string(key);
    yk m = concat(str(ascii(obj == YK_NULL ? "Cannot read properties of null (reading '" : "Cannot read properties of undefined (reading '")), str(k));
    yk_throw(make_error("TypeError", concat(str(m), str(ascii("')")))));
  }
  if (is_string(obj)) {
    /* Its length and a unit, a rope's without making it flat. */
    if (key_is(key, "length")) return yk_number(str_len(obj));
    int64_t i = index_of_key(key);
    if (i >= 0 && i < str_len(obj)) return unit_string(str_unit(obj, (uint32_t)i));
    return i >= 0 ? YK_UNDEFINED : proto_lookup(obj, key);
  }
  if (is_array(obj)) {
    yk_array *a = arr(obj);
    if (key_is(key, "length")) return yk_number(a->len);
    int64_t i = index_of_key(key);
    if (i >= 0 && i < a->len) return a->items[i];
    yk v;
    if (i < 0 && a->props != 0 && own_get((yk_object *)PTR(a->props), to_property_key(key), &v)) return v;
    return i >= 0 ? YK_UNDEFINED : proto_lookup(obj, key);
  }
  if (is_object(obj) && ((yk_object *)PTR(obj))->kind == 3) {
    yk_object *o = (yk_object *)PTR(obj);
    yk flags = MORE(o)->regex[1];
    const char *names[8] = {"global", "ignoreCase", "multiline", "dotAll", "unicode", "sticky", "hasIndices", NULL};
    const char letters[8] = "gimsuyd";
    if (key_is(key, "source")) return MORE(o)->regex[0];
    if (key_is(key, "flags")) return flags;
    for (int f = 0; names[f] != NULL; f++)
      if (key_is(key, names[f])) {
        for (uint32_t i = 0; i < str(flags)->len; i++)
          if (UNIT(str(flags), i) == (uint16_t)letters[f]) return YK_TRUE;
        return YK_FALSE;
      }
  }
  if (is_object(obj)) {
    yk_object *o = (yk_object *)PTR(obj);
    if (o->kind >= 6 && o->kind <= 8) {
      yk got;
      if (buffer_get(obj, key, &got)) return got;
    }
    if ((o->kind == 1 || o->kind == 2) && key_is(key, "size")) return yk_number(MORE(o)->entries->len);
    if (o->kind == 4 || o->kind == 5 || o->kind == 9) {
      yk m = async_member(o, key);
      if (m != 0) return m;
    }
    if (is_number(key)) {
      /* An integer key (a table indexed by code points, say): found by its digits, with no string
         made; along a chain of plain objects, a miss is undefined (no built-in has such a name). */
      double d = to_number(key);
      if (d >= 0 && d < 1e15 && d == (double)(int64_t)d) {
        char t[20];
        int i = (int)sizeof t;
        uint64_t u = (uint64_t)d;
        do {
          t[--i] = (char)('0' + u % 10);
          u /= 10;
        } while (u != 0);
        yk v = obj;
        for (; v != 0 && is_object(v); v = ((yk_object *)PTR(v))->proto) {
          yk_object *c = (yk_object *)PTR(v);
          if (c->kind != 0) break;
          if (!digit_key_maybe(c, (uint64_t)d)) continue; /* no key of it can be this index's */
          int64_t at = own_find_chars(c, t + i, (uint32_t)(sizeof t - i));
          if (at >= 0) return resolve_slot(c->values[at], obj);
        }
        if (v == 0) return YK_UNDEFINED;
      }
    }
    yk v;
    return chain_get(obj, to_property_key(key), &v) ? resolve_slot(v, obj) : proto_lookup(obj, key);
  }
  if (is_closure(obj)) {
    yk v;
    return chain_get(obj, to_property_key(key), &v) ? resolve_slot(v, obj) : proto_lookup(obj, key);
  }
  if (is_symbol(obj)) {
    yk v;
    if (symbol_member(obj, key, &v)) return v;
  }
  return proto_lookup(obj, key);
}

/* A name the lowered code passes as its bytes (a constant at each site): its string, one per
   distinct text (so a key read and the key written are the same string, and compare at once). The
   table is by the bytes' content; an entry keeps a copy of them. The strings are reached from this
   table, so the collector keeps them. */
#define INTERN_SLOTS 16384
static struct {
  char *bytes;
  uint64_t n;
  yk value;
} intern_table[INTERN_SLOTS];
static yk interned(const char *name, uint64_t n) {
  if (n > 64) return yk_string_utf8(name, n);
  uint64_t h = 1469598103934665603ull ^ n;
  for (uint64_t i = 0; i < n; i++) h = (h ^ (uint8_t)name[i]) * 1099511628211ull;
  for (unsigned probe = 0; probe < 16; probe++) {
    unsigned i = (unsigned)((h >> 40) + probe) & (INTERN_SLOTS - 1);
    if (intern_table[i].bytes == NULL) {
      char *copy = malloc(n + 1);
      if (copy == NULL) return yk_string_utf8(name, n);
      memcpy(copy, name, n);
      intern_table[i].n = n;
      intern_table[i].value = yk_string_utf8(name, n);
      intern_table[i].bytes = copy;
      return intern_table[i].value;
    }
    if (intern_table[i].n == n && memcmp(intern_table[i].bytes, name, n) == 0) return intern_table[i].value;
  }
  return yk_string_utf8(name, n);
}
/* The strings made before the isolate that are kept for good (the names and literals interned, the
   one-unit strings), made one-byte in place once it is made, as each would have been made after it:
   strings of one encoding compare and join without widening. Their units are read through the map,
   so a holder of one sees the same units; a hash is not yet kept on any (key_hash keeps none before
   the isolate). */
static void narrow_kept_one(yk v) {
  if (v == 0 || !is_string(v)) return;
  yk_string *s = (yk_string *)PTR(v);
  if (is_rope(s) || one_byte(s)) return;
  if (s->map == 0) s->map = v8_string_map_word, s->hash = V8_EMPTY_HASH_FIELD;
  narrow(s);
}
static void narrow_kept(void) {
  for (unsigned i = 0; i < INTERN_SLOTS; i++)
    if (intern_table[i].bytes != NULL) narrow_kept_one(intern_table[i].value);
  for (unsigned u = 0; u < 256; u++) narrow_kept_one(yk_units[u]);
}
yk yk_get_named(yk obj, const char *name, uint64_t n) { return yk_get(obj, interned(name, n)); }
/* A name or literal the lowered code keeps in a global (its slot): the string, made at first use. */
yk yk_key_of(yk *slot, const char *p, uint64_t n) {
  if (*slot != 0) return *slot;
  return *slot = interned(p, n);
}

/* ToIntegerOrInfinity, then clamped as slice / indexOf clamp a relative index. */
static int64_t relative(yk v, int64_t len, int64_t dflt) {
  if (v == YK_UNDEFINED) return dflt;
  double d = to_number(v);
  if (d != d) d = 0;
  d = trunc(d);
  if (d < 0) d = d + len < 0 ? 0 : d + len;
  return d > len ? len : (int64_t)d;
}

/* A method call on a string or an array: the builtins this slice covers. */
static yk call_method_key(yk recv, yk key, uint64_t argc, const yk *argv);
static yk make_error(const char *name, yk message);
_Noreturn void yk_throw(yk v);
/* Annex B's HTML methods (anchor, bold, …): the string in a tag, an attribute's quotes as &quot;.
   Looked for last, after every other string method (they are rare). */
static int html_method(yk_string *s0, yk key, yk arg0, yk *out) {
    static const char *const html[][3] = {{"anchor", "a", "name"}, {"big", "big", NULL}, {"blink", "blink", NULL},
                                          {"bold", "b", NULL}, {"fixed", "tt", NULL}, {"fontcolor", "font", "color"},
                                          {"fontsize", "font", "size"}, {"italics", "i", NULL}, {"link", "a", "href"},
                                          {"small", "small", NULL}, {"strike", "strike", NULL}, {"sub", "sub", NULL},
                                          {"sup", "sup", NULL}};
    for (size_t h = 0; h < sizeof html / sizeof html[0]; h++) {
      if (!key_is(key, html[h][0])) continue;
      yk open = concat(str(ascii("<")), str(ascii(html[h][1])));
      if (html[h][2] != NULL) {
        yk_string *v = str(to_string(arg0));
        yk q = ascii("");
        uint32_t last = 0;
        for (uint32_t i = 0; i < v->len; i++)
          if (UNIT(v, i) == '"') {
            q = concat(str(q), str(substring(v, last, i)));
            q = concat(str(q), str(ascii("&quot;")));
            last = i + 1;
          }
        q = concat(str(q), str(substring(v, last, v->len)));
        open = concat(str(open), str(ascii(" ")));
        open = concat(str(open), str(ascii(html[h][2])));
        open = concat(str(open), str(ascii("=\"")));
        open = concat(str(open), str(q));
        open = concat(str(open), str(ascii("\"")));
      }
      open = concat(str(open), str(ascii(">")));
      open = concat(str(open), s0);
      open = concat(str(open), str(ascii("</")));
      open = concat(str(open), str(ascii(html[h][1])));
      return *out = concat(str(open), str(ascii(">"))), 1;
    }
  return 0;
}
/* A method call by a key the lowered code keeps (its string, made once). */
/* A method call by name with its site's cache (#1370): a plain object's own method, at the index
   its key was last found at (objects made alike have it at the same place), called at once; any
   other call is call_method_key's. */
static yk string_split(yk recv, yk arg0, yk arg1);
static yk string_slice(yk recv, yk arg0, yk arg1);
/* A prototype's slot for a key among its first 32 (an equal key, not only the same string), the
   site's cache set to it; past its keys if none. */
static __attribute__((noinline)) uint32_t proto_slot_find(yk_object *p, yk key, uint32_t *site) {
  if (p->kind != 0) return UINT32_MAX;
  uint32_t n = p->len < 32 ? p->len : 32;
  for (uint32_t i = 0; i < n; i++)
    if (p->keys[i] == key || key_equal(p->keys[i], key)) return *site = i;
  return UINT32_MAX;
}
static yk collection_proto(int map);
static int64_t collection_find(yk_object *o, yk key);
yk yk_call_method_ic(yk recv, yk key, uint32_t *site, uint64_t argc, const yk *argv) {
  if (is_object(recv)) {
    yk_object *o = (yk_object *)PTR(recv);
    if (o->kind == 0) {
      uint32_t i = *site;
      if (!(i < o->len && o->keys[i] == key)) {
        uint32_t n = o->len < 32 ? o->len : 32;
        for (i = 0; i < n; i++)
          if (o->keys[i] == key) break;
        if (i == n) return call_method_key(recv, key, argc, argv);
        *site = i;
      }
      yk f = o->values[i];
      if (is_closure(f) && !is_thunk(f)) return call_value(f, recv, argc, argv);
    } else if ((o->kind == 1 || o->kind == 2) && o->len == 0) {
      /* A Map's or Set's (map.get(k), #2025): with no property of its own, and its prototype's
         slot for the key still the runtime's method, the method is the collection's, as
         call_method_key would find it. With no prototype of its own, Map.prototype's or
         Set.prototype's, which a program may have given a method of its own (#2081). */
      yk pv = o->proto == 0 ? collection_proto(o->kind == 1) : o->proto;
      int ours = 0;
      if (is_object(pv)) {
        yk_object *p = (yk_object *)PTR(pv);
        uint32_t i = *site;
        /* At the index its site last found it (the program's names and the intrinsic
           prototypes' are interned alike): else looked for, apart. */
        if (!(p->kind == 0 && i < p->len && p->keys[i] == key)) i = proto_slot_find(p, key, site);
        ours = i < p->len && is_thunk(p->values[i]);
      }
      yk out;
      if (ours && o->kind == 1 && key == get_key()) {
        /* map.get(k): the entry's value at once, without the other methods' names tried first. */
        int64_t at = collection_find(o, argc > 0 ? argv[0] : YK_UNDEFINED);
        return at >= 0 ? arr(MORE(o)->entries->items[at])->items[1] : YK_UNDEFINED;
      }
      if (ours && collection_method(o, recv, key, argc, argv, &out)) return out;
    }
  } else if (is_closure(recv) && !is_fn_proxy(recv)) {
    /* A function's own method (Array.isArray(v), #1369): at the index its site last found it in
       the function's property object, called at once, as chain_get and call_method_key would. */
    yk_closure *c = (yk_closure *)PTR(recv);
    if (c->props != 0) {
      yk_object *p = (yk_object *)PTR(c->props);
      uint32_t i = *site;
      /* (An equal key, not only the same string: the program's names are its own constants.) */
      if (!(p->kind == 0 && i < p->len && (p->keys[i] == key || key_equal(p->keys[i], key))))
        i = proto_slot_find(p, key, site);
      if (i < p->len) {
        yk f = p->values[i];
        if (is_closure(f) && !is_thunk(f)) return call_value(f, recv, argc, argv);
      }
    }
  } else if (is_string(recv)) {
    /* A string's slice, or split by no RegExp (#2025): the methods call_method_key reaches for
       them, without the receiver kinds and names it tries first. */
    yk arg0 = argc > 0 ? argv[0] : YK_UNDEFINED, arg1 = argc > 1 ? argv[1] : YK_UNDEFINED;
    if (key_is(key, "slice")) return string_slice(recv, arg0, arg1);
    if (key_is(key, "split") && !is_regexp(arg0)) return string_split(recv, arg0, arg1);
  }
  return call_method_key(recv, key, argc, argv);
}
/* s.charCodeAt(i) (#1369): a string's unit at a number index, at once; else the method call. */
yk yk_char_code_at(yk recv, yk key, yk i) {
  if (is_string(recv) && is_number(i)) {
    double d = num(i);
    d = d != d ? 0 : trunc(d);
    return d < 0 || d >= str_len(recv) ? yk_number(NAN) : yk_number(str_unit(recv, (uint32_t)d));
  }
  return call_method_key(recv, key, 1, &i);
}
yk yk_call_method(yk recv, const char *name, uint64_t n, uint64_t argc, const yk *argv) {
  return call_method_key(recv, interned(name, n), argc, argv);
}
static yk bound_new(yk target, yk self, uint64_t argc, const yk *argv);
/* A method call by its key: the receiver's own (or inherited) method, else the runtime's own
   implementation for its type; anything else is a TypeError. */
/* The method a value's chain (or its intrinsic prototype) gives for a key is one of the runtime's thunks. */
static int inherits_thunk(yk recv, yk key) {
  yk f;
  if (chain_get(recv, key, &f)) return is_thunk(f);
  return is_thunk(proto_lookup(recv, key));
}
/* String.prototype.split with a separator that is no RegExp (that is string_pattern_method's). */
static yk string_split(yk recv, yk arg0, yk arg1) {
  yk_string *s0 = str(recv);
  yk_array *r = new_array(4);
  /* Its limit: ToUint32 (undefined: 2^32 - 1); 0 gives no parts. */
  uint32_t limit = arg1 == YK_UNDEFINED ? 0xFFFFFFFFu : to_uint32(arg1);
  if (limit == 0) return BOX(T_ARRAY, r);
  if (arg0 == YK_UNDEFINED) {
    push(r, recv);
    return BOX(T_ARRAY, r);
  }
  yk_string *sep = str(to_string(arg0));
  if (sep->len == 0) {
    for (uint32_t i = 0; i < s0->len && r->len < limit; i++) {
      yk_string *c = new_string(1);
      c->u16[0] = UNIT(s0, i);
      push(r, fresh_string(c));
    }
    return BOX(T_ARRAY, r);
  }
  uint32_t start = 0;
  /* A separator of one unit: each unit compared with it, not a span with a call. */
  uint16_t one = sep->len == 1 ? UNIT(sep, 0) : 0;
  if (sep->len == 1 && one_byte(s0)) {
    /* A one-byte string: its bytes searched for the unit (none above 0xFF is in it). */
    const uint8_t *b = U8(s0);
    for (;;) {
      const uint8_t *hit = one <= 0xFF ? memchr(b + start, one, s0->len - start) : NULL;
      if (hit == NULL) break;
      uint32_t i = (uint32_t)(hit - b);
      push(r, substring(s0, start, i));
      if (r->len == limit) return BOX(T_ARRAY, r);
      start = i + 1;
    }
    push(r, substring(s0, start, s0->len));
    return BOX(T_ARRAY, r);
  }
  for (uint32_t i = 0; i + sep->len <= s0->len;) {
    if (sep->len == 1 ? UNIT(s0, i) == one : units_eq(s0, i, sep, 0, sep->len)) {
      push(r, substring(s0, start, i));
      if (r->len == limit) return BOX(T_ARRAY, r);
      i += sep->len;
      start = i;
    } else
      i++;
  }
  push(r, substring(s0, start, s0->len));
  return BOX(T_ARRAY, r);
}
/* String.prototype.slice. */
static yk string_slice(yk recv, yk arg0, yk arg1) {
  yk_string *s = str(recv);
  int64_t a = relative(arg0, s->len, 0), b = relative(arg1, s->len, s->len);
  /* substring's: a one-byte string's bytes copied at once. */
  return substring(s, (uint32_t)a, b > a ? (uint32_t)b : (uint32_t)a);
}
static yk call_method_key(yk recv, yk key, uint64_t argc, const yk *argv) {
  if (is_wrapper(recv)) {
    /* A method the program set on it (or along its chain), with it as the receiver; any other
       its primitive's. */
    yk f;
    if (chain_get(recv, key, &f) && is_closure(f = resolve_slot(f, recv)) && !is_thunk(f)) return call_value(f, recv, argc, argv);
    if (key_is(key, "valueOf")) return wrapper_value(recv);
    recv = wrapper_value(recv);
  }
  /* The member read the call makes first: of undefined or null, its TypeError. */
  if (is_nullish(recv)) yk_get(recv, key);
  yk arg0 = argc > 0 ? argv[0] : YK_UNDEFINED;
  yk arg1 = argc > 1 ? argv[1] : YK_UNDEFINED;
  if (is_symbol(recv)) {
    yk m;
    if (symbol_member(recv, key, &m) && is_closure(m)) return call_value(m, recv, argc, argv);
  }
  if (is_regexp(recv)) {
    if (key_is(key, "exec")) return regexp_exec(recv, arg0);
    if (key_is(key, "test")) return yk_bool(regexp_exec(recv, arg0) != YK_NULL);
    if (key_is(key, "toString")) return to_primitive(recv);
  }
  if (is_string(recv)) {
    yk out;
    if (string_pattern_method(recv, key, argc, argv, &out)) return out;
  }
  if (is_object(recv)) {
    yk_object *o = (yk_object *)PTR(recv);
    yk f;
    if (o->kind == 10) {
      yk out;
      if (date_method(recv, key, argc, argv, &out)) return out;
    }
    if (o->kind == 11 && key_is(key, "deref")) return *(yk *)o->ext;
    if (o->kind == 12 && (key_is(key, "register") || key_is(key, "unregister")))
      return key_is(key, "register") ? YK_UNDEFINED : YK_FALSE;
    if (o->kind == 4 || o->kind == 5 || o->kind == 9) {
      yk m = async_member(o, key);
      if (m != 0) return call_value(m, recv, argc, argv);
    }
    if (o->kind >= 6 && o->kind <= 8) {
      yk out;
      /* Its own property or its chain's first (a subclass's method; one set on it, #1370). */
      if (chain_get(recv, key, &f) && !is_thunk(f = resolve_slot(f, recv)))
        return call_value(f, recv, argc, argv); /* a subclass's own method (Buffer's toString) */
      if (buffer_method(recv, key, argc, argv, &out)) return out;
    }
    if (o->kind == 1 || o->kind == 2) {
      yk out;
      /* Its own property (TypeScript's multi-map sets add on a Map) or its chain's first. */
      if (chain_get(recv, key, &f) && !is_thunk(f = resolve_slot(f, recv)))
        return call_value(f, recv, argc, argv); /* a subclass's own method */
      /* With no prototype of its own, one the program put on Map.prototype or Set.prototype (#2081). */
      if (o->proto == 0) {
        f = proto_lookup(recv, key);
        if (is_closure(f) && !is_thunk(f)) return call_value(f, recv, argc, argv);
      }
      if (collection_method(o, recv, key, argc, argv, &out)) return out;
    } else if (chain_get(recv, key, &f) && !is_thunk(f = resolve_slot(f, recv)))
      return call_value(f, recv, argc, argv);
  }
  if (is_closure(recv)) {
    yk f;
    if (chain_get(recv, key, &f) && !is_thunk(f = resolve_slot(f, recv))) return call_value(f, recv, argc, argv);
    if (key_is(key, "call")) return call_value(recv, arg0, argc > 0 ? argc - 1 : 0, argv + (argc > 0 ? 1 : 0));
    if (key_is(key, "apply")) {
      /* CreateListFromArrayLike of the second argument (undefined and null: no arguments). */
      if (is_nullish(arg1)) return call_value(recv, arg0, 0, NULL);
      if (is_array(arg1)) return call_value(recv, arg0, arr(arg1)->len, arr(arg1)->items);
      if (!is_object(arg1) && !is_closure(arg1)) type_error("CreateListFromArrayLike called on non-object");
      double n = to_number(yk_get(arg1, ascii("length")));
      yk_array *list = new_array(4);
      for (double i = 0; i < n; i++) push(list, yk_get(arg1, yk_number(i)));
      return call_value(recv, arg0, list->len, list->items);
    }
    if (key_is(key, "bind")) return bound_new(recv, arg0, argc > 0 ? argc - 1 : 0, argv + (argc > 0 ? 1 : 0));
    if (key_is(key, "toString")) return function_source(recv);
  }
  if (is_array(recv)) {
    yk out;
    /* A method set on the array itself comes before Array.prototype's (#1370). */
    if (arr(recv)->props != 0 && own_get((yk_object *)PTR(arr(recv)->props), key, &out))
      return call_value(resolve_slot(out, recv), recv, argc, argv);
    if (array_callback_method(recv, key, argc, argv, &out)) return out;
    if (key_is(key, "values") || key == symbol_iterator()) return builtin_iter_new(recv, 1, 0);
    if (key_is(key, "keys")) return builtin_iter_new(recv, 0, 0);
    if (key_is(key, "entries")) return builtin_iter_new(recv, 2, 0);
  }
  if (is_array(recv)) {
    yk out;
    if (array_more_method(recv, key, argc, argv, &out)) return out;
  }
  if (is_string(recv) && key == symbol_iterator()) return builtin_iter_new(recv, 1, 1);
  if (is_builtin_iter(recv) && key_is(key, "next")) {
    yk v;
    int more = builtin_iter_step(recv, &v);
    return iter_result(more ? v : YK_UNDEFINED, !more);
  }
  if (is_string(recv)) {
    yk_string *s0 = str(recv);
    if (key_is(key, "toUpperCase") || key_is(key, "toLocaleUpperCase")) return case_convert(recv, 1);
    if (key_is(key, "toLowerCase") || key_is(key, "toLocaleLowerCase")) return case_convert(recv, 0);
    if (key_is(key, "includes") || key_is(key, "startsWith") || key_is(key, "endsWith")) {
      yk_string *t = str(to_string(arg0));
      int64_t len = s0->len;
      if (key_is(key, "endsWith")) {
        int64_t end = arg1 == YK_UNDEFINED ? len : relative(arg1, len, len);
        if (arg1 != YK_UNDEFINED && to_number(arg1) < 0) end = 0;
        int64_t start = end - t->len;
        return yk_bool(start >= 0 && units_eq(s0, start, t, 0, t->len));
      }
      int64_t from = relative(arg1, len, 0);
      if (arg1 != YK_UNDEFINED && to_number(arg1) < 0) from = 0;
      if (key_is(key, "startsWith"))
        return yk_bool(from + t->len <= len && units_eq(s0, from, t, 0, t->len));
      for (int64_t i = from; i + t->len <= len; i++)
        if (units_eq(s0, i, t, 0, t->len)) return YK_TRUE;
      return YK_FALSE;
    }
    if (key_is(key, "padStart") || key_is(key, "padEnd")) {
      /* StringPad: to ToLength(maxLength) units, with the filler (default " ") repeated, cut. */
      double max = to_number(arg0);
      if (max != max) max = 0;
      yk_string *fill = str(arg1 == YK_UNDEFINED ? ascii(" ") : to_string(arg1));
      if (max <= s0->len || fill->len == 0) return recv;
      if (max > 536870888) range_error("Invalid string length");
      uint32_t total = (uint32_t)max, pad = total - s0->len;
      yk_string *r = new_string(total);
      int start = key_is(key, "padStart");
      uint32_t at = start ? 0 : s0->len;
      for (uint32_t i = 0; i < pad; i++) r->u16[at + i] = UNIT(fill, i % fill->len);
      copy_units(r->u16 + (start ? pad : 0), s0, 0, s0->len);
      return fresh_string(r);
    }
    if (key_is(key, "repeat")) {
      double c = to_number(arg0);
      if (c != c) c = 0;
      c = trunc(c);
      if (c < 0 || isinf(c)) range_error("Invalid count value");
      if (s0->len == 0 || c == 0) return ascii("");
      if (c * s0->len > 536870888) range_error("Invalid string length");
      yk_string *r = new_string((uint32_t)c * s0->len);
      for (uint32_t i = 0; i < (uint32_t)c; i++) copy_units(r->u16 + (size_t)i * s0->len, s0, 0, s0->len);
      return fresh_string(r);
    }
    if (key_is(key, "lastIndexOf")) {
      yk_string *t = str(to_string(arg0));
      double p = arg1 == YK_UNDEFINED ? NAN : to_number(arg1);
      int64_t len = s0->len, from = p != p ? len : p < 0 ? 0 : p > len ? len : (int64_t)trunc(p);
      if (from > len - (int64_t)t->len) from = len - (int64_t)t->len;
      for (int64_t i = from; i >= 0; i--)
        if (units_eq(s0, i, t, 0, t->len)) return yk_number((double)i);
      return yk_number(-1);
    }
    if (key_is(key, "concat")) {
      yk r = recv;
      for (uint64_t i = 0; i < argc; i++) r = concat(str(r), str(to_string(argv[i])));
      return r;
    }
    if (key_is(key, "substring")) {
      /* Both ends clamped to [0, length] (NaN as 0), swapped when the start is the larger. */
      double a = arg0 == YK_UNDEFINED ? 0 : to_number(arg0), b = arg1 == YK_UNDEFINED ? s0->len : to_number(arg1);
      a = a != a ? 0 : a < 0 ? 0 : a > s0->len ? s0->len : trunc(a);
      b = b != b ? 0 : b < 0 ? 0 : b > s0->len ? s0->len : trunc(b);
      if (a > b) { double t = a; a = b; b = t; }
      return substring(s0, (uint32_t)a, (uint32_t)b);
    }
    if (key_is(key, "at")) {
      /* String.prototype.at: a relative index, negative from the end; undefined outside. */
      double d = arg0 == YK_UNDEFINED ? 0 : to_number(arg0);
      d = d != d ? 0 : trunc(d);
      if (d < 0) d += s0->len;
      return d < 0 || d >= s0->len ? YK_UNDEFINED : substring(s0, (uint32_t)d, (uint32_t)d + 1);
    }
    if (key_is(key, "charAt")) {
      double d = arg0 == YK_UNDEFINED ? 0 : to_number(arg0);
      d = d != d ? 0 : trunc(d);
      return d < 0 || d >= s0->len ? ascii("") : substring(s0, (uint32_t)d, (uint32_t)d + 1);
    }
    if (key_is(key, "isWellFormed") || key_is(key, "toWellFormed")) {
      /* A lone surrogate: not well formed; toWellFormed puts U+FFFD in its place. */
      int to = key_is(key, "toWellFormed"), ok = 1;
      yk_string *r = to ? new_string(s0->len) : NULL;
      for (uint32_t i = 0; i < s0->len; i++) {
        uint16_t c = UNIT(s0, i);
        int lone = 0;
        if (c >= 0xD800 && c <= 0xDBFF) {
          if (i + 1 < s0->len && UNIT(s0, i + 1) >= 0xDC00 && UNIT(s0, i + 1) <= 0xDFFF) {
            if (to) r->u16[i] = c, r->u16[i + 1] = UNIT(s0, i + 1);
            i++;
            continue;
          }
          lone = 1;
        } else if (c >= 0xDC00 && c <= 0xDFFF) lone = 1;
        if (lone) ok = 0;
        if (to) r->u16[i] = lone ? 0xFFFD : c;
      }
      return to ? fresh_string(r) : yk_bool(ok);
    }
    if (key_is(key, "trimStart") || key_is(key, "trimEnd") || key_is(key, "trimLeft") || key_is(key, "trimRight")) {
      uint32_t a = 0, b = s0->len;
      if (key_is(key, "trimStart") || key_is(key, "trimLeft")) while (a < b && is_space(UNIT(s0, a))) a++;
      else while (b > a && is_space(UNIT(s0, b - 1))) b--;
      yk_string *r = new_string(b - a);
      copy_units(r->u16, s0, a, (b - a));
      return fresh_string(r);
    }
    if (key_is(key, "trim")) {
      uint32_t a = 0, b = s0->len;
      while (a < b && is_space(UNIT(s0, a))) a++;
      while (b > a && is_space(UNIT(s0, b - 1))) b--;
      yk_string *r = new_string(b - a);
      copy_units(r->u16, s0, a, (b - a));
      return fresh_string(r);
    }
    if (key_is(key, "split")) return string_split(recv, arg0, arg1);
  }
  if (is_string(recv) && key_is(key, "charCodeAt")) {
    /* Not made flat for one unit (a rope's last, most often). */
    double d = to_number(arg0);
    d = d != d ? 0 : trunc(d);
    return d < 0 || d >= str_len(recv) ? yk_number(NAN) : yk_number(str_unit(recv, (uint32_t)d));
  }
  if (is_string(recv)) {
    yk_string *s = str(recv);
    if (key_is(key, "codePointAt")) {
      double d = to_number(arg0);
      d = d != d ? 0 : trunc(d);
      if (d < 0 || d >= s->len) return YK_UNDEFINED;
      uint32_t i = (uint32_t)d;
      uint16_t hi = UNIT(s, i);
      if (hi >= 0xD800 && hi <= 0xDBFF && i + 1 < s->len && UNIT(s, i + 1) >= 0xDC00 && UNIT(s, i + 1) <= 0xDFFF)
        return yk_number(0x10000 + ((hi - 0xD800) << 10) + (UNIT(s, i + 1) - 0xDC00));
      return yk_number(hi);
    }
    if (key_is(key, "charCodeAt")) {
      double d = to_number(arg0);
      d = d != d ? 0 : trunc(d);
      return d < 0 || d >= s->len ? yk_number(NAN) : yk_number(UNIT(s, (int64_t)d));
    }
    if (key_is(key, "substr")) {
      /* Annex B's substr(start, length): start as slice's, then at most length units. */
      int64_t a = relative(arg0, s->len, 0), n = s->len - a;
      if (arg1 != YK_UNDEFINED) {
        double l = to_number(arg1);
        l = l != l ? 0 : trunc(l);
        if (l < (double)n) n = l <= 0 ? 0 : (int64_t)l;
      }
      yk_string *r = new_string((uint32_t)n);
      copy_units(r->u16, s, a, n);
      return fresh_string(r);
    }
    if (key_is(key, "slice")) return string_slice(recv, arg0, arg1);
    if (key_is(key, "indexOf")) {
      yk_string *t = str(to_string(arg0));
      int64_t from = relative(arg1, s->len, 0);
      if (arg1 != YK_UNDEFINED && to_number(arg1) < 0) from = 0;
      for (int64_t i = from; i + t->len <= s->len; i++)
        if (units_eq(s, i, t, 0, t->len)) return yk_number((double)i);
      return yk_number(-1);
    }
  }
  if (is_array(recv)) {
    yk_array *a = arr(recv);
    if (key_is(key, "push")) {
      for (uint64_t i = 0; i < argc; i++) push(a, argv[i]);
      return yk_number(a->len);
    }
    if (key_is(key, "pop")) return a->len == 0 ? YK_UNDEFINED : a->items[--a->len];
    if (key_is(key, "shift")) {
      a->holes = NULL, a->holes_n = 0;
      if (a->len == 0) return YK_UNDEFINED;
      yk first = a->items[0];
      memmove(a->items, a->items + 1, (size_t)(a->len - 1) * sizeof(yk));
      a->len--;
      return first;
    }
    if (key_is(key, "unshift")) {
      a->holes = NULL, a->holes_n = 0;
      for (uint64_t i = 0; i < argc; i++) push(a, YK_UNDEFINED);
      memmove(a->items + argc, a->items, (size_t)(a->len - argc) * sizeof(yk));
      for (uint64_t i = 0; i < argc; i++) a->items[i] = argv[i];
      return yk_number(a->len);
    }
    if (key_is(key, "indexOf")) {
      for (int64_t i = relative(arg1, a->len, 0); i < a->len; i++)
        if (strict_equal(a->items[i], arg0) && !array_hole(a, (uint32_t)i)) return yk_number((double)i);
      return yk_number(-1);
    }
    if (key_is(key, "slice")) {
      int64_t s0 = relative(arg0, a->len, 0), s1 = relative(arg1, a->len, a->len);
      yk_array *r = new_array(s1 > s0 ? (uint32_t)(s1 - s0) : 0);
      for (int64_t i = s0; i < s1; i++) {
        push(r, a->items[i]);
        if (array_hole(a, (uint32_t)i)) array_mark_hole(r, (uint32_t)(i - s0), 1);
      }
      return BOX(T_ARRAY, r);
    }
    if (key_is(key, "join"))
      return array_join(a, str(arg0 == YK_UNDEFINED ? ascii(",") : to_string(arg0)));
  }
  if (is_string(recv)) {
    yk out;
    if (html_method(str(recv), key, arg0, &out)) return out;
  }
  if ((is_number(recv) || is_bool(recv) || is_bigint(recv)) && key_is(key, "toString")) {
    if ((is_number(recv) || is_bigint(recv)) && arg0 != YK_UNDEFINED) {
      double r = trunc(to_number(arg0));
      if (!(r >= 2 && r <= 36)) range_error("toString() radix must be between 2 and 36");
      if (r != 10) return is_bigint(recv) ? big_to_radix_v(recv, (uint32_t)r) : number_to_radix(num(recv), (int)r);
    }
    return to_string(recv);
  }
  if ((is_number(recv) || is_bool(recv) || is_bigint(recv)) && key_is(key, "valueOf")) return recv;
  if (is_number(recv) && (key_is(key, "toFixed") || key_is(key, "toPrecision") || key_is(key, "toExponential")))
    return number_format(num(recv), key_is(key, "toFixed") ? 0 : key_is(key, "toPrecision") ? 1 : 2, arg0);
  {
    /* A method the program put on an intrinsic prototype (not one of the runtime's thunks). */
    yk f = proto_lookup(recv, key);
    if (is_closure(f) && ((yk_closure *)PTR(f))->code != method_thunk_code &&
        ((yk_closure *)PTR(f))->code != object_thunk_code)
      return call_value(f, recv, argc, argv);
  }
  /* Object.prototype's methods, for every receiver (and Array.prototype.toString, String's). */
  if (key_is(key, "hasOwnProperty") || key_is(key, "propertyIsEnumerable")) return yk_bool(has_own(recv, arg0));
  if (key_is(key, "isPrototypeOf")) {
    for (yk p = is_object(arg0) ? ((yk_object *)PTR(arg0))->proto : 0; is_object(p); p = ((yk_object *)PTR(p))->proto)
      if (p == recv) return YK_TRUE;
    return yk_bool(is_object(arg0) && recv == tail_proto(arg0));
  }
  if (key_is(key, "toString") || (key_is(key, "toLocaleString") && !is_number(recv) && !is_bigint(recv) && !is_array(recv) && !(is_object(recv) && (((yk_object *)PTR(recv))->kind == 7 || ((yk_object *)PTR(recv))->kind == 10)))) {
    if (is_array(recv)) return array_join(arr(recv), str(ascii(",")));
    if (is_string(recv)) return recv;
    if (is_symbol(recv)) return symbol_descriptive(recv);
    if (is_object(recv) && ((yk_object *)PTR(recv))->error) return to_string(recv);
    return object_to_string(recv);
  }
  if (key_is(key, "valueOf")) return recv;
  /* %IteratorPrototype%[Symbol.iterator]: the iterator itself. */
  if ((key == symbol_iterator() || key == symbol_async_iterator()) && (is_object(recv) || is_closure(recv)) &&
      inherits_thunk(recv, key))
    return recv;
  /* Array.prototype's iterators on an array-like (Array.prototype itself among them). */
  if ((key_is(key, "keys") || key_is(key, "values") || key_is(key, "entries")) && (is_object(recv) || is_closure(recv)) &&
      inherits_thunk(recv, key))
    return builtin_iter_new(recv, key_is(key, "keys") ? 0 : key_is(key, "values") ? 1 : 2, 0);
  yk desc = is_symbol(key) ? symbol_descriptive(key) : key;
  yk_throw(make_error("TypeError", concat(str(to_string(desc)), str(ascii(" is not a function here")))));
  return YK_UNDEFINED;
}
/* A bound function (Function.prototype.bind): its target, this and leading arguments. */
static yk bound_code(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)self;
  yk_closure *b = (yk_closure *)c;
  uint32_t k = b->n - 2;
  yk_array *args = new_array(k + (uint32_t)argc + 1);
  for (uint32_t i = 0; i < k; i++) push(args, b->captures[2 + i]);
  for (uint64_t i = 0; i < argc; i++) push(args, argv[i]);
  return call_value(b->captures[0], b->captures[1], args->len, args->items);
}
static yk bound_new(yk target, yk self, uint64_t argc, const yk *argv) {
  if (!is_closure(target)) type_error("Bind must be called on a function");
  yk_array *caps = new_array((uint32_t)argc + 2);
  push(caps, target);
  push(caps, self);
  for (uint64_t i = 0; i < argc; i++) push(caps, argv[i]);
  return yk_closure_new(bound_code, 0, caps->len, caps->items);
}

/* --- objects --- */

/* A key's hash, as key_equal compares: a string's V8's (its raw hash field's hash), anything else
   by its bits. */
static uint32_t key_hash(yk key) {
  uint64_t h = 1469598103934665603ull;
  if (is_string(key)) {
    /* A string's is V8's StringHasher's with the isolate's seed, computed once and kept as V8 keeps
       it (a string's units never change once made). */
    yk_string *s = str(key);
    if (V8_HASH_COMPUTED(s->hash)) return s->hash >> 2;
    if (__builtin_expect(v8_isolate_state == 0 && !v8_lib_loading, 0)) v8_isolate_make();
    if (__builtin_expect(v8_isolate_state != 2, 0)) {
      /* The atoms' module being evaluated or the isolate made: a hash not kept (v8_isolate_make). */
      for (uint32_t i = 0; i < s->len; i++) h = (h ^ UNIT(s, i)) * 1099511628211ull;
      return (uint32_t)(h ^ (h >> 32));
    }
    v8_mapped(s);
    yk argv[] = {v8p(&v8_hash_seed), v8p(s->u16), v8i(s->len)};
    s->hash = (uint32_t)num(yk_call(one_byte(s) ? v8_one_byte_hash_fn : v8_hash_fn, YK_UNDEFINED, 3, argv));
    return s->hash >> 2;
  } else
    h = (key ^ (key >> 29)) * 0x9E3779B97F4A7C15ull;
  return (uint32_t)(h ^ (h >> 32));
}
static void own_index_put(yk_object *o, uint32_t i) {
  uint32_t mask = MORE(o)->index_cap - 1;
  for (uint32_t j = key_hash(o->keys[i]) & mask;; j = (j + 1) & mask)
    if (MORE(o)->index[j] == 0) {
      MORE(o)->index[j] = i + 1;
      return;
    }
}
static void own_index_build(yk_object *o) {
  uint32_t cap = 16;
  while (cap < o->len * 4) cap *= 2;
  more_of(o)->index = alloc((size_t)cap * sizeof(uint32_t));
  memset(MORE(o)->index, 0, (size_t)cap * sizeof(uint32_t));
  more_of(o)->index_cap = cap;
  for (uint32_t i = 0; i < o->len; i++) own_index_put(o, i);
}
/* A key's position among an object's own, or -1: by its index once it has 8 keys or more. */
/* The positions own_find last found in objects of 8 keys or more, by object and key (#1369): a hit
   is that key still at that position (an object holds a key once), so no hash is computed. */
static struct {
  yk_object *o;
  yk key;
  uint32_t at;
} own_found[512];
static int64_t own_find(yk_object *o, yk key) {
  if (o->len < 8) {
    /* Names are made once: the key itself, by pointer, first; else one equal to it. */
    for (uint32_t i = 0; i < o->len; i++)
      if (o->keys[i] == key) return i;
    if (!is_string(key)) return -1;
    for (uint32_t i = 0; i < o->len; i++)
      if (key_equal(o->keys[i], key)) return i;
    return -1;
  }
  uint32_t slot = (uint32_t)((((uintptr_t)o >> 4) ^ (key >> 3) ^ (key >> 13)) & 511);
  if (own_found[slot].o == o && own_found[slot].key == key && own_found[slot].at < o->len &&
      o->keys[own_found[slot].at] == key)
    return own_found[slot].at;
  if (MORE(o)->index == NULL) own_index_build(o);
  uint32_t mask = MORE(o)->index_cap - 1;
  for (uint32_t j = key_hash(key) & mask;; j = (j + 1) & mask) {
    uint32_t at = MORE(o)->index[j];
    if (at == 0) return -1;
    if (key_equal(o->keys[at - 1], key)) {
      own_found[slot].o = o, own_found[slot].key = key, own_found[slot].at = at - 1;
      return at - 1;
    }
  }
}
/* A key given as its characters (an integer's digits): its position among an object's own, or -1. */
/* The hash key_hash gives the string of n one-byte units at p (V8's, as a one-byte string's;
   before the isolate, the one it computes then), with no string made. */
static uint32_t chars_hash(const char *p, uint32_t n) {
  if (__builtin_expect(v8_isolate_state == 0 && !v8_lib_loading, 0)) v8_isolate_make();
  if (__builtin_expect(v8_isolate_state != 2, 0)) {
    uint64_t h = 1469598103934665603ull;
    for (uint32_t i = 0; i < n; i++) h = (h ^ (uint8_t)p[i]) * 1099511628211ull;
    return (uint32_t)(h ^ (h >> 32));
  }
  yk argv[] = {v8p(&v8_hash_seed), v8p(p), v8i(n)};
  return (uint32_t)num(yk_call(v8_one_byte_hash_fn, YK_UNDEFINED, 3, argv)) >> 2;
}
static int64_t own_find_chars(yk_object *o, const char *p, uint32_t n) {
  if (o->len >= 8) {
    if (MORE(o)->index == NULL) own_index_build(o);
    uint32_t mask = MORE(o)->index_cap - 1;
    for (uint32_t j = chars_hash(p, n) & mask;; j = (j + 1) & mask) {
      uint32_t at = MORE(o)->index[j];
      if (at == 0) return -1;
      yk k = o->keys[at - 1];
      if (is_string(k) && str(k)->len == n) {
        uint32_t i = 0;
        while (i < n && UNIT(str(k), i) == (uint8_t)p[i]) i++;
        if (i == n) return at - 1;
      }
    }
  }
  for (uint32_t at = 0; at < o->len; at++) {
    yk k = o->keys[at];
    if (is_string(k) && str(k)->len == n) {
      uint32_t i = 0;
      while (i < n && UNIT(str(k), i) == (uint8_t)p[i]) i++;
      if (i == n) return at;
    }
  }
  return -1;
}
static int own_get(yk_object *o, yk key, yk *out) {
  int64_t i = own_find(o, key);
  if (i < 0) return 0;
  *out = o->values[i];
  return 1;
}

static void own_set(yk_object *o, yk key, yk value) {
  if (TAG(value) == T_INTERNAL) o->accessors |= 1;
  int64_t found = own_find(o, key);
  if (found >= 0) {
    o->values[found] = value;
    return;
  }
  if (o->len == o->cap) {
    size_t n = (size_t)(o->cap < 4 ? 4 : o->cap * 2) * sizeof(yk);
    yk *k = alloc(n), *v = alloc(n);
    o->cap = (uint32_t)(alloc_room(n) / sizeof(yk));
    memcpy(k, o->keys, (size_t)o->len * sizeof(yk));
    memcpy(v, o->values, (size_t)o->len * sizeof(yk));
    o->keys = k;
    o->values = v;
  }
  o->keys[o->len] = key;
  o->values[o->len++] = value;
  note_digit_key(o, key);
  /* The index takes the new key while it is at most a quarter full; else it is made again. */
  if (MORE(o)->index != NULL) {
    if (o->len * 4 > MORE(o)->index_cap) more_of(o)->index = NULL;
    else own_index_put(o, o->len - 1);
  }
}

/* --- accessors, prototypes, classes --- */

typedef struct {
  int32_t internal; /* 2: an accessor */
  yk get, set;      /* functions, or 0 */
} yk_accessor;

static int is_accessor(yk v) { return TAG(v) == T_INTERNAL && *(int32_t *)PTR(v) == 2; }

/* A slot's value as a read sees it: an accessor calls its getter on the receiver. */
static yk resolve_slot(yk slot, yk receiver) {
  if (!is_accessor(slot)) return slot;
  yk getter = ((yk_accessor *)PTR(slot))->get;
  return getter == 0 ? YK_UNDEFINED : call_value(getter, receiver, 0, NULL);
}

static yk ensure_prototype(yk f);

/* The object holding a value's own properties: an object itself, or a function's property object. */
static yk_object *own_props(yk v) {
  if (is_object(v)) return (yk_object *)PTR(v);
  yk_closure *c = (yk_closure *)PTR(v);
  if (c->props == 0) c->props = yk_object_of(0, NULL, NULL);
  return (yk_object *)PTR(c->props);
}

/* A property along the prototype chain: its slot (perhaps an accessor). */
static int chain_get(yk obj, yk key, yk *out) {
  if (is_proxy(obj)) return *out = proxy_get(obj, key, obj), 1;
  if (is_closure(obj)) {
    yk_closure *c = (yk_closure *)PTR(obj);
    /* A function's prototype exists from its first use, as `F.prototype.m = …` needs. */
    if ((c->has_this || c->is_class || c->mode == 2 || c->mode == 3) && key_is(key, "prototype")) ensure_prototype(obj);
    if (c->props != 0 && own_get((yk_object *)PTR(c->props), key, out)) return 1;
    /* Its name and length, unless written. */
    if (is_string(key) && key_is(key, "name")) return *out = c->fname != 0 ? c->fname : ascii(""), 1;
    if (is_string(key) && key_is(key, "length")) return *out = yk_number(c->flen), 1;
    /* A derived class inherits its parent's statics. */
    return c->parent != 0 && is_closure(c->parent) && chain_get(c->parent, key, out);
  }
  for (yk v = obj; v != 0 && is_object(v); v = ((yk_object *)PTR(v))->proto) {
    if (is_obj_proxy(v)) return *out = proxy_get(v, key, obj), 1; /* a proxy along the chain */
    if (own_get((yk_object *)PTR(v), key, out)) return 1;
  }
  return 0;
}

static yk generator_proto(int async);
static yk ensure_prototype(yk f) {
  yk_closure *c = (yk_closure *)PTR(f);
  yk p;
  if (c->props != 0 && own_get((yk_object *)PTR(c->props), ascii("prototype"), &p)) return p;
  if (c->mode == 2 || c->mode == 3) {
    /* A generator function's prototype: its generators', with no constructor, inheriting
       %GeneratorPrototype% (%AsyncGeneratorPrototype%). */
    p = yk_object_of(0, NULL, NULL);
    ((yk_object *)PTR(p))->proto = generator_proto(c->mode == 3);
    own_set(own_props(f), ascii("prototype"), p);
    return p;
  }
  yk key = ascii("constructor");
  p = yk_object_of(1, &key, &f);
  set_hidden((yk_object *)PTR(p), key, 1); /* a prototype's constructor is not enumerable */
  own_set(own_props(f), ascii("prototype"), p);
  return p;
}

/* An accessor slot on an object: its getter or setter, merged with the other if there is one. */
static void define_accessor(yk_object *o, yk key, yk getter, yk setter) {
  yk slot;
  if (own_get(o, key, &slot) && is_accessor(slot)) {
    yk_accessor *a = (yk_accessor *)PTR(slot);
    if (getter != 0) a->get = getter;
    if (setter != 0) a->set = setter;
    return;
  }
  yk_accessor *a = alloc(sizeof(yk_accessor));
  a->internal = 2;
  a->get = getter;
  a->set = setter;
  own_set(o, key, BOX(T_INTERNAL, a));
}

/* An object literal built slot by slot (when it has a spread or an accessor). */
yk yk_define(yk obj, yk key, yk value) {
  own_set((yk_object *)PTR(obj), to_property_key(key), value);
  return obj;
}
/* An object literal's `__proto__: v` (B.3.1): an object becomes the prototype; anything else
   (null among them) leaves the object as it is; no property is defined. */
yk yk_object_set_proto(yk obj, yk proto) {
  if (is_object(proto)) ((yk_object *)PTR(obj))->proto = proto;
  else if (proto == YK_NULL) ((yk_object *)PTR(obj))->proto = YK_NULL;
  return obj;
}
yk yk_define_accessor(yk obj, yk key, yk getter, yk setter) {
  define_accessor((yk_object *)PTR(obj), to_property_key(key), getter == YK_UNDEFINED ? 0 : getter,
                  setter == YK_UNDEFINED ? 0 : setter);
  return obj;
}

/* A class (kinds: 0 constructor, 1 method, 2 getter, 3 setter, 4 field, 5 static block, 8 more for
   a private name; each static or not). A field's member is its initializer; a computed name is the
   key's value (#1330). */
static yk default_constructor(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self, (void)argc, (void)argv;
  return YK_UNDEFINED;
}
static yk builtin_error(void *, yk, uint64_t, const yk *);
static yk builtin_type_error(void *, yk, uint64_t, const yk *);
static yk builtin_range_error(void *, yk, uint64_t, const yk *);
static yk builtin_syntax_error(void *, yk, uint64_t, const yk *);
static yk builtin_eval_error(void *, yk, uint64_t, const yk *);
static yk builtin_reference_error(void *, yk, uint64_t, const yk *);
static yk builtin_uri_error(void *, yk, uint64_t, const yk *);
static yk builtin_aggregate_error(void *, yk, uint64_t, const yk *);
static int is_adoptable_builtin(yk f);
static yk builtin_map(void *c, yk s, uint64_t argc, const yk *argv);
static yk builtin_set(void *c, yk s, uint64_t argc, const yk *argv);
static yk builtin_object(void *c, yk s, uint64_t argc, const yk *argv);
yk yk_new(yk f, uint64_t argc, const yk *argv);
static int is_error_constructor(yk f) {
  if (!is_closure(f)) return 0;
  yk_code code = ((yk_closure *)PTR(f))->code;
  return code == builtin_error || code == builtin_type_error || code == builtin_range_error ||
         code == builtin_syntax_error || code == builtin_eval_error || code == builtin_reference_error ||
         code == builtin_uri_error || code == builtin_aggregate_error;
}
/* A class's instance fields, defined on a receiver in order, each initializer run with it as its
   receiver: by `new` for a base class before its constructor's body, and for a derived class when
   its super(..) returns (#1330). A field is defined, not assigned: a setter does not see it. */
/* --- private names (#1330): a private member is in its object's private table, keyed by the
   private name of one evaluation of one class; no enumeration, `in` or JSON sees the table --- */

/* A private method's slot: the method, not writable. */
typedef struct {
  int32_t internal; /* 3: a private method */
  yk method;
} yk_private_method;
static int is_private_method(yk v) { return TAG(v) == T_INTERNAL && *(int32_t *)PTR(v) == 3; }

static yk_object *privates_of(yk v, int create) {
  if (!is_object(v) && !is_closure(v)) return NULL;
  yk_object *o = own_props(v);
  if (MORE(o)->privates == NULL && create) more_of(o)->privates = PTR(yk_object_of(0, NULL, NULL));
  return (yk_object *)MORE(o)->privates;
}

/* The key a private name means where it is written: that of the nearest class around the
   closure that declares it, as ECMAScript resolves it lexically. */
yk yk_private_key(void *closure, const char *name, uint64_t n) {
  yk want = yk_string_utf8(name, n);
  for (yk cls = closure == NULL ? 0 : ((yk_closure *)closure)->class_self; cls != 0;
       cls = ((yk_closure *)PTR(cls))->outer) {
    yk_closure *c = (yk_closure *)PTR(cls);
    for (uint32_t i = 0; i < c->npriv; i++)
      if (string_equal(str(c->priv_names[i]), str(want))) return c->priv_keys[i];
  }
  type_error("a private name is used outside a class that declares it");
  return YK_UNDEFINED;
}

yk yk_private_get(yk obj, yk key) {
  yk_object *p = privates_of(obj, 0);
  yk slot = 0;
  if (p == NULL || !own_get(p, key, &slot))
    type_error("Cannot read private member from an object whose class did not declare it");
  if (is_private_method(slot)) return ((yk_private_method *)PTR(slot))->method;
  if (is_accessor(slot)) {
    yk getter = ((yk_accessor *)PTR(slot))->get;
    if (getter == 0) type_error("'#' was defined without a getter");
    return call_value(getter, obj, 0, NULL);
  }
  return slot;
}

yk yk_private_set(yk obj, yk key, yk value) {
  yk_object *p = privates_of(obj, 0);
  yk slot = 0;
  if (p == NULL || !own_get(p, key, &slot))
    type_error("Cannot write private member to an object whose class did not declare it");
  if (is_private_method(slot)) type_error("Private method is not writable");
  if (is_accessor(slot)) {
    yk setter = ((yk_accessor *)PTR(slot))->set;
    if (setter == 0) type_error("'#' was defined without a setter");
    call_value(setter, obj, 1, &value);
    return value;
  }
  own_set(p, key, value);
  return value;
}

/* #x in o: whether o has the private member (its class's brand). */
yk yk_private_has(yk obj, yk key) {
  if (!is_object(obj) && !is_closure(obj)) type_error("Cannot use 'in' operator to search for a private field in a value that is not an object");
  yk_object *p = privates_of(obj, 0);
  yk slot;
  return yk_bool(p != NULL && own_get(p, key, &slot));
}

/* A private member of kind 2 (method), 3 (getter) or 4 (setter), or a private field's value. */
static void define_private(yk target, int kind, yk key, yk value) {
  yk_object *p = privates_of(target, 1);
  if (kind == 2) {
    yk_private_method *m = alloc(sizeof(yk_private_method));
    m->internal = 3;
    m->method = value;
    own_set(p, key, BOX(T_INTERNAL, m));
  } else if (kind == 3 || kind == 4)
    define_accessor(p, key, kind == 3 ? value : 0, kind == 4 ? value : 0);
  else
    own_set(p, key, value);
}

static void init_fields(yk cls, yk self) {
  yk_closure *c = (yk_closure *)PTR(cls);
  /* The private methods and accessors are the instance's before any field is (its brand). */
  for (uint32_t i = 0; i < c->nfields; i++)
    if (c->field_kind[i] >= 2) define_private(self, c->field_kind[i], c->field_keys[i], c->field_inits[i]);
  for (uint32_t i = 0; i < c->nfields; i++) {
    if (c->field_kind[i] >= 2) continue;
    yk_closure *init = (yk_closure *)PTR(c->field_inits[i]);
    yk v = init->code(init, self, 0, NULL);
    if (c->field_kind[i] == 1) define_private(self, 1, c->field_keys[i], v);
    else own_set((yk_object *)PTR(self), c->field_keys[i], v);
  }
}
/* super(args) in a derived constructor: the parent's constructor run on this receiver (#1294). */
/* new.target (ECMA-262 13.3.12): yk_new (or super(), or Reflect.construct) leaves the constructor
   it is about to run and the value; that constructor takes it on entry, before any other call can
   leave another; every other function finds nothing left for it (undefined). */
static void *pending_new = NULL;
static yk pending_target = YK_UNDEFINED, constructing = YK_UNDEFINED;
yk yk_take_new_target(void *closure) {
  if (closure == NULL || pending_new != closure) return YK_UNDEFINED;
  pending_new = NULL;
  return pending_target;
}
yk yk_super_construct(void *closure, yk self, uint64_t argc, const yk *argv) {
  yk cls = ((yk_closure *)closure)->class_self;
  yk parent = cls == 0 ? 0 : ((yk_closure *)PTR(cls))->parent;
  if (parent == 0) type_error("'super' keyword unexpected here");
  if (((yk_closure *)PTR(parent))->code == builtin_object) {
    /* Object as the parent (class X extends Object): the receiver is the ordinary object new made. */
    init_fields(cls, self);
    return self;
  }
  if (is_error_constructor(parent)) {
    /* An Error subclass: the receiver is made an error, with the parent's name and message. */
    yk made = ((yk_closure *)PTR(parent))->code(NULL, YK_UNDEFINED, argc, argv);
    yk_object *o = (yk_object *)PTR(self), *e = (yk_object *)PTR(made);
    o->error = e->error;
    for (uint32_t i = 0; i < e->len; i++) {
      own_set(o, e->keys[i], e->values[i]);
      if (is_hidden(e, e->keys[i])) set_hidden(o, e->keys[i], 1);
    }
    init_fields(cls, self);
    return self;
  }
  if (is_adoptable_builtin(parent)) {
    /* A built-in object constructor (Map, Set, Promise, …): its instance's internal state becomes the
       receiver's, which keeps its own prototype (the subclass's). */
    yk_code code = ((yk_closure *)PTR(parent))->code;
    int adder = (code == builtin_map || code == builtin_set) && argc > 0 && !is_nullish(argv[0]);
    yk made = yk_new(parent, adder ? 0 : argc, argv);
    yk_object *o = (yk_object *)PTR(self), *b = (yk_object *)PTR(made);
    o->kind = b->kind, o->ext = b->ext, o->error = b->error;
    if (b->more != NULL) more_of(o)->entries = b->more->entries, o->more->regex = b->more->regex;
    if (o->more != NULL) o->more->cindex = NULL;
    for (uint32_t i = 0; i < b->len; i++) own_set(o, b->keys[i], b->values[i]);
    if (adder) {
      /* The entries go in through the receiver's set / add, a subclass's override included. */
      yk_array *items = iterable_items(argv[0]);
      for (uint32_t i = 0; i < items->len; i++) {
        yk e = items->items[i];
        if (code == builtin_set) call_method_key(self, ascii("add"), 1, &e);
        else {
          if (!is_array(e) && !is_object(e)) type_error("Iterator value is not an entry object");
          yk kv[2] = {yk_get(e, ascii("0")), yk_get(e, ascii("1"))};
          call_method_key(self, ascii("set"), 2, kv);
        }
      }
    }
    init_fields(cls, self);
    return self;
  }
  yk_closure *p = (yk_closure *)PTR(parent);
  /* A base parent's fields are defined before its body runs; a derived parent's by its super(). */
  if (p->is_class && p->parent == 0) init_fields(parent, self);
  pending_new = p, pending_target = constructing; /* its new.target the derived one's */
  yk r = p->code(p, self, argc, argv);
  if (is_reference(r)) return r;
  init_fields(cls, self);
  return self;
}
/* A derived class with no constructor of its own passes its arguments to its parent's. */
static yk default_derived_constructor(void *c, yk self, uint64_t argc, const yk *argv) {
  yk_super_construct(c, self, argc, argv);
  return YK_UNDEFINED;
}
/* super[key]: the parent's member by a key's value (#1330); super.name is it by a name. */
yk yk_super_get_key(void *closure, yk self, yk key) {
  yk_closure *c = (yk_closure *)closure;
  yk cls = c->class_self;
  yk parent = cls == 0 ? 0 : ((yk_closure *)PTR(cls))->parent;
  if (parent == 0 || !is_closure(parent)) return YK_UNDEFINED;
  key = to_property_key(key);
  yk slot;
  yk_closure *p = (yk_closure *)PTR(parent);
  yk base = c->home_static ? parent : (p->is_class || p->has_this || is_adoptable_builtin(parent) || is_error_constructor(parent)) ? ensure_prototype(parent) : 0;
  if (base == 0 || !chain_get(base, key, &slot)) return YK_UNDEFINED;
  return resolve_slot(slot, self);
}
/* super.name: the parent's member (its prototype's, or for a static member the parent's own),
   read with this function's receiver (#1294). */
yk yk_super_get(void *closure, yk self, const char *name, uint64_t n) {
  yk_closure *c = (yk_closure *)closure;
  yk cls = c->class_self;
  yk parent = cls == 0 ? 0 : ((yk_closure *)PTR(cls))->parent;
  if (parent == 0 || !is_closure(parent)) return YK_UNDEFINED;
  yk key = yk_string_utf8(name, n), slot;
  yk_closure *p = (yk_closure *)PTR(parent);
  yk base = c->home_static ? parent : (p->is_class || p->has_this || is_adoptable_builtin(parent) || is_error_constructor(parent)) ? ensure_prototype(parent) : 0;
  if (base == 0 || !chain_get(base, key, &slot)) return YK_UNDEFINED;
  return resolve_slot(slot, self);
}
static void add_field(yk_closure *c, uint8_t kind, yk key, yk member) {
  c->field_keys = grow(c->field_keys, c->nfields * sizeof(yk), (c->nfields + 1) * sizeof(yk));
  c->field_inits = grow(c->field_inits, c->nfields * sizeof(yk), (c->nfields + 1) * sizeof(yk));
  c->field_kind = grow(c->field_kind, c->nfields, c->nfields + 1u);
  c->field_keys[c->nfields] = key;
  c->field_inits[c->nfields] = member;
  c->field_kind[c->nfields++] = kind;
}
/* The key of a private name this class declares: made once per evaluation of the class. */
static yk private_key_of(yk_closure *c, yk cls, yk name) {
  for (uint32_t i = 0; i < c->npriv; i++)
    if (string_equal(str(c->priv_names[i]), str(name))) return c->priv_keys[i];
  char suffix[40];
  int len = snprintf(suffix, sizeof suffix, "@%llx", (unsigned long long)cls);
  yk_string *nm = str(name), *k = new_string(nm->len + (uint32_t)len);
  copy_units(k->u16, nm, 0, nm->len);
  for (int j = 0; j < len; j++) k->u16[nm->len + (uint32_t)j] = (uint16_t)suffix[j];
  c->priv_names = grow(c->priv_names, c->npriv * sizeof(yk), (c->npriv + 1) * sizeof(yk));
  c->priv_keys = grow(c->priv_keys, c->npriv * sizeof(yk), (c->npriv + 1) * sizeof(yk));
  c->priv_names[c->npriv] = name;
  c->priv_keys[c->npriv] = fresh_string(k);
  return c->priv_keys[c->npriv++];
}
yk yk_class_new(void *creator, yk parent, uint64_t n, const yk *kinds, const yk *names,
                const yk *statics, const yk *members) {
  if (parent != 0 && !is_closure(parent))
    type_error("Class extends value is not a constructor or null");
  if (parent != 0 && !is_error_constructor(parent)) {
    yk_closure *p = (yk_closure *)PTR(parent);
    if (!p->is_class && !p->has_this && !is_adoptable_builtin(parent) && p->code != builtin_object)
      type_error("extending this constructor is not in the runtime yet");
  }
  yk cls = 0;
  for (uint64_t i = 0; i < n; i++)
    if (((int)num(kinds[i]) & 7) == 0) cls = members[i];
  if (cls == 0)
    cls = yk_closure_new(parent != 0 ? default_derived_constructor : default_constructor, 1, 0, NULL);
  yk_closure *c = (yk_closure *)PTR(cls);
  c->is_class = 1;
  c->has_this = 1;
  c->parent = parent;
  c->outer = creator == NULL ? 0 : ((yk_closure *)creator)->class_self;
  /* Its private names first: every member's code may use any of them. A member's kind is 8 more
     when its name is private (a computed key is a value, never a private name). */
  for (uint64_t i = 0; i < n; i++)
    if (num(kinds[i]) >= 8) private_key_of(c, cls, names[i]);
  yk proto = ensure_prototype(cls);
  if (parent != 0) ((yk_object *)PTR(proto))->proto = ensure_prototype(parent);
  for (uint64_t i = 0; i < n; i++) {
    int kind = (int)num(kinds[i]) & 7;
    ((yk_closure *)PTR(members[i]))->class_self = cls;
    ((yk_closure *)PTR(members[i]))->home_static =
        kind != 0 && (statics[i] == YK_TRUE || kind == 5);
    if (kind == 0 || kind == 5) continue;
    int private = num(kinds[i]) >= 8;
    yk key = private ? private_key_of(c, cls, names[i]) : 0;
    if (kind == 4) {
      if (statics[i] == YK_TRUE) continue;
      /* An instance field: kept, in order, for each instance. */
      add_field(c, private ? 1 : 0, private ? key : to_property_key(names[i]), members[i]);
      continue;
    }
    if (private) {
      /* A private method or accessor: each instance's, or the class's own when static. */
      int pkind = kind == 1 ? 2 : kind == 2 ? 3 : 4;
      if (statics[i] == YK_TRUE) define_private(cls, pkind, key, members[i]);
      else add_field(c, (uint8_t)pkind, key, members[i]);
      continue;
    }
    yk_object *target = statics[i] == YK_TRUE ? own_props(cls) : (yk_object *)PTR(proto);
    yk name = to_property_key(names[i]);
    name_method(members[i], name, kind == 2 ? "get " : kind == 3 ? "set " : NULL);
    if (kind == 1) own_set(target, name, members[i]);
    else define_accessor(target, name, kind == 2 ? members[i] : 0, kind == 3 ? members[i] : 0);
    set_hidden(target, name, 1); /* a class's methods and accessors are not enumerable */
  }
  c->class_self = cls;
  /* The static fields and blocks run now, in order, with the class as their receiver. */
  for (uint64_t i = 0; i < n; i++) {
    int kind = (int)num(kinds[i]) & 7;
    if (!(kind == 5 || (kind == 4 && statics[i] == YK_TRUE))) continue;
    yk_closure *m = (yk_closure *)PTR(members[i]);
    yk v = m->code(m, cls, 0, NULL);
    if (kind == 4 && num(kinds[i]) >= 8) define_private(cls, 1, private_key_of(c, cls, names[i]), v);
    else if (kind == 4) own_set(own_props(cls), to_property_key(names[i]), v);
  }
  return cls;
}
yk yk_closure_class(void *closure) {
  yk cls = ((yk_closure *)closure)->class_self;
  return cls == 0 ? YK_UNDEFINED : cls;
}
/* A closure made inside a class's member knows the class too. */
yk yk_closure_inherit(yk child, void *parent) {
  ((yk_closure *)PTR(child))->class_self = ((yk_closure *)parent)->class_self;
  ((yk_closure *)PTR(child))->home_static = ((yk_closure *)parent)->home_static;
  return child;
}

/* delete obj[key]: an own property removed; an array element becomes undefined. */
yk yk_delete(yk obj, yk key) {
  if (is_nullish(obj)) type_error("Cannot convert undefined or null to object");
  if (is_proxy(obj)) return proxy_delete(obj, to_property_key(key));
  if (((is_object(obj) && (((yk_object *)PTR(obj))->accessors & INTEGRITY_SEALED)) ||
       (is_array(obj) && (arr(obj)->integrity & INTEGRITY_SEALED))) &&
      has_own(obj, to_property_key(key)))
    integrity_refused("Cannot delete property '", to_property_key(key), "' of #<Object>");
  if (is_object(obj) || is_closure(obj)) {
    if (is_closure(obj) && ((yk_closure *)PTR(obj))->props == 0) return YK_TRUE;
    yk_object *o = own_props(obj);
    yk k = to_property_key(key);
    for (uint32_t i = 0; i < o->len; i++)
      if (key_equal(o->keys[i], k)) {
        memmove(o->keys + i, o->keys + i + 1, (size_t)(o->len - i - 1) * sizeof(yk));
        memmove(o->values + i, o->values + i + 1, (size_t)(o->len - i - 1) * sizeof(yk));
        o->len--;
        if (o->more != NULL) o->more->index = NULL; /* positions moved: made again when next needed */
        set_hidden(o, k, 0);
        break;
      }
  } else if (is_array(obj)) {
    int64_t i = index_of_key(key);
    if (i >= 0 && i < arr(obj)->len) arr(obj)->items[i] = YK_UNDEFINED, array_mark_hole(arr(obj), (uint32_t)i, 1);
  }
  return YK_TRUE;
}
yk yk_delete_named(yk obj, const char *name, uint64_t n) { return yk_delete(obj, yk_string_utf8(name, n)); }

/* An object literal whose keys the lowering knows are distinct strings: its arrays filled at once. */
yk yk_object_of_distinct(uint64_t n, const yk *keys, const yk *values) {
  /* One block: the object, then its keys, then its values (a later key past cap grows them apart). */
  uint32_t cap = n < 4 ? 4 : (uint32_t)n;
  size_t bytes = sizeof(yk_object) + (size_t)cap * 2 * sizeof(yk);
  yk_object *o = alloc(bytes);
  cap = (uint32_t)((alloc_room(bytes) - sizeof(yk_object)) / (2 * sizeof(yk)));
  o->keys = (yk *)(o + 1);
  o->values = o->keys + cap;
  memcpy(o->keys, keys, (size_t)n * sizeof(yk));
  memcpy(o->values, values, (size_t)n * sizeof(yk));
  o->len = (uint32_t)n;
  for (uint64_t i = 0; i < n; i++) note_digit_key(o, keys[i]);
  o->cap = cap;
  return BOX(T_OBJECT, o);
}
/* An empty plain object with room for cap keys (as many more as its block has room for), its keys
   and values after it in the same block. */
static yk_object *object_sized(uint32_t cap) {
  size_t bytes = sizeof(yk_object) + (size_t)cap * 2 * sizeof(yk);
  yk_object *o = alloc(bytes);
  cap = (uint32_t)((alloc_room(bytes) - sizeof(yk_object)) / (2 * sizeof(yk)));
  o->keys = (yk *)(o + 1);
  o->values = o->keys + cap;
  o->cap = cap;
  return o;
}
/* An object literal: its keys (by ToPropertyKey) and values, in source order. */
yk yk_object_of(uint64_t n, const yk *keys, const yk *values) {
  yk_object *o = object_sized(n < 4 ? 4 : (uint32_t)n);
  for (uint64_t i = 0; i < n; i++) own_set(o, to_property_key(keys[i]), values[i]);
  return BOX(T_OBJECT, o);
}

/* An error's type: 1 Error, then TypeError … AggregateError (its intrinsic prototype I_ERROR + type - 1). */
static int32_t error_type(const char *name) {
  static const char *const names[] = {"Error", "TypeError", "RangeError", "SyntaxError", "EvalError",
                                      "ReferenceError", "URIError", "AggregateError"};
  for (int32_t i = 0; i < 8; i++)
    if (strcmp(names[i], name) == 0) return i + 1;
  return 1;
}
/* An error's stack: its header and the program's frames below the caller (or what a program's
   Error.prepareStackTrace makes of them), as V8's (defined with the coroutines, whose stacks it walks). */
static yk stack_of(yk error, yk header);
/* A native error (ECMA-262 20.5): its prototype its type's, and its message an own property, not
   enumerable (none when the message is undefined); name is the prototype's. */
static yk make_error_of(const char *name, yk message, int has_message) {
  yk e = yk_object_of(0, NULL, NULL);
  yk_object *o = (yk_object *)PTR(e);
  o->error = error_type(name);
  /* Its stack (an own property before its message, as V8's): its header and the program's frames. */
  yk n = ascii(name), m = has_message ? message : ascii("");
  yk header = str(m)->len == 0 ? n : concat(str(concat(str(n), str(ascii(": ")))), str(m));
  own_set(o, ascii("stack"), header);
  set_hidden(o, ascii("stack"), 1);
  if (has_message) {
    own_set(o, ascii("message"), message);
    set_hidden(o, ascii("message"), 1);
  }
  own_set(o, ascii("stack"), stack_of(e, header));
  return e;
}
static yk make_error(const char *name, yk message) { return make_error_of(name, message, 1); }

/* --- exceptions: a stack of handlers, unwound by longjmp --- */

typedef struct handler {
  jmp_buf env;
  struct handler *prev;
} handler;
static handler *handlers = NULL;
static yk thrown;

_Noreturn void yk_throw(yk v) {
  if (handlers == NULL) {
    yk_string *s = str(to_string(v));
    fputs("Uncaught ", stderr);
    for (uint32_t i = 0; i < s->len; i++) fputc(UNIT(s, i) < 0x80 ? (int)UNIT(s, i) : '?', stderr);
    fputc('\n', stderr);
    /* A program's uncaught exception exits 1, as Node's; the test harnesses see 70. */
    fflush(stdout);
    exit(program_mode ? 1 : 70);
  }
  thrown = v;
  longjmp(handlers->env, 1);
}

static void type_error(const char *what) { yk_throw(make_error("TypeError", ascii(what))); }

/* Calls f; 1 when it threw, with what it threw in *result, else 0 with its result. */
static int protected_call(yk f, uint64_t argc, const yk *argv, yk *result) {
  handler h;
  h.prev = handlers;
  handlers = &h;
  if (setjmp(h.env) == 0) {
    yk r = call_value(f, YK_UNDEFINED, argc, argv);
    handlers = h.prev;
    *result = r;
    return 0;
  }
  handlers = h.prev;
  *result = thrown;
  return 1;
}

/* obj[key] = value. The graph's write yields the object, as written. */
/* A write the integrity of an object refuses (strict code's TypeError, V8's message): to a frozen
   object's property, or a new one on an object that is not extensible. */
static _Noreturn void integrity_refused(const char *a, yk k, const char *b) {
  yk m = concat(str(concat(str(ascii(a)), str(to_string(is_symbol(k) ? symbol_descriptive(k) : k)))), str(ascii(b)));
  yk_throw(make_error("TypeError", m));
}
static void integrity_check_write(yk obj, yk_object *o, yk k) {
  (void)obj;
  yk slot;
  int own = own_get(o, k, &slot);
  if (own && !is_accessor(slot) &&
      ((o->accessors & INTEGRITY_FROZEN) || ((o->accessors & INTEGRITY_READONLY) && is_readonly(o, k))))
    integrity_refused("Cannot assign to read only property '", k, "' of object '#<Object>'");
  if (!own && (o->accessors & INTEGRITY_NOEXT)) integrity_refused("Cannot add property ", k, ", object is not extensible");
}
static void array_integrity_check(yk_array *a, yk key) {
  int64_t i = is_symbol(key) ? -1 : index_of_key(key);
  int own = i >= 0 && i < a->len && !array_hole(a, (uint32_t)i);
  if ((own || i < 0) && ((a->integrity & INTEGRITY_FROZEN) && own ||
                         ((a->integrity & INTEGRITY_READONLY) && a->props != 0 &&
                          is_readonly((yk_object *)PTR(a->props), to_property_key(key)))))
    integrity_refused("Cannot assign to read only property '", to_string(is_symbol(key) ? symbol_descriptive(key) : key),
                      "' of object '[object Array]'");
  if (i >= 0 && !own && (a->integrity & INTEGRITY_NOEXT))
    integrity_refused("Cannot add property ", to_string(key), ", object is not extensible");
}
yk yk_set(yk obj, yk key, yk value) {
  if (is_proxy(obj)) {
    proxy_set(obj, to_property_key(key), value, obj);
    return obj;
  }
  if (is_object(obj) && ((yk_object *)PTR(obj))->kind == 7 && buffer_set(obj, key, value)) return obj;
  if (is_object(obj) && is_string(key)) {
    /* An own data property of a plain object: written at once (a setter is the chain's only when
       the object has no own property of the name). */
    yk_object *o = (yk_object *)PTR(obj);
    if (o->kind == 0 && !(o->accessors & (INTEGRITY_FROZEN | INTEGRITY_READONLY))) {
      uint32_t n = o->len < 32 ? o->len : 32;
      for (uint32_t i = 0; i < n; i++)
        if (o->keys[i] == key) {
          if (TAG(o->values[i]) == T_INTERNAL) break;
          o->values[i] = value;
          return obj;
        }
    }
  }
  if (is_object(obj) || is_closure(obj)) {
    yk k = to_property_key(key), slot;
    /* No object along the chain has an accessor: the property is the object's own, with no
       lookup along it. */
    if (is_object(obj) && (((yk_object *)PTR(obj))->accessors & (INTEGRITY_NOEXT | INTEGRITY_FROZEN | INTEGRITY_READONLY)))
      integrity_check_write(obj, own_props(obj), k);
    if (is_closure(obj) && ((yk_closure *)PTR(obj))->props != 0 &&
        (((yk_object *)PTR(((yk_closure *)PTR(obj))->props))->accessors & INTEGRITY_READONLY) &&
        is_readonly((yk_object *)PTR(((yk_closure *)PTR(obj))->props), k))
      integrity_refused("Cannot assign to read only property '", k, "' of function");
    if (is_object(obj)) {
      yk v = obj;
      while (v != 0 && is_object(v) && !(((yk_object *)PTR(v))->accessors & 1)) v = ((yk_object *)PTR(v))->proto;
      if (v == 0 || !is_object(v)) {
        own_set((yk_object *)PTR(obj), k, value);
        return obj;
      }
    }
    /* A setter along the chain is called; otherwise the property is the object's own. */
    if (chain_get(obj, k, &slot) && is_accessor(slot)) {
      yk setter = ((yk_accessor *)PTR(slot))->set;
      if (setter == 0) type_error("Cannot set a property that has only a getter");
      call_value(setter, obj, 1, &value);
      return obj;
    }
    own_set(own_props(obj), k, value);
    return obj;
  }
  if (is_array(obj)) {
    yk_array *a = arr(obj);
    if (a->integrity & (INTEGRITY_NOEXT | INTEGRITY_FROZEN | INTEGRITY_READONLY)) array_integrity_check(a, key);
    int64_t i = is_symbol(key) ? -1 : index_of_key(key);
    if (i < 0) {
      if (!is_symbol(key) && key_is(to_string(key), "length")) {
        double n = to_number(value);
        if (n < 0 || n != floor(n) || n > 4294967295.0) yk_throw(make_error("RangeError", ascii("Invalid array length")));
        uint32_t was = a->len;
        while (a->len < n) push(a, YK_UNDEFINED);
        a->len = (uint32_t)n;
        for (uint32_t j = was; j < a->len; j++) array_mark_hole(a, j, 1);
        return obj;
      }
      if (a->props == 0) a->props = yk_object_of(0, NULL, NULL);
      own_set((yk_object *)PTR(a->props), to_property_key(key), value);
      return obj;
    }
    uint32_t was = a->len;
    while (a->len <= i) push(a, YK_UNDEFINED);
    for (uint32_t j = was; j < (uint32_t)i; j++) array_mark_hole(a, j, 1);
    if (a->holes != NULL) array_mark_hole(a, (uint32_t)i, 0);
    a->items[i] = value;
    return obj;
  }
  /* V8's messages: of undefined or null, "Cannot set properties of undefined (setting 'k')"; of
     another primitive (strict code), "Cannot create property 'k' on string 'v'". */
#define CAT(a, b) concat(str(a), str(b))
  yk k = to_string(is_symbol(key) ? symbol_descriptive(key) : key), msg;
  if (is_nullish(obj))
    msg = CAT(CAT(ascii(obj == YK_NULL ? "Cannot set properties of null (setting '" : "Cannot set properties of undefined (setting '"), k), ascii("')"));
  else {
    yk v = CAT(CAT(ascii("'"), is_symbol(obj) ? symbol_descriptive(obj) : to_string(obj)), ascii("'"));
    msg = CAT(CAT(CAT(CAT(CAT(ascii("Cannot create property '"), k), ascii("' on ")), yk_typeof(obj)), ascii(" ")), v);
  }
#undef CAT
  yk_throw(make_error("TypeError", msg));
  return obj;
}

/* A named write with its site's cache (#1370): an own data property of a plain object (where the
   site last found its key, else by a scan) written at once, with no walk of the chain for a setter
   (one is the chain's only when the object has no own property of the name); else yk_set's. */
yk yk_set_ic(yk obj, yk key, yk value, uint32_t *site) {
  if (is_object(obj)) {
    yk_object *o = (yk_object *)PTR(obj);
    if (o->kind == 0 && !(o->accessors & (INTEGRITY_FROZEN | INTEGRITY_READONLY))) {
      uint32_t i = *site;
      if (!(i < o->len && o->keys[i] == key)) {
        uint32_t n = o->len < 32 ? o->len : 32;
        for (i = 0; i < n && o->keys[i] != key; i++) {
        }
        if (i == n) return yk_set(obj, key, value);
        *site = i;
      }
      if (TAG(o->values[i]) != T_INTERNAL) {
        o->values[i] = value;
        return obj;
      }
    }
  }
  return yk_set(obj, key, value);
}
yk yk_set_named(yk obj, const char *name, uint64_t n, yk value) {
  return yk_set(obj, interned(name, n), value);
}


/* --- the intrinsics (#1331): the built-ins' prototypes as objects ---
 *
 * Each of Object, Function, Array, String, Number, Boolean, Symbol, BigInt, Map, Set, Promise, RegExp
 * and Error has a prototype object (made on first use) whose methods are thunks: functions that call
 * the runtime's own implementation of the method on their receiver; its getters likewise. A property
 * a value does not have along its own chain is looked up in its type's intrinsic prototype, so a
 * built-in's methods are values (`[].join`, `f.call`), reflected on as Node's primordials do. Every
 * intrinsic prototype but Object.prototype inherits from it; Object.prototype's prototype is null.
 */
enum { I_OBJECT, I_FUNCTION, I_ARRAY, I_STRING, I_NUMBER, I_BOOLEAN, I_SYMBOL, I_BIGINT, I_MAP, I_SET,
       I_PROMISE, I_REGEXP, I_ERROR, I_TYPE_ERROR, I_RANGE_ERROR, I_SYNTAX_ERROR, I_EVAL_ERROR,
       I_REFERENCE_ERROR, I_URI_ERROR, I_AGGREGATE_ERROR, I_WEAKMAP, I_WEAKSET, I_WEAKREF, I_FINREG, I_DATE, I_ITERATOR,
       I_ARRAY_ITERATOR, I_STRING_ITERATOR, I_MAP_ITERATOR, I_SET_ITERATOR, I_GENERATOR, I_ASYNC_ITERATOR,
       I_ASYNC_GENERATOR, I_ASYNC_FUNCTION, I_GENERATOR_FUNCTION, I_ASYNC_GENERATOR_FUNCTION,
       I_TYPED_ARRAY, I_ARRAY_BUFFER, I_DATA_VIEW, I_TA_BASE, N_INTRINSIC = I_TA_BASE + 11 };
static const struct {
  const char *name;
  const char *const *methods;
  const char *const *getters;
} intrinsic_table[N_INTRINSIC] = {
  {"Object", (const char *const[]){"hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable", "toString", "valueOf", "toLocaleString", NULL}, (const char *const[]){NULL}},
  {"Function", (const char *const[]){"apply", "bind", "call", "toString", NULL}, (const char *const[]){NULL}},
  {"Array", (const char *const[]){"at", "concat", "copyWithin", "fill", "find", "findIndex", "findLast", "findLastIndex", "lastIndexOf", "pop", "push", "reverse", "shift", "unshift", "slice", "sort", "splice", "includes", "indexOf", "join", "keys", "entries", "values", "forEach", "filter", "flat", "flatMap", "map", "every", "some", "reduce", "reduceRight", "toReversed", "toSorted", "toSpliced", "with", "toLocaleString", "toString", NULL}, (const char *const[]){NULL}},
  {"String", (const char *const[]){"anchor", "at", "big", "blink", "bold", "charAt", "charCodeAt", "codePointAt", "concat", "endsWith", "fontcolor", "fontsize", "fixed", "includes", "indexOf", "isWellFormed", "italics", "lastIndexOf", "link", "localeCompare", "match", "matchAll", "normalize", "padEnd", "padStart", "repeat", "replace", "replaceAll", "search", "slice", "small", "split", "strike", "sub", "substr", "substring", "sup", "startsWith", "toString", "toWellFormed", "trim", "trimStart", "trimLeft", "trimEnd", "trimRight", "toLocaleLowerCase", "toLocaleUpperCase", "toLowerCase", "toUpperCase", "valueOf", NULL}, (const char *const[]){NULL}},
  {"Number", (const char *const[]){"toExponential", "toFixed", "toPrecision", "toString", "valueOf", "toLocaleString", NULL}, (const char *const[]){NULL}},
  {"Boolean", (const char *const[]){"toString", "valueOf", NULL}, (const char *const[]){NULL}},
  {"Symbol", (const char *const[]){"toString", "valueOf", NULL}, (const char *const[]){"description", NULL}},
  {"BigInt", (const char *const[]){"toLocaleString", "toString", "valueOf", NULL}, (const char *const[]){NULL}},
  {"Map", (const char *const[]){"get", "set", "has", "delete", "clear", "entries", "forEach", "keys", "values", NULL}, (const char *const[]){"size", NULL}},
  {"Set", (const char *const[]){"has", "add", "delete", "clear", "entries", "forEach", "values", "keys", "union", "intersection", "difference", "symmetricDifference", "isSubsetOf", "isSupersetOf", "isDisjointFrom", NULL}, (const char *const[]){"size", NULL}},
  {"Promise", (const char *const[]){"then", "catch", "finally", NULL}, (const char *const[]){NULL}},
  {"RegExp", (const char *const[]){"exec", "compile", "toString", "test", NULL}, (const char *const[]){"dotAll", "flags", "global", "hasIndices", "ignoreCase", "multiline", "source", "sticky", "unicode", "unicodeSets", NULL}},
  {"Error", (const char *const[]){"toString", NULL}, (const char *const[]){NULL}},
  {"TypeError", (const char *const[]){NULL}, (const char *const[]){NULL}},
  {"RangeError", (const char *const[]){NULL}, (const char *const[]){NULL}},
  {"SyntaxError", (const char *const[]){NULL}, (const char *const[]){NULL}},
  {"EvalError", (const char *const[]){NULL}, (const char *const[]){NULL}},
  {"ReferenceError", (const char *const[]){NULL}, (const char *const[]){NULL}},
  {"URIError", (const char *const[]){NULL}, (const char *const[]){NULL}},
  {"AggregateError", (const char *const[]){NULL}, (const char *const[]){NULL}},
  {"WeakMap", (const char *const[]){"delete", "get", "set", "has", NULL}, (const char *const[]){NULL}},
  {"WeakSet", (const char *const[]){"delete", "has", "add", NULL}, (const char *const[]){NULL}},
  {"WeakRef", (const char *const[]){"deref", NULL}, (const char *const[]){NULL}},
  {"FinalizationRegistry", (const char *const[]){"register", "unregister", NULL}, (const char *const[]){NULL}},
  {"Date", (const char *const[]){"toString", "toDateString", "toTimeString", "toISOString", "toUTCString", "toGMTString", "getDate", "setDate", "getDay", "getFullYear", "setFullYear", "getHours", "setHours", "getMilliseconds", "setMilliseconds", "getMinutes", "setMinutes", "getMonth", "setMonth", "getSeconds", "setSeconds", "getTime", "setTime", "getTimezoneOffset", "getUTCDate", "setUTCDate", "getUTCDay", "getUTCFullYear", "setUTCFullYear", "getUTCHours", "setUTCHours", "getUTCMilliseconds", "setUTCMilliseconds", "getUTCMinutes", "setUTCMinutes", "getUTCMonth", "setUTCMonth", "getUTCSeconds", "setUTCSeconds", "valueOf", "getYear", "setYear", "toJSON", "toLocaleString", "toLocaleDateString", "toLocaleTimeString", NULL}, (const char *const[]){NULL}},
  {"Iterator", (const char *const[]){NULL}, (const char *const[]){NULL}},
  {"Array Iterator", (const char *const[]){"next", NULL}, (const char *const[]){NULL}},
  {"String Iterator", (const char *const[]){"next", NULL}, (const char *const[]){NULL}},
  {"Map Iterator", (const char *const[]){"next", NULL}, (const char *const[]){NULL}},
  {"Set Iterator", (const char *const[]){"next", NULL}, (const char *const[]){NULL}},
  {"Generator", (const char *const[]){"next", "return", "throw", NULL}, (const char *const[]){NULL}},
  {"AsyncIterator", (const char *const[]){NULL}, (const char *const[]){NULL}},
  {"AsyncGenerator", (const char *const[]){"next", "return", "throw", NULL}, (const char *const[]){NULL}},
  {"AsyncFunction", (const char *const[]){NULL}, (const char *const[]){NULL}},
  {"GeneratorFunction", (const char *const[]){NULL}, (const char *const[]){NULL}},
  {"AsyncGeneratorFunction", (const char *const[]){NULL}, (const char *const[]){NULL}},
  {"TypedArray", (const char *const[]){"entries", "keys", "values", "at", "copyWithin", "every", "fill", "filter", "find", "findIndex", "findLast", "findLastIndex", "forEach", "includes", "indexOf", "join", "lastIndexOf", "map", "reverse", "reduce", "reduceRight", "set", "slice", "some", "sort", "subarray", "toReversed", "toSorted", "with", "toLocaleString", "toString", NULL}, (const char *const[]){"buffer", "byteLength", "byteOffset", "length", NULL}},
  {"ArrayBuffer", (const char *const[]){"slice", "resize", "transfer", "transferToFixedLength", NULL}, (const char *const[]){"byteLength", "maxByteLength", "resizable", "detached", NULL}},
  {"DataView", (const char *const[]){"getInt8", "setInt8", "getUint8", "setUint8", "getInt16", "setInt16", "getUint16", "setUint16", "getInt32", "setInt32", "getUint32", "setUint32", "getFloat32", "setFloat32", "getFloat64", "setFloat64", "getBigInt64", "setBigInt64", "getBigUint64", "setBigUint64", NULL}, (const char *const[]){"buffer", "byteLength", "byteOffset", NULL}},
  {"Int8Array", (const char *const[]){NULL}, (const char *const[]){NULL}},
  {"Uint8Array", (const char *const[]){NULL}, (const char *const[]){NULL}},
  {"Uint8ClampedArray", (const char *const[]){NULL}, (const char *const[]){NULL}},
  {"Int16Array", (const char *const[]){NULL}, (const char *const[]){NULL}},
  {"Uint16Array", (const char *const[]){NULL}, (const char *const[]){NULL}},
  {"Int32Array", (const char *const[]){NULL}, (const char *const[]){NULL}},
  {"Uint32Array", (const char *const[]){NULL}, (const char *const[]){NULL}},
  {"Float32Array", (const char *const[]){NULL}, (const char *const[]){NULL}},
  {"Float64Array", (const char *const[]){NULL}, (const char *const[]){NULL}},
  {"BigInt64Array", (const char *const[]){NULL}, (const char *const[]){NULL}},
  {"BigUint64Array", (const char *const[]){NULL}, (const char *const[]){NULL}},
};
static yk intrinsic_protos[N_INTRINSIC];
#include "lengths.h"
/* A built-in method's length (Node's), or 0 when the table has none. */
static int method_length(const char *proto, const char *name) {
  for (size_t i = 0; i < sizeof method_lengths / sizeof method_lengths[0]; i++)
    if (strcmp(method_lengths[i].proto, proto) == 0 && strcmp(method_lengths[i].name, name) == 0)
      return method_lengths[i].length;
  return 0;
}
static int view_type(yk v);
static yk intrinsic_proto(int which);
static yk typed_array_constructor(void);
static yk prototype_of(yk v);
static uint32_t ta_bytes(int type);
static const char *ta_name(int type);
/* An array, string, Map or Set iterator (object kind 13; ECMA-262 23.1.5, 22.1.5, 24.1.5, 24.2.6). */
typedef struct {
  yk src;       /* what it iterates: an array or array-like, a string, a Map, a Set; 0 when done */
  uint32_t i;   /* the next index (a string's: the next code unit) */
  int32_t mode; /* 0 keys, 1 values, 2 entries */
  int32_t type; /* 0 array, 1 string, 2 Map, 3 Set */
} builtin_iter;
static yk builtin_iter_new(yk src, int mode, int type) {
  yk r = yk_object_of(0, NULL, NULL);
  yk_object *o = (yk_object *)PTR(r);
  builtin_iter *b = alloc(sizeof(builtin_iter));
  b->src = src, b->i = 0, b->mode = mode, b->type = type;
  o->kind = 13;
  o->ext = b;
  return r;
}
static int is_builtin_iter(yk v) { return is_object(v) && ((yk_object *)PTR(v))->kind == 13; }
/* The iterator's next value, or 0 when it is done (and stays done). */
static int builtin_iter_step(yk v, yk *out) {
  builtin_iter *b = ((yk_object *)PTR(v))->ext;
  if (b->src == 0) return 0;
  uint32_t i = b->i;
  if (b->type == 1) {
    yk_string *s = str(b->src);
    if (i >= s->len) return b->src = 0, 0;
    uint32_t n = UNIT(s, i) >= 0xD800 && UNIT(s, i) <= 0xDBFF && i + 1 < s->len && UNIT(s, i + 1) >= 0xDC00 &&
                 UNIT(s, i + 1) <= 0xDFFF ? 2 : 1;
    yk_string *c = new_string(n);
    copy_units(c->u16, s, i, n);
    b->i += n;
    return *out = BOX(T_STRING, c), 1;
  }
  if (b->type >= 2) {
    yk_array *e = MORE(((yk_object *)PTR(b->src)))->entries;
    if (i >= e->len) return b->src = 0, 0;
    b->i++;
    yk item = e->items[i];
    if (b->type == 3) {
      yk pair[2] = {item, item};
      return *out = b->mode == 2 ? yk_array_of(2, pair) : item, 1;
    }
    return *out = b->mode == 2 ? yk_array_of(2, arr(item)->items) : arr(item)->items[b->mode == 0 ? 0 : 1], 1;
  }
  double len = is_array(b->src) ? arr(b->src)->len : to_number(yk_get(b->src, ascii("length")));
  if (!(i < len)) return b->src = 0, 0;
  b->i++;
  yk value = b->mode == 0 ? YK_UNDEFINED
             : is_array(b->src) ? arr(b->src)->items[i] : yk_get(b->src, to_string(yk_number(i)));
  if (b->mode == 0) return *out = yk_number(i), 1;
  if (b->mode == 1) return *out = value, 1;
  yk pair[2] = {yk_number(i), value};
  return *out = yk_array_of(2, pair), 1;
}
static yk iter_result(yk value, int done);
static yk method_thunk_code(void *c, yk self, uint64_t argc, const yk *argv) {
  yk key = ((yk_closure *)c)->captures[0];
  int which = (int)num(((yk_closure *)c)->captures[1]);
  /* %IteratorPrototype%[Symbol.iterator], %AsyncIteratorPrototype%[Symbol.asyncIterator]: this. */
  if (which == I_ITERATOR || which == I_ASYNC_ITERATOR) return self;
  /* Symbol.prototype[Symbol.toPrimitive]: thisSymbolValue. */
  if (which == I_SYMBOL && key == well_known_symbol(10)) {
    if (!is_symbol(self)) type_error("Symbol.prototype [ @@toPrimitive ] requires that 'this' be a Symbol");
    return self;
  }
  /* Function.prototype[Symbol.hasInstance]: OrdinaryHasInstance (its prototype along the value's chain). */
  if (which == I_FUNCTION && key == well_known_symbol(1)) {
    yk v = argc > 0 ? argv[0] : YK_UNDEFINED;
    if (!is_closure(self) || !(is_object(v) || is_closure(v) || is_array(v))) return YK_FALSE;
    yk proto = yk_get(self, ascii("prototype"));
    if (!is_object(proto)) type_error("Function has non-object prototype in instanceof check");
    for (yk p = prototype_of(v); is_object(p); p = prototype_of(p))
      if (p == proto) return YK_TRUE;
    return YK_FALSE;
  }
  /* RegExp.prototype[Symbol.replace] and its kin: the string method with this RegExp. */
  if (which == I_REGEXP && is_symbol(key))
    for (int w = 4; w <= 9; w++)
      if (key == well_known_symbol(w)) {
        yk subject = to_string(argc > 0 ? argv[0] : YK_UNDEFINED);
        yk args[3] = {self, argc > 1 ? argv[1] : YK_UNDEFINED, argc > 2 ? argv[2] : YK_UNDEFINED};
        return call_method_key(subject, ascii(well_known_names[w]), argc > 1 ? (argc > 2 ? 3 : 2) : 1, args);
      }
  /* String.prototype[Symbol.iterator] on any value (String.prototype itself among them): its string's. */
  if (which == I_STRING && key == symbol_iterator() && !is_string(self)) {
    if (is_nullish(self)) type_error("String.prototype[Symbol.iterator] called on null or undefined");
    return builtin_iter_new(self == intrinsic_proto(I_STRING) ? ascii("") : to_string(self), 1, 1);
  }
  /* Array.prototype's iterators on any array-like. */
  if (which == I_ARRAY && !is_array(self) && !is_object(self) && !is_closure(self) && is_nullish(self))
    type_error("Cannot convert undefined or null to object");
  if (which == I_ARRAY && !is_array(self) && (key_is(key, "keys") || key_is(key, "values") || key_is(key, "entries") ||
                                             key == symbol_iterator()))
    return builtin_iter_new(self, key_is(key, "keys") ? 0 : key_is(key, "entries") ? 2 : 1, 0);
  if (is_object(self) && (((yk_object *)PTR(self))->kind == 1 || ((yk_object *)PTR(self))->kind == 2)) {
    /* Map.prototype.set and the like on a Map: its own semantics, not a subclass's override. */
    yk out;
    if (collection_method((yk_object *)PTR(self), self, ((yk_closure *)c)->captures[0], argc, argv, &out)) return out;
  }
  if (is_object(self) && ((yk_object *)PTR(self))->kind >= 6 && ((yk_object *)PTR(self))->kind <= 8) {
    /* TypedArray.prototype.slice and the like on a Buffer: the built-in's, not Buffer's own. */
    yk out;
    if (buffer_method(self, ((yk_closure *)c)->captures[0], argc, argv, &out)) return out;
  }
  return call_method_key(self, ((yk_closure *)c)->captures[0], argc, argv);
}
/* Object.prototype's own methods: its semantics on any receiver (not the receiver's type's). */
static yk object_thunk_code(void *c, yk self, uint64_t argc, const yk *argv) {
  yk key = ((yk_closure *)c)->captures[0];
  yk arg0 = argc > 0 ? argv[0] : YK_UNDEFINED;
  if (key_is(key, "toString")) return object_to_string(self);
  if (key_is(key, "toLocaleString")) return call_method_key(self, ascii("toString"), 0, NULL);
  if (key_is(key, "valueOf")) return self;
  if (key_is(key, "hasOwnProperty") || key_is(key, "propertyIsEnumerable")) return yk_bool(has_own(self, arg0));
  return call_method_key(self, key, argc, argv);
}
static yk native_getter(yk self, yk key);
static yk getter_thunk_code(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)argc, (void)argv;
  return native_getter(self, ((yk_closure *)c)->captures[0]);
}
static yk intrinsic_proto(int which) {
  if (intrinsic_protos[which] != 0) return intrinsic_protos[which];
  yk p = yk_object_of(0, NULL, NULL);
  intrinsic_protos[which] = p;
  if (which == I_FUNCTION) function_prototype_made = p;
  yk_object *o = (yk_object *)PTR(p);
  o->proto = which == I_OBJECT                ? YK_NULL
             : which > I_ERROR && which <= I_AGGREGATE_ERROR ? intrinsic_proto(I_ERROR)
             : which >= I_TA_BASE             ? intrinsic_proto(I_TYPED_ARRAY)
             : which >= I_TYPED_ARRAY         ? intrinsic_proto(I_OBJECT)
             : which == I_ASYNC_GENERATOR     ? intrinsic_proto(I_ASYNC_ITERATOR)
             : which == I_ASYNC_ITERATOR      ? intrinsic_proto(I_OBJECT)
             : which >= I_ASYNC_FUNCTION      ? intrinsic_proto(I_FUNCTION)
             : which > I_ITERATOR             ? intrinsic_proto(I_ITERATOR)
                                              : intrinsic_proto(I_OBJECT);
  for (const char *const *m = intrinsic_table[which].methods; *m != NULL; m++) {
    /* The program's names are interned (yk_key_of): the same string, found by pointer (#2081). */
    yk key = interned(*m, strlen(*m));
    yk caps[2] = {key, yk_number(which)};
    yk f = named(yk_closure_new(which == I_OBJECT ? object_thunk_code : method_thunk_code, 1, 2, caps), key);
    ((yk_closure *)PTR(f))->flen = method_length(intrinsic_table[which].name, *m);
    own_set(o, key, f);
  }
  for (const char *const *g = intrinsic_table[which].getters; *g != NULL; g++) {
    yk key = ascii(*g);
    define_accessor(o, key, yk_closure_new(getter_thunk_code, 1, 1, &key), 0);
  }
  /* Error.prototype and each NativeError's: its name and an empty message, not enumerable. */
  if (which >= I_ERROR && which <= I_AGGREGATE_ERROR) {
    own_set(o, ascii("name"), ascii(intrinsic_table[which].name));
    own_set(o, ascii("message"), ascii(""));
    set_hidden(o, ascii("name"), 1);
    set_hidden(o, ascii("message"), 1);
  }
  /* The iterator method each iterable type has. */
  if (which == I_ARRAY || which == I_SET) own_set(o, symbol_iterator(), yk_get(p, ascii("values")));
  if (which == I_MAP) own_set(o, symbol_iterator(), yk_get(p, ascii("entries")));
  if ((which > I_ITERATOR && which != I_ASYNC_ITERATOR && which != I_TYPED_ARRAY && which < I_TA_BASE) || (which >= I_MAP && which <= I_PROMISE) || (which >= I_WEAKMAP && which <= I_FINREG) ||
      which == I_SYMBOL || which == I_BIGINT)
    own_set(o, well_known_symbol(11), ascii(intrinsic_table[which].name));
  if (which == I_TYPED_ARRAY) {
    /* %TypedArray.prototype%: [Symbol.iterator] is values; [Symbol.toStringTag] a getter (the type's
       name on a typed array, undefined on anything else). */
    own_set(o, symbol_iterator(), yk_get(p, ascii("values")));
    yk tag = well_known_symbol(11);
    define_accessor(o, tag, yk_closure_new(getter_thunk_code, 1, 1, &tag), 0);
  }
  if (which >= I_TA_BASE) own_set(o, ascii("BYTES_PER_ELEMENT"), yk_number(ta_bytes(which - I_TA_BASE)));
  if (which == I_GENERATOR_FUNCTION || which == I_ASYNC_GENERATOR_FUNCTION) {
    /* %GeneratorFunction.prototype%.prototype: %GeneratorPrototype%, whose constructor it is. */
    yk g = intrinsic_proto(which == I_GENERATOR_FUNCTION ? I_GENERATOR : I_ASYNC_GENERATOR);
    own_set(o, ascii("prototype"), g);
    own_set((yk_object *)PTR(g), ascii("constructor"), p);
  }
  if (which == I_SYMBOL) {
    yk key = well_known_symbol(10), caps[2] = {key, yk_number(which)};
    own_set(o, key, named(yk_closure_new(method_thunk_code, 1, 2, caps), ascii("[Symbol.toPrimitive]")));
  }
  if (which == I_FUNCTION) {
    yk key = well_known_symbol(1), caps[2] = {key, yk_number(which)};
    own_set(o, key, named(yk_closure_new(method_thunk_code, 1, 2, caps), ascii("[Symbol.hasInstance]")));
  }
  if (which == I_REGEXP)
    for (int w = 4; w <= 9; w++) {
      if (w == 8) continue; /* species is a constructor's */
      yk key = well_known_symbol(w), caps[2] = {key, yk_number(which)};
      char nm[32];
      snprintf(nm, sizeof nm, "[Symbol.%s]", well_known_names[w]);
      own_set(o, key, named(yk_closure_new(method_thunk_code, 1, 2, caps), ascii(nm)));
    }
  if (which == I_ASYNC_ITERATOR) {
    yk key = symbol_async_iterator();
    yk caps[2] = {key, yk_number(which)};
    own_set(o, key, named(yk_closure_new(method_thunk_code, 1, 2, caps), ascii("[Symbol.asyncIterator]")));
  }
  if (which == I_STRING || which == I_ITERATOR) {
    yk key = symbol_iterator();
    yk caps[2] = {key, yk_number(which)};
    own_set(o, key, named(yk_closure_new(method_thunk_code, 1, 2, caps), ascii("[Symbol.iterator]")));
  }
  /* Its constructor, made now (#1958: validator reads `"a".constructor.name` with `String` never
     named): a prototype a value has before its global is read has its `constructor` all the same.
     The global sets it, as each global sets its prototype's. */
  if (which <= I_DATE || which == I_ARRAY_BUFFER || which == I_DATA_VIEW || which >= I_TA_BASE)
    yk_global(intrinsic_table[which].name, strlen(intrinsic_table[which].name));
  else if (which == I_TYPED_ARRAY)
    typed_array_constructor();
  return p;
}
/* A function's intrinsic prototype: %AsyncFunction.prototype%, %GeneratorFunction.prototype%,
   %AsyncGeneratorFunction.prototype%, or Function.prototype. */
static yk closure_proto(yk_closure *c) {
  return intrinsic_proto(c->mode == 1 ? I_ASYNC_FUNCTION : c->mode == 2 ? I_GENERATOR_FUNCTION
                         : c->mode == 3 ? I_ASYNC_GENERATOR_FUNCTION : I_FUNCTION);
}
static yk generator_proto(int async) { return intrinsic_proto(async ? I_ASYNC_GENERATOR : I_GENERATOR); }
/* The intrinsic prototype a value's own chain ends in, or 0 (an object whose chain ends in null). */
static yk tail_proto(yk v) {
  if (is_object(v)) {
    yk x = v;
    while (is_object(((yk_object *)PTR(x))->proto)) x = ((yk_object *)PTR(x))->proto;
    yk_object *o = (yk_object *)PTR(x);
    if (o->proto == YK_NULL) return 0;
    switch (o->kind) {
    case 1: return intrinsic_proto(I_MAP);
    case 2: return intrinsic_proto(I_SET);
    case 3: return intrinsic_proto(I_REGEXP);
    case 4: return intrinsic_proto(I_PROMISE);
    case 10: return intrinsic_proto(I_DATE);
    case 11: return intrinsic_proto(I_WEAKREF);
    case 12: return intrinsic_proto(I_FINREG);
    case 6: return intrinsic_proto(I_ARRAY_BUFFER);
    case 7: return intrinsic_proto(I_TA_BASE + view_type(x));
    case 8: return intrinsic_proto(I_DATA_VIEW);
    case 13: return intrinsic_proto(I_ARRAY_ITERATOR + ((builtin_iter *)o->ext)->type);
    default: return intrinsic_proto(o->error ? I_ERROR + o->error - 1 : I_OBJECT);
    }
  }
  if (is_closure(v)) return closure_proto((yk_closure *)PTR(v));
  if (is_array(v)) return intrinsic_proto(I_ARRAY);
  if (is_string(v)) return intrinsic_proto(I_STRING);
  if (is_number(v)) return intrinsic_proto(I_NUMBER);
  if (is_bool(v)) return intrinsic_proto(I_BOOLEAN);
  if (is_symbol(v)) return intrinsic_proto(I_SYMBOL);
  if (is_bigint(v)) return intrinsic_proto(I_BIGINT);
  return 0;
}
/* A property a value's own chain lacks, from its type's intrinsic prototype (a getter called with
   the value as its receiver); undefined if none has it. */
/* Map.prototype, or Set.prototype. */
static yk collection_proto(int map) {
  yk p = intrinsic_protos[map ? I_MAP : I_SET];
  return p != 0 ? p : intrinsic_proto(map ? I_MAP : I_SET);
}
static yk proto_lookup(yk v, yk key) {
  yk p = tail_proto(v), slot;
  if (p == 0 || !chain_get(p, to_property_key(key), &slot)) return YK_UNDEFINED;
  return resolve_slot(slot, v);
}

/* An intrinsic getter's value on its receiver: the runtime's own (Map/Set size, a symbol's
   description, a RegExp's source and flags); a TypeError on a receiver of another type. */
static yk native_getter(yk self, yk key) {
  if (is_symbol(self) && key_is(key, "description")) return ((yk_symbol *)PTR(self))->description;
  if (is_object(self)) {
    yk_object *o = (yk_object *)PTR(self);
    if ((o->kind == 1 || o->kind == 2) && key_is(key, "size")) return yk_number(MORE(o)->entries->len);
    if (o->kind == 3) return yk_get(self, key); /* RegExp: its own branch reads source and flags */
    if (o->kind >= 6 && o->kind <= 8) {
      if (key == well_known_symbol(11)) return o->kind == 7 ? ascii(ta_name(view_type(self))) : YK_UNDEFINED;
      yk got;
      if (o->kind == 6 && key_is(key, "maxByteLength")) return yk_get(self, ascii("byteLength"));
      if (o->kind == 6 && (key_is(key, "resizable") || key_is(key, "detached"))) return YK_FALSE;
      if (buffer_get(self, key, &got)) return got;
    }
  }
  if (key == well_known_symbol(11)) return YK_UNDEFINED; /* %TypedArray.prototype%'s tag on a non-view */
  type_error("Method called on an incompatible receiver");
  return YK_UNDEFINED;
}
/* key in a value's own properties (Object.prototype.hasOwnProperty). */
static int has_own(yk v, yk key) {
  key = to_property_key(key);
  yk slot;
  if (is_object(v)) return own_get((yk_object *)PTR(v), key, &slot);
  if (is_closure(v)) {
    yk_closure *c = (yk_closure *)PTR(v);
    if (is_string(key) && (key_is(key, "name") || key_is(key, "length"))) return 1;
    /* A function's prototype exists from its first use (made then). */
    if (is_string(key) && key_is(key, "prototype") && (c->has_this || c->is_class || c->mode == 2 || c->mode == 3))
      return ensure_prototype(v), 1;
    return c->props != 0 && own_get((yk_object *)PTR(c->props), key, &slot);
  }
  if (is_array(v)) {
    yk_array *a = arr(v);
    if (key_is(key, "length")) return 1;
    int64_t i = index_of_key(key);
    if (i >= 0) return i < a->len && !array_hole(a, (uint32_t)i);
    return a->props != 0 && own_get((yk_object *)PTR(a->props), key, &slot);
  }
  if (is_string(v)) {
    if (key_is(key, "length")) return 1;
    int64_t i = index_of_key(key);
    return i >= 0 && i < str_len(v);
  }
  return 0;
}
/* Object.prototype.toString: "[object " + the tag + "]" (Symbol.toStringTag when it is a string). */
static int is_wrapper(yk v) { return is_object(v) && ((yk_object *)PTR(v))->kind == 15; }
static yk wrapper_value(yk v) { return *(yk *)((yk_object *)PTR(v))->ext; }
static yk intrinsic_proto(int which);
static yk make_wrapper(yk prim) {
  yk o = yk_object_of(0, NULL, NULL);
  yk_object *w = (yk_object *)PTR(o);
  w->kind = 15;
  yk *box = alloc(sizeof(yk));
  *box = prim;
  w->ext = box;
  w->proto = intrinsic_proto(is_string(prim) ? I_STRING : is_number(prim) ? I_NUMBER : is_bool(prim) ? I_BOOLEAN
                             : is_symbol(prim) ? I_SYMBOL : I_BIGINT);
  return o;
}
static yk object_to_string(yk v) {
  const char *tag = "Object";
  if (is_wrapper(v)) v = wrapper_value(v); /* a wrapper's tag is its primitive's */
  if (v == YK_UNDEFINED) tag = "Undefined";
  else if (v == YK_NULL) tag = "Null";
  else if (is_array(v)) tag = "Array";
  else if (is_closure(v)) tag = "Function";
  else if (is_string(v)) tag = "String";
  else if (is_number(v)) tag = "Number";
  else if (is_bool(v)) tag = "Boolean";
  else if (is_symbol(v)) tag = "Symbol";
  else if (is_bigint(v)) tag = "BigInt";
  else if (is_object(v)) {
    yk_object *o = (yk_object *)PTR(v);
    if (o->error) tag = "Error";
    else if (o->kind == 3) tag = "RegExp";
  }
  if (is_object(v) || is_closure(v)) {
    yk t = yk_get(v, well_known_symbol(11));
    if (is_string(t)) return concat(str(concat(str(ascii("[object ")), str(t))), str(ascii("]")));
  }
  char buf[40];
  snprintf(buf, sizeof buf, "[object %s]", tag);
  return ascii(buf);
}

/* --- reflection (#1331): Reflect, Object's reflective functions, Function, globalThis --- */
static yk_array *own_keys_of(yk v);
static yk_array *ordered_keys(yk_object *o);
static yk_array *symbol_keys(yk_object *o);
yk yk_in(yk key, yk obj);
yk yk_new(yk f, uint64_t argc, const yk *argv);
static yk with_methods(yk_code code, int n, const char *const *names, const yk_code *codes);
static yk arg_or_undefined(uint64_t argc, const yk *argv, uint64_t i) { return i < argc ? argv[i] : YK_UNDEFINED; }
/* [[GetPrototypeOf]]: an object's prototype (its intrinsic one when it has none of its own). */
static yk prototype_of(yk v) {
  if (is_proxy(v)) return proxy_prototype(v);
  if (is_object(v)) {
    yk p = ((yk_object *)PTR(v))->proto;
    if (is_object(p)) return p;
    if (p == YK_NULL) return YK_NULL;
    yk t = tail_proto(v);
    return t == 0 ? YK_NULL : t;
  }
  if (is_closure(v)) {
    yk_closure *c = (yk_closure *)PTR(v);
    if (c->parent != 0 && is_closure(c->parent)) return c->parent;
    return closure_proto(c);
  }
  yk t = tail_proto(v);
  return t == 0 ? YK_NULL : t;
}
static yk reflect_get_prototype_of(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk v = arg_or_undefined(argc, argv, 0);
  if (is_nullish(v)) type_error("Cannot convert undefined or null to object");
  return prototype_of(v);
}
static yk reflect_set_prototype_of(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk v = arg_or_undefined(argc, argv, 0), p = arg_or_undefined(argc, argv, 1);
  if (is_object(v) && (is_object(p) || p == YK_NULL)) ((yk_object *)PTR(v))->proto = p;
  else if (is_closure(v) && is_closure(p)) ((yk_closure *)PTR(v))->parent = p;
  return v;
}
/* OwnPropertyKeys: its own string keys (integer indexes first), then its symbols. */
static yk_array *own_keys_of(yk v) {
  if (is_proxy(v)) return proxy_own_keys(v);
  yk_array *r = new_array(4);
  if (is_array(v)) {
    for (uint32_t i = 0; i < arr(v)->len; i++)
      if (!array_hole(arr(v), i)) push(r, to_string(yk_number(i)));
    push(r, ascii("length"));
    v = arr(v)->props;
    if (v == 0) return r;
  } else if (is_string(v)) {
    for (uint32_t i = 0; i < str(v)->len; i++) push(r, to_string(yk_number(i)));
    push(r, ascii("length"));
    return r;
  } else if (is_closure(v)) {
    yk_closure *c = (yk_closure *)PTR(v);
    yk p;
    int named_own = c->props != 0 && own_get((yk_object *)PTR(c->props), ascii("name"), &p);
    int length_own = c->props != 0 && own_get((yk_object *)PTR(c->props), ascii("length"), &p);
    if (!length_own) push(r, ascii("length"));
    if (!named_own) push(r, ascii("name"));
    v = c->props;
    if (v == 0) return r;
  }
  if (!is_object(v)) return r;
  yk_array *s = ordered_keys((yk_object *)PTR(v));
  for (uint32_t i = 0; i < s->len; i++) push(r, s->items[i]);
  s = symbol_keys((yk_object *)PTR(v));
  for (uint32_t i = 0; i < s->len; i++) push(r, s->items[i]);
  return r;
}
static yk reflect_own_keys(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  return BOX(T_ARRAY, own_keys_of(arg_or_undefined(argc, argv, 0)));
}
static yk object_get_own_property_names(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk_array *k = own_keys_of(arg_or_undefined(argc, argv, 0)), *r = new_array(k->len);
  for (uint32_t i = 0; i < k->len; i++)
    if (is_string(k->items[i])) push(r, k->items[i]);
  return BOX(T_ARRAY, r);
}
static yk object_get_own_property_symbols(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk_array *k = own_keys_of(arg_or_undefined(argc, argv, 0)), *r = new_array(2);
  for (uint32_t i = 0; i < k->len; i++)
    if (is_symbol(k->items[i])) push(r, k->items[i]);
  return BOX(T_ARRAY, r);
}
/* The own slot of a key: an object's (or a function's, an array's extra) properties. */
static int own_slot(yk v, yk key, yk *slot) {
  if (is_object(v)) return own_get((yk_object *)PTR(v), key, slot);
  if (is_closure(v)) {
    yk p = ((yk_closure *)PTR(v))->props;
    return p != 0 && own_get((yk_object *)PTR(p), key, slot);
  }
  if (is_array(v) && arr(v)->props != 0) return own_get((yk_object *)PTR(arr(v)->props), key, slot);
  return 0;
}
/* [[GetOwnProperty]] as a descriptor object, or undefined. The runtime keeps a property's
   enumerability and writability (Object.defineProperty's); every property is configurable here. */
static yk descriptor_of(yk v, yk key) {
  key = to_property_key(key);
  if (!has_own(v, key)) return YK_UNDEFINED;
  yk slot, t = YK_TRUE;
  if (own_slot(v, key, &slot) && is_accessor(slot)) {
    yk_accessor *a = (yk_accessor *)PTR(slot);
    yk keys[4] = {ascii("get"), ascii("set"), ascii("enumerable"), ascii("configurable")};
    yk vals[4] = {a->get != 0 ? a->get : YK_UNDEFINED, a->set != 0 ? a->set : YK_UNDEFINED, t, t};
    if ((is_object(v) || is_closure(v)) && is_hidden(own_props(v), key)) vals[2] = YK_FALSE;
    return yk_object_of(4, keys, vals);
  }
  yk keys[4] = {ascii("value"), ascii("writable"), ascii("enumerable"), ascii("configurable")};
  yk vals[4] = {yk_get(v, key), t, t, t};
  if ((is_object(v) || is_closure(v)) && is_hidden(own_props(v), key)) vals[2] = YK_FALSE;
  /* Not writable when defined so (#2060): an object's, a function's, an array's own. */
  {
    yk_object *o = is_object(v) ? (yk_object *)PTR(v)
                   : is_closure(v) && ((yk_closure *)PTR(v))->props != 0 ? (yk_object *)PTR(((yk_closure *)PTR(v))->props)
                   : is_array(v) && arr(v)->props != 0 ? (yk_object *)PTR(arr(v)->props)
                                                         : NULL;
    if (o != NULL && (o->accessors & INTEGRITY_READONLY) && is_readonly(o, key)) vals[1] = YK_FALSE;
  }
  /* The non-enumerable own properties the runtime makes: an array's length; a function's name and
     length (read-only, configurable) and prototype (writable, not configurable). */
  if (is_array(v) && key_is(key, "length")) vals[2] = YK_FALSE, vals[3] = YK_FALSE;
  if (is_closure(v) && (key_is(key, "name") || key_is(key, "length")) && !own_slot(v, key, &slot))
    vals[1] = YK_FALSE, vals[2] = YK_FALSE;
  if (is_closure(v) && key_is(key, "prototype")) vals[2] = YK_FALSE, vals[3] = YK_FALSE;
  return yk_object_of(4, keys, vals);
}
static yk reflect_get_own_property_descriptor(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk v = arg_or_undefined(argc, argv, 0);
  if (is_proxy(v)) return proxy_own_descriptor(v, to_property_key(arg_or_undefined(argc, argv, 1)));
  return descriptor_of(v, arg_or_undefined(argc, argv, 1));
}
static yk object_get_own_property_descriptors(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk v = arg_or_undefined(argc, argv, 0), r = yk_object_of(0, NULL, NULL);
  yk_array *k = own_keys_of(v);
  for (uint32_t i = 0; i < k->len; i++) own_set((yk_object *)PTR(r), k->items[i], descriptor_of(v, k->items[i]));
  return r;
}
/* [[DefineOwnProperty]] from a descriptor: an accessor's get/set, or a value. */
static void define_from(yk v, yk key, yk desc) {
  key = to_property_key(key);
  if (!is_object(desc) && !is_closure(desc)) type_error("Property description must be an object");
  /* Its enumerability: the descriptor's when it says, else a new property's is false (an existing
     one keeps its own). */
  int existed = has_own(v, key);
  int says = yk_in(ascii("enumerable"), desc) == YK_TRUE;
  int enumerable = says ? yk_truthy(yk_get(desc, ascii("enumerable"))) : 0;
  /* Where its attributes are kept: an object's or function's own properties, an array's
     properties object (its indices' too). */
  yk_object *o = is_array(v) ? (arr(v)->props == 0 ? (yk_object *)PTR(arr(v)->props = yk_object_of(0, NULL, NULL))
                                                   : (yk_object *)PTR(arr(v)->props))
                             : own_props(v);
  int index = is_array(v) && !is_symbol(key) && index_of_key(key) >= 0;
  /* (An array's index is listed from its elements, enumerable.) */
  if (!index) {
    if (says) set_hidden(o, key, !enumerable);
    else if (!existed) set_hidden(o, key, 1);
  }
  yk g = yk_get(desc, ascii("get")), st = yk_get(desc, ascii("set"));
  if (g != YK_UNDEFINED || st != YK_UNDEFINED) {
    /* An accessor on an array index: the runtime reads and writes an array's elements directly
       (its methods, the lowering's element reads), so it would not be called; refused, not
       dropped (#2060). */
    if (index) type_error("yakcc: an accessor on an array index is not supported by the native runtime");
    set_readonly(o, key, 0);
    define_accessor(o, key, is_closure(g) ? g : 0, is_closure(st) ? st : 0);
    return;
  }
  /* Its writability: the descriptor's when it says, else a new property's is false (an existing
     one keeps its own). */
  int writable = yk_in(ascii("writable"), desc) == YK_TRUE ? yk_truthy(yk_get(desc, ascii("writable")))
                 : existed                                  ? !is_readonly(o, key)
                                                            : 0;
  set_readonly(o, key, 0);
  if (yk_in(ascii("value"), desc) == YK_TRUE) {
    yk value = yk_get(desc, ascii("value"));
    if (is_object(v) || is_closure(v)) own_set(own_props(v), key, value);
    else yk_set(v, key, value);
  } else if (!has_own(v, key) && (is_object(v) || is_closure(v)))
    own_set(own_props(v), key, YK_UNDEFINED);
  if (!writable) {
    set_readonly(o, key, 1);
    if (is_array(v)) arr(v)->integrity |= INTEGRITY_READONLY;
  }
}
static yk proxy_trap(yk proxy, const char *name);
static yk proxy_target(yk proxy);
static yk proxy_handler(yk proxy);
static yk object_define_property(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk v = arg_or_undefined(argc, argv, 0);
  if (is_proxy(v)) {
    /* [[DefineOwnProperty]] of a proxy: its defineProperty trap, else the target's. */
    yk t = proxy_trap(v, "defineProperty");
    yk key = to_property_key(arg_or_undefined(argc, argv, 1)), desc = arg_or_undefined(argc, argv, 2);
    if (t == 0) define_from(proxy_target(v), key, desc);
    else {
      yk args[3] = {proxy_target(v), key, desc};
      if (!yk_truthy(call_value(t, proxy_handler(v), 3, args))) type_error("'defineProperty' on proxy: trap returned falsish");
    }
    return v;
  }
  if (!is_object(v) && !is_closure(v) && !is_array(v)) type_error("Object.defineProperty called on non-object");
  define_from(v, arg_or_undefined(argc, argv, 1), arg_or_undefined(argc, argv, 2));
  return v;
}
static yk reflect_define_property(void *c, yk s, uint64_t argc, const yk *argv) {
  object_define_property(c, s, argc, argv);
  return YK_TRUE;
}
static yk object_define_properties(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk v = arg_or_undefined(argc, argv, 0), props = arg_or_undefined(argc, argv, 1);
  yk_array *k = own_keys_of(props);
  for (uint32_t i = 0; i < k->len; i++) define_from(v, k->items[i], yk_get(props, k->items[i]));
  return v;
}
static yk object_create(void *c, yk s, uint64_t argc, const yk *argv) {
  yk o = yk_object_of(0, NULL, NULL), p = arg_or_undefined(argc, argv, 0);
  if (!is_object(p) && p != YK_NULL) type_error("Object prototype may only be an Object or null");
  ((yk_object *)PTR(o))->proto = p;
  if (argc > 1 && argv[1] != YK_UNDEFINED) object_define_properties(c, s, 2, (yk[]){o, argv[1]});
  return o;
}
static yk object_has_own(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  return yk_bool(has_own(arg_or_undefined(argc, argv, 0), arg_or_undefined(argc, argv, 1)));
}
static yk object_from_entries(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk o = yk_object_of(0, NULL, NULL);
  yk_array *items = iterable_items(arg_or_undefined(argc, argv, 0));
  for (uint32_t i = 0; i < items->len; i++)
    own_set((yk_object *)PTR(o), to_property_key(yk_get(items->items[i], yk_number(0))), yk_get(items->items[i], yk_number(1)));
  return o;
}
/* Object.groupBy / Map.groupBy (ECMA-262 7.3.35 GroupBy): each item under its callback's key, in
   order; an object's keys property keys (a null-prototype object), a Map's the values as they are. */
static void collection_put(yk_object *o, yk key, yk value);
static int64_t collection_find(yk_object *o, yk key);
static yk new_collection(int32_t kind);
static yk group_by(uint64_t argc, const yk *argv, int map) {
  yk items = arg_or_undefined(argc, argv, 0), cb = arg_or_undefined(argc, argv, 1);
  if (!is_closure(cb)) type_error("callback is not a function");
  yk_array *list = iterable_items(items);
  yk out = map ? new_collection(1) : yk_object_of(0, NULL, NULL);
  if (!map) ((yk_object *)PTR(out))->proto = YK_NULL;
  for (uint32_t i = 0; i < list->len; i++) {
    yk args[2] = {list->items[i], yk_number(i)};
    yk k = call_value(cb, YK_UNDEFINED, 2, args);
    yk group;
    if (map) {
      if (k == yk_number(-0.0)) k = yk_number(0);
      int64_t at = collection_find((yk_object *)PTR(out), k);
      if (at >= 0) group = arr(MORE(((yk_object *)PTR(out)))->entries->items[at])->items[1];
      else collection_put((yk_object *)PTR(out), k, group = yk_array_of(0, NULL));
    } else {
      k = to_property_key(k);
      if (!own_get((yk_object *)PTR(out), k, &group)) own_set((yk_object *)PTR(out), k, group = yk_array_of(0, NULL));
    }
    push(arr(group), list->items[i]);
  }
  return out;
}
static yk object_group_by(void *c, yk s, uint64_t argc, const yk *argv) { (void)c, (void)s; return group_by(argc, argv, 0); }
static yk map_group_by(void *c, yk s, uint64_t argc, const yk *argv) { (void)c, (void)s; return group_by(argc, argv, 1); }
/* Object.preventExtensions / seal / freeze, and their predicates: bits of the object's integrity. */
static uint32_t *integrity_word(yk v) {
  if (is_array(v)) return &arr(v)->integrity;
  if (is_object(v)) return &((yk_object *)PTR(v))->accessors;
  if (is_closure(v)) return &own_props(v)->accessors;
  return NULL;
}
static yk set_integrity(uint64_t argc, const yk *argv, uint32_t bits) {
  yk v = arg_or_undefined(argc, argv, 0);
  uint32_t *w = integrity_word(v);
  if (w != NULL) *w |= bits;
  return v;
}
static yk object_freeze(void *c, yk s, uint64_t argc, const yk *argv) { (void)c, (void)s; return set_integrity(argc, argv, INTEGRITY_NOEXT | INTEGRITY_SEALED | INTEGRITY_FROZEN); }
static yk object_seal(void *c, yk s, uint64_t argc, const yk *argv) { (void)c, (void)s; return set_integrity(argc, argv, INTEGRITY_NOEXT | INTEGRITY_SEALED); }
static yk object_prevent_extensions(void *c, yk s, uint64_t argc, const yk *argv) { (void)c, (void)s; return set_integrity(argc, argv, INTEGRITY_NOEXT); }
static int has_own_keys(yk v) {
  if (is_array(v)) return arr(v)->len > 0;
  if (is_object(v)) return ((yk_object *)PTR(v))->len > 0;
  return 1;
}
static yk test_integrity(uint64_t argc, const yk *argv, uint32_t bit) {
  yk v = arg_or_undefined(argc, argv, 0);
  uint32_t *w = integrity_word(v);
  if (w == NULL) return YK_TRUE; /* a primitive is frozen, sealed, and not extensible */
  /* Not extensible with no own properties: sealed and frozen too. */
  return yk_bool((*w & bit) || ((*w & INTEGRITY_NOEXT) && !has_own_keys(v)));
}
static yk object_is_frozen(void *c, yk s, uint64_t argc, const yk *argv) { (void)c, (void)s; return test_integrity(argc, argv, INTEGRITY_FROZEN); }
static yk object_is_sealed(void *c, yk s, uint64_t argc, const yk *argv) { (void)c, (void)s; return test_integrity(argc, argv, INTEGRITY_SEALED); }
static yk object_is_extensible(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  uint32_t *w = integrity_word(arg_or_undefined(argc, argv, 0));
  return yk_bool(w != NULL && !(*w & INTEGRITY_NOEXT));
}
static yk object_true(void *c, yk s, uint64_t argc, const yk *argv) { (void)c, (void)s, (void)argc, (void)argv; return YK_TRUE; }
static yk reflect_apply(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk args = arg_or_undefined(argc, argv, 2);
  return call_method_key(arg_or_undefined(argc, argv, 0), ascii("apply"), 2, (yk[]){arg_or_undefined(argc, argv, 1), args});
}
static yk construct_with_target(yk f, yk target, uint64_t argc, const yk *argv);
static yk reflect_construct(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk f = arg_or_undefined(argc, argv, 0);
  yk_array *args = iterable_items(arg_or_undefined(argc, argv, 1));
  /* With a newTarget: a class's or `function`'s instance of the target's prototype. */
  if (argc > 2 && argv[2] != f && is_closure(f) && is_closure(argv[2]) &&
      (((yk_closure *)PTR(f))->is_class || ((yk_closure *)PTR(f))->has_this) && ((yk_closure *)PTR(f))->mode == 0)
    return construct_with_target(f, argv[2], args->len, args->items);
  return yk_new(f, args->len, args->items);
}
static yk reflect_get(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  return yk_get(arg_or_undefined(argc, argv, 0), arg_or_undefined(argc, argv, 1));
}
static yk reflect_set(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk_set(arg_or_undefined(argc, argv, 0), arg_or_undefined(argc, argv, 1), arg_or_undefined(argc, argv, 2));
  return YK_TRUE;
}
static yk reflect_has(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk v = arg_or_undefined(argc, argv, 0), k = arg_or_undefined(argc, argv, 1);
  if (has_own(v, k)) return YK_TRUE;
  return yk_bool(proto_lookup(v, k) != YK_UNDEFINED || yk_in(k, v) == YK_TRUE);
}
static yk reflect_delete_property(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  return yk_delete(arg_or_undefined(argc, argv, 0), arg_or_undefined(argc, argv, 1));
}
static yk reflect_global(void) {
  static yk r = 0;
  if (r != 0) return r;
  static const char *const m[13] = {"apply", "construct", "defineProperty", "deleteProperty", "get",
                                    "getOwnPropertyDescriptor", "getPrototypeOf", "has", "isExtensible",
                                    "ownKeys", "preventExtensions", "set", "setPrototypeOf"};
  static const yk_code k[13] = {reflect_apply, reflect_construct, reflect_define_property, reflect_delete_property,
                                reflect_get, reflect_get_own_property_descriptor, reflect_get_prototype_of,
                                reflect_has, object_true, reflect_own_keys, object_true, reflect_set,
                                reflect_set_prototype_of};
  return r = with_methods(NULL, 13, m, k);
}
/* Function: no code is compiled at run time here; its prototype is the intrinsic one. */
static yk builtin_function(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s, (void)argc, (void)argv;
  type_error("Function() compiles code at run time, which the native runtime does not");
  return YK_UNDEFINED;
}
static yk function_global(void) {
  static yk f = 0;
  if (f != 0) return f;
  f = named(yk_closure_new(builtin_function, 0, 0, NULL), ascii("Function"));
  yk p = intrinsic_proto(I_FUNCTION);
  own_set(own_props(f), ascii("prototype"), p);
  own_set((yk_object *)PTR(p), ascii("constructor"), f);
  return f;
}
/* globalThis: an object of the globals, each made when first read. */
static yk global_this(void) {
  static yk g = 0;
  if (g != 0) return g;
  g = yk_object_of(0, NULL, NULL);
  static const char *const names[] = {"Object", "Function", "Array", "String", "Number", "Boolean", "Symbol",
                                      "BigInt", "Map", "Set", "Promise", "Error", "TypeError", "RangeError",
                                      "SyntaxError", "JSON", "Reflect", "parseInt", "parseFloat", "isNaN",
                                      "isFinite", "queueMicrotask", "ArrayBuffer", "DataView", "Uint8Array",
                                      "Int8Array", "Uint16Array", "Int16Array", "Uint32Array", "Int32Array",
                                      "Float32Array", "Float64Array", "BigInt64Array", "BigUint64Array",
                                      "Uint8ClampedArray", "TextEncoder", "console", "process", "EvalError",
                                      "ReferenceError", "URIError", "AggregateError", "WeakMap", "WeakSet",
                                      "WeakRef", "FinalizationRegistry", "Date", "RegExp", "encodeURIComponent",
                                      "encodeURI", "decodeURIComponent", "decodeURI", "escape", "unescape",
                                      "eval", "Proxy", NULL};
  for (int i = 0; names[i] != NULL; i++) {
    yk v = yk_global(names[i], strlen(names[i]));
    if (v != YK_UNDEFINED) own_set((yk_object *)PTR(g), ascii(names[i]), v);
  }
  own_set((yk_object *)PTR(g), ascii("globalThis"), g);
  own_set((yk_object *)PTR(g), ascii("global"), g);
  own_set((yk_object *)PTR(g), ascii("NaN"), yk_number(NAN));
  own_set((yk_object *)PTR(g), ascii("Infinity"), yk_number(INFINITY));
  own_set((yk_object *)PTR(g), ascii("undefined"), YK_UNDEFINED);
  return g;
}

/* --- keys, in the order JavaScript gives them: array indexes ascending, then strings as added --- */

static int canonical_index(yk_string *s, uint32_t *out) {
  if (s->len == 0 || s->len > 10 || (s->len > 1 && UNIT(s, 0) == '0')) return 0;
  double d = 0;
  for (uint32_t i = 0; i < s->len; i++) {
    if (UNIT(s, i) < '0' || UNIT(s, i) > '9') return 0;
    d = d * 10 + (UNIT(s, i) - '0');
  }
  if (d > 4294967294.0) return 0;
  *out = (uint32_t)d;
  return 1;
}

/* An object's own symbol keys, in the order they were added. */
static yk_array *symbol_keys(yk_object *o) {
  yk_array *r = new_array(2);
  for (uint32_t i = 0; i < o->len; i++)
    if (is_symbol(o->keys[i])) push(r, o->keys[i]);
  return r;
}
/* An object's own string keys, in OrdinaryOwnPropertyKeys' order: integer indexes ascending, then the
   others as they were added. */
/* Whether an object's own key is not enumerable (defined so). */
static int key_equal(yk a, yk b);
static int is_hidden(yk_object *o, yk key) {
  if (MORE(o)->hidden == NULL) return 0;
  for (uint32_t i = 0; i < MORE(o)->hidden->len; i++)
    if (key_equal(MORE(o)->hidden->items[i], key)) return 1;
  return 0;
}
static void push(yk_array *a, yk v);
static void set_hidden(yk_object *o, yk key, int hidden) {
  if (hidden == is_hidden(o, key)) return;
  if (hidden) {
    if (MORE(o)->hidden == NULL) more_of(o)->hidden = new_array(2);
    push(MORE(o)->hidden, key);
    return;
  }
  yk_array *h = MORE(o)->hidden;
  for (uint32_t i = 0; i < h->len; i++)
    if (key_equal(h->items[i], key)) {
      h->items[i] = h->items[h->len - 1];
      h->len--;
      return;
    }
}
/* Whether an object's own key is not writable (defined so, #2060). */
static int is_readonly(yk_object *o, yk key) {
  if (MORE(o)->readonly == NULL) return 0;
  for (uint32_t i = 0; i < MORE(o)->readonly->len; i++)
    if (key_equal(MORE(o)->readonly->items[i], key)) return 1;
  return 0;
}
static void set_readonly(yk_object *o, yk key, int readonly) {
  if (readonly == is_readonly(o, key)) return;
  if (readonly) {
    if (MORE(o)->readonly == NULL) more_of(o)->readonly = new_array(2);
    push(MORE(o)->readonly, key);
    o->accessors |= INTEGRITY_READONLY;
    return;
  }
  yk_array *r = MORE(o)->readonly;
  for (uint32_t i = 0; i < r->len; i++)
    if (key_equal(r->items[i], key)) {
      r->items[i] = r->items[r->len - 1];
      r->len--;
      return;
    }
}
static yk_array *ordered_keys(yk_object *o);
/* An object's enumerable own string keys, in order (Object.keys, for…in, JSON, spread). */
static yk_array *enumerable_keys(yk_object *o) {
  yk_array *k = ordered_keys(o);
  if (MORE(o)->hidden == NULL || MORE(o)->hidden->len == 0) return k;
  yk_array *r = new_array(k->len);
  for (uint32_t i = 0; i < k->len; i++)
    if (!is_hidden(o, k->items[i])) push(r, k->items[i]);
  return r;
}
static yk_array *ordered_keys(yk_object *o) {
  yk_array *r = new_array(o->len);
  /* No key an index (most objects'): the string keys in their order, nothing more made (#2025). */
  uint32_t any = 0;
  for (uint32_t i = 0; i < o->len && !any; i++) {
    uint32_t k;
    any = is_string(o->keys[i]) && canonical_index(str(o->keys[i]), &k);
  }
  if (!any) {
    for (uint32_t i = 0; i < o->len; i++)
      if (is_string(o->keys[i])) push(r, o->keys[i]);
    return r;
  }
  uint32_t *idx = scratch((size_t)o->len * sizeof(uint32_t) + 4);
  yk *ik = alloc((size_t)o->len * sizeof(yk) + 8);
  uint32_t n = 0;
  for (uint32_t i = 0; i < o->len; i++) {
    uint32_t k;
    if (!is_string(o->keys[i])) continue; /* a symbol: not a string key */
    if (canonical_index(str(o->keys[i]), &k)) {
      uint32_t j = n++;
      while (j > 0 && idx[j - 1] > k) idx[j] = idx[j - 1], ik[j] = ik[j - 1], j--;
      idx[j] = k;
      ik[j] = o->keys[i];
    }
  }
  for (uint32_t i = 0; i < n; i++) push(r, ik[i]);
  for (uint32_t i = 0; i < o->len; i++) {
    uint32_t k;
    if (is_string(o->keys[i]) && !canonical_index(str(o->keys[i]), &k)) push(r, o->keys[i]);
  }
  free(idx);
  return r;
}

/* --- iteration: for…of over arrays (live) and strings (by code point); for…in over keys --- */

typedef struct {
  int32_t internal; /* 1: an iterator */
  yk src;
  uint32_t i;
  yk_array *keys; /* for…in: the keys, taken when the loop starts */
  yk gen;         /* for…of over a generator: the generator, or 0 */
  int32_t awaits; /* for await…of: each next() result (an async generator's) or element awaited */
  yk agen;        /* for await…of over an async generator: it, or 0 */
  yk proto;       /* an iterator by the protocol (an object's [Symbol.iterator]()), or 0 */
  yk next;        /* its next method */
  int32_t proto_async; /* the iterator is an async one ([Symbol.asyncIterator]): next() awaited */
  int32_t finished;    /* it said done (or threw): not closed again */
  yk biter;            /* a built-in iterator (kind 13), or 0 */
  yk *kitems;          /* for…in: its keys' items (the keys array's, or kinline) */
  uint32_t klen;       /* and how many */
  uint32_t kroom;      /* keys kinline has room for (a loop's iterator in its frame, #2025) */
  yk kinline[];
} yk_iter;
/* An object's (or function's) iterator method by the protocol, or 0: [Symbol.asyncIterator] first
   when asked for an async one, then [Symbol.iterator]. */
static yk protocol_method(yk v, int async, int *is_async) {
  if (!((is_object(v) && ((yk_object *)PTR(v))->kind == 0) || is_closure(v))) return 0;
  yk m;
  if (async) {
    m = yk_get(v, symbol_async_iterator());
    if (is_closure(m)) return *is_async = 1, m;
  }
  m = yk_get(v, symbol_iterator());
  if (is_closure(m)) return *is_async = 0, m;
  return 0;
}
static yk protocol_start(yk_iter *it, yk v, yk method, int is_async) {
  yk iter = call_value(method, v, 0, NULL);
  if (!is_object(iter) && !is_closure(iter)) type_error("the iterator is not an object");
  it->proto = iter;
  it->next = yk_get(iter, ascii("next"));
  it->proto_async = is_async;
  return BOX(T_INTERNAL, it);
}
static yk agen_request(yk self, int mode, yk value);
yk yk_await(yk v);

/* An object's for…in keys in the iterator's own room, when they fit and need no ordering or
   filtering (no index key, none hidden): the keys enumerable_keys gives, nothing made (#2025). */
static int keys_inline(yk_iter *it, yk_object *o) {
  if (o->len > it->kroom || (MORE(o)->hidden != NULL && MORE(o)->hidden->len != 0)) return 0;
  uint32_t n = 0;
  for (uint32_t i = 0; i < o->len; i++) {
    uint32_t k;
    if (!is_string(o->keys[i])) continue;
    if (canonical_index(str(o->keys[i]), &k)) return 0;
    it->kinline[n++] = o->keys[i];
  }
  it->kitems = it->kinline;
  it->klen = n;
  return 1;
}
/* An iterator in memory the caller gives (#2025): a for…of or for…in loop's, in its frame, which the
   collector scans as it scans the stack (a loop made none on the heap each time it starts). */
#define YK_ITER_WORDS 32
_Static_assert(sizeof(yk_iter) + 8 * sizeof(yk) <= YK_ITER_WORDS * sizeof(uint64_t), "a loop's iterator fits its frame's room");
static yk iter_start(yk_iter *it, yk v, int32_t keys);
yk yk_iter_init(void *mem, yk v, int32_t keys) {
  yk_iter *it = mem;
  memset(it, 0, sizeof *it);
  it->kroom = (uint32_t)((YK_ITER_WORDS * sizeof(uint64_t) - sizeof(yk_iter)) / sizeof(yk));
  return iter_start(it, v, keys);
}
yk yk_iter_new(yk v, int32_t keys) {
  yk_iter *it = alloc(sizeof(yk_iter));
  memset(it, 0, sizeof *it);
  return iter_start(it, v, keys);
}
static yk iter_start(yk_iter *it, yk v, int32_t keys) {
  it->internal = 1;
  it->src = v;
  it->i = 0;
  it->keys = NULL;
  if (keys == 2) {
    /* for await…of: an async generator is drawn one awaited next() at a time; an async iterable by
       the protocol likewise; anything else is iterated as for…of, each element awaited
       (CreateAsyncFromSyncIterator). */
    it->awaits = 1;
    if (is_object(v) && ((yk_object *)PTR(v))->kind == 9) {
      it->agen = v;
      return BOX(T_INTERNAL, it);
    }
    int is_async = 0;
    yk m = protocol_method(v, 1, &is_async);
    if (m != 0) {
      if (is_async) it->awaits = 0;
      return protocol_start(it, v, m, is_async);
    }
    keys = 0;
  }
  if (!keys) {
    int is_async = 0;
    yk m = protocol_method(v, 0, &is_async);
    if (m != 0) return protocol_start(it, v, m, 0);
  }
  if (keys) {
    if (is_object(v) && keys_inline(it, (yk_object *)PTR(v))) return BOX(T_INTERNAL, it);
    if (is_object(v))
      it->keys = enumerable_keys((yk_object *)PTR(v));
    else {
      it->keys = new_array(4);
      uint32_t n = is_array(v) ? arr(v)->len : is_string(v) ? str(v)->len : 0;
      for (uint32_t i = 0; i < n; i++)
        if (!(is_array(v) && array_hole(arr(v), i))) push(it->keys, to_string(yk_number(i)));
    }
  } else if (is_object(v) && ((yk_object *)PTR(v))->kind == 5) {
    it->gen = v; /* a generator: drawn from one next() at a time */
  } else if (is_builtin_iter(v)) {
    it->biter = v; /* an array's, string's, Map's or Set's iterator: drawn as it goes */
  } else if (is_object(v) && ((yk_object *)PTR(v))->kind != 0) {
    it->src = BOX(T_ARRAY, iterable_items(v));
  } else if (!is_array(v) && !is_string(v))
    type_error("the value is not iterable here");
  if (it->keys != NULL) it->kitems = it->keys->items, it->klen = it->keys->len;
  return BOX(T_INTERNAL, it);
}

static int iter_step(yk_iter *it, yk *out);
int yk_iter_next(yk itv, yk *out) {
  yk_iter *it = (yk_iter *)PTR(itv);
  if (it->agen != 0) {
    yk r = yk_await(agen_request(it->agen, 0, YK_UNDEFINED));
    if (yk_truthy(yk_get(r, ascii("done")))) return 0;
    *out = yk_get(r, ascii("value"));
    return 1;
  }
  if (!iter_step(it, out)) return 0;
  if (it->awaits) *out = yk_await(*out);
  return 1;
}
static int iter_step(yk_iter *it, yk *out) {
  if (it->proto != 0) {
    if (it->finished) return 0;
    yk r = call_value(it->next, it->proto, 0, NULL);
    if (it->proto_async) r = yk_await(r);
    if (!is_object(r) && !is_closure(r)) {
      it->finished = 1;
      type_error("Iterator result is not an object");
    }
    if (yk_truthy(yk_get(r, ascii("done")))) {
      it->finished = 1;
      return 0;
    }
    *out = yk_get(r, ascii("value"));
    return 1;
  }
  if (it->gen != 0) return generator_step(it->gen, out);
  if (it->biter != 0) return builtin_iter_step(it->biter, out);
  if (it->kitems != NULL) {
    /* A key deleted before the loop reached it is not visited (EnumerateObjectProperties). */
    for (;;) {
      if (it->i >= it->klen) return 0;
      yk k = it->kitems[it->i++];
      if (is_object(it->src) && !has_own(it->src, k)) continue;
      *out = k;
      return 1;
    }
  }
  if (is_array(it->src)) {
    yk_array *a = arr(it->src);
    if (it->i >= a->len) return 0;
    *out = a->items[it->i++];
    return 1;
  }
  yk_string *s = str(it->src);
  if (it->i >= s->len) return 0;
  uint16_t u = UNIT(s, it->i);
  uint32_t n = (u >= 0xD800 && u <= 0xDBFF && it->i + 1 < s->len && UNIT(s, it->i + 1) >= 0xDC00 &&
                UNIT(s, it->i + 1) <= 0xDFFF)
                   ? 2
                   : 1;
  yk_string *c = new_string(n);
  copy_units(c->u16, s, it->i, n);
  it->i += n;
  *out = fresh_string(c);
  return 1;
}

/* --- functions --- */

yk yk_closure_new(yk_code code, int32_t has_this, uint64_t n, const yk *captures) {
  yk_closure *c = alloc(sizeof(yk_closure) + (size_t)n * sizeof(yk));
  c->code = code;
  c->has_this = has_this;
  c->is_class = 0;
  c->props = 0;
  c->class_self = 0;
  c->parent = 0;
  c->home_static = 0;
  c->mode = 0;
  c->fname = 0;
  c->flen = 0;
  c->n = (uint32_t)n;
  memcpy(c->captures, captures, (size_t)n * sizeof(yk));
  return BOX(T_CLOSURE, c);
}
yk yk_closure_self(void *closure) { return BOX(T_CLOSURE, closure); }
/* A function's closure with no captures, made once into *slot (an atom's, #1362). */
yk yk_closure_once(yk *slot, yk_code code) {
  if (*slot == 0) *slot = yk_closure_new(code, 0, 0, NULL);
  return *slot;
}
/* A built-in function value (Math.floor read as a value): its closure, made once, with its name and
   length as the built-in's. */
yk yk_builtin_once(yk *slot, yk_code code, const char *name, uint64_t n, uint32_t length) {
  if (*slot == 0) {
    *slot = named(yk_closure_new(code, 0, 0, NULL), yk_string_utf8(name, n));
    ((yk_closure *)PTR(*slot))->flen = length;
  }
  return *slot;
}
yk yk_capture(void *closure, uint64_t i) { return ((yk_closure *)closure)->captures[i]; }
yk yk_arg(uint64_t argc, const yk *argv, uint64_t i) { return i < argc ? argv[i] : YK_UNDEFINED; }
/* A rest parameter (...xs): the arguments from i on, as an array. */
yk yk_rest(uint64_t argc, const yk *argv, uint64_t i) { return yk_array_of(i < argc ? argc - i : 0, argv + (i < argc ? i : argc)); }

static __attribute__((noinline, cold, noreturn)) void not_callable(yk f) {
  /* V8 names the callee's expression; the runtime names the value's kind. */
  const char *what = f == YK_UNDEFINED ? "undefined" : f == YK_NULL ? "null" : is_string(f) ? "a string"
                     : is_number(f) ? "a number" : is_array(f) ? "an array" : is_object(f) ? "an object"
                     : "the value";
  char msg[64];
  snprintf(msg, sizeof msg, "%s is not a function", what);
  type_error(msg);
  __builtin_unreachable();
}
static __attribute__((noinline)) yk call_special(yk_closure *c, yk self, uint64_t argc, const yk *argv) {
  if (c->is_class) type_error("Class constructor cannot be invoked without 'new'");
  if (c->mode == 1) return async_call(c, self, argc, argv);
  if (c->mode == 2) return generator_new(c, self, argc, argv);
  return agen_new(c, self, argc, argv);
}
/* While the RangeError is made, below the limit: the calls that make it (a built-in's first use
   makes its constructor, #1958) run in the reserve the limit leaves, not into another overflow. */
static int stack_overflowing = 0;
static __attribute__((noinline)) void stack_overflow(void) {
  if (stack_overflowing) return;
  stack_overflowing = 1;
  yk e = make_error("RangeError", ascii("Maximum call stack size exceeded"));
  stack_overflowing = 0;
  yk_throw(e);
}
/* A lowered function's frame below yk_stack_limit (#1961). */
void yk_stack_overflow(void) { stack_overflow(); }
static yk call_value(yk f, yk self, uint64_t argc, const yk *argv) {
  if (__builtin_expect((uintptr_t)__builtin_frame_address(0) < yk_stack_limit, 0)) stack_overflow();
  if (__builtin_expect(!is_closure(f), 0)) not_callable(f);
  yk_closure *c = (yk_closure *)PTR(f);
  if (__builtin_expect(c->is_class || c->mode != 0, 0)) return call_special(c, self, argc, argv);
  return c->code(c, c->has_this ? self : YK_UNDEFINED, argc, argv);
}
yk yk_call(yk f, yk self, uint64_t argc, const yk *argv) { return call_value(f, self, argc, argv); }

/* A callback of an array builtin: (element, index, array). */
static yk callback(yk f, yk_array *a, uint32_t i, yk recv);
static void merge_sort(yk *items, yk *tmp, uint32_t n, yk cmp);
/* The rest of Array.prototype's methods (ECMA-262 23.1.3): at, concat, copyWithin, fill, findLast,
   findLastIndex, flat, flatMap, lastIndexOf, reduceRight, reverse, splice, and the copying ones
   (toReversed, toSorted, toSpliced, with). Holes read as undefined. */
static void flatten_into(yk_array *r, yk_array *src, double depth) {
  for (uint32_t i = 0; i < src->len; i++) {
    if (array_hole(src, i)) continue;
    yk e = src->items[i];
    if (depth > 0 && is_array(e)) flatten_into(r, arr(e), depth - 1);
    else push(r, e);
  }
}
static yk_array *array_copy(yk_array *a) {
  yk_array *r = new_array(a->len);
  for (uint32_t i = 0; i < a->len; i++) push(r, a->items[i]);
  return r;
}
static int64_t integer_or_infinity(yk v) {
  double d = to_number(v);
  if (d != d) return 0;
  if (d > 9e15) return INT64_MAX / 2;
  if (d < -9e15) return -(INT64_MAX / 2);
  return (int64_t)trunc(d);
}
static int array_more_method(yk recv, yk key, uint64_t argc, const yk *argv, yk *out) {
  if (!is_string(key)) return 0;
  yk_array *a = arr(recv);
  yk arg0 = argc > 0 ? argv[0] : YK_UNDEFINED, arg1 = argc > 1 ? argv[1] : YK_UNDEFINED;
  int64_t len = a->len;
  if (key_is(key, "at")) {
    int64_t k = integer_or_infinity(arg0);
    if (k < 0) k += len;
    return *out = k < 0 || k >= len ? YK_UNDEFINED : a->items[k], 1;
  }
  if (key_is(key, "concat")) {
    yk_array *r = array_copy(a);
    for (uint64_t i = 0; i < argc; i++) {
      if (is_array(argv[i]))
        for (uint32_t j = 0; j < arr(argv[i])->len; j++) push(r, arr(argv[i])->items[j]);
      else push(r, argv[i]);
    }
    return *out = BOX(T_ARRAY, r), 1;
  }
  if (key_is(key, "copyWithin")) {
    int64_t to = relative(arg0, len, 0), from = relative(arg1, len, 0);
    int64_t fin = relative(argc > 2 ? argv[2] : YK_UNDEFINED, len, len);
    int64_t count = fin - from < len - to ? fin - from : len - to;
    if (count > 0) memmove(a->items + to, a->items + from, (size_t)count * sizeof(yk));
    a->holes = NULL, a->holes_n = 0;
    return *out = recv, 1;
  }
  if (key_is(key, "fill")) {
    int64_t k = relative(arg1, len, 0), fin = relative(argc > 2 ? argv[2] : YK_UNDEFINED, len, len);
    for (; k < fin; k++) {
      a->items[k] = arg0;
      if (a->holes != NULL) array_mark_hole(a, (uint32_t)k, 0);
    }
    array_holes_settle(a);
    return *out = recv, 1;
  }
  int find_last = key_is(key, "findLast"), find_last_index = key_is(key, "findLastIndex");
  if (find_last || find_last_index) {
    if (!is_closure(arg0)) type_error("the callback is not a function");
    for (int64_t i = len - 1; i >= 0; i--)
      if (i < a->len && yk_truthy(callback(arg0, a, (uint32_t)i, recv)))
        return *out = find_last ? a->items[i] : yk_number((double)i), 1;
    return *out = find_last ? YK_UNDEFINED : yk_number(-1), 1;
  }
  if (key_is(key, "flat")) {
    double depth = arg0 == YK_UNDEFINED ? 1 : to_number(arg0);
    if (depth != depth) depth = 0;
    yk_array *r = new_array(a->len);
    flatten_into(r, a, depth);
    return *out = BOX(T_ARRAY, r), 1;
  }
  if (key_is(key, "flatMap")) {
    if (!is_closure(arg0)) type_error("flatMap mapper function is not callable");
    yk_array *r = new_array(a->len);
    for (uint32_t i = 0; i < a->len; i++) {
      if (array_hole(a, i)) continue;
      yk args[3] = {a->items[i], yk_number(i), recv};
      yk got = call_value(arg0, arg1, 3, args);
      if (is_array(got)) flatten_into(r, arr(got), 0);
      else push(r, got);
    }
    return *out = BOX(T_ARRAY, r), 1;
  }
  if (key_is(key, "lastIndexOf")) {
    int64_t k = argc > 1 ? integer_or_infinity(arg1) : len - 1;
    if (k < 0) k += len;
    if (k >= len) k = len - 1;
    for (; k >= 0; k--)
      if (!array_hole(a, (uint32_t)k) && strict_equal(a->items[k], arg0)) return *out = yk_number((double)k), 1;
    return *out = yk_number(-1), 1;
  }
  if (key_is(key, "reduceRight")) {
    if (!is_closure(arg0)) type_error("the callback is not a function");
    int64_t i = len - 1;
    yk acc;
    if (argc > 1) acc = arg1;
    else {
      while (i >= 0 && array_hole(a, (uint32_t)i)) i--;
      if (i < 0) type_error("Reduce of empty array with no initial value");
      acc = a->items[i--];
    }
    for (; i >= 0; i--) {
      if (i >= a->len || array_hole(a, (uint32_t)i)) continue;
      yk args[4] = {acc, a->items[i], yk_number((double)i), recv};
      acc = call_value(arg0, YK_UNDEFINED, 4, args);
    }
    return *out = acc, 1;
  }
  if (key_is(key, "reverse") || key_is(key, "toReversed")) {
    yk_array *r = key_is(key, "reverse") ? a : array_copy(a);
    for (uint32_t i = 0, j = r->len; i + 1 < j; i++, j--) {
      yk x = r->items[i];
      r->items[i] = r->items[j - 1];
      r->items[j - 1] = x;
    }
    r->holes = NULL, r->holes_n = 0;
    return *out = r == a ? recv : BOX(T_ARRAY, r), 1;
  }
  if (key_is(key, "toSorted")) {
    if (arg0 != YK_UNDEFINED && !is_closure(arg0)) type_error("The comparison function must be either a function or undefined");
    yk_array *r = array_copy(a);
    yk *tmp = alloc((size_t)(r->len + 1) * sizeof(yk));
    merge_sort(r->items, tmp, r->len, arg0);
    return *out = BOX(T_ARRAY, r), 1;
  }
  if (key_is(key, "with")) {
    int64_t k = integer_or_infinity(arg0);
    if (k < 0) k += len;
    if (k < 0 || k >= len) {
      char digits[100], msg[128]; /* V8's kNumberToStringBufferSize */
      v8_vector v = v8v(digits, sizeof digits);
      snprintf(msg, sizeof msg, "Invalid index : %s",
               v8str(V8_(V8_DOUBLE_TO_CSTRING, yk_number(to_number(arg0)), v8p(&v))));
      range_error(msg);
    }
    yk_array *r = array_copy(a);
    r->items[k] = arg1;
    return *out = BOX(T_ARRAY, r), 1;
  }
  int splice = key_is(key, "splice"), to_spliced = key_is(key, "toSpliced");
  if (splice || to_spliced) {
    int64_t start = relative(arg0, len, 0);
    int64_t del = argc == 0 ? 0 : argc == 1 ? len - start : relative(arg1, len - start, 0);
    if (argc > 1 && to_number(arg1) < 0) del = 0;
    uint64_t nins = argc > 2 ? argc - 2 : 0;
    yk_array *removed = new_array((uint32_t)del);
    for (int64_t i = 0; i < del; i++) push(removed, a->items[start + i]);
    yk_array *r = new_array((uint32_t)(len - del + (int64_t)nins));
    for (int64_t i = 0; i < start; i++) push(r, a->items[i]);
    for (uint64_t i = 0; i < nins; i++) push(r, argv[2 + i]);
    for (int64_t i = start + del; i < len; i++) push(r, a->items[i]);
    if (to_spliced) return *out = BOX(T_ARRAY, r), 1;
    /* splice: the array becomes the result, in place. */
    a->elements = r->elements, a->items = r->items, a->len = r->len, a->holes = NULL, a->holes_n = 0;
    return *out = BOX(T_ARRAY, removed), 1;
  }
  return 0;
}
static yk callback(yk f, yk_array *a, uint32_t i, yk recv) {
  yk args[3] = {a->items[i], yk_number(i), recv};
  return call_value(f, YK_UNDEFINED, 3, args);
}

/* SortCompare: undefined last; the comparator's number, or the strings' order. */
static int sort_before(yk cmp, yk x, yk y) {
  if (x == YK_UNDEFINED) return 0;
  if (y == YK_UNDEFINED) return 1;
  if (cmp != YK_UNDEFINED) {
    yk args[2] = {y, x};
    double d = to_number(call_value(cmp, YK_UNDEFINED, 2, args));
    return d > 0; /* y after x reversed: x strictly before y */
  }
  return less_than(to_string(x), to_string(y)) == 1;
}

static void merge_sort(yk *items, yk *tmp, uint32_t n, yk cmp) {
  if (n < 2) return;
  uint32_t h = n / 2;
  merge_sort(items, tmp, h, cmp);
  merge_sort(items + h, tmp, n - h, cmp);
  uint32_t i = 0, j = h, k = 0;
  while (i < h && j < n) tmp[k++] = sort_before(cmp, items[j], items[i]) ? items[j++] : items[i++];
  while (i < h) tmp[k++] = items[i++];
  while (j < n) tmp[k++] = items[j++];
  memcpy(items, tmp, (size_t)n * sizeof(yk));
}

static int same_value_zero(yk a, yk b) {
  if (is_number(a) && is_number(b)) {
    double x = num(a), y = num(b);
    return x == y || (x != x && y != y);
  }
  return strict_equal(a, b);
}

/* The array builtins that take a function. */
static int array_callback_method(yk recv, yk key, uint64_t argc, const yk *argv, yk *out) {
  yk_array *a = arr(recv);
  yk f = argc > 0 ? argv[0] : YK_UNDEFINED;
  if (key_is(key, "includes")) {
    /* From fromIndex (relative, negative from the end); a hole is undefined. */
    for (uint32_t i = clamp_relative(argc > 1 ? argv[1] : YK_UNDEFINED, a->len, 0); i < a->len; i++)
      if (same_value_zero(array_hole(a, i) ? YK_UNDEFINED : a->items[i], f)) return *out = YK_TRUE, 1;
    return *out = YK_FALSE, 1;
  }
  if (key_is(key, "sort")) {
    if (f != YK_UNDEFINED && !is_closure(f)) type_error("the comparator is not a function");
    yk *tmp = alloc((size_t)(a->len + 1) * sizeof(yk)); /* values: the collector's, not freed */
    merge_sort(a->items, tmp, a->len, f);
    return *out = recv, 1;
  }
  int map = key_is(key, "map"), each = key_is(key, "forEach"), filter = key_is(key, "filter"),
      some = key_is(key, "some"), every = key_is(key, "every"), find = key_is(key, "find"),
      find_index = key_is(key, "findIndex"), reduce = key_is(key, "reduce");
  if (!(map || each || filter || some || every || find || find_index || reduce)) return 0;
  if (!is_closure(f)) type_error("the callback is not a function");
  uint32_t len = a->len;
  if (reduce) {
    uint32_t i = 0;
    yk acc;
    if (argc > 1)
      acc = argv[1];
    else {
      while (i < len && array_hole(a, i)) i++; /* the first index it has */
      if (i >= len) type_error("Reduce of empty array with no initial value");
      acc = a->items[i++];
    }
    for (; i < len && i < a->len; i++) {
      if (array_hole(a, i)) continue;
      yk args[4] = {acc, a->items[i], yk_number(i), recv};
      acc = call_value(f, YK_UNDEFINED, 4, args);
    }
    return *out = acc, 1;
  }
  yk_array *r = new_array(len);
  for (uint32_t i = 0; i < len && i < a->len; i++) {
    yk v = a->items[i];
    if (!find && !find_index && array_hole(a, i)) {
      if (map) push(r, YK_UNDEFINED), array_mark_hole(r, i, 1); /* map keeps the hole */
      continue;
    }
    yk got = callback(f, a, i, recv);
    if (map) push(r, got);
    if (filter && yk_truthy(got)) push(r, v);
    if (some && yk_truthy(got)) return *out = YK_TRUE, 1;
    if (every && !yk_truthy(got)) return *out = YK_FALSE, 1;
    if (find && yk_truthy(got)) return *out = v, 1;
    if (find_index && yk_truthy(got)) return *out = yk_number(i), 1;
  }
  if (map || filter) return *out = BOX(T_ARRAY, r), 1;
  if (each) return *out = YK_UNDEFINED, 1;
  if (some) return *out = YK_FALSE, 1;
  if (every) return *out = YK_TRUE, 1;
  if (find) return *out = YK_UNDEFINED, 1;
  return *out = yk_number(-1), 1;
}

/* --- bitwise operators, on ToInt32 / ToUint32 --- */

static uint32_t to_uint32(yk v) {
  /* A number below 2^63 in magnitude: its int64 conversion truncates, and its low 32 bits are the
     value modulo 2^32, as ECMA-262's ToUint32. */
  if (is_number(v) && fabs(num(v)) < 9.2e18) return (uint32_t)(int64_t)num(v);
  double d = to_number(v);
  if (d != d || isinf(d)) return 0;
  d = trunc(d);
  d = fmod(d, 4294967296.0);
  if (d < 0) d += 4294967296.0;
  return (uint32_t)d;
}
static int32_t to_int32(yk v) { return (int32_t)to_uint32(v); }

/* Two numbers below 2^63 in magnitude (the lowered code's calls in library code, most often): their
   ToInt32, with no ToPrimitive asked. */
#define INT32_PAIR(a, b) (is_number(a) && is_number(b) && fabs(num(a)) < 9.2e18 && fabs(num(b)) < 9.2e18)
yk yk_bitor(yk a, yk b) {
  if (INT32_PAIR(a, b)) return yk_number((int32_t)(int64_t)num(a) | (int32_t)(int64_t)num(b));
  return numeric_pair(&a, &b) ? big_binary(a, b, '|') : yk_number(to_int32(a) | to_int32(b));
}
yk yk_bitand(yk a, yk b) {
  if (INT32_PAIR(a, b)) return yk_number((int32_t)(int64_t)num(a) & (int32_t)(int64_t)num(b));
  return numeric_pair(&a, &b) ? big_binary(a, b, '&') : yk_number(to_int32(a) & to_int32(b));
}
yk yk_bitxor(yk a, yk b) {
  if (INT32_PAIR(a, b)) return yk_number((int32_t)(int64_t)num(a) ^ (int32_t)(int64_t)num(b));
  return numeric_pair(&a, &b) ? big_binary(a, b, '^') : yk_number(to_int32(a) ^ to_int32(b));
}
yk yk_shl(yk a, yk b) {
  if (INT32_PAIR(a, b))
    return yk_number((int32_t)((uint32_t)(int64_t)num(a) << ((uint32_t)(int64_t)num(b) & 31)));
  if (numeric_pair(&a, &b)) return big_binary(a, b, '<');
  return yk_number((int32_t)((uint32_t)to_int32(a) << (to_uint32(b) & 31)));
}
yk yk_shr(yk a, yk b) {
  if (INT32_PAIR(a, b)) return yk_number((int32_t)(int64_t)num(a) >> ((uint32_t)(int64_t)num(b) & 31));
  if (numeric_pair(&a, &b)) return big_binary(a, b, '>');
  return yk_number(to_int32(a) >> (to_uint32(b) & 31));
}
yk yk_ushr(yk a, yk b) {
  if (INT32_PAIR(a, b)) return yk_number((uint32_t)(int64_t)num(a) >> ((uint32_t)(int64_t)num(b) & 31));
  if (numeric_pair(&a, &b)) type_error("BigInts have no unsigned right shift, use >> instead");
  return yk_number(to_uint32(a) >> (to_uint32(b) & 31));
}
yk yk_bitnot(yk a) {
  if (is_number(a) && fabs(num(a)) < 9.2e18) return yk_number(~(int32_t)(int64_t)num(a));
  a = to_primitive_hint(a, 2);
  return is_bigint(a) ? big_add_small(big_negate(a), -1) : yk_number(~to_int32(a));
}

/* --- BigInt (ECMA-262 6.1.6.2) ---------------------------------------------------------------
 *
 * A BigInt is a sign and a magnitude of 64-bit digits, least significant first, with no zero
 * digit at the top (zero has none, and is never negative): V8's layout (src/bigint). Its
 * arithmetic is V8's own (#1516): V8 12.4's src/bigint, shaved, its atoms in the runtime's atoms
 * module (native-runtime-atoms.ts), called by name. What this section does around them (make the
 * result, choose the operation by the signs, the shortcuts) is V8's src/objects/bigint.cc, which
 * shaves with V8's object model (#1366); until then it is here, as that file has it. The
 * conversions to and from doubles and strings, and the 128-bit shortcut, are still this file's.
 */

static void range_error(const char *what) { yk_throw(make_error("RangeError", ascii(what))); }

static yk_bigint *big_new(uint32_t len) {
  yk_bigint *b = alloc(sizeof(yk_bigint) + (size_t)len * 8);
  b->map = v8_bigint_map_word;
  b->pad = 0;
  memset(b->d, 0, (size_t)len * 8);
  b->neg = 0;
  b->len = len;
  return b;
}
/* Its top zero digits dropped, and a zero's sign cleared: the normal form. */
static yk big_box(yk_bigint *b) {
  while (b->len > 0 && b->d[b->len - 1] == 0) b->len--;
  if (b->len == 0) b->neg = 0;
  return BOX(T_BIGINT, b);
}
static yk_bigint *big(yk v) { return (yk_bigint *)PTR(v); }

static yk big_from_u64(uint64_t m, int neg) {
  yk_bigint *b = big_new(1);
  b->d[0] = m;
  b->neg = neg;
  return big_box(b);
}
static yk big_from_i64(int64_t x) {
  return x < 0 ? big_from_u64((uint64_t)0 - (uint64_t)x, 1) : big_from_u64((uint64_t)x, 0);
}

/* Its Digits and RWDigits: { digit_t *digits; int len; }, as the atoms (raised for x86-64) read it. */
typedef struct {
  uint64_t digits;
  int32_t len;
  int32_t pad;
} v8_digits;
static v8_digits v8d(const yk_bigint *b) { return (v8_digits){(uint64_t)(uintptr_t)b->d, (int32_t)b->len, 0}; }
/* The processor V8 multiplies, divides and prints with. */
static yk v8_processor(void) {
  static yk p;
  if (p == 0) p = V8(yk_v8_bigint_processor);
  return p;
}
#define V8_MULTIPLY _ZN2v86bigint9Processor8MultiplyENS0_8RWDigitsENS0_6DigitsES3_
#define V8_DIVIDE _ZN2v86bigint9Processor6DivideENS0_8RWDigitsENS0_6DigitsES3_
#define V8_MODULO _ZN2v86bigint9Processor6ModuloENS0_8RWDigitsENS0_6DigitsES3_
#define V8_TO_STRING _ZN2v86bigint9Processor8ToStringEPcPiNS0_6DigitsEib
#define V8_LEFT_SHIFT _ZN2v86bigint9LeftShiftENS0_8RWDigitsENS0_6DigitsEm
#define V8_RIGHT_SHIFT _ZN2v86bigint10RightShiftENS0_8RWDigitsENS0_6DigitsEmRKNS0_15RightShiftStateE

/* |a| compared with |b|: its sign (bigint::Compare). */
static int mag_cmp(const yk_bigint *a, const yk_bigint *b) {
  if (a->len <= 1 && b->len <= 1) {
    uint64_t p = a->len == 0 ? 0 : a->d[0], q = b->len == 0 ? 0 : b->d[0];
    return p < q ? -1 : p > q;
  }
  v8_digits x = v8d(a), y = v8d(b);
  int c = v8int(V8(Compare, v8p(&x), v8p(&y)));
  return c < 0 ? -1 : c > 0;
}
/* a + b and a - b with signs (BigInt::Add, BigInt::Subtract). */
static yk big_add_signed(const yk_bigint *a, int aneg, const yk_bigint *b, int bneg) {
  v8_digits x = v8d(a), y = v8d(b);
  yk_bigint *r = big_new((uint32_t)v8int(V8(AddSignedResultLength, v8i(a->len), v8i(b->len), v8b(aneg == bneg))));
  v8_digits z = v8d(r);
  r->neg = V8(AddSigned, v8p(&z), v8p(&x), v8b(aneg), v8p(&y), v8b(bneg)) == YK_TRUE;
  return big_box(r);
}
/* a * b (BigInt::Multiply). */
static yk big_mul(const yk_bigint *a, const yk_bigint *b) {
  if (a->len == 0 || b->len == 0) return big_from_u64(0, 0);
  v8_digits x = v8d(a), y = v8d(b);
  yk_bigint *r = big_new((uint32_t)v8int(V8(MultiplyResultLength, v8p(&x), v8p(&y))));
  v8_digits z = v8d(r);
  V8_(V8_MULTIPLY, v8_processor(), v8p(&z), v8p(&x), v8p(&y));
  r->neg = a->neg != b->neg;
  return big_box(r);
}
/* a / b and a % b (BigInt::Divide, BigInt::Remainder; b nonzero). */
static yk big_div(const yk_bigint *a, const yk_bigint *b, int remainder) {
  if (mag_cmp(a, b) < 0) return remainder ? BOX(T_BIGINT, (yk_bigint *)a) : big_from_u64(0, 0);
  int one = b->len == 1 && b->d[0] == 1;
  v8_digits x = v8d(a), y = v8d(b);
  yk_bigint *r;
  if (remainder) {
    if (one) return big_from_u64(0, 0);
    r = big_new((uint32_t)v8int(V8(ModuloResultLength, v8p(&y))));
    v8_digits z = v8d(r);
    V8_(V8_MODULO, v8_processor(), v8p(&z), v8p(&x), v8p(&y));
    r->neg = a->neg;
  } else {
    r = big_new(one ? a->len : (uint32_t)v8int(V8(DivideResultLength, v8p(&x), v8p(&y))));
    if (one) memcpy(r->d, a->d, (size_t)a->len * 8);
    else {
      v8_digits z = v8d(r);
      V8_(V8_DIVIDE, v8_processor(), v8p(&z), v8p(&x), v8p(&y));
    }
    r->neg = a->neg != b->neg;
  }
  return big_box(r);
}
/* a & b, a | b, a ^ b (BigInt::BitwiseAnd, BitwiseOr, BitwiseXor). */
static yk big_bitwise(const yk_bigint *a, const yk_bigint *b, char op) {
  int xs = a->neg, ys = b->neg;
  if (xs != ys && xs) {
    const yk_bigint *t = a;
    a = b, b = t; /* the positive first */
  }
  v8_digits x = v8d(a), y = v8d(b);
  yk xl = v8i(a->len), yl = v8i(b->len);
  int len, neg;
  if (op == '&')
    len = v8int(!xs && !ys ? V8(BitwiseAnd_PosPos_ResultLength, xl, yl)
                : xs && ys ? V8(BitwiseAnd_NegNeg_ResultLength, xl, yl)
                           : V8(BitwiseAnd_PosNeg_ResultLength, xl)),
    neg = xs && ys;
  else if (op == '|') len = v8int(V8(BitwiseOrResultLength, xl, yl)), neg = xs || ys;
  else
    len = v8int(!xs && !ys ? V8(BitwiseXor_PosPos_ResultLength, xl, yl)
                : xs && ys ? V8(BitwiseXor_NegNeg_ResultLength, xl, yl)
                           : V8(BitwiseXor_PosNeg_ResultLength, xl, yl)),
    neg = xs != ys;
  yk_bigint *r = big_new((uint32_t)len);
  v8_digits z = v8d(r);
  yk Z = v8p(&z), X = v8p(&x), Y = v8p(&y);
  if (op == '&') !xs && !ys ? V8(BitwiseAnd_PosPos, Z, X, Y) : xs && ys ? V8(BitwiseAnd_NegNeg, Z, X, Y) : V8(BitwiseAnd_PosNeg, Z, X, Y);
  else if (op == '|') !xs && !ys ? V8(BitwiseOr_PosPos, Z, X, Y) : xs && ys ? V8(BitwiseOr_NegNeg, Z, X, Y) : V8(BitwiseOr_PosNeg, Z, X, Y);
  else !xs && !ys ? V8(BitwiseXor_PosPos, Z, X, Y) : xs && ys ? V8(BitwiseXor_NegNeg, Z, X, Y) : V8(BitwiseXor_PosNeg, Z, X, Y);
  r->neg = neg;
  return big_box(r);
}

/* BigInt::kMaxLengthBits: a shift past it is too big (left) or the maximum (right). */
#define BIG_MAX_BITS ((uint64_t)1 << 30)
/* a * 2^k (MutableBigInt::LeftShiftByAbsolute). */
static yk big_shl_mag(const yk_bigint *a, int neg, uint64_t k) {
  if (a->len == 0) return big_from_u64(0, 0);
  if (k > BIG_MAX_BITS) range_error("Maximum BigInt size exceeded");
  v8_digits x = v8d(a);
  int len = v8int(V8(LeftShift_ResultLength, v8i(a->len), big_from_u64(a->d[a->len - 1], 0), big_from_u64(k, 0)));
  if ((uint64_t)len > BIG_MAX_BITS / 64) range_error("Maximum BigInt size exceeded");
  yk_bigint *r = big_new((uint32_t)len);
  v8_digits z = v8d(r);
  V8_(V8_LEFT_SHIFT, v8p(&z), v8p(&x), big_from_u64(k, 0));
  r->neg = neg;
  return big_box(r);
}
/* floor(a / 2^k) (MutableBigInt::RightShiftByAbsolute). */
static yk big_sar(const yk_bigint *a, uint64_t k) {
  if (k > BIG_MAX_BITS) return a->neg ? big_from_u64(1, 1) : big_from_u64(0, 0);
  v8_digits x = v8d(a);
  uint8_t state[8] = {0}; /* RightShiftState: { bool must_round_down; } */
  int len = v8int(V8(RightShift_ResultLength, v8p(&x), v8b(a->neg), big_from_u64(k, 0), v8p(state)));
  if (len <= 0) return a->neg ? big_from_u64(1, 1) : big_from_u64(0, 0);
  yk_bigint *r = big_new((uint32_t)len);
  v8_digits z = v8d(r);
  V8_(V8_RIGHT_SHIFT, v8p(&z), v8p(&x), big_from_u64(k, 0), v8p(state));
  r->neg = a->neg;
  return big_box(r);
}
/* a << b and a >> b (BigInt::LeftShift, BigInt::SignedRightShift; ToShiftAmount). */
static yk big_shift(const yk_bigint *a, const yk_bigint *b, int left) {
  if (b->len == 0 || a->len == 0) return BOX(T_BIGINT, (yk_bigint *)a);
  uint64_t k = b->len > 1 ? UINT64_MAX : b->d[0];
  return left != b->neg ? big_shl_mag(a, a->neg, k) : big_sar(a, k);
}

/* The infinite two's complement of a, in n 64-bit words (past its magnitude the sign extends). */
static void twos(const yk_bigint *a, uint64_t *out, uint32_t n) {
  for (uint32_t i = 0; i < n; i++) out[i] = i < a->len ? a->d[i] : 0;
  if (!a->neg) return;
  int carry = 1;
  for (uint32_t i = 0; i < n; i++) {
    out[i] = ~out[i] + (uint64_t)carry;
    carry = carry && out[i] == 0;
  }
}
/* A two's complement of n words (its top word's top bit the sign) as a BigInt. */
static yk from_twos(const uint64_t *in, uint32_t n) {
  yk_bigint *r = big_new(n);
  int neg = n > 0 && (in[n - 1] >> 63);
  memcpy(r->d, in, (size_t)n * 8);
  if (neg) {
    int carry = 1;
    for (uint32_t i = 0; i < n; i++) {
      r->d[i] = ~r->d[i] + (uint64_t)carry;
      carry = carry && r->d[i] == 0;
    }
  }
  r->neg = neg;
  return big_box(r);
}
/* The low 64 bits of a's two's complement: BigInt.asUintN(64, a). */
static uint64_t big_low64(const yk_bigint *a) {
  uint64_t w[1];
  twos(a, w, 1);
  return w[0];
}
static uint64_t mag_bitlen(const yk_bigint *a) {
  if (a->len == 0) return 0;
  uint64_t top = a->d[a->len - 1];
  int bits = 0;
  while (top != 0) bits++, top >>= 1;
  return (uint64_t)(a->len - 1) * 64 + bits;
}
static int mag_bit(const yk_bigint *a, uint64_t i) {
  uint64_t w = i / 64;
  return w < a->len ? (int)((a->d[w] >> (i % 64)) & 1) : 0;
}

/* Number(a): the nearest double, ties to even. */
static double big_to_double(const yk_bigint *a) {
  uint64_t L = mag_bitlen(a);
  double r;
  if (L <= 64) r = (double)(a->len == 0 ? 0 : a->d[0]);
  else {
    /* The top 64 bits, with every lower bit folded into the last (a sticky bit). */
    uint64_t t = 0;
    for (uint64_t i = 0; i < 64; i++) t |= (uint64_t)mag_bit(a, L - 64 + i) << i;
    for (uint64_t i = 0; i < L - 64; i++)
      if (mag_bit(a, i)) {
        t |= 1;
        break;
      }
    r = ldexp((double)t, (int)(L - 64 > 2000 ? 2000 : L - 64));
  }
  return a->neg ? -r : r;
}

/* BigInt(x) for a number: a RangeError unless it is an integer. */
static yk big_from_double(double x) {
  if (x != x || isinf(x) || trunc(x) != x) {
    yk s = number_to_string(x);
    yk msg = concat(str(concat(str(ascii("The number ")), str(s))),
                    str(ascii(" cannot be converted to a BigInt because it is not an integer")));
    yk_throw(make_error("RangeError", msg));
  }
  int neg = x < 0;
  double m = fabs(x);
  if (m < 18446744073709551616.0) return big_from_u64((uint64_t)m, neg);
  int e;
  double f = frexp(m, &e); /* m = f * 2^e, f in [0.5, 1) */
  uint64_t mant = (uint64_t)ldexp(f, 53);
  return big_shl_mag(big(big_from_u64(mant, 0)), neg, (uint64_t)(e - 53));
}

/* A BigInt's digits in a radix 2…36 (BigInt.prototype.toString; BigInt::ToString). */
static yk big_to_radix(const yk_bigint *a, uint32_t radix) {
  if (a->len == 0) return ascii("0");
  v8_digits x = v8d(a);
  int n = v8int(V8(ToStringResultLength, v8p(&x), v8i(radix), v8b(a->neg)));
  char *out = alloc((size_t)n + 1);
  int32_t written = n;
  V8_(V8_TO_STRING, v8_processor(), v8p(out), v8p(&written), v8p(&x), v8i(radix), v8b(a->neg));
  out[written] = 0;
  return ascii(out);
}
static yk big_to_string(const yk_bigint *a) { return big_to_radix(a, 10); }

/* r = r * m + k over its digits, r's last digit room for the carry (m, k below 2^32). */
static void digits_mul_add(yk_bigint *r, uint32_t m, uint32_t k) {
  uint64_t carry = k;
  for (uint32_t i = 0; i < r->len; i++) {
    uint64_t lo = (r->d[i] & 0xFFFFFFFFu) * m + carry;
    uint64_t hi = (r->d[i] >> 32) * m + (lo >> 32);
    r->d[i] = (hi << 32) | (lo & 0xFFFFFFFFu);
    carry = hi >> 32;
  }
}
/* StringToBigInt over UTF-16 units: undefined (0) when the string is not one. */
static yk big_from_units(const uint16_t *u, uint32_t len, int literal) {
  uint32_t a = 0, b = len;
  if (!literal) {
    while (a < b && is_space(u[a])) a++;
    while (b > a && is_space(u[b - 1])) b--;
    if (a == b) return big_from_u64(0, 0);
  }
  int neg = 0, radix = 10;
  if (b - a >= 2 && u[a] == '0' && (u[a + 1] | 32) == 'x') radix = 16, a += 2;
  else if (b - a >= 2 && u[a] == '0' && (u[a + 1] | 32) == 'o') radix = 8, a += 2;
  else if (b - a >= 2 && u[a] == '0' && (u[a + 1] | 32) == 'b') radix = 2, a += 2;
  else if (!literal && (u[a] == '+' || u[a] == '-')) neg = u[a] == '-', a++;
  if (a == b) return 0;
  yk_bigint *r = big_new((b - a) / 8 + 2);
  for (uint32_t i = a; i < b; i++) {
    uint16_t c = u[i];
    if (literal && c == '_') continue;
    int d = c >= '0' && c <= '9' ? c - '0' : (c | 32) >= 'a' && (c | 32) <= 'z' ? (c | 32) - 'a' + 10 : 99;
    if (d >= radix) return 0;
    digits_mul_add(r, (uint32_t)radix, (uint32_t)d);
  }
  r->neg = neg;
  return big_box(r);
}
/* A BigInt literal's value (the n dropped): its digits, as the lowering writes them. */
yk yk_bigint_literal(const char *p, uint64_t n) {
  uint16_t *u = alloc((size_t)n * 2 + 2);
  for (uint64_t i = 0; i < n; i++) u[i] = (uint8_t)p[i];
  yk v = big_from_units(u, (uint32_t)n, 1);
  if (v == 0) type_error("not a BigInt literal");
  return v;
}

/* a compared with a number: -1, 0 or 1; 2 when the number is NaN. */
static int big_cmp_double(const yk_bigint *a, double y) {
  if (y != y) return 2;
  if (isinf(y)) return y > 0 ? -1 : 1;
  double fy = floor(y);
  yk b = big_from_double(fy);
  yk_bigint *bb = big(b);
  int c;
  if (a->neg != bb->neg) c = a->neg ? -1 : 1;
  else {
    c = mag_cmp(a, bb);
    if (a->neg) c = -c;
  }
  if (c != 0) return c;
  return fy < y ? -1 : 0; /* a == floor(y): below y if y has a fraction */
}
static int big_cmp(const yk_bigint *a, const yk_bigint *b) {
  if (a->neg != b->neg) return a->neg ? -1 : 1;
  int c = mag_cmp(a, b);
  return a->neg ? -c : c;
}

static void mix_error(void) { type_error("Cannot mix BigInt and other types, use explicit conversions"); }

/* Values of one digit: the machine's arithmetic on it, as V8's digit_t operations are, on every
   target. V8's own digit arithmetic (its atoms') runs here: it never calls back into V8. */
/* A magnitude of two digits (hi, lo) and a sign as a BigInt. */
static yk big_from_u128(uint64_t hi, uint64_t lo, int neg) {
  yk_bigint *r = big_new(2);
  r->d[0] = lo;
  r->d[1] = hi;
  r->neg = neg;
  return big_box(r);
}
/* a * b of 64 bits each: the 128-bit product, as (hi, lo). */
static void mul_64x64(uint64_t a, uint64_t b, uint64_t *hi, uint64_t *lo) {
  uint64_t a0 = (uint32_t)a, a1 = a >> 32, b0 = (uint32_t)b, b1 = b >> 32;
  uint64_t p00 = a0 * b0, p01 = a0 * b1, p10 = a1 * b0, p11 = a1 * b1;
  uint64_t mid = (p00 >> 32) + (uint32_t)p01 + (uint32_t)p10;
  *lo = (mid << 32) | (uint32_t)p00;
  *hi = p11 + (p01 >> 32) + (p10 >> 32) + (mid >> 32);
}
/* An operator of two BigInts of at most one digit each, or 0 when it is V8's (a shift past a
   digit, a division by zero). */
static yk big_binary_small(const yk_bigint *x, const yk_bigint *y, char op) {
  uint64_t p = x->len == 0 ? 0 : x->d[0], q = y->len == 0 ? 0 : y->d[0];
  int pn = x->neg, qn = y->neg;
  switch (op) {
  case '-':
    qn = q != 0 && !qn;
    /* fall through */
  case '+':
    if (pn == qn) {
      uint64_t lo = p + q;
      return big_from_u128(lo < p, lo, pn);
    }
    return p >= q ? big_from_u64(p - q, pn) : big_from_u64(q - p, qn);
  case '*': {
    uint64_t hi, lo;
    mul_64x64(p, q, &hi, &lo);
    return big_from_u128(hi, lo, pn != qn);
  }
  case '/':
  case '%':
    if (q == 0) return 0;
    return op == '/' ? big_from_u64(p / q, pn != qn) : big_from_u64(p % q, pn);
  case '&':
  case '|':
  case '^': {
    uint64_t u[2], v[2], w[2];
    twos(x, u, 2);
    twos(y, v, 2);
    for (int i = 0; i < 2; i++) w[i] = op == '&' ? u[i] & v[i] : op == '|' ? u[i] | v[i] : u[i] ^ v[i];
    return from_twos(w, 2);
  }
  case '<':
  case '>': {
    if (q == 0 || p == 0) return BOX(T_BIGINT, (yk_bigint *)x);
    int left = (op == '<') != qn;
    if (left) {
      if (q > 63) return 0;
      return big_from_u128(p >> (64 - q), p << q, pn);
    }
    /* floor(x / 2^q): a negative's -(((|x| - 1) >> q) + 1). */
    if (!pn) return big_from_u64(q >= 64 ? 0 : p >> q, 0);
    uint64_t m = q >= 64 ? 0 : (p - 1) >> q;
    return big_from_u128(m + 1 == 0, m + 1, 1);
  }
  }
  return 0;
}

/* An arithmetic or bitwise operator of two BigInts. */
static yk big_binary(yk a, yk b, char op) {
  yk_bigint *x = big(a), *y = big(b);
  if (x->len <= 1 && y->len <= 1) {
    yk r = big_binary_small(x, y, op);
    if (r != 0) return r;
  }
  switch (op) {
  case '+':
    return big_add_signed(x, x->neg, y, y->neg);
  case '-':
    return big_add_signed(x, x->neg, y, !y->neg && y->len > 0);
  case '*':
    return big_mul(x, y);
  case '/':
  case '%':
    if (y->len == 0) range_error("Division by zero");
    return big_div(x, y, op == '%');
  case '&':
  case '|':
  case '^':
    return big_bitwise(x, y, op);
  case '<':
    return big_shift(x, y, 1);
  case '>':
    return big_shift(x, y, 0);
  }
  return YK_UNDEFINED;
}
/* The operands as numbers or BigInts: 1 when both are BigInts, 0 when neither, else a TypeError. */
static int numeric_pair(yk *a, yk *b) {
  *a = to_primitive_hint(*a, 2); /* ToNumeric: hint number */
  *b = to_primitive_hint(*b, 2);
  int x = is_bigint(*a), y = is_bigint(*b);
  if (x && y) return 1;
  if (x || y) mix_error();
  return 0;
}

/* a ** b's first steps (ECMA-262 13.6): ToNumeric of each, once. Two BigInts: the exact power, in
   out[0], and 1. A BigInt and a Number: a TypeError. Two Numbers: out[0] and out[1], and 0; the
   lowering then calls pow's atom (Number::exponentiate is Math.pow). */
int32_t yk_exponent(yk a, yk b, yk *out) {
  if (numeric_pair(&a, &b)) {
    const yk_bigint *e = big(b);
    /* (V8's BigInt::Exponentiate throws kMustBePositive, "% must be positive", with no argument:
       Node says "undefined must be positive".) */
    if (e->neg) range_error("undefined must be positive");
    const yk_bigint *x = big(a);
    yk one = big_from_u64(1, 0);
    if (e->len == 0) return out[0] = one, 1;
    if (x->len == 0) return out[0] = a, 1;
    if (x->len == 1 && x->d[0] == 1) {
      int odd = e->d[0] & 1;
      return out[0] = x->neg && odd ? a : one, 1;
    }
    if (e->len > 1 || e->d[0] > (1u << 30)) range_error("Maximum BigInt size exceeded");
    uint32_t k = e->d[0];
    yk r = one, base = a;
    while (k > 0) {
      if (k & 1) r = big_binary(r, base, '*');
      k >>= 1;
      if (k > 0) base = big_binary(base, base, '*');
    }
    return out[0] = r, 1;
  }
  out[0] = yk_number(to_number(a));
  out[1] = yk_number(to_number(b));
  return 0;
}

/* A 128-bit two's complement integer (as its low and high words) as a BigInt: the typed
   lowering's boxing of the BigInts it keeps unboxed (#1369). Portable: no __int128 needed. */
yk yk_bigint_from_i128(uint64_t lo, uint64_t hi) {
  uint64_t w[2] = {lo, hi};
  return from_twos(w, 2);
}

/* Word i (0 low, 1 high) of a BigInt's 128-bit two's complement (the typed lowering's unboxing of a
   value it proved fits). */
uint64_t yk_bigint_word(yk b, int32_t i) {
  uint64_t w[2];
  twos(big(b), w, 2);
  return w[i];
}

static yk big_to_string_v(yk v) { return big_to_string(big(v)); }
static yk big_to_radix_v(yk v, uint32_t radix) { return big_to_radix(big(v), radix); }
static double big_to_double_v(yk v) { return big_to_double(big(v)); }
static int big_cmp_v(yk a, yk b) { return big_cmp(big(a), big(b)); }
static int big_cmp_double_v(yk a, double y) { return big_cmp_double(big(a), y); }
static yk big_from_string_v(yk v) {
  yk_string *s = str(v);
  uint16_t *owned;
  yk r = big_from_units(wide_units(s, 0, s->len, &owned), s->len, 0);
  free(owned);
  return r;
}
static yk big_negate(yk a) {
  yk_bigint *x = big(a), *r = big_new(x->len);
  memcpy(r->d, x->d, (size_t)x->len * 8);
  r->neg = !x->neg;
  return big_box(r);
}
static yk big_add_small(yk a, int64_t k) { return big_binary(a, big_from_i64(k), '+'); }

/* --- Map and Set: entries in insertion order, keys compared by SameValueZero --- */

static yk new_collection(int32_t kind) {
  yk v = yk_object_of(0, NULL, NULL);
  yk_object *o = (yk_object *)PTR(v);
  o->kind = kind;
  more_of(o)->entries = new_array(4);
  return v;
}

/* A key's hash for SameValueZero (#1370): a number's by its value (-0 as +0, every NaN one), a
   string's by its units, a BigInt's one for them all (they compare by value), anything else's by
   identity. */
static uint32_t key_hash(yk key);
static uint32_t svz_hash(yk k) {
  if (is_number(k)) {
    double d = num(k);
    if (d == 0) d = 0;
    uint64_t b;
    if (d != d) b = 0x7ff8000000000000ull;
    else memcpy(&b, &d, 8);
    b *= 0x9E3779B97F4A7C15ull;
    return (uint32_t)(b ^ (b >> 32));
  }
  if (is_string(k)) return key_hash(k);
  if (is_bigint(k)) return 0x5bd1e995u;
  uint64_t h = (k ^ (k >> 29)) * 0x9E3779B97F4A7C15ull;
  return (uint32_t)(h ^ (h >> 32));
}
static yk collection_key(yk_object *o, uint32_t i) {
  return o->kind == 1 ? arr(MORE(o)->entries->items[i])->items[0] : MORE(o)->entries->items[i];
}
static void collection_index_put(yk_object *o, uint32_t i) {
  uint32_t mask = MORE(o)->cindex_cap - 1;
  for (uint32_t j = svz_hash(collection_key(o, i)) & mask;; j = (j + 1) & mask)
    if (MORE(o)->cindex[j] == 0) {
      MORE(o)->cindex[j] = i + 1;
      return;
    }
}
static void collection_index_build(yk_object *o) {
  uint32_t cap = 16;
  while (cap < MORE(o)->entries->len * 4) cap *= 2;
  more_of(o)->cindex = alloc((size_t)cap * sizeof(uint32_t));
  more_of(o)->cindex_cap = cap;
  for (uint32_t i = 0; i < MORE(o)->entries->len; i++) collection_index_put(o, i);
}
/* An entry's position by its key, or -1: by the hash index from 8 entries on (#1370: a Map of a
   compiler's symbols is looked up millions of times), else by a scan. */
static int64_t collection_find(yk_object *o, yk key) {
  uint32_t n = MORE(o)->entries->len;
  if (n < 8) {
    for (uint32_t i = 0; i < n; i++)
      if (same_value_zero(collection_key(o, i), key)) return i;
    return -1;
  }
  if (MORE(o)->cindex == NULL) collection_index_build(o);
  uint32_t mask = MORE(o)->cindex_cap - 1;
  for (uint32_t j = svz_hash(key) & mask;; j = (j + 1) & mask) {
    uint32_t at = MORE(o)->cindex[j];
    if (at == 0) return -1;
    if (same_value_zero(collection_key(o, at - 1), key)) return at - 1;
  }
}

static void collection_remove(yk_object *o, int64_t i) {
  memmove(MORE(o)->entries->items + i, MORE(o)->entries->items + i + 1, (size_t)(MORE(o)->entries->len - i - 1) * sizeof(yk));
  MORE(o)->entries->len--;
  more_of(o)->cindex = NULL; /* the positions after it moved: made again when next needed */
}

static yk_array *iterable_items(yk v);

static void collection_put(yk_object *o, yk key, yk value) {
  if (key == yk_number(-0.0)) key = yk_number(0); /* -0 is stored as +0 */
  int64_t i = collection_find(o, key);
  if (o->kind == 1) {
    if (i >= 0)
      arr(MORE(o)->entries->items[i])->items[1] = value;
    else {
      yk pair[2] = {key, value};
      push(MORE(o)->entries, yk_array_of(2, pair));
    }
  } else if (i < 0)
    push(MORE(o)->entries, key);
  /* A new entry into the index, while it is at most a quarter full; else it is made again. */
  if (i < 0 && MORE(o)->cindex != NULL) {
    if (MORE(o)->entries->len * 4 > MORE(o)->cindex_cap) more_of(o)->cindex = NULL;
    else collection_index_put(o, MORE(o)->entries->len - 1);
  }
}


/* ES2025's Set methods (union, intersection, …): the other is set-like (GetSetRecord: a size that is
   a number, callable has and keys), its keys walked by its own keys(), and the order of the result
   as the spec builds it. */
static int set_method(yk_object *o, yk key, yk other, yk *out) {
  static const char *const names[] = {"union", "intersection", "difference", "symmetricDifference",
                                      "isSubsetOf", "isSupersetOf", "isDisjointFrom"};
  int which = -1;
  for (int k = 0; k < 7; k++)
    if (key_is(key, names[k])) which = k;
  if (which < 0) return 0;
  char msg[96];
  if (!is_object(other) && !is_closure(other)) {
    snprintf(msg, sizeof msg, "Set.prototype.%s argument must be an object", names[which]);
    type_error(msg);
  }
  yk rawsize = yk_get(other, ascii("size"));
  double size = to_number(rawsize);
  if (size != size) type_error("The .size property is NaN");
  size = trunc(size);
  if (size < 0) {
    yk m = concat(str(ascii("'")), str(to_string(yk_number(size))));
    yk_throw(make_error("RangeError", concat(str(m), str(ascii("' is an invalid size")))));
  }
  yk has = yk_get(other, ascii("has")), keys = yk_get(other, ascii("keys"));
  if (!is_closure(has)) type_error("string \"has\" is not a function");
  if (!is_closure(keys)) type_error("string \"keys\" is not a function");
  double mine = MORE(o)->entries->len;
  yk_array *ks = NULL;
  /* The other's keys, as its keys() gives them (iterated by its next). */
#define OTHER_KEYS()                                                                     \
  do {                                                                                     \
    ks = new_array(4);                                                                     \
    yk it = call_value(keys, other, 0, NULL);                                              \
    if (!is_object(it) && !is_closure(it)) type_error("Result of the keys method is not an object"); \
    yk next_key = ascii("next");                                                           \
    for (;;) {                                                                             \
      yk r = call_method_key(it, next_key, 0, NULL);                                       \
      if (!is_object(r)) type_error("Iterator result is not an object");                  \
      if (yk_truthy(yk_get(r, ascii("done")))) break;                                      \
      yk v = yk_get(r, ascii("value"));                                                    \
      push(ks, is_number(v) && num(v) == 0 ? yk_number(0) : v);                            \
    }                                                                                      \
  } while (0)
#define OTHER_HAS(e) yk_truthy(call_value(has, other, 1, &(e)))
  yk r = new_collection(2);
  yk_object *ro = (yk_object *)PTR(r);
  switch (which) {
  case 0: /* union */
    for (uint32_t j = 0; j < MORE(o)->entries->len; j++) collection_put(ro, MORE(o)->entries->items[j], YK_UNDEFINED);
    OTHER_KEYS();
    for (uint32_t j = 0; j < ks->len; j++) collection_put(ro, ks->items[j], YK_UNDEFINED);
    return *out = r, 1;
  case 1: /* intersection */
    if (mine <= size) {
      for (uint32_t j = 0; j < MORE(o)->entries->len; j++) {
        yk e = MORE(o)->entries->items[j];
        if (OTHER_HAS(e)) collection_put(ro, e, YK_UNDEFINED);
      }
    } else {
      OTHER_KEYS();
      for (uint32_t j = 0; j < ks->len; j++)
        if (collection_find(o, ks->items[j]) >= 0) collection_put(ro, ks->items[j], YK_UNDEFINED);
    }
    return *out = r, 1;
  case 2: /* difference */
    for (uint32_t j = 0; j < MORE(o)->entries->len; j++) collection_put(ro, MORE(o)->entries->items[j], YK_UNDEFINED);
    if (mine <= size) {
      for (uint32_t j = 0; j < MORE(o)->entries->len; j++) {
        yk e = MORE(o)->entries->items[j];
        int64_t at;
        if (OTHER_HAS(e) && (at = collection_find(ro, e)) >= 0) collection_remove(ro, at);
      }
    } else {
      OTHER_KEYS();
      for (uint32_t j = 0; j < ks->len; j++) {
        int64_t at = collection_find(ro, ks->items[j]);
        if (at >= 0) collection_remove(ro, at);
      }
    }
    return *out = r, 1;
  case 3: /* symmetricDifference */
    for (uint32_t j = 0; j < MORE(o)->entries->len; j++) collection_put(ro, MORE(o)->entries->items[j], YK_UNDEFINED);
    OTHER_KEYS();
    for (uint32_t j = 0; j < ks->len; j++) {
      yk k = ks->items[j];
      int64_t at;
      if (collection_find(o, k) >= 0) {
        if ((at = collection_find(ro, k)) >= 0) collection_remove(ro, at);
      } else
        collection_put(ro, k, YK_UNDEFINED);
    }
    return *out = r, 1;
  case 4: /* isSubsetOf */
    if (mine > size) return *out = YK_FALSE, 1;
    for (uint32_t j = 0; j < MORE(o)->entries->len; j++) {
      yk e = MORE(o)->entries->items[j];
      if (!OTHER_HAS(e)) return *out = YK_FALSE, 1;
    }
    return *out = YK_TRUE, 1;
  case 5: /* isSupersetOf */
    if (mine < size) return *out = YK_FALSE, 1;
    OTHER_KEYS();
    for (uint32_t j = 0; j < ks->len; j++)
      if (collection_find(o, ks->items[j]) < 0) return *out = YK_FALSE, 1;
    return *out = YK_TRUE, 1;
  default: /* isDisjointFrom */
    if (mine <= size) {
      for (uint32_t j = 0; j < MORE(o)->entries->len; j++) {
        yk e = MORE(o)->entries->items[j];
        if (OTHER_HAS(e)) return *out = YK_FALSE, 1;
      }
    } else {
      OTHER_KEYS();
      for (uint32_t j = 0; j < ks->len; j++)
        if (collection_find(o, ks->items[j]) >= 0) return *out = YK_FALSE, 1;
    }
    return *out = YK_TRUE, 1;
  }
#undef OTHER_KEYS
#undef OTHER_HAS
}
static int collection_method(yk_object *o, yk recv, yk key, uint64_t argc, const yk *argv, yk *out) {
  yk a0 = argc > 0 ? argv[0] : YK_UNDEFINED, a1 = argc > 1 ? argv[1] : YK_UNDEFINED;
  int64_t i;
  if (key_is(key, "has")) return *out = yk_bool(collection_find(o, a0) >= 0), 1;
  if (o->kind == 1 && key_is(key, "get"))
    return *out = (i = collection_find(o, a0)) >= 0 ? arr(MORE(o)->entries->items[i])->items[1] : YK_UNDEFINED, 1;
  if ((o->kind == 1 && key_is(key, "set")) || (o->kind == 2 && key_is(key, "add"))) {
    collection_put(o, a0, a1);
    return *out = recv, 1;
  }
  if (key_is(key, "delete")) {
    if ((i = collection_find(o, a0)) < 0) return *out = YK_FALSE, 1;
    collection_remove(o, i);
    return *out = YK_TRUE, 1;
  }
  if (key_is(key, "clear")) {
    MORE(o)->entries->len = 0;
    more_of(o)->cindex = NULL;
    return *out = YK_UNDEFINED, 1;
  }
  /* keys / values / entries: the items, as an array (iterable, as the iterators they stand for). */
  int keys = key_is(key, "keys"), values = key_is(key, "values"), entries = key_is(key, "entries");
  if (keys || values || entries) return *out = builtin_iter_new(recv, keys ? 0 : values ? 1 : 2, o->kind == 1 ? 2 : 3), 1;
  if (0) {
    yk_array *r = new_array(MORE(o)->entries->len);
    for (uint32_t j = 0; j < MORE(o)->entries->len; j++) {
      yk e = MORE(o)->entries->items[j];
      if (o->kind == 1) push(r, entries ? yk_array_of(2, arr(e)->items) : arr(e)->items[keys ? 0 : 1]);
      else {
        yk pair[2] = {e, e};
        push(r, entries ? yk_array_of(2, pair) : e);
      }
    }
    return *out = BOX(T_ARRAY, r), 1;
  }
  if (o->kind == 2 && set_method(o, key, a0, out)) return 1;
  if (key_is(key, "forEach")) {
    for (uint32_t j = 0; j < MORE(o)->entries->len; j++) {
      yk e = MORE(o)->entries->items[j];
      yk args[3] = {o->kind == 1 ? arr(e)->items[1] : e, o->kind == 1 ? arr(e)->items[0] : e, recv};
      call_value(a0, a1, 3, args);
    }
    return *out = YK_UNDEFINED, 1;
  }
  return 0;
}

/* The items of an iterable, as for…of gives them: an array's, a string's code points, a Map's
 * [key, value] pairs, a Set's values. */
static yk_array *typed_items_v(yk v);
static yk_array *iterable_items(yk v) {
  if (is_object(v) && ((yk_object *)PTR(v))->kind == 7) return typed_items_v(v);
  yk_array *r = new_array(4);
  {
    int is_async = 0;
    if (protocol_method(v, 0, &is_async) != 0) {
      yk it = yk_iter_new(v, 0), e;
      while (yk_iter_next(it, &e)) push(r, e);
      return r;
    }
  }
  if (is_object(v) && ((yk_object *)PTR(v))->kind == 5) {
    yk e;
    while (generator_step(v, &e)) push(r, e);
    return r;
  }
  if (is_object(v) && (((yk_object *)PTR(v))->kind == 1 || ((yk_object *)PTR(v))->kind == 2)) {
    v = builtin_iter_new(v, ((yk_object *)PTR(v))->kind == 1 ? 2 : 1, ((yk_object *)PTR(v))->kind == 1 ? 2 : 3);
  }
  if (is_builtin_iter(v)) {
    yk e;
    while (builtin_iter_step(v, &e)) push(r, e);
    return r;
  }
  yk it = yk_iter_new(v, 0), e;
  while (yk_iter_next(it, &e)) push(r, e);
  return r;
}

/* --- JSON.stringify --- */

static void json_quote(yk_array *parts, yk_string *s) {
  yk_string *q = new_string(s->len * 6 + 2);
  uint32_t n = 0;
  q->u16[n++] = '"';
  for (uint32_t i = 0; i < s->len; i++) {
    uint16_t c = UNIT(s, i);
    int lone = (c >= 0xD800 && c <= 0xDBFF && !(i + 1 < s->len && UNIT(s, i + 1) >= 0xDC00 && UNIT(s, i + 1) <= 0xDFFF)) ||
               (c >= 0xDC00 && c <= 0xDFFF && !(i > 0 && UNIT(s, i - 1) >= 0xD800 && UNIT(s, i - 1) <= 0xDBFF));
    const char *esc = c == '"' ? "\\\"" : c == '\\' ? "\\\\" : c == '\b' ? "\\b" : c == '\f' ? "\\f" : c == '\n' ? "\\n" : c == '\r' ? "\\r" : c == '\t' ? "\\t" : NULL;
    if (esc != NULL)
      for (const char *e = esc; *e; e++) q->u16[n++] = (uint16_t)*e;
    else if (c < 0x20 || lone) {
      char buf[8];
      snprintf(buf, sizeof buf, "\\u%04x", c);
      for (const char *e = buf; *e; e++) q->u16[n++] = (uint16_t)*e;
    } else
      q->u16[n++] = c;
  }
  q->u16[n++] = '"';
  q->len = n;
  push(parts, fresh_string(q));
}

/* JSON.stringify (ECMA-262 25.5.2): SerializeJSONProperty over a state of the replacer function or
   property list, the gap and the indent, and the stack of the values being serialized (a circular
   structure's TypeError has V8's message). */
static yk object_parts(yk v, int which);
typedef struct {
  yk replacer;        /* a function, or 0 */
  yk_array *props;    /* the property list (a replacer array's), or NULL */
  yk_string *gap;     /* "" when none */
  yk_array *stack;    /* the objects being serialized */
  yk_array *keys;     /* the key each was reached by */
} json_state;
static int json_property(json_state *st, yk_array *parts, yk holder, yk key, yk value, yk_string *indent);
static yk json_ctor_name(yk v) {
  if (is_array(v)) return ascii("Array");
  yk c = yk_get(v, ascii("constructor"));
  if (is_closure(c)) {
    yk n = yk_get(c, ascii("name"));
    if (is_string(n) && str(n)->len > 0) return n;
  }
  return ascii("Object");
}
static yk json_key_text(yk holder, yk key) {
  if (is_array(holder)) return concat(str(ascii("index ")), str(to_string(key)));
  return concat(str(concat(str(ascii("property '")), str(to_string(key)))), str(ascii("'")));
}
static _Noreturn void json_circular(json_state *st, yk value, yk key, yk holder) {
  /* V8's: where the circle starts, the properties along it (2 first, 1 last, "..." between), and
     the one that closes it. */
  uint32_t at = 0;
  while (at < st->stack->len && st->stack->items[at] != value) at++;
  yk m = ascii("Converting circular structure to JSON\n    --> starting at object with constructor '");
  m = concat(str(concat(str(m), str(json_ctor_name(value)))), str(ascii("'")));
  uint32_t n = st->stack->len - at - 1; /* the objects after the start along the circle */
  for (uint32_t j = 0; j < n; j++) {
    if (n > 3 && j == 2) {
      m = concat(str(m), str(ascii("\n    |     ...")));
      j = n - 2;
      continue;
    }
    yk obj = st->stack->items[at + 1 + j];
    yk via = json_key_text(st->stack->items[at + j], st->keys->items[at + 1 + j]);
    m = concat(str(m), str(ascii("\n    |     ")));
    m = concat(str(concat(str(m), str(via))), str(ascii(" -> object with constructor '")));
    m = concat(str(concat(str(m), str(json_ctor_name(obj)))), str(ascii("'")));
  }
  m = concat(str(concat(str(m), str(ascii("\n    --- ")))), str(json_key_text(holder, key)));
  m = concat(str(m), str(ascii(" closes the circle")));
  yk_throw(make_error("TypeError", m));
}
static int json_object(json_state *st, yk_array *parts, yk v, yk key, yk holder, yk_string *indent) {
  for (uint32_t i = 0; i < st->stack->len; i++)
    if (st->stack->items[i] == v) json_circular(st, v, key, holder);
  push(st->stack, v);
  push(st->keys, key);
  yk_string *inner = str(concat(indent, st->gap));
  yk seen = v;
  while (is_proxy(seen)) seen = proxy_target(seen); /* IsArray sees through a proxy */
  int list = is_array(seen);
  yk_array *members = new_array(8);
  if (list) {
    double len = to_number(yk_get(v, ascii("length")));
    for (double i = 0; i < len; i++) {
      yk_array *one = new_array(4);
      yk k = to_string(yk_number(i));
      if (!json_property(st, one, v, k, yk_get(v, yk_number(i)), inner)) push(one, ascii("null"));
      push(members, array_join(one, str(ascii(""))));
    }
  } else {
    yk_array *keys = st->props != NULL ? st->props : arr(object_parts(v, 0));
    for (uint32_t i = 0; i < keys->len; i++) {
      yk k = keys->items[i];
      yk_array *one = new_array(4);
      json_quote(one, str(k));
      push(one, ascii(st->gap->len > 0 ? ": " : ":"));
      if (json_property(st, one, v, k, yk_get(v, k), inner)) push(members, array_join(one, str(ascii(""))));
    }
  }
  st->stack->len--;
  st->keys->len--;
  if (members->len == 0) return push(parts, ascii(list ? "[]" : "{}")), 1;
  push(parts, ascii(list ? "[" : "{"));
  if (st->gap->len == 0) push(parts, array_join(members, str(ascii(","))));
  else {
    yk sep = concat(str(ascii(",\n")), inner);
    push(parts, concat(str(ascii("\n")), inner));
    push(parts, array_join(members, str(sep)));
    push(parts, concat(str(ascii("\n")), indent));
  }
  return push(parts, ascii(list ? "]" : "}")), 1;
}
/* 0: nothing written (undefined, a function, a symbol); 1: written. */
static int json_property(json_state *st, yk_array *parts, yk holder, yk key, yk value, yk_string *indent) {
  if (is_object(value) || is_closure(value) || is_array(value) || is_bigint(value)) {
    yk tj = yk_get(value, ascii("toJSON"));
    if (is_closure(tj)) value = call_value(tj, value, 1, &key);
  }
  if (st->replacer != 0) {
    yk args[2] = {key, value};
    value = call_value(st->replacer, holder, 2, args);
  }
  /* A wrapper as its primitive (a Number's ToNumber, a String's ToString). */
  if (is_wrapper(value)) {
    yk p = wrapper_value(value);
    value = is_number(p) ? yk_number(to_number(value)) : is_string(p) ? to_string(value) : p;
  }
  if (value == YK_NULL) return push(parts, ascii("null")), 1;
  if (is_bool(value)) return push(parts, ascii(value == YK_TRUE ? "true" : "false")), 1;
  if (is_string(value)) return json_quote(parts, str(value)), 1;
  if (is_number(value)) {
    double d = num(value);
    return push(parts, d != d || isinf(d) ? ascii("null") : to_string(value)), 1;
  }
  if (is_bigint(value)) type_error("Do not know how to serialize a BigInt");
  if ((is_object(value) && !is_symbol(value)) || is_array(value)) return json_object(st, parts, value, key, holder, indent);
  return 0;
}
static yk builtin_json_stringify(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  json_state st = {0, NULL, str(ascii("")), new_array(8), new_array(8)};
  yk replacer = argc > 1 ? argv[1] : YK_UNDEFINED, space = argc > 2 ? argv[2] : YK_UNDEFINED;
  if (is_closure(replacer)) st.replacer = replacer;
  else if (is_array(replacer)) {
    /* The property list: each string or number, once, in order. */
    st.props = new_array(arr(replacer)->len);
    for (uint32_t i = 0; i < arr(replacer)->len; i++) {
      yk e = arr(replacer)->items[i];
      if (!is_string(e) && !is_number(e)) continue;
      e = to_string(e);
      int seen = 0;
      for (uint32_t j = 0; j < st.props->len; j++) seen |= key_equal(st.props->items[j], e);
      if (!seen) push(st.props, e);
    }
  }
  if (is_number(space)) {
    double n = num(space);
    int k = n != n ? 0 : n > 10 ? 10 : n < 1 ? 0 : (int)n;
    yk_string *g = new_string((uint32_t)k);
    for (int i = 0; i < k; i++) g->u16[i] = ' ';
    g->len = (uint32_t)k;
    st.gap = g;
  } else if (is_string(space)) {
    yk_string *sp = str(space);
    st.gap = sp->len <= 10 ? sp : str(substring(sp, 0, 10));
  }
  yk_array *parts = new_array(16);
  yk wrapper = yk_object_of(0, NULL, NULL);
  yk empty = ascii("");
  yk v = argc > 0 ? argv[0] : YK_UNDEFINED;
  yk_set(wrapper, empty, v);
  if (!json_property(&st, parts, wrapper, empty, v, str(empty))) return YK_UNDEFINED;
  return array_join(parts, str(empty));
}

/* --- Array.from, Array.isArray, Object.keys / values / entries / assign / freeze, Map, Set --- */

static yk builtin_array_from(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  yk v = argc > 0 ? argv[0] : YK_UNDEFINED;
  if (is_nullish(v)) type_error("Array.from needs an iterable or array-like");
  yk_array *items;
  int is_async = 0;
  if (protocol_method(v, 0, &is_async) != 0)
    items = iterable_items(v);
  else if (is_array(v) || is_string(v) ||
      (is_object(v) && ((yk_object *)PTR(v))->kind != 0 && ((yk_object *)PTR(v))->kind != 3 &&
       ((yk_object *)PTR(v))->kind != 4))
    items = iterable_items(v);
  else {
    /* array-like: length, then each index */
    double n = to_number(yk_get(v, ascii("length")));
    items = new_array(4);
    for (uint32_t i = 0; n == n && i < n; i++) push(items, yk_get(v, yk_number(i)));
  }
  if (argc > 1 && is_closure(argv[1]))
    for (uint32_t i = 0; i < items->len; i++) {
      yk args[2] = {items->items[i], yk_number(i)};
      items->items[i] = call_value(argv[1], YK_UNDEFINED, 2, args);
    }
  return BOX(T_ARRAY, items);
}
static yk builtin_array_is_array(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  yk v = argc > 0 ? argv[0] : YK_UNDEFINED;
  while (is_proxy(v)) v = proxy_target(v); /* IsArray sees through a proxy */
  return yk_bool(is_array(v));
}

static yk object_parts(yk v, int which) {
  yk_array *r = new_array(4);
  if (is_proxy(v)) {
    /* EnumerableOwnProperties of a proxy: its ownKeys' strings whose descriptors say enumerable. */
    yk_array *keys = proxy_own_keys(v);
    for (uint32_t i = 0; i < keys->len; i++) {
      yk k = keys->items[i];
      if (!is_string(k)) continue;
      yk d = proxy_own_descriptor(v, k);
      if (!is_reference(d) || !yk_truthy(yk_get(d, ascii("enumerable")))) continue;
      if (which == 0) {
        push(r, k);
        continue;
      }
      yk value = proxy_get(v, k, v);
      yk pair[2] = {k, value};
      push(r, which == 1 ? value : yk_array_of(2, pair));
    }
    return BOX(T_ARRAY, r);
  }
  /* An object's own enumerable keys: a plain one's, or a Map's, Set's or Date's set on it (not a
     buffer's or typed array's, whose elements are keys of their own). */
  /* A function's own enumerable properties are its props object's (its name and length are not
     enumerable), read with the function as the receiver. */
  if (is_closure(v) && ((yk_closure *)PTR(v))->props == 0) return BOX(T_ARRAY, r);
  /* A typed array's elements are its first own keys (#2060), its other own properties after. */
  if (is_object(v) && ((yk_object *)PTR(v))->kind == 7) {
    yk_array *items = typed_items_v(v);
    for (uint32_t i = 0; i < items->len; i++) {
      yk k = to_string(yk_number(i));
      yk pair[2] = {k, items->items[i]};
      push(r, which == 0 ? k : which == 1 ? items->items[i] : yk_array_of(2, pair));
    }
  }
  if ((is_object(v) && !(((yk_object *)PTR(v))->kind >= 6 && ((yk_object *)PTR(v))->kind <= 8)) || is_closure(v)) {
    yk_object *o = is_closure(v) ? (yk_object *)PTR(((yk_closure *)PTR(v))->props) : (yk_object *)PTR(v);
    yk_array *keys = enumerable_keys(o);
    for (uint32_t i = 0; i < keys->len; i++) {
      /* A function's prototype is never enumerable (an assignment to it keeps that). */
      if (is_closure(v) && key_is(keys->items[i], "prototype")) continue;
      if (which == 0) {
        push(r, keys->items[i]); /* Object.keys reads no value: a getter is not run */
        continue;
      }
      yk value;
      own_get(o, keys->items[i], &value);
      value = resolve_slot(value, v);
      yk pair[2] = {keys->items[i], value};
      push(r, which == 1 ? value : yk_array_of(2, pair));
    }
  } else if (is_array(v) || is_string(v)) {
    uint32_t n = is_array(v) ? arr(v)->len : str(v)->len;
    for (uint32_t i = 0; i < n; i++) {
      if (is_array(v) && array_hole(arr(v), i)) continue;
      yk k = to_string(yk_number(i)), value = yk_get(v, yk_number(i));
      yk pair[2] = {k, value};
      push(r, which == 0 ? k : which == 1 ? value : yk_array_of(2, pair));
    }
    /* An array's other own enumerable properties, after its indices, in their order (#2060). */
    if (is_array(v) && arr(v)->props != 0) {
      yk_object *o = (yk_object *)PTR(arr(v)->props);
      yk_array *keys = enumerable_keys(o);
      for (uint32_t i = 0; i < keys->len; i++) {
        if (which == 0) {
          push(r, keys->items[i]);
          continue;
        }
        yk value;
        own_get(o, keys->items[i], &value);
        value = resolve_slot(value, v);
        yk pair[2] = {keys->items[i], value};
        push(r, which == 1 ? value : yk_array_of(2, pair));
      }
    }
  } else if (is_nullish(v))
    type_error("Cannot convert undefined or null to object");
  return BOX(T_ARRAY, r);
}
static yk builtin_object_keys(void *c, yk s, uint64_t argc, const yk *argv) { (void)c, (void)s; return object_parts(argc > 0 ? argv[0] : YK_UNDEFINED, 0); }
static yk builtin_object_values(void *c, yk s, uint64_t argc, const yk *argv) { (void)c, (void)s; return object_parts(argc > 0 ? argv[0] : YK_UNDEFINED, 1); }
static yk builtin_object_entries(void *c, yk s, uint64_t argc, const yk *argv) { (void)c, (void)s; return object_parts(argc > 0 ? argv[0] : YK_UNDEFINED, 2); }
static yk builtin_object_assign(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk target = argc > 0 ? argv[0] : YK_UNDEFINED;
  for (uint64_t i = 1; i < argc; i++) {
    if (is_nullish(argv[i])) continue;
    yk_array *entries = arr(object_parts(argv[i], 2));
    for (uint32_t j = 0; j < entries->len; j++)
      yk_set(target, arr(entries->items[j])->items[0], arr(entries->items[j])->items[1]);
  }
  return target;
}
/* An ECMAScript import of a CommonJS module as a namespace (Node's interop): `default` is its
   module.exports, and each of its own enumerable properties a name, in code-unit order as a module
   namespace's keys are (ECMA-262 10.4.6), on no prototype. */
int yk_string_is(yk v, const char *p, uint64_t n);
static yk cjs_namespace_get(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)self, (void)argc, (void)argv;
  yk_closure *k = (yk_closure *)c;
  return yk_get(k->captures[0], k->captures[1]);
}
yk yk_cjs_namespace(yk exports) {
  yk ns = yk_object_of(0, NULL, NULL);
  ((yk_object *)PTR(ns))->proto = YK_NULL;
  yk keys = is_reference(exports) ? object_parts(exports, 0) : yk_array_of(0, NULL);
  yk_array *k = arr(keys);
  int has_default = 0;
  for (uint32_t i = 0; i < k->len; i++)
    if (yk_string_is(k->items[i], "default", 7)) has_default = 1;
  uint32_t n = k->len + (has_default ? 0 : 1);
  yk *items = alloc((n ? n : 1) * sizeof(yk)), *tmp = alloc((n ? n : 1) * sizeof(yk));
  for (uint32_t i = 0; i < k->len; i++) items[i] = k->items[i];
  if (!has_default) items[k->len] = ascii("default");
  merge_sort(items, tmp, n, YK_UNDEFINED);
  for (uint32_t i = 0; i < n; i++) {
    if (yk_string_is(items[i], "default", 7)) {
      yk_set(ns, items[i], exports);
      continue;
    }
    /* Each other name reads module.exports' property where it is read (a library's lazy getter
       loads its module when the program reads it). */
    yk caps[2] = {exports, items[i]};
    define_accessor((yk_object *)PTR(ns), items[i], yk_closure_new(cjs_namespace_get, 0, 2, caps), 0);
  }
  return ns;
}
/* An ECMAScript module's namespace object, marked (import() gives it as it is). */
yk yk_mark_namespace(yk ns) {
  ((yk_object *)PTR(ns))->accessors |= 2;
  return ns;
}
/* A CommonJS (or Node's) module's namespace, one per module.exports value: every import of it, static
   or import(), gets the same object. */
static yk cjs_namespaces;
static int64_t collection_find(yk_object *o, yk key);
static void collection_put(yk_object *o, yk key, yk value);
static yk new_collection(int32_t kind);
yk yk_cjs_namespace_of(yk exports) {
  if (cjs_namespaces == 0) cjs_namespaces = new_collection(1);
  yk_object *m = (yk_object *)PTR(cjs_namespaces);
  int64_t i = collection_find(m, exports);
  if (i >= 0) return arr(MORE(m)->entries->items[i])->items[1];
  yk ns = yk_cjs_namespace(exports);
  collection_put(m, exports, ns);
  return ns;
}
yk yk_cjs_namespace_once(yk *slot, yk exports) {
  if (*slot == 0) *slot = yk_cjs_namespace_of(exports);
  return *slot;
}
static yk builtin_object(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  if (argc > 0 && is_reference(argv[0])) return argv[0];
  /* ToObject: a primitive's wrapper; undefined and null an empty object. */
  if (argc > 0 && !is_nullish(argv[0])) return make_wrapper(argv[0]);
  return yk_object_of(0, NULL, NULL);
}
static yk builtin_map(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk m = new_collection(1);
  if (argc > 0 && !is_nullish(argv[0])) {
    yk_array *items = iterable_items(argv[0]);
    for (uint32_t i = 0; i < items->len; i++) {
      yk pair = items->items[i];
      collection_put((yk_object *)PTR(m), yk_get(pair, yk_number(0)), yk_get(pair, yk_number(1)));
    }
  }
  return m;
}
static yk builtin_set(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk set = new_collection(2);
  if (argc > 0 && !is_nullish(argv[0])) {
    yk_array *items = iterable_items(argv[0]);
    for (uint32_t i = 0; i < items->len; i++) collection_put((yk_object *)PTR(set), items->items[i], YK_UNDEFINED);
  }
  return set;
}

/* A built-in function's name (its `name` property). */
static yk named(yk f, yk name) {
  if (is_closure(f)) ((yk_closure *)PTR(f))->fname = name;
  else own_set(own_props(f), ascii("name"), name);
  return f;
}
/* A function's name and length as its code gives them (the lowering's, at each closure made). */
yk yk_closure_meta_key(yk f, yk name, int64_t length) {
  yk_closure *c = (yk_closure *)PTR(f);
  c->fname = name;
  c->flen = (int32_t)length;
  return f;
}
yk yk_closure_meta(yk f, const char *name, uint64_t n, int64_t length) {
  yk_closure *c = (yk_closure *)PTR(f);
  if (name != NULL) c->fname = yk_string_utf8(name, n);
  c->flen = (int32_t)length;
  return f;
}
static void name_method(yk f, yk key, const char *prefix);
/* An object literal's method or anonymous function value: named by its key (NamedEvaluation). */
yk yk_name_method(yk f, yk key) {
  name_method(f, to_property_key(key), NULL);
  return f;
}
/* A class's name, as its declaration (or binding) gives it. */
yk yk_class_name(yk f, const char *name, uint64_t n) {
  ((yk_closure *)PTR(f))->fname = yk_string_utf8(name, n);
  return f;
}
/* A method's name, from its key, unless its code named it (a symbol key: "[description]"). */
static void name_method(yk f, yk key, const char *prefix) {
  if (!is_closure(f) || ((yk_closure *)PTR(f))->fname != 0) return;
  yk n = key;
  if (is_symbol(key)) {
    yk d = ((yk_symbol *)PTR(key))->description;
    n = d == YK_UNDEFINED ? ascii("") : concat(str(concat(str(ascii("[")), str(d))), str(ascii("]")));
  }
  if (prefix != NULL) n = concat(str(ascii(prefix)), str(to_string(n)));
  ((yk_closure *)PTR(f))->fname = to_string(n);
}
static yk with_methods(yk_code code, int n, const char *const *names, const yk_code *codes) {
  yk f = code != NULL ? yk_closure_new(code, 0, 0, NULL) : yk_object_of(0, NULL, NULL);
  for (int i = 0; i < n; i++) yk_set(f, ascii(names[i]), named(yk_closure_new(codes[i], 0, 0, NULL), ascii(names[i])));
  return f;
}

/* --- RegExp: a matcher compiled from the literal (regex.ts), driven as ECMAScript drives one --- */

static int is_regexp(yk v) { return is_object(v) && ((yk_object *)PTR(v))->kind == 3; }

/* A regex literal's object: source, flags, the matcher (s, start, sticky) → indexes or null, names. */
yk yk_regexp_new(yk source, yk flags, yk matcher, yk names) {
  yk key = ascii("lastIndex"), zero = yk_number(0);
  yk v = yk_object_of(1, &key, &zero);
  set_hidden((yk_object *)PTR(v), key, 1); /* lastIndex: own, writable, not enumerable */
  yk_object *o = (yk_object *)PTR(v);
  o->kind = 3;
  more_of(o)->regex = alloc(4 * sizeof(yk));
  MORE(o)->regex[0] = source;
  MORE(o)->regex[1] = flags;
  MORE(o)->regex[2] = matcher;
  MORE(o)->regex[3] = names;
  return v;
}

static int has_flag(yk re, char f) {
  yk_string *fl = str(MORE(((yk_object *)PTR(re)))->regex[1]);
  for (uint32_t i = 0; i < fl->len; i++)
    if (UNIT(fl, i) == (uint16_t)f) return 1;
  return 0;
}

static yk substring(yk_string *s, uint32_t a, uint32_t b) {
  /* A one-byte string's part: its bytes copied, none widened and narrowed again. */
  if (one_byte(s) && b > a) {
    yk_string *r = new_bytes(b - a);
    memcpy(U8(r), U8(s) + a, b - a);
    return string_of(r);
  }
  yk_string *r = new_string(b > a ? b - a : 0);
  if (b > a) copy_units(r->u16, s, a, (b - a));
  return fresh_string(r);
}

/* The matcher at `start` (only there when sticky): the indexes array, or null. */
static yk run_matcher(yk re, yk s, uint32_t start, int sticky) {
  yk args[3] = {s, yk_number(start), yk_bool(sticky)};
  return call_value(MORE(((yk_object *)PTR(re)))->regex[2], YK_UNDEFINED, 3, args);
}

/* The match array exec gives: the matched text and the groups, with index, input, groups. */
static yk match_array(yk re, yk s, yk idx) {
  yk_array *ix = arr(idx);
  yk_array *r = new_array(ix->len / 2);
  for (uint32_t g = 0; g < ix->len / 2; g++) {
    double a = num(ix->items[2 * g]), b = num(ix->items[2 * g + 1]);
    push(r, a < 0 ? YK_UNDEFINED : substring(str(s), (uint32_t)a, (uint32_t)b));
  }
  yk v = BOX(T_ARRAY, r);
  yk_set(v, ascii("index"), ix->items[0]);
  yk_set(v, ascii("input"), s);
  yk names = MORE(((yk_object *)PTR(re)))->regex[3];
  yk groups = YK_UNDEFINED;
  for (uint32_t g = 0; g < arr(names)->len; g++)
    if (arr(names)->items[g] != YK_UNDEFINED) {
      if (groups == YK_UNDEFINED) groups = yk_object_of(0, NULL, NULL);
      yk_set(groups, arr(names)->items[g], r->items[g + 1]);
    }
  yk_set(v, ascii("groups"), groups);
  return v;
}

/* RegExpBuiltinExec. */
static yk regexp_exec(yk re, yk s) {
  s = to_string(s);
  int global = has_flag(re, 'g'), sticky = has_flag(re, 'y');
  uint32_t start = 0;
  if (global || sticky) {
    double li = to_number(yk_get(re, ascii("lastIndex")));
    li = li != li || li < 0 ? 0 : trunc(li);
    if (li > str(s)->len) {
      yk_set(re, ascii("lastIndex"), yk_number(0));
      return YK_NULL;
    }
    start = (uint32_t)li;
  }
  yk idx = run_matcher(re, s, start, sticky);
  if (idx == YK_NULL) {
    if (global || sticky) yk_set(re, ascii("lastIndex"), yk_number(0));
    return YK_NULL;
  }
  if (global || sticky) yk_set(re, ascii("lastIndex"), arr(idx)->items[1]);
  return match_array(re, s, idx);
}

/* The index after i, by code point when the regex is unicode. */
static uint32_t advance(yk_string *s, uint32_t i, int unicode) {
  if (unicode && i + 1 < s->len && UNIT(s, i) >= 0xD800 && UNIT(s, i) <= 0xDBFF && UNIT(s, i + 1) >= 0xDC00 &&
      UNIT(s, i + 1) <= 0xDFFF)
    return i + 2;
  return i + 1;
}

/* GetSubstitution: $$, $&, $`, $', $n, $nn, $<name> in a replacement string. */
static yk substitute(yk_string *rep, yk m) {
  yk_array *caps = arr(m);
  yk_string *input = str(yk_get(m, ascii("input")));
  uint32_t pos = (uint32_t)num(yk_get(m, ascii("index")));
  yk_string *matched = str(caps->items[0]);
  yk groups = yk_get(m, ascii("groups"));
  yk out = ascii("");
  for (uint32_t i = 0; i < rep->len; i++) {
    uint16_t c = UNIT(rep, i);
    if (c != '$' || i + 1 >= rep->len) {
      yk_string *one = new_string(1);
      one->u16[0] = c;
      out = concat(str(out), one);
      continue;
    }
    uint16_t d = UNIT(rep, i + 1);
    if (d == '$') out = concat(str(out), str(ascii("$"))), i++;
    else if (d == '&') out = concat(str(out), matched), i++;
    else if (d == '`') out = concat(str(out), str(substring(input, 0, pos))), i++;
    else if (d == '\'') out = concat(str(out), str(substring(input, pos + matched->len, input->len))), i++;
    else if (d >= '0' && d <= '9') {
      uint32_t n = d - '0', used = 1;
      if (i + 2 < rep->len && UNIT(rep, i + 2) >= '0' && UNIT(rep, i + 2) <= '9') {
        uint32_t nn = n * 10 + (UNIT(rep, i + 2) - '0');
        if (nn >= 1 && nn < caps->len) n = nn, used = 2;
      }
      if (n >= 1 && n < caps->len) {
        if (caps->items[n] != YK_UNDEFINED) out = concat(str(out), str(caps->items[n]));
        i += used;
      } else
        out = concat(str(out), str(ascii("$")));
    } else if (d == '<' && groups != YK_UNDEFINED) {
      uint32_t close = i + 2;
      while (close < rep->len && UNIT(rep, close) != '>') close++;
      if (close >= rep->len) {
        out = concat(str(out), str(ascii("$")));
        continue;
      }
      yk v = yk_get(groups, substring(rep, i + 2, close));
      if (v != YK_UNDEFINED) out = concat(str(out), str(to_string(v)));
      i = close;
    } else
      out = concat(str(out), str(ascii("$")));
  }
  return out;
}

/* The replacement for one match: a function's result, or the substituted string. */
static yk replacement(yk repl, yk m) {
  if (!is_closure(repl)) return substitute(str(to_string(repl)), m);
  yk_array *caps = arr(m);
  yk groups = yk_get(m, ascii("groups"));
  yk_array *args = new_array(caps->len + 3);
  for (uint32_t i = 0; i < caps->len; i++) push(args, caps->items[i]);
  push(args, yk_get(m, ascii("index")));
  push(args, yk_get(m, ascii("input")));
  if (groups != YK_UNDEFINED) push(args, groups);
  return to_string(call_value(repl, YK_UNDEFINED, args->len, args->items));
}

/* A match of a plain string at a position, as an exec result (for replace with a string pattern). */
static yk string_match(yk s, yk_string *pat, uint32_t at) {
  yk_array *r = new_array(1);
  push(r, string_of(pat));
  yk v = BOX(T_ARRAY, r);
  yk_set(v, ascii("index"), yk_number(at));
  yk_set(v, ascii("input"), s);
  yk_set(v, ascii("groups"), YK_UNDEFINED);
  return v;
}

static int64_t find_from(yk_string *s, yk_string *t, uint32_t from) {
  for (uint32_t i = from; i + t->len <= s->len; i++)
    if (units_eq(s, i, t, 0, t->len)) return i;
  return -1;
}

/* The string methods that take a pattern: 1 when name is one, with its result in *out. */
static int string_pattern_method(yk recv, yk key, uint64_t argc, const yk *argv, yk *out) {
  yk a0 = argc > 0 ? argv[0] : YK_UNDEFINED, a1 = argc > 1 ? argv[1] : YK_UNDEFINED;
  yk_string *s = str(recv);
  int replace_all = key_is(key, "replaceAll");
  if (key_is(key, "replace") || replace_all) {
    if (is_regexp(a0)) {
      int global = has_flag(a0, 'g');
      if (replace_all && !global) type_error("replaceAll must be called with a global RegExp");
      if (global) yk_set(a0, ascii("lastIndex"), yk_number(0));
      yk acc = ascii("");
      uint32_t last = 0;
      for (;;) {
        yk m = regexp_exec(a0, recv);
        if (m == YK_NULL) break;
        uint32_t at = (uint32_t)num(yk_get(m, ascii("index")));
        uint32_t len = str(arr(m)->items[0])->len;
        if (at >= last) {
          acc = concat(str(acc), str(substring(s, last, at)));
          acc = concat(str(acc), str(replacement(a1, m)));
          last = at + len;
        }
        if (!global) break;
        if (len == 0) {
          double li = num(yk_get(a0, ascii("lastIndex")));
          yk_set(a0, ascii("lastIndex"), yk_number(advance(s, (uint32_t)li, has_flag(a0, 'u'))));
        }
      }
      *out = concat(str(acc), str(substring(s, last, s->len)));
      return 1;
    }
    yk_string *pat = str(to_string(a0));
    yk acc = ascii("");
    uint32_t last = 0;
    int64_t at = find_from(s, pat, 0);
    while (at >= 0) {
      acc = concat(str(acc), str(substring(s, last, (uint32_t)at)));
      acc = concat(str(acc), str(replacement(a1, string_match(recv, pat, (uint32_t)at))));
      last = (uint32_t)at + pat->len;
      if (!replace_all) break;
      at = pat->len == 0 ? (at + 1 <= s->len ? find_from(s, pat, (uint32_t)at + 1) : -1) : find_from(s, pat, last);
    }
    *out = concat(str(acc), str(substring(s, last, s->len)));
    return 1;
  }
  if (key_is(key, "match") || key_is(key, "matchAll") || key_is(key, "search")) {
    if (!is_regexp(a0)) type_error("a pattern that is not a regex literal (a dynamic RegExp) is not in the native runtime");
    if (key_is(key, "search")) {
      yk saved = yk_get(a0, ascii("lastIndex"));
      yk idx = run_matcher(a0, recv, 0, has_flag(a0, 'y'));
      yk_set(a0, ascii("lastIndex"), saved);
      *out = idx == YK_NULL ? yk_number(-1) : arr(idx)->items[0];
      return 1;
    }
    int all = key_is(key, "matchAll");
    if (all && !has_flag(a0, 'g')) type_error("matchAll must be called with a global RegExp");
    if (!all && !has_flag(a0, 'g')) {
      *out = regexp_exec(a0, recv);
      return 1;
    }
    yk_set(a0, ascii("lastIndex"), yk_number(0));
    yk_array *r = new_array(4);
    for (;;) {
      yk m = regexp_exec(a0, recv);
      if (m == YK_NULL) break;
      push(r, all ? m : arr(m)->items[0]);
      if (str(arr(m)->items[0])->len == 0) {
        double li = num(yk_get(a0, ascii("lastIndex")));
        yk_set(a0, ascii("lastIndex"), yk_number(advance(s, (uint32_t)li, has_flag(a0, 'u'))));
      }
    }
    *out = !all && r->len == 0 ? YK_NULL : BOX(T_ARRAY, r);
    return 1;
  }
  if (key_is(key, "split") && is_regexp(a0)) {
    /* RegExp.prototype[@@split]: sticky matches at each position, with the captures between. */
    uint32_t limit = a1 == YK_UNDEFINED ? 0xFFFFFFFFu : to_uint32(a1);
    yk_array *r = new_array(4);
    if (limit == 0) return *out = BOX(T_ARRAY, r), 1;
    if (s->len == 0) {
      if (run_matcher(a0, recv, 0, 1) == YK_NULL) push(r, recv);
      return *out = BOX(T_ARRAY, r), 1;
    }
    int unicode = has_flag(a0, 'u');
    uint32_t p = 0, q = 0;
    while (q < s->len) {
      yk idx = run_matcher(a0, recv, q, 1);
      if (idx == YK_NULL) {
        q = advance(s, q, unicode);
        continue;
      }
      uint32_t e = (uint32_t)num(arr(idx)->items[1]);
      if (e > s->len) e = s->len;
      if (e == p) {
        q = advance(s, q, unicode);
        continue;
      }
      push(r, substring(s, p, q));
      if (r->len == limit) return *out = BOX(T_ARRAY, r), 1;
      for (uint32_t g = 1; g < arr(idx)->len / 2; g++) {
        double a = num(arr(idx)->items[2 * g]), b = num(arr(idx)->items[2 * g + 1]);
        push(r, a < 0 ? YK_UNDEFINED : substring(s, (uint32_t)a, (uint32_t)b));
        if (r->len == limit) return *out = BOX(T_ARRAY, r), 1;
      }
      p = e;
      q = p;
    }
    push(r, substring(s, p, s->len));
    return *out = BOX(T_ARRAY, r), 1;
  }
  return 0;
}

/* --- the global functions, as values --- */

static int is_generator_return(yk v);
/* __yakccTry(body, handler, finalizer): a try statement, as the TypeScript lowering's runtime has it. */
static yk builtin_try(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  yk body = argv[0], handler_fn = argc > 1 ? argv[1] : YK_UNDEFINED, fin = argc > 2 ? argv[2] : YK_UNDEFINED;
  yk r;
  int threw = protected_call(body, 0, NULL, &r);
  if (threw && is_closure(handler_fn) && !is_generator_return(r)) {
    yk exc = r;
    threw = protected_call(handler_fn, 1, &exc, &r);
  }
  if (is_closure(fin)) {
    yk done = call_value(fin, YK_UNDEFINED, 0, NULL);
    if (is_array(done) && arr(done)->len > 0 && strict_equal(arr(done)->items[0], yk_number(1))) return done;
  }
  if (threw) yk_throw(r);
  return r;
}

static yk builtin_error_named(const char *name, uint64_t argc, const yk *argv) {
  int has = argc > 0 && argv[0] != YK_UNDEFINED;
  yk e = make_error_of(name, has ? to_string(argv[0]) : YK_UNDEFINED, has);
  /* InstallErrorCause: options' own or inherited cause, not enumerable. */
  if (argc > 1 && is_object(argv[1]) && yk_in(ascii("cause"), argv[1]) == YK_TRUE) {
    own_set((yk_object *)PTR(e), ascii("cause"), yk_get(argv[1], ascii("cause")));
    set_hidden((yk_object *)PTR(e), ascii("cause"), 1);
  }
  return e;
}
static yk builtin_error(void *c, yk s, uint64_t argc, const yk *argv) { (void)c, (void)s; return builtin_error_named("Error", argc, argv); }
static yk builtin_type_error(void *c, yk s, uint64_t argc, const yk *argv) { (void)c, (void)s; return builtin_error_named("TypeError", argc, argv); }
static yk builtin_range_error(void *c, yk s, uint64_t argc, const yk *argv) { (void)c, (void)s; return builtin_error_named("RangeError", argc, argv); }
static yk builtin_syntax_error(void *c, yk s, uint64_t argc, const yk *argv) { (void)c, (void)s; return builtin_error_named("SyntaxError", argc, argv); }
static yk builtin_eval_error(void *c, yk s, uint64_t argc, const yk *argv) { (void)c, (void)s; return builtin_error_named("EvalError", argc, argv); }
static yk builtin_reference_error(void *c, yk s, uint64_t argc, const yk *argv) { (void)c, (void)s; return builtin_error_named("ReferenceError", argc, argv); }
static yk builtin_uri_error(void *c, yk s, uint64_t argc, const yk *argv) { (void)c, (void)s; return builtin_error_named("URIError", argc, argv); }
/* AggregateError(errors, message): an Error whose errors are the iterable's values. */
static yk builtin_aggregate_error(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk e = builtin_error_named("AggregateError", argc > 1 ? argc - 1 : 0, argv + 1);
  yk_array *items = iterable_items(argc > 0 ? argv[0] : YK_UNDEFINED);
  own_set((yk_object *)PTR(e), ascii("errors"), BOX(T_ARRAY, items));
  set_hidden((yk_object *)PTR(e), ascii("errors"), 1);
  return e;
}

/* --- WeakMap, WeakSet, WeakRef, FinalizationRegistry (#1331) ---
   A weak collection is a Map or Set whose prototype is its own intrinsic one: the collector keeps
   whatever is reachable, so holding the keys strongly only keeps more alive, which nothing can
   observe (no WeakRef here is ever cleared, no finalization callback ever runs). */
/* A WeakMap's or WeakSet's ext: marks it weak (a Map's and a Set's is NULL). */
static int weak_marker;
static yk weak_collection(int kind, int which, uint64_t argc, const yk *argv) {
  yk c = new_collection(kind);
  ((yk_object *)PTR(c))->proto = intrinsic_proto(which);
  ((yk_object *)PTR(c))->ext = &weak_marker;
  if (argc > 0 && !is_nullish(argv[0])) {
    yk_array *items = iterable_items(argv[0]);
    for (uint32_t i = 0; i < items->len; i++) {
      yk e = items->items[i];
      if (kind == 1) collection_put((yk_object *)PTR(c), yk_get(e, yk_number(0)), yk_get(e, yk_number(1)));
      else collection_put((yk_object *)PTR(c), e, YK_UNDEFINED);
    }
  }
  return c;
}
static yk builtin_weak_map(void *c, yk s, uint64_t argc, const yk *argv) { (void)c, (void)s; return weak_collection(1, I_WEAKMAP, argc, argv); }
static yk builtin_weak_set(void *c, yk s, uint64_t argc, const yk *argv) { (void)c, (void)s; return weak_collection(2, I_WEAKSET, argc, argv); }
static yk builtin_weak_ref(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk target = argc > 0 ? argv[0] : YK_UNDEFINED;
  if (!is_object(target) && !is_closure(target) && !is_array(target) && !is_symbol(target))
    type_error("WeakRef: invalid target");
  yk r = yk_object_of(0, NULL, NULL);
  ((yk_object *)PTR(r))->kind = 11;
  yk *box = alloc(sizeof(yk));
  *box = target;
  ((yk_object *)PTR(r))->ext = box;
  return r;
}
static yk builtin_finalization_registry(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  if (argc == 0 || !is_closure(argv[0])) type_error("FinalizationRegistry: cleanup must be callable");
  yk r = yk_object_of(0, NULL, NULL);
  ((yk_object *)PTR(r))->kind = 12;
  return r;
}

/* --- Date (ECMA-262 21.4): a time value, milliseconds since the epoch (NaN when invalid). Local time
   is UTC here (offset 0). --- */
static double date_value(yk d) { return *(double *)((yk_object *)PTR(d))->ext; }
static yk date_new(double t) {
  yk r = yk_object_of(0, NULL, NULL);
  ((yk_object *)PTR(r))->kind = 10;
  double *box = alloc(sizeof(double));
  *box = t;
  ((yk_object *)PTR(r))->ext = box;
  return r;
}
static int is_date(yk v) { return is_object(v) && ((yk_object *)PTR(v))->kind == 10; }
/* V8's Date (src/date/date.cc, dateparser.cc), shaved (atoms/v8-date.ts), through
   atoms/v8/date.cc's bound points. */
#define V8_TIME_CLIP _ZN2v88internal9DateCache8TimeClipEd
static double time_clip(double t) { return num(V8_(V8_TIME_CLIP, yk_number(t))); }
/* MakeDay + MakeTime + MakeDate, then TimeClip: a time value from its fields (month from 0). */
static double make_date(double y, double mon, double day, double h, double mi, double sec, double ms) {
  return num(V8(yk_v8_make_date, yk_number(y), yk_number(mon), yk_number(day), yk_number(h),
                yk_number(mi), yk_number(sec), yk_number(ms)));
}
static double date_now(void) {
  struct timespec ts;
  clock_gettime(CLOCK_REALTIME, &ts);
  return (double)ts.tv_sec * 1000.0 + (double)(ts.tv_nsec / 1000000);
}
/* Date.parse: V8's ParseDateTimeString (ISO 8601 and the legacy forms; local time is UTC). */
static double date_parse(yk v) {
  yk_string *s = str(to_string(v));
  uint16_t *owned;
  double d = num(V8(yk_v8_date_parse, v8p(wide_units(s, 0, s->len, &owned)), v8i(s->len)));
  free(owned);
  return d;
}
static yk builtin_date(void *c, yk s, uint64_t argc, const yk *argv);
/* new Date(…): now; a time value; a date's; a string parsed; or the fields (local, so UTC here). */
static yk date_construct(uint64_t argc, const yk *argv) {
  if (argc == 0) return date_new(date_now());
  if (argc == 1) {
    yk v = argv[0];
    if (is_date(v)) return date_new(date_value(v));
    v = to_primitive(v);
    if (is_string(v)) return date_new(date_parse(v));
    return date_new(time_clip(to_number(v)));
  }
  double f[7] = {0, 0, 1, 0, 0, 0, 0};
  for (uint64_t i = 0; i < argc && i < 7; i++) f[i] = to_number(argv[i]);
  if (isfinite(f[0])) {
    double yi = trunc(f[0]);
    if (yi >= 0 && yi <= 99) f[0] = 1900 + yi;
  }
  return date_new(time_clip(make_date(f[0], f[1], f[2], f[3], f[4], f[5], f[6])));
}
/* A time value's fields, as V8's date cache breaks it down: year, month (0-11), day, weekday,
   hours, minutes, seconds, milliseconds. */
static void date_fields(double t, double out[8]) {
  int f[8];
  V8(yk_v8_date_fields, yk_number(t), v8p(f));
  for (int i = 0; i < 8; i++) out[i] = f[i];
}
/* V8's ToDateString (src/date/date.cc, shaved: atoms/v8-date.ts), in its modes (ToDateStringMode):
   0 the local date (toDateString), 1 the local time (toTimeString), 2 both (toString), 3 UTC's
   (toUTCString), 4 ISO 8601's (toISOString). Local time is UTC (atoms/v8/date.cc). */
static yk date_to_string(double t, int mode) {
  char buf[128];
  uint32_t n = (uint32_t)num(V8(yk_v8_date_to_string, yk_number(t), v8i(mode), v8p(buf)));
  return yk_string_utf8(buf, n);
}
/* toString's (date_string's) forms, by the runtime's numbering: 0 toString, 1 toDateString, 2
   toTimeString, 3 toUTCString. */
static yk date_string(double t, int what) {
  static const int mode[4] = {2, 0, 1, 3};
  return date_to_string(t, mode[what]);
}
static yk date_iso(double t) {
  if (t != t) range_error("Invalid time value");
  return date_to_string(t, 4);
}
/* A Date method by its key, or 0 when it is not one. */
static int date_method(yk recv, yk key, uint64_t argc, const yk *argv, yk *out) {
  double t = date_value(recv);
  if (key_is(key, "getTime") || key_is(key, "valueOf")) return *out = yk_number(t), 1;
  if (key_is(key, "toISOString")) return *out = date_iso(t), 1;
  if (key_is(key, "toJSON")) return *out = t != t ? YK_NULL : date_iso(t), 1;
  if (key_is(key, "toString")) return *out = date_string(t, 0), 1;
  if (key_is(key, "toDateString")) return *out = date_string(t, 1), 1;
  if (key_is(key, "toTimeString")) return *out = date_string(t, 2), 1;
  if (key_is(key, "toUTCString") || key_is(key, "toGMTString")) return *out = date_string(t, 3), 1;
  if (key_is(key, "getTimezoneOffset")) return *out = t != t ? yk_number(NAN) : yk_number(0), 1;
  static const char *const getters[] = {"FullYear", "Month", "Date", "Day", "Hours", "Minutes", "Seconds", "Milliseconds"};
  if (is_string(key) && str(key)->len > 3 && UNIT(str(key), 0) == 'g' && UNIT(str(key), 1) == 'e' && UNIT(str(key), 2) == 't') {
    yk_string *k = str(key);
    uint32_t from = 3;
    if (k->len > 6 && UNIT(k, 3) == 'U' && UNIT(k, 4) == 'T' && UNIT(k, 5) == 'C') from = 6;
    for (int g = 0; g < 8; g++) {
      size_t gl = strlen(getters[g]);
      if (k->len - from != gl) continue;
      int same = 1;
      for (size_t j = 0; j < gl; j++)
        if (UNIT(k, from + j) != (uint16_t)getters[g][j]) same = 0;
      if (!same) continue;
      if (t != t) return *out = yk_number(NAN), 1;
      double f[8];
      date_fields(t, f);
      return *out = yk_number(f[g]), 1;
    }
    if (key_is(key, "getYear")) {
      if (t != t) return *out = yk_number(NAN), 1;
      double f[8];
      date_fields(t, f);
      return *out = yk_number(f[0] - 1900), 1;
    }
  }
  if (key_is(key, "setTime")) {
    double v = time_clip(to_number(argc > 0 ? argv[0] : YK_UNDEFINED));
    *(double *)((yk_object *)PTR(recv))->ext = v;
    return *out = yk_number(v), 1;
  }
  /* setFullYear … setMilliseconds (and the UTC forms: the same, local time being UTC). */
  static const char *const setters[] = {"FullYear", "Month", "Date", "Hours", "Minutes", "Seconds", "Milliseconds"};
  static const int field_of[] = {0, 1, 2, 4, 5, 6, 7};
  static const int arity[] = {3, 2, 1, 4, 3, 2, 1};
  if (is_string(key) && str(key)->len > 3 && UNIT(str(key), 0) == 's' && UNIT(str(key), 1) == 'e' && UNIT(str(key), 2) == 't') {
    yk_string *k = str(key);
    uint32_t from = 3;
    if (k->len > 6 && UNIT(k, 3) == 'U' && UNIT(k, 4) == 'T' && UNIT(k, 5) == 'C') from = 6;
    for (int g = 0; g < 7; g++) {
      size_t gl = strlen(setters[g]);
      if (k->len - from != gl) continue;
      int same = 1;
      for (size_t j = 0; j < gl; j++)
        if (UNIT(k, from + j) != (uint16_t)setters[g][j]) same = 0;
      if (!same) continue;
      double f[8];
      if (t != t) {
        if (g != 0) return *out = yk_number(NAN), 1;
        date_fields(0, f);
      } else
        date_fields(t, f);
      double fields[8] = {f[0], f[1], f[2], 0, f[4], f[5], f[6], f[7]};
      for (int a = 0; a < arity[g] && (uint64_t)a < argc; a++) {
        int idx = field_of[g] + a;
        if (idx == 3) idx = 4; /* after Date comes Hours */
        fields[idx] = to_number(argv[a]);
      }
      if (argc == 0) fields[field_of[g]] = NAN;
      double v = time_clip(make_date(fields[0], fields[1], fields[2], fields[4], fields[5], fields[6], fields[7]));
      *(double *)((yk_object *)PTR(recv))->ext = v;
      return *out = yk_number(v), 1;
    }
  }
  return 0;
}
static yk date_static_now(void *c, yk s, uint64_t argc, const yk *argv) { (void)c, (void)s, (void)argc, (void)argv; return yk_number(date_now()); }
static yk date_static_parse(void *c, yk s, uint64_t argc, const yk *argv) { (void)c, (void)s; return yk_number(date_parse(argc > 0 ? argv[0] : YK_UNDEFINED)); }
static yk date_static_utc(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  double f[7] = {NAN, 0, 1, 0, 0, 0, 0};
  for (uint64_t i = 0; i < argc && i < 7; i++) f[i] = to_number(argv[i]);
  if (isfinite(f[0])) {
    double yi = trunc(f[0]);
    if (yi >= 0 && yi <= 99) f[0] = 1900 + yi;
  }
  return yk_number(time_clip(make_date(f[0], f[1], f[2], f[3], f[4], f[5], f[6])));
}
/* Date called as a function: the current time's string. */
static yk builtin_date(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s, (void)argc, (void)argv;
  return date_string(date_now(), 0);
}
#include "rx.h"
/* RegExp(pattern, flags): a RegExp's copy (its source, flags and matcher); a pattern given as a string
   (or a RegExp with other flags) compiled at run time (rx.h). */
static yk builtin_regexp(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk p = argc > 0 ? argv[0] : YK_UNDEFINED;
  yk fl = argc > 1 ? argv[1] : YK_UNDEFINED;
  if (is_regexp(p) && fl == YK_UNDEFINED) {
    yk_object *o = (yk_object *)PTR(p);
    return yk_regexp_new(MORE(o)->regex[0], MORE(o)->regex[1], MORE(o)->regex[2], MORE(o)->regex[3]);
  }
  yk source = is_regexp(p) ? MORE(((yk_object *)PTR(p)))->regex[0] : p == YK_UNDEFINED ? ascii("(?:)") : to_string(p);
  yk flags = fl == YK_UNDEFINED ? (is_regexp(p) ? MORE(((yk_object *)PTR(p)))->regex[1] : ascii("")) : to_string(fl);
  if (str(source)->len == 0) source = ascii("(?:)");
  yk matcher, names;
  rx_compile(source, flags, &matcher, &names);
  return yk_regexp_new(source, flags, matcher, names);
}

/* parseFloat (Runtime_StringParseFloat): V8's StringToDouble, trailing junk allowed. */
static double parse_float(yk_string *s) {
  uint16_t *owned, buf[WIDE_SMALL];
  double d = units_to_double(wide_small(s, 0, s->len, buf, &owned), s->len, 16);
  free(owned);
  return d;
}

/* parseInt: an optional sign, the radix's digits (16 after 0x when the radix allows), else NaN. */
static double parse_int(yk_string *s, yk radix_v) {
  uint32_t i = 0;
  while (i < s->len && is_space(UNIT(s, i))) i++;
  int neg = 0;
  if (i < s->len && (UNIT(s, i) == '+' || UNIT(s, i) == '-')) neg = UNIT(s, i++) == '-';
  int32_t radix = to_int32(radix_v);
  int strip = 1;
  if (radix != 0) {
    if (radix < 2 || radix > 36) return NAN;
    if (radix != 16) strip = 0;
  } else
    radix = 10;
  if (strip && i + 1 < s->len && UNIT(s, i) == '0' && (UNIT(s, i + 1) == 'x' || UNIT(s, i + 1) == 'X')) {
    i += 2;
    radix = 16;
  }
  double r = 0;
  int any = 0;
  for (; i < s->len; i++) {
    uint16_t c = UNIT(s, i);
    int d = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'z' ? c - 'a' + 10 : c >= 'A' && c <= 'Z' ? c - 'A' + 10 : 99;
    if (d >= radix) break;
    r = r * radix + d;
    any = 1;
  }
  if (!any) return NAN;
  return neg ? -r : r;
}

static yk builtin_parse_float(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  return yk_number(parse_float(str(to_string(argc > 0 ? argv[0] : YK_UNDEFINED))));
}
static yk builtin_parse_int(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  return yk_number(parse_int(str(to_string(argc > 0 ? argv[0] : YK_UNDEFINED)), argc > 1 ? argv[1] : YK_UNDEFINED));
}
static yk builtin_is_nan(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  double d = to_number(argc > 0 ? argv[0] : YK_UNDEFINED);
  return yk_bool(d != d);
}
static yk builtin_is_finite(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  double d = to_number(argc > 0 ? argv[0] : YK_UNDEFINED);
  return yk_bool(d == d && !isinf(d));
}
/* Object.is: SameValue (NaN is NaN; 0 is not -0). */
static yk builtin_object_is(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  yk a = argc > 0 ? argv[0] : YK_UNDEFINED, b = argc > 1 ? argv[1] : YK_UNDEFINED;
  if (is_number(a) && is_number(b)) {
    double x = num(a), y = num(b);
    if (x != x && y != y) return YK_TRUE;
    if (x == 0 && y == 0) return yk_bool((1 / x < 0) == (1 / y < 0));
    return yk_bool(x == y);
  }
  return yk_bool(strict_equal(a, b));
}
/* Number.isFinite, isInteger, isSafeInteger and isNaN: false for anything but a number. */
static yk builtin_number_is_finite(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  if (argc == 0 || !is_number(argv[0])) return YK_FALSE;
  double d = num(argv[0]);
  return yk_bool(d == d && !isinf(d));
}
static yk builtin_number_is_integer(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  if (argc == 0 || !is_number(argv[0])) return YK_FALSE;
  double d = num(argv[0]);
  return yk_bool(d == d && !isinf(d) && trunc(d) == d);
}
static yk builtin_number_is_safe_integer(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  if (argc == 0 || !is_number(argv[0])) return YK_FALSE;
  double d = num(argv[0]);
  return yk_bool(d == d && !isinf(d) && trunc(d) == d && fabs(d) <= 9007199254740991.0);
}
static yk builtin_number_is_nan(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  return yk_bool(argc > 0 && is_number(argv[0]) && num(argv[0]) != num(argv[0]));
}
/* Array(n) and new Array(n): n holes, read as undefined; Array(a, b, …): those elements. */
static yk builtin_array(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  if (argc == 1 && is_number(argv[0])) {
    double d = num(argv[0]);
    if (d < 0 || d > 4294967295.0 || d != floor(d)) {
      fprintf(stderr, "RangeError: Invalid array length\n");
      exit(70);
    }
    yk_array *a = new_array((uint32_t)d);
    for (uint32_t i = 0; i < (uint32_t)d; i++) push(a, YK_UNDEFINED);
    for (uint32_t i = 0; i < (uint32_t)d; i++) array_mark_hole(a, i, 1);
    return BOX(T_ARRAY, a);
  }
  return yk_array_of(argc, argv);
}

/* --- case mapping (String.prototype.toUpperCase / toLowerCase): ICU's u_strToUpper and
   u_strToLower with the root locale, as V8 calls them where Node builds it with ICU
   (Intl::ConvertToUpper and ConvertToLower): ICU's ustrcase.cpp and ucase.cpp, shaved
   (atoms/icu-case.ts, its entries yk_icu_to_upper and yk_icu_to_lower), Final_Sigma and the
   full mappings theirs. --- */
static yk case_convert(yk v, int upper) {
  yk_string *s = str(v);
  /* A code unit maps to at most three (ucase's full mappings). */
  int32_t cap = (int32_t)s->len * 3 + 1;
  uint16_t *out = scratch((size_t)cap * sizeof(uint16_t));
  int32_t err = 0;
  uint16_t *owned;
  const uint16_t *in = wide_units(s, 0, s->len, &owned);
  int32_t n = upper ? v8int(V8(yk_icu_to_upper, v8p(out), v8i(cap), v8p(in), v8i(s->len), v8p(&err)))
                    : v8int(V8(yk_icu_to_lower, v8p(out), v8i(cap), v8p(in), v8i(s->len), v8p(&err)));
  free(owned);
  /* U_FAILURE: none is possible with this capacity and a string's units. */
  if (err > 0) abort();
  yk_string *r = new_string((uint32_t)n);
  memcpy(r->u16, out, (size_t)n * 2);
  free(out);
  return fresh_string(r);
}

/* --- URI handling (ECMA-262 19.2.6) and the legacy escape/unescape (B.2.1) --- */
static _Noreturn void uri_error(void) {
  yk_throw(make_error("URIError", ascii("URI malformed")));
}
static int in_set(uint16_t c, const char *set) {
  if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')) return 1;
  return c < 128 && c != 0 && strchr(set, (char)c) != NULL;
}
/* Encode: each code unit outside the unescaped set as the %XX bytes of its code point's UTF-8. */
static yk uri_encode(yk v, const char *unescaped) {
  yk_string *s = str(to_string(v));
  yk_array *parts = new_array(4);
  uint16_t *out = scratch(((size_t)s->len * 12 + 2) * sizeof(uint16_t));
  uint32_t n = 0;
  static const char hex[] = "0123456789ABCDEF";
  for (uint32_t i = 0; i < s->len; i++) {
    uint16_t c = UNIT(s, i);
    if (in_set(c, unescaped)) {
      out[n++] = c;
      continue;
    }
    uint32_t cp = c;
    if (c >= 0xDC00 && c <= 0xDFFF) uri_error();
    if (c >= 0xD800 && c <= 0xDBFF) {
      if (i + 1 >= s->len || UNIT(s, i + 1) < 0xDC00 || UNIT(s, i + 1) > 0xDFFF) uri_error();
      cp = 0x10000 + ((c - 0xD800) << 10) + (UNIT(s, ++i) - 0xDC00);
    }
    uint8_t b[4];
    int k;
    if (cp < 0x80) b[0] = (uint8_t)cp, k = 1;
    else if (cp < 0x800) b[0] = (uint8_t)(0xC0 | cp >> 6), b[1] = (uint8_t)(0x80 | (cp & 63)), k = 2;
    else if (cp < 0x10000)
      b[0] = (uint8_t)(0xE0 | cp >> 12), b[1] = (uint8_t)(0x80 | ((cp >> 6) & 63)), b[2] = (uint8_t)(0x80 | (cp & 63)), k = 3;
    else
      b[0] = (uint8_t)(0xF0 | cp >> 18), b[1] = (uint8_t)(0x80 | ((cp >> 12) & 63)),
      b[2] = (uint8_t)(0x80 | ((cp >> 6) & 63)), b[3] = (uint8_t)(0x80 | (cp & 63)), k = 4;
    for (int j = 0; j < k; j++) {
      out[n++] = '%';
      out[n++] = (uint16_t)hex[b[j] >> 4];
      out[n++] = (uint16_t)hex[b[j] & 15];
    }
  }
  (void)parts;
  yk_string *r = new_string(n);
  memcpy(r->u16, out, (size_t)n * 2);
  free(out);
  return fresh_string(r);
}
static int hex_value(uint16_t c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}
/* Decode: each %XX… as the UTF-8 it is (a reserved character's escape kept as it is). */
static yk uri_decode(yk v, const char *reserved) {
  yk_string *s = str(to_string(v));
  uint16_t *out = scratch(((size_t)s->len + 2) * sizeof(uint16_t));
  uint32_t n = 0;
  for (uint32_t i = 0; i < s->len; i++) {
    uint16_t c = UNIT(s, i);
    if (c != '%') {
      out[n++] = c;
      continue;
    }
    uint32_t start = i;
    if (i + 2 >= s->len || hex_value(UNIT(s, i + 1)) < 0 || hex_value(UNIT(s, i + 2)) < 0) uri_error();
    uint8_t b = (uint8_t)(hex_value(UNIT(s, i + 1)) * 16 + hex_value(UNIT(s, i + 2)));
    i += 2;
    if (b < 0x80) {
      if (reserved[0] != 0 && strchr(reserved, (char)b) != NULL && b != 0)
        for (uint32_t j = start; j <= i; j++) out[n++] = UNIT(s, j);
      else
        out[n++] = b;
      continue;
    }
    int k = (b & 0xE0) == 0xC0 ? 2 : (b & 0xF0) == 0xE0 ? 3 : (b & 0xF8) == 0xF0 ? 4 : 0;
    if (k == 0) uri_error();
    uint32_t cp = b & (0xFF >> (k + 1));
    for (int j = 1; j < k; j++) {
      if (i + 3 >= s->len || UNIT(s, i + 1) != '%') uri_error();
      int h1 = hex_value(UNIT(s, i + 2)), h2 = hex_value(UNIT(s, i + 3));
      if (h1 < 0 || h2 < 0) uri_error();
      uint8_t cb = (uint8_t)(h1 * 16 + h2);
      if ((cb & 0xC0) != 0x80) uri_error();
      cp = (cp << 6) | (cb & 63);
      i += 3;
    }
    static const uint32_t least[5] = {0, 0, 0x80, 0x800, 0x10000};
    if (cp < least[k] || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) uri_error();
    if (cp < 0x10000) out[n++] = (uint16_t)cp;
    else {
      cp -= 0x10000;
      out[n++] = (uint16_t)(0xD800 + (cp >> 10));
      out[n++] = (uint16_t)(0xDC00 + (cp & 0x3FF));
    }
  }
  yk_string *r = new_string(n);
  memcpy(r->u16, out, (size_t)n * 2);
  free(out);
  return fresh_string(r);
}
static yk builtin_encode_uri_component(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  return uri_encode(argc > 0 ? argv[0] : YK_UNDEFINED, "-_.!~*'()");
}
static yk builtin_encode_uri(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  return uri_encode(argc > 0 ? argv[0] : YK_UNDEFINED, "-_.!~*'();/?:@&=+$,#");
}
static yk builtin_decode_uri_component(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  return uri_decode(argc > 0 ? argv[0] : YK_UNDEFINED, "");
}
static yk builtin_decode_uri(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  return uri_decode(argc > 0 ? argv[0] : YK_UNDEFINED, ";/?:@&=+$,#");
}
static yk builtin_escape(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk_string *in = str(to_string(argc > 0 ? argv[0] : YK_UNDEFINED));
  uint16_t *out = scratch(((size_t)in->len * 6 + 2) * sizeof(uint16_t));
  uint32_t n = 0;
  static const char hex[] = "0123456789ABCDEF";
  for (uint32_t i = 0; i < in->len; i++) {
    uint16_t ch = UNIT(in, i);
    if (in_set(ch, "@*_+-./")) out[n++] = ch;
    else if (ch < 256) {
      out[n++] = '%', out[n++] = (uint16_t)hex[ch >> 4], out[n++] = (uint16_t)hex[ch & 15];
    } else {
      out[n++] = '%', out[n++] = 'u';
      for (int sh = 12; sh >= 0; sh -= 4) out[n++] = (uint16_t)hex[(ch >> sh) & 15];
    }
  }
  yk_string *r = new_string(n);
  memcpy(r->u16, out, (size_t)n * 2);
  free(out);
  return fresh_string(r);
}
static yk builtin_unescape(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk_string *in = str(to_string(argc > 0 ? argv[0] : YK_UNDEFINED));
  yk_string *r = new_string(in->len);
  uint32_t n = 0;
  for (uint32_t i = 0; i < in->len; i++) {
    uint16_t ch = UNIT(in, i);
    if (ch == '%' && i + 5 < in->len && UNIT(in, i + 1) == 'u') {
      int h[4], ok = 1;
      for (int j = 0; ok && j < 4; j++) ok = (h[j] = hex_value(UNIT(in, i + 2 + j))) >= 0;
      if (ok) {
        r->u16[n++] = (uint16_t)(h[0] << 12 | h[1] << 8 | h[2] << 4 | h[3]);
        i += 5;
        continue;
      }
    }
    if (ch == '%' && i + 2 < in->len && hex_value(UNIT(in, i + 1)) >= 0 && hex_value(UNIT(in, i + 2)) >= 0) {
      r->u16[n++] = (uint16_t)(hex_value(UNIT(in, i + 1)) * 16 + hex_value(UNIT(in, i + 2)));
      i += 2;
      continue;
    }
    r->u16[n++] = ch;
  }
  r->len = n;
  return fresh_string(r);
}
/* eval: no code is compiled at run time here. */
static yk builtin_eval(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s, (void)argc, (void)argv;
  type_error("eval compiles code at run time, which the native runtime does not");
  return YK_UNDEFINED;
}
static yk builtin_string(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  if (argc > 0 && is_symbol(argv[0])) return symbol_descriptive(argv[0]);
  return argc == 0 ? ascii("") : to_string(argv[0]);
}
/* Symbol([description]): a new symbol (new Symbol throws: it is no constructor). */
static yk builtin_symbol(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  return symbol_new(argc > 0 && argv[0] != YK_UNDEFINED ? to_string(argv[0]) : YK_UNDEFINED);
}
/* Symbol.for(key): the registry's symbol for the string, made once; Symbol.keyFor(sym): its key. */
static yk symbol_registry = 0;
static yk symbol_for(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  yk key = to_string(argc > 0 ? argv[0] : YK_UNDEFINED), known;
  if (symbol_registry == 0) symbol_registry = yk_object_of(0, NULL, NULL);
  if (own_get((yk_object *)PTR(symbol_registry), key, &known)) return known;
  yk sym = symbol_new(key);
  ((yk_symbol *)PTR(sym))->registered = 1;
  own_set((yk_object *)PTR(symbol_registry), key, sym);
  return sym;
}
static yk symbol_key_for(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  yk v = argc > 0 ? argv[0] : YK_UNDEFINED;
  if (!is_symbol(v)) type_error("the value is not a symbol");
  return ((yk_symbol *)PTR(v))->registered ? ((yk_symbol *)PTR(v))->description : YK_UNDEFINED;
}
static yk symbol_to_string_m(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)argc, (void)argv;
  if (!is_symbol(self)) type_error("Symbol.prototype.toString requires that 'this' be a Symbol");
  return symbol_descriptive(self);
}
static yk symbol_value_of_m(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)argc, (void)argv;
  return self;
}
static yk symbol_global(void) {
  static const char *const m[2] = {"for", "keyFor"};
  static const yk_code k[2] = {symbol_for, symbol_key_for};
  yk f = with_methods(builtin_symbol, 2, m, k);
  for (int i = 0; i < N_WELL_KNOWN; i++) yk_set(f, ascii(well_known_names[i]), well_known_symbol(i));
  return f;
}
/* A symbol's members: description, toString, valueOf. */
static int symbol_member(yk sym, yk key, yk *out) {
  static yk fns[2];
  if (key_is(key, "description")) return *out = ((yk_symbol *)PTR(sym))->description, 1;
  if (key_is(key, "toString")) {
    if (fns[0] == 0) fns[0] = yk_closure_new(symbol_to_string_m, 1, 0, NULL);
    return *out = fns[0], 1;
  }
  if (key_is(key, "valueOf")) {
    if (fns[1] == 0) fns[1] = yk_closure_new(symbol_value_of_m, 1, 0, NULL);
    return *out = fns[1], 1;
  }
  return 0;
}
static yk builtin_number(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  if (argc > 0) {
    yk v = to_primitive(argv[0]);
    if (is_bigint(v)) return yk_number(big_to_double_v(v));
  }
  return yk_number(argc == 0 ? 0 : to_number(argv[0]));
}
static yk builtin_boolean(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  return yk_bool(argc > 0 && yk_truthy(argv[0]));
}

/* --- promises, async functions and generators (#1295) ---
 *
 * A Promise follows ECMA-262 §27.2: resolving functions with their already-resolved flag, a thenable
 * resolved through a NewPromiseResolveThenableJob, reactions run as jobs in one FIFO queue. An async
 * function and a generator run on a stack of their own (a coroutine): `await` and `yield` suspend it,
 * and a job (for await) or next() (for a generator) resumes it, so the lowering of their bodies is
 * the lowering of any function's. `await v` is PerformPromiseThen(PromiseResolve(v), resume), as the
 * specification has it since ES2019: one job after v settles.
 */

typedef struct reaction {
  int kind;           /* 0 on fulfilment, 1 on rejection */
  yk handler;         /* a function, or 0: the value passes on */
  yk derived;         /* the promise its result settles, or 0 */
  struct coro *resume; /* an await's coroutine, resumed with the value (or with it thrown) */
} reaction;

typedef struct {
  int state; /* 0 pending, 1 fulfilled, 2 rejected */
  yk value;
  reaction **on_fulfil, **on_reject;
  uint32_t n, cap;
  int handled; /* [[PromiseIsHandled]]: a reaction was ever added */
} promise_state;

typedef struct coro {
  ucontext_t ctx, back;
  handler *handlers;   /* its own handler chain while it is suspended */
  int state;           /* 0 not started, 1 suspended, 2 running, 3 done */
  int kind;            /* 0 an async function's, 1 a generator's */
  int mode;            /* how it is resumed: 0 with a value, 1 with it thrown, 2 returning it */
  yk transfer;         /* the value it is resumed with, or yields */
  yk_closure *fn;
  yk self;
  uint64_t argc;
  yk *argv;
  yk promise;          /* an async function's result */
  yk result;           /* when done: what it returned, or threw */
  int threw;
  yk returning;        /* a generator's return(v): the v */
  int returned;        /* done by a return() it was going through (not by its body's end) */
  void *stack;
  int awaiting;           /* an async generator's: suspended at an await (a job resumes it) */
  yk_array *requests;     /* an async generator's queue: [mode, value, promise] for each request */
  void *map;              /* its stack's mapping (a guard region below the stack), or 0 */
  uintptr_t saved_sp;     /* where its stack was left: suspended, or resuming another */
  int scanned;            /* its stack scanned in this collection */
} coro;

/* A coroutine's stack: the main stack's size, mapped (pages given as touched), a region below it
   mapped with no access, so running past it faults where a call's depth check does not reach. */
#if YK_GC
#define CORO_STACK ((size_t)8 << 20)
#define CORO_GUARD ((size_t)64 << 10)
#define CORO_MARGIN ((size_t)256 << 10)
#else
/* (With no collector: a heap block, never given back.) */
#define CORO_STACK ((size_t)1 << 20)
#define CORO_MARGIN ((size_t)64 << 10)
#endif
static coro *current_coro, *starting_coro;
/* The lowest frame address a call may make on the running coroutine's stack, or 0 on the main one. */
static uintptr_t coro_stack_low(void) {
  return current_coro != NULL && current_coro->stack != NULL ? (uintptr_t)current_coro->stack + CORO_MARGIN : 0;
}
/* yk_stack_limit for the stack now running: the coroutine's, else the main one's. */
static void stack_limit_set(void) {
  uintptr_t low = coro_stack_low();
  yk_stack_limit = low != 0 ? low : yk_stack_low;
}
/* The coroutines with a stack (started, not done), and stacks given back, kept for the next. */
static coro **coros = NULL;
static size_t ncoros = 0, capcoros = 0;
static void *spare_maps[64];
static size_t nspare = 0;
#if YK_GC
static void coro_stack_new(coro *co) {
  void *m = nspare > 0 ? spare_maps[--nspare] : NULL;
  if (m == NULL) {
    m = mmap(NULL, CORO_GUARD + CORO_STACK, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE, -1, 0);
    if (m == MAP_FAILED) abort();
    if (mmap((uint8_t *)m + CORO_GUARD, CORO_STACK, PROT_READ | PROT_WRITE,
             MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE | MAP_FIXED, -1, 0) == MAP_FAILED)
      abort();
  }
  co->map = m;
  co->stack = (uint8_t *)m + CORO_GUARD;
  if (ncoros == capcoros) {
    capcoros = capcoros == 0 ? 256 : capcoros * 2;
    coros = realloc(coros, capcoros * sizeof *coros);
    if (coros == NULL) abort();
  }
  coros[ncoros++] = co;
}
static void coro_stack_free(coro *co) {
  if (co->map == NULL) return;
  if (nspare < sizeof spare_maps / sizeof *spare_maps) spare_maps[nspare++] = co->map;
  else munmap(co->map, CORO_GUARD + CORO_STACK);
  co->map = NULL;
  co->stack = NULL;
  for (size_t i = 0; i < ncoros; i++)
    if (coros[i] == co) {
      coros[i] = coros[--ncoros];
      break;
    }
}
#else
static void coro_stack_new(coro *co) { co->stack = alloc(CORO_STACK); }
static void coro_stack_free(coro *co) { co->stack = NULL; }
#endif
#if YK_GC
static void gc_mark_coroutines(const void *probe) {
  for (size_t i = 0; i < ncoros; i++) coros[i]->scanned = 0;
  for (int more = 1; more;) {
    more = 0;
    for (size_t i = 0; i < ncoros; i++) {
      coro *co = coros[i];
      /* A running one (current, or resuming another) is live; a suspended one when reached. */
      if (co->scanned || (co->state != 2 && !gc_is_marked(co))) continue;
      co->scanned = 1;
      more = 1;
      gc_consider((uintptr_t)co);
      uintptr_t from = co == current_coro ? (uintptr_t)probe : co->saved_sp;
      uintptr_t top = (uintptr_t)co->stack + CORO_STACK;
      if (from >= (uintptr_t)co->stack && from < top) gc_scan((const void *)from, (const void *)top);
      gc_drain();
    }
  }
}
static void gc_sweep_coroutines(void) {
  for (size_t i = 0; i < ncoros;) {
    coro *co = coros[i];
    if (co->state != 2 && !gc_is_marked(co)) coro_stack_free(co); /* takes it out of the list */
    else i++;
  }
}
#endif

/* --- stack traces (#1361 P2): the program's frames, by their return addresses --- */

/* The program's frame table (emitNativeModules'): each module function's entry and its module, each
   module's file, and the end of the program's code; absent in a program with none (a harness's). */
typedef struct {
  const void *fn;
  int32_t module;
} yk_frame_entry;
extern const yk_frame_entry yk_frame_table[] __attribute__((weak));
extern const int64_t yk_frame_count __attribute__((weak));
extern const char *const yk_module_files[] __attribute__((weak));
extern const void *const yk_frame_end_ptr __attribute__((weak));
static yk_frame_entry *frames_sorted = NULL;
static int64_t frames_n = 0;
/* The entries by address (a heapsort: no C library's qsort with none linked). */
static void frames_sift(yk_frame_entry *a, int64_t i, int64_t n) {
  for (;;) {
    int64_t c = 2 * i + 1;
    if (c >= n) return;
    if (c + 1 < n && (uintptr_t)a[c + 1].fn > (uintptr_t)a[c].fn) c++;
    if ((uintptr_t)a[c].fn <= (uintptr_t)a[i].fn) return;
    yk_frame_entry t = a[i];
    a[i] = a[c];
    a[c] = t;
    i = c;
  }
}
static void frames_sort(yk_frame_entry *a, int64_t n) {
  for (int64_t i = n / 2; i-- > 0;) frames_sift(a, i, n);
  for (int64_t e = n; e-- > 1;) {
    yk_frame_entry t = a[0];
    a[0] = a[e];
    a[e] = t;
    frames_sift(a, 0, e);
  }
}
/* The module of the function a return address is in, or -1 outside the program's code. */
static int32_t frame_module(uintptr_t ret) {
  if (frames_sorted == NULL) {
    if (&yk_frame_count == NULL || yk_frame_count == 0) return -1;
    frames_n = yk_frame_count;
    frames_sorted = scratch((size_t)frames_n * sizeof *frames_sorted);
    memcpy(frames_sorted, yk_frame_table, (size_t)frames_n * sizeof *frames_sorted);
    frames_sort(frames_sorted, frames_n);
  }
  if (ret < (uintptr_t)frames_sorted[0].fn || ret >= (uintptr_t)yk_frame_end_ptr) return -1;
  int64_t lo = 0, hi = frames_n - 1;
  while (lo < hi) {
    int64_t mid = (lo + hi + 1) / 2;
    if ((uintptr_t)frames_sorted[mid].fn <= ret) lo = mid;
    else hi = mid - 1;
  }
  return frames_sorted[lo].module;
}
/* The modules of the program's frames from the caller's out, at most `max`, along the frame-pointer
   chain on the running stack (a coroutine's, or the main one's). */
static int program_frames(int32_t *out, int max) {
  if (&yk_frame_count == NULL || yk_frame_count == 0) return 0;
  uintptr_t *fp = (uintptr_t *)__builtin_frame_address(0);
  uintptr_t top;
#if YK_GC
  top = current_coro != NULL && current_coro->stack != NULL ? (uintptr_t)current_coro->stack + CORO_STACK : gc_stack_top;
#else
  top = (uintptr_t)fp + ((uintptr_t)64 << 20);
#endif
  int n = 0;
  for (int steps = 0; fp != NULL && n < max && steps < 4096; steps++) {
    if ((uintptr_t)fp + 16 > top) break;
    uintptr_t ret = fp[1];
    uintptr_t *next = (uintptr_t *)fp[0];
    int32_t m = frame_module(ret);
    if (m >= 0) out[n++] = m;
    if (next <= fp) break;
    fp = next;
  }
  return n;
}
static yk module_file(int32_t m) { return yk_string_utf8(yk_module_files[m], strlen(yk_module_files[m])); }
/* A CallSite (V8's): what is known of a frame, its file; no function name, line or column. */
static yk callsite_file(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)argc, (void)argv;
  return yk_get(self, ascii("__file"));
}
/* What else a CallSite tells: a constant, the closure's one capture. */
static yk callsite_constant(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)self, (void)argc, (void)argv;
  return ((yk_closure *)c)->captures[0];
}
static yk callsite_proto = 0;
static yk callsite_of(yk file) {
  if (callsite_proto == 0) {
    callsite_proto = yk_object_of(0, NULL, NULL);
    /* Each method: the file's getter (no constant), or a constant (null, false, true, undefined). */
    struct {
      const char *name;
      yk constant;
    } methods[] = {
        {"getFileName", 0}, {"getScriptNameOrSourceURL", 0}, {"toString", 0},
        {"getFunctionName", YK_NULL}, {"getMethodName", YK_NULL}, {"getTypeName", YK_NULL},
        {"getLineNumber", YK_NULL}, {"getColumnNumber", YK_NULL}, {"getEnclosingLineNumber", YK_NULL},
        {"getEnclosingColumnNumber", YK_NULL}, {"getPromiseIndex", YK_NULL}, {"getScriptHash", YK_NULL},
        {"isNative", YK_FALSE}, {"isEval", YK_FALSE}, {"isConstructor", YK_FALSE},
        {"isAsync", YK_FALSE}, {"isPromiseAll", YK_FALSE}, {"isToplevel", YK_TRUE},
        {"getThis", YK_UNDEFINED}, {"getFunction", YK_UNDEFINED}, {"getEvalOrigin", YK_UNDEFINED},
    };
    for (size_t i = 0; i < sizeof methods / sizeof *methods; i++) {
      yk k = methods[i].constant;
      yk code = k == 0 ? yk_closure_new(callsite_file, 1, 0, NULL) : yk_closure_new(callsite_constant, 1, 1, &k);
      yk f = named(code, ascii(methods[i].name));
      own_set((yk_object *)PTR(callsite_proto), ascii(methods[i].name), f);
      set_hidden((yk_object *)PTR(callsite_proto), ascii(methods[i].name), 1);
    }
  }
  yk o = yk_object_of(0, NULL, NULL);
  yk_object_set_proto(o, callsite_proto);
  own_set((yk_object *)PTR(o), ascii("__file"), file);
  set_hidden((yk_object *)PTR(o), ascii("__file"), 1);
  return o;
}
static int stack_busy = 0;
static yk stack_of(yk error, yk header) {
  if (stack_busy) return header;
  int32_t mods[64];
  yk errorCtor = yk_global("Error", 5);
  yk limit = is_object(errorCtor) || is_closure(errorCtor) ? yk_get(errorCtor, ascii("stackTraceLimit")) : YK_UNDEFINED;
  double want = is_number(limit) ? to_number(limit) : 10;
  int max = !(want > 0) ? 0 : want > 64 ? 64 : (int)want;
  int n = program_frames(mods, max);
  yk prepare = is_object(errorCtor) || is_closure(errorCtor) ? yk_get(errorCtor, ascii("prepareStackTrace")) : YK_UNDEFINED;
  if (is_closure(prepare)) {
    /* A program's Error.prepareStackTrace: called with the error and its CallSites (V8 calls it at
       the stack's first read; the runtime, as the stack is made). */
    yk sites[64];
    for (int i = 0; i < n; i++) sites[i] = callsite_of(module_file(mods[i]));
    yk args[2] = {error, yk_array_of((uint64_t)n, sites)};
    stack_busy = 1;
    yk r;
    int threw = protected_call(prepare, 2, args, &r);
    stack_busy = 0;
    if (threw) yk_throw(r);
    return r;
  }
  yk s = header;
  for (int i = 0; i < n; i++)
    s = concat(str(concat(str(s), str(ascii("\n    at ")))), str(module_file(mods[i])));
  return s;
}
#if YK_GC
static int gc_in_coroutine(void) { return current_coro != NULL; }
#endif
/* A generator's return() unwinds its body as a throw no catch sees, and finally blocks do. */
static yk generator_return_token;
static int is_generator_return(yk v) { return generator_return_token != 0 && v == generator_return_token; }

static int is_promise(yk v) { return is_object(v) && ((yk_object *)PTR(v))->kind == 4; }
static promise_state *pstate(yk p) { return (promise_state *)((yk_object *)PTR(p))->ext; }

static yk promise_new(void) {
  yk p = yk_object_of(0, NULL, NULL);
  ((yk_object *)PTR(p))->kind = 4;
  ((yk_object *)PTR(p))->ext = alloc(sizeof(promise_state));
  return p;
}

/* The job queue. */
typedef struct {
  int type;     /* 0 a reaction, 1 a thenable to resolve a promise with */
  reaction *r;
  yk argument;
  yk promise, thenable, then;
} job;
static job *jobs;
static size_t jobs_head, jobs_tail, jobs_cap;
static void enqueue(job j) {
  if (jobs_tail == jobs_cap) {
    if (jobs_head > 0) {
      memmove(jobs, jobs + jobs_head, (jobs_tail - jobs_head) * sizeof(job));
      jobs_tail -= jobs_head;
      jobs_head = 0;
    } else {
      size_t old = jobs_cap;
      jobs_cap = jobs_cap == 0 ? 64 : jobs_cap * 2;
      jobs = grow(jobs, old * sizeof(job), jobs_cap * sizeof(job));
    }
  }
  jobs[jobs_tail++] = j;
}

/* HostPromiseRejectionTracker (#1361 P2): a boot program over Node's library sets the hook (V8's
   promise reject callback: type 0 rejected with no handler, 1 a handler added after); without one,
   the runtime keeps the promises rejected with no handler and, once the jobs are done, an unhandled
   one ends the program as Node's default does. */
static yk reject_hook = 0;
static yk_array *unhandled_rejections = NULL;
static void push(yk_array *a, yk v);
static yk_array *new_array(uint32_t cap);
static void track_rejection(yk p, int type, yk reason) {
  if (is_closure(reject_hook)) {
    yk args[3] = {yk_number(type), p, reason};
    call_value(reject_hook, YK_UNDEFINED, 3, args);
  } else if (type == 0) {
    if (unhandled_rejections == NULL) unhandled_rejections = new_array(4);
    push(unhandled_rejections, p);
  }
}
static void settle(yk p, int state, yk value) {
  promise_state *s = pstate(p);
  if (s->state != 0) return;
  s->state = state;
  s->value = value;
  if (state == 2 && !s->handled) track_rejection(p, 0, value);
  /* TriggerPromiseReactions: each of the settled side, in order, as a job. */
  for (uint32_t i = 0; i < s->n; i++)
    enqueue((job){0, state == 1 ? s->on_fulfil[i] : s->on_reject[i], value, 0, 0, 0});
  s->n = 0;
}
static void reject_promise(yk p, yk reason) { settle(p, 2, reason); }

static yk then_of(yk x, int *threw);
/* The promise's resolve function, without its flag: a thenable is resolved through a job. */
static void resolve_promise(yk p, yk x) {
  if (x == p) {
    reject_promise(p, make_error("TypeError", ascii("Chaining cycle detected for promise #<Promise>")));
    return;
  }
  if (!is_object(x) && !is_closure(x)) {
    settle(p, 1, x);
    return;
  }
  int threw;
  yk then = then_of(x, &threw);
  if (threw) {
    reject_promise(p, then);
    return;
  }
  if (!is_closure(then)) {
    settle(p, 1, x);
    return;
  }
  enqueue((job){1, NULL, 0, p, x, then});
}

/* CreateResolvingFunctions: resolve and reject sharing one already-resolved flag. */
static yk resolving_code(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)self;
  yk_closure *k = (yk_closure *)c;
  yk_array *flag = arr(k->captures[1]);
  if (flag->items[0] == YK_TRUE) return YK_UNDEFINED;
  flag->items[0] = YK_TRUE;
  yk v = argc > 0 ? argv[0] : YK_UNDEFINED;
  if (k->captures[2] == YK_TRUE) reject_promise(k->captures[0], v);
  else resolve_promise(k->captures[0], v);
  return YK_UNDEFINED;
}
static void resolving_functions(yk p, yk *resolve, yk *reject) {
  yk flag = yk_array_of(1, (yk[]){YK_FALSE});
  *resolve = yk_closure_new(resolving_code, 0, 3, (yk[]){p, flag, YK_FALSE});
  *reject = yk_closure_new(resolving_code, 0, 3, (yk[]){p, flag, YK_TRUE});
}

static int protected_call_with(yk f, yk self, uint64_t argc, const yk *argv, yk *result) {
  handler h;
  h.prev = handlers;
  handlers = &h;
  if (setjmp(h.env) == 0) {
    yk r = call_value(f, self, argc, argv);
    handlers = h.prev;
    *result = r;
    return 0;
  }
  handlers = h.prev;
  *result = thrown;
  return 1;
}

/* PerformPromiseThen. */
static void perform_then(yk p, yk on_fulfil, yk on_reject, yk derived, coro *resume) {
  reaction *f = alloc(sizeof(reaction)), *r = alloc(sizeof(reaction));
  *f = (reaction){0, is_closure(on_fulfil) ? on_fulfil : 0, derived, resume};
  *r = (reaction){1, is_closure(on_reject) ? on_reject : 0, derived, resume};
  promise_state *s = pstate(p);
  if (s->state == 2 && !s->handled) track_rejection(p, 1, YK_UNDEFINED);
  s->handled = 1;
  if (s->state == 0) {
    if (s->n == s->cap) {
      uint32_t old = s->cap;
      s->cap = s->cap == 0 ? 2 : s->cap * 2;
      s->on_fulfil = grow(s->on_fulfil, old * sizeof(reaction *), s->cap * sizeof(reaction *));
      s->on_reject = grow(s->on_reject, old * sizeof(reaction *), s->cap * sizeof(reaction *));
    }
    s->on_fulfil[s->n] = f;
    s->on_reject[s->n++] = r;
  } else
    enqueue((job){0, s->state == 1 ? f : r, s->value, 0, 0, 0});
}

/* PromiseResolve(%Promise%, x): a promise is itself; anything else a promise resolved with it. */
static yk promise_resolve(yk x) {
  if (is_promise(x)) return x;
  yk p = promise_new();
  resolve_promise(p, x);
  return p;
}

static void coro_resume(coro *co, yk value, int mode);
static void async_finish(coro *co);
static void agen_drive(struct coro *co, yk value, int mode);

static void run_job(job j) {
  if (j.type == 1) {
    /* NewPromiseResolveThenableJob: then.call(thenable, resolve, reject). */
    yk resolve, reject, r;
    resolving_functions(j.promise, &resolve, &reject);
    if (protected_call_with(j.then, j.thenable, 2, (yk[]){resolve, reject}, &r))
      call_value(reject, YK_UNDEFINED, 1, &r);
    return;
  }
  reaction *re = j.r;
  if (re->resume != NULL) {
    if (re->resume->kind == 2) {
      agen_drive(re->resume, j.argument, re->kind);
      return;
    }
    coro_resume(re->resume, j.argument, re->kind);
    if (re->resume->state == 3) async_finish(re->resume);
    return;
  }
  if (re->handler == 0) {
    if (re->derived != 0) {
      if (re->kind == 0) resolve_promise(re->derived, j.argument);
      else reject_promise(re->derived, j.argument);
    }
    return;
  }
  yk r;
  int threw = protected_call_with(re->handler, YK_UNDEFINED, 1, &j.argument, &r);
  if (re->derived == 0) return;
  if (threw) reject_promise(re->derived, r);
  else resolve_promise(re->derived, r);
}

/* Runs the jobs until there are none. */
void yk_drain(void) {
  while (jobs_head < jobs_tail) {
    job j = jobs[jobs_head++];
    run_job(j);
  }
  jobs_head = jobs_tail = 0;
}

/* --- coroutines --- */

static void coro_main(void) {
  coro *co = starting_coro;
  handler h;
  h.prev = NULL;
  handlers = &h;
  if (setjmp(h.env) == 0) {
    co->result = co->fn->code(co->fn, co->fn->has_this ? co->self : YK_UNDEFINED, co->argc, co->argv);
    co->threw = 0;
  } else if (is_generator_return(thrown)) {
    co->result = co->returning;
    co->threw = 0;
    co->returned = 1;
  } else {
    co->result = thrown;
    co->threw = 1;
  }
  handlers = NULL;
  co->state = 3;
  setcontext(&co->back);
}

static void coro_resume(coro *co, yk value, int mode) {
  coro *prev = current_coro;
  handler *saved = handlers;
  co->transfer = value;
  co->mode = mode;
  /* Its stack is made before it is current: a collection in that alloc is still on the stack it
     was called from, which it scans as that (from gc_main_sp only once the switch is made). */
  if (co->state == 0) coro_stack_new(co);
  current_coro = co;
  stack_limit_set();
  if (co->state == 0) {
    getcontext(&co->ctx);
    co->ctx.uc_stack.ss_sp = co->stack;
    co->ctx.uc_stack.ss_size = CORO_STACK;
    co->ctx.uc_link = NULL;
    makecontext(&co->ctx, coro_main, 0);
    starting_coro = co;
  } else
    handlers = co->handlers;
  co->state = 2;
  /* Leaving the main stack: the collector scans it from here up while the coroutine runs. "Here"
     is this jmp_buf, below the registers this function's prologue saved (a caller's value held in a
     callee-saved register is there, or still in a register setjmp writes here), not this frame's
     address, above them. */
  uintptr_t main_sp = gc_main_sp;
  jmp_buf main_regs;
  setjmp(main_regs);
  if (prev == NULL) gc_main_sp = (uintptr_t)&main_regs;
  else prev->saved_sp = (uintptr_t)&main_regs; /* the resuming coroutine's frames, from here */
  swapcontext(&co->back, &co->ctx);
  gc_main_sp = main_sp;
  current_coro = prev;
  stack_limit_set();
  handlers = saved;
  if (co->state == 3) coro_stack_free(co); /* done: its stack is the next one's */
}

/* Suspends the running coroutine; what it is resumed with, and how (0 next, 1 throw, 2 return). */
static yk coro_suspend_mode(yk out, int *mode) {
  coro *co = current_coro;
  co->transfer = out;
  co->handlers = handlers;
  co->state = 1;
  jmp_buf regs; /* (its callee-saved registers are in ctx too; its frames from here up are scanned) */
  setjmp(regs);
  co->saved_sp = (uintptr_t)&regs;
  swapcontext(&co->ctx, &co->back);
  *mode = co->mode;
  return co->transfer;
}

/* The running generator returns `value` through whatever it is in (its finally blocks run). */
static void generator_return_through(yk value) {
  current_coro->returning = value;
  if (generator_return_token == 0) generator_return_token = BOX(T_INTERNAL, alloc(sizeof(int32_t) * 2));
  yk_throw(generator_return_token);
}

/* Suspends the running coroutine; what it is resumed with is returned, thrown, or returned through. */
static yk coro_suspend(yk out) {
  coro *co = current_coro;
  co->transfer = out;
  co->handlers = handlers;
  co->state = 1;
  swapcontext(&co->ctx, &co->back);
  if (co->mode == 1) yk_throw(co->transfer);
  if (co->mode == 2) {
    co->returning = co->transfer;
    if (generator_return_token == 0) generator_return_token = BOX(T_INTERNAL, alloc(sizeof(int32_t) * 2));
    yk_throw(generator_return_token);
  }
  return co->transfer;
}

static coro *coro_new(int kind, yk_closure *c, yk self, uint64_t argc, const yk *argv) {
  coro *co = alloc(sizeof(coro));
  co->kind = kind;
  co->fn = c;
  co->self = self;
  co->argc = argc;
  co->argv = alloc((argc > 0 ? argc : 1) * sizeof(yk));
  memcpy(co->argv, argv, (size_t)argc * sizeof(yk));
  return co;
}

/* --- async functions --- */

static void async_finish(coro *co) {
  if (co->threw) reject_promise(co->promise, co->result);
  else resolve_promise(co->promise, co->result);
}

static yk async_call(void *c, yk self, uint64_t argc, const yk *argv) {
  coro *co = coro_new(0, (yk_closure *)c, self, argc, argv);
  co->promise = promise_new();
  coro_resume(co, YK_UNDEFINED, 0);
  if (co->state == 3) async_finish(co);
  return co->promise;
}

/* await v. */
yk yk_await(yk v) {
  coro *co = current_coro;
  if (co == NULL || co->kind == 1) type_error("await is only valid in async functions here");
  perform_then(promise_resolve(v), 0, 0, 0, co);
  co->awaiting = 1;
  return coro_suspend(YK_UNDEFINED);
}

/* --- async generators (ECMA-262 27.6) ---
 *
 * An object (kind 9) over a coroutine and a queue of requests: next, throw and return each queue one
 * with a new promise, and the body runs while there are requests. It runs until it awaits (a job
 * resumes it), yields (the front request is fulfilled with { value, done: false }, and the next
 * request, if any, resumes it), or completes (each request left is settled as done).
 */
static yk iter_result(yk value, int done);
static void agen_settle(coro *co, int rejected, yk value, int done) {
  yk_array *q = co->requests;
  yk p = q->items[2];
  memmove(q->items, q->items + 3, (size_t)(q->len - 3) * sizeof(yk));
  q->len -= 3;
  if (rejected) reject_promise(p, value);
  else resolve_promise(p, iter_result(value, done));
}
static void agen_drive(coro *co, yk value, int mode) {
  for (;;) {
    if (co->requests->len == 0 && co->state != 2) return;
    if (co->state == 3 || (co->state == 0 && mode != 0)) {
      /* Done, or asked to throw or return before it started: each request is settled as done. */
      co->state = 3;
      while (co->requests->len > 0) {
        int m = (int)to_number(co->requests->items[0]);
        yk v = co->requests->items[1];
        if (m == 1) agen_settle(co, 1, v, 1);
        else agen_settle(co, 0, m == 2 ? v : YK_UNDEFINED, 1);
      }
      return;
    }
    co->awaiting = 0;
    coro_resume(co, value, mode);
    if (co->state == 3) {
      if (co->requests->len > 0) agen_settle(co, co->threw, co->result, 1);
      value = YK_UNDEFINED;
      mode = 0;
      continue;
    }
    if (co->awaiting) return;
    /* It yielded: the front request has its value; the next one, if any, resumes it. */
    if (co->requests->len > 0) agen_settle(co, 0, co->transfer, 0);
    if (co->requests->len == 0) return;
    mode = (int)to_number(co->requests->items[0]);
    value = co->requests->items[1];
  }
}
static yk agen_request(yk self, int mode, yk value) {
  yk p = promise_new();
  if (!is_object(self) || ((yk_object *)PTR(self))->kind != 9) {
    reject_promise(p, make_error("TypeError", ascii("not an async generator")));
    return p;
  }
  coro *co = (coro *)((yk_object *)PTR(self))->ext;
  push(co->requests, yk_number(mode));
  push(co->requests, value);
  push(co->requests, p);
  /* Idle (not started, at a yield, or done) with this the only request: it runs now. */
  if (co->requests->len == 3 && co->state != 2 && !co->awaiting) agen_drive(co, value, mode);
  return p;
}
static yk agen_next(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c;
  return agen_request(self, 0, argc > 0 ? argv[0] : YK_UNDEFINED);
}
static yk agen_throw(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c;
  return agen_request(self, 1, argc > 0 ? argv[0] : YK_UNDEFINED);
}
static yk agen_return(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c;
  return agen_request(self, 2, argc > 0 ? argv[0] : YK_UNDEFINED);
}
static yk agen_new(void *c, yk self, uint64_t argc, const yk *argv);

/* --- generators --- */

static yk agen_new(void *c, yk self, uint64_t argc, const yk *argv) {
  yk g = yk_object_of(0, NULL, NULL);
  ((yk_object *)PTR(g))->kind = 9;
  ((yk_object *)PTR(g))->proto = ensure_prototype(BOX(T_CLOSURE, c));
  coro *co = coro_new(2, (yk_closure *)c, self, argc, argv);
  co->requests = new_array(6);
  ((yk_object *)PTR(g))->ext = co;
  return g;
}
static yk generator_new(void *c, yk self, uint64_t argc, const yk *argv) {
  yk g = yk_object_of(0, NULL, NULL);
  ((yk_object *)PTR(g))->kind = 5;
  ((yk_object *)PTR(g))->proto = ensure_prototype(BOX(T_CLOSURE, c));
  ((yk_object *)PTR(g))->ext = coro_new(1, (yk_closure *)c, self, argc, argv);
  return g;
}

static yk iter_result(yk value, int done) {
  yk keys[2] = {ascii("value"), ascii("done")};
  yk values[2] = {value, yk_bool(done)};
  return yk_object_of(2, keys, values);
}

/* Resumes a generator; 1 with what it yielded, 0 with what it returned; a throw propagates. */
static int generator_resume(yk g, yk value, int mode, yk *out) {
  coro *co = (coro *)((yk_object *)PTR(g))->ext;
  if (co->state == 2) type_error("Generator is already running");
  if (co->state == 3 || (co->state == 0 && mode != 0)) {
    co->state = 3;
    if (mode == 1) yk_throw(value);
    *out = mode == 2 ? value : YK_UNDEFINED;
    return 0;
  }
  coro_resume(co, value, mode);
  if (co->state == 3) {
    if (co->threw) yk_throw(co->result);
    *out = co->result;
    return 0;
  }
  *out = co->transfer;
  return 1;
}
static int generator_step(yk g, yk *out) { return generator_resume(g, YK_UNDEFINED, 0, out); }

/* yield v. */
yk yk_yield(yk v) {
  coro *co = current_coro;
  if (co == NULL || co->kind == 0) type_error("yield is only valid in generators here");
  if (co->kind == 2) {
    /* An async generator awaits what it yields; what it is resumed with, it takes as a generator. */
    v = yk_await(v);
    co->awaiting = 0;
  }
  return coro_suspend(v);
}

/* yield* v: each value v's iteration gives, yielded in turn; its return value is the result. What
   the consumer sends, throws or returns is passed on to a generator delegated to, so its catch and
   finally blocks see it, as ECMAScript's yield* does (#1330). */
static yk try_gen_code(void *c, yk self, uint64_t argc, const yk *argv);
yk yk_yield_star(yk v) {
  if (current_coro != NULL && current_coro->kind == 2 && is_object(v) && ((yk_object *)PTR(v))->kind == 9) {
    /* yield* in an async generator, to another: each request passed on and its result awaited; its
       values yielded as they are. */
    coro *co = current_coro;
    yk sent = YK_UNDEFINED;
    int mode = 0;
    for (;;) {
      yk r = yk_await(agen_request(v, mode, sent));
      yk value = yk_get(r, ascii("value"));
      if (yk_truthy(yk_get(r, ascii("done")))) {
        if (mode == 2) generator_return_through(value);
        return value;
      }
      co->awaiting = 0;
      sent = coro_suspend_mode(value, &mode);
    }
  }
  if (is_object(v) && ((yk_object *)PTR(v))->kind == 5) {
    coro *co = current_coro;
    if (co == NULL || co->kind != 1) type_error("yield is only valid in generators here");
    yk sent = YK_UNDEFINED, out;
    int mode = 0;
    for (;;) {
      if (!generator_resume(v, sent, mode, &out)) {
        /* Done: by return(), this generator returns too, with what the delegate returned; so too
           when the delegate is a try statement's (the runtime's __yakccTryGen) that finished a
           return it was going through, its finally having yielded since. */
        coro *dc = (coro *)((yk_object *)PTR(v))->ext;
        if (mode == 2 || (dc->returned && dc->fn != NULL && dc->fn->code == try_gen_code)) generator_return_through(out);
        return out;
      }
      sent = coro_suspend_mode(out, &mode);
    }
  }
  yk it = yk_iter_new(v, 0), e;
  while (yk_iter_next(it, &e)) yk_yield(e);
  return YK_UNDEFINED;
}

/* __yakccTryGen(body, handler, finalizer): a try statement in a generator whose blocks yield, its
   blocks generator functions delegated to in turn (#1330). As __yakccTry, but each block is run as
   yield* block(): what the consumer sends, throws or returns reaches it. */
static yk star_code(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)self;
  return yk_yield_star(call_value(((yk_closure *)c)->captures[0], YK_UNDEFINED, argc, argv));
}
static yk try_gen_code(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  yk body = argv[0], handler_fn = argc > 1 ? argv[1] : YK_UNDEFINED, fin = argc > 2 ? argv[2] : YK_UNDEFINED;
  yk r;
  int threw = protected_call(yk_closure_new(star_code, 0, 1, &body), 0, NULL, &r);
  if (threw && is_closure(handler_fn) && !is_generator_return(r)) {
    yk exc = r;
    threw = protected_call(yk_closure_new(star_code, 0, 1, &handler_fn), 1, &exc, &r);
  }
  if (is_closure(fin)) {
    yk done = call_value(yk_closure_new(star_code, 0, 1, &fin), YK_UNDEFINED, 0, NULL);
    if (is_array(done) && arr(done)->len > 0 && strict_equal(arr(done)->items[0], yk_number(1))) return done;
  }
  if (threw) yk_throw(r);
  return r;
}

/* __yakccTryAsyncGen: __yakccTryGen in an async generator; its blocks are async generators. */
static yk try_async_gen_code(void *c, yk self, uint64_t argc, const yk *argv) {
  return try_gen_code(c, self, argc, argv);
}

/* Leaving a for…of early (a break, or a return from the loop's function) closes its iterator: a
   generator's return() runs, so its finally blocks do (IteratorClose). Done iterators are left. */
void yk_iter_close(yk itv) {
  yk_iter *it = (yk_iter *)PTR(itv);
  if (it->proto != 0) {
    /* IteratorClose: its return(), if it has one. */
    if (it->finished) return;
    it->finished = 1;
    yk ret = yk_get(it->proto, ascii("return"));
    if (is_closure(ret)) {
      yk r = call_value(ret, it->proto, 0, NULL);
      if (it->proto_async) yk_await(r);
    }
    return;
  }
  if (it->agen != 0) {
    coro *ac = (coro *)((yk_object *)PTR(it->agen))->ext;
    if (ac->state != 3) yk_await(agen_request(it->agen, 2, YK_UNDEFINED));
    return;
  }
  if (it->gen == 0) return;
  coro *co = (coro *)((yk_object *)PTR(it->gen))->ext;
  if (co->state == 3) return;
  yk out;
  generator_resume(it->gen, YK_UNDEFINED, 2, &out);
}

/* --- the methods of promises and generators --- */

static yk promise_then(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c;
  if (!is_promise(self)) type_error("Method Promise.prototype.then called on incompatible receiver");
  yk derived = promise_new();
  perform_then(self, argc > 0 ? argv[0] : 0, argc > 1 ? argv[1] : 0, derived, NULL);
  return derived;
}
static yk promise_catch(void *c, yk self, uint64_t argc, const yk *argv) {
  yk args[2] = {YK_UNDEFINED, argc > 0 ? argv[0] : YK_UNDEFINED};
  return promise_then(c, self, 2, args);
}
/* finally(f): thenFinally / catchFinally, each running f, then passing the value (or reason) on
   after the promise f's result resolves to. */
static yk value_thunk(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)self, (void)argc, (void)argv;
  return ((yk_closure *)c)->captures[0];
}
static yk thrower(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)self, (void)argc, (void)argv;
  yk_throw(((yk_closure *)c)->captures[0]);
  return YK_UNDEFINED;
}
static yk finally_step(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)self;
  yk_closure *k = (yk_closure *)c;
  yk v = argc > 0 ? argv[0] : YK_UNDEFINED;
  yk result = call_value(k->captures[0], YK_UNDEFINED, 0, NULL);
  yk p = promise_resolve(result);
  yk next = yk_closure_new(k->captures[1] == YK_TRUE ? thrower : value_thunk, 0, 1, &v);
  return promise_then(NULL, p, 1, &next);
}
static yk promise_finally(void *c, yk self, uint64_t argc, const yk *argv) {
  yk f = argc > 0 ? argv[0] : YK_UNDEFINED;
  if (!is_closure(f)) return promise_then(c, self, 2, (yk[]){f, f});
  yk on_fulfil = yk_closure_new(finally_step, 0, 2, (yk[]){f, YK_FALSE});
  yk on_reject = yk_closure_new(finally_step, 0, 2, (yk[]){f, YK_TRUE});
  return promise_then(c, self, 2, (yk[]){on_fulfil, on_reject});
}
static yk generator_next(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c;
  yk out;
  int more = generator_resume(self, argc > 0 ? argv[0] : YK_UNDEFINED, 0, &out);
  return iter_result(out, !more);
}
static yk generator_throw(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c;
  yk out;
  int more = generator_resume(self, argc > 0 ? argv[0] : YK_UNDEFINED, 1, &out);
  return iter_result(out, !more);
}
static yk generator_return(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c;
  yk out;
  int more = generator_resume(self, argc > 0 ? argv[0] : YK_UNDEFINED, 2, &out);
  return iter_result(out, !more);
}

/* A promise's or a generator's method by name, or 0. */
static yk async_member(void *obj, yk key) {
  yk_object *o = (yk_object *)obj;
  static yk fns[9];
  static const char *const names[9] = {"then", "catch", "finally", "next", "throw", "return", "next", "throw", "return"};
  static const yk_code codes[9] = {promise_then,   promise_catch, promise_finally,
                                   generator_next, generator_throw, generator_return,
                                   agen_next,      agen_throw,      agen_return};
  int from = o->kind == 4 ? 0 : o->kind == 5 ? 3 : 6;
  for (int i = from; i < from + 3; i++)
    if (key_is(key, names[i])) {
      if (fns[i] == 0) fns[i] = yk_closure_new(codes[i], 1, 0, NULL);
      return fns[i];
    }
  return 0;
}

/* Get(x, "then"), as resolving a promise with x does: a getter may throw. */
static yk then_of(yk x, int *threw) {
  *threw = 0;
  if (is_promise(x)) return async_member(PTR(x), ascii("then"));
  if (is_object(x) && ((yk_object *)PTR(x))->kind != 0) return YK_UNDEFINED;
  handler h;
  h.prev = handlers;
  handlers = &h;
  if (setjmp(h.env) == 0) {
    yk slot, r = chain_get(x, ascii("then"), &slot) ? resolve_slot(slot, x) : YK_UNDEFINED;
    handlers = h.prev;
    return r;
  }
  handlers = h.prev;
  *threw = 1;
  return thrown;
}

/* --- the Promise constructor and its statics --- */

static yk builtin_promise(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self, (void)argc, (void)argv;
  type_error("Promise constructor cannot be invoked without 'new'");
  return YK_UNDEFINED;
}
/* new Promise(executor). */
static yk promise_construct(uint64_t argc, const yk *argv) {
  yk executor = argc > 0 ? argv[0] : YK_UNDEFINED;
  if (!is_closure(executor)) type_error("Promise resolver is not a function");
  yk p = promise_new(), resolve, reject, r;
  resolving_functions(p, &resolve, &reject);
  if (protected_call_with(executor, YK_UNDEFINED, 2, (yk[]){resolve, reject}, &r))
    call_value(reject, YK_UNDEFINED, 1, &r);
  return p;
}
static yk promise_static_resolve(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  return promise_resolve(argc > 0 ? argv[0] : YK_UNDEFINED);
}

/* import(spec) (#1370): a promise of the module's namespace (an ECMAScript module's) or exports (a
   CommonJS module's), the module loaded by its require in a job (a throw rejects the promise). */
yk yk_cjs_namespace_of(yk exports);
/* An asynchronously evaluated module (one with a top-level await, or importing one): its
   namespace's evaluation promise, which import() waits for. */
static yk evaluating_modules;
void yk_module_evaluating(yk ns, yk promise) {
  if (evaluating_modules == 0) evaluating_modules = new_collection(1);
  collection_put((yk_object *)PTR(evaluating_modules), ns, promise);
}
static yk import_value(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)self, (void)argc, (void)argv;
  return ((yk_closure *)c)->captures[0];
}
static yk import_job(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)self, (void)argc, (void)argv;
  yk_closure *k = (yk_closure *)c;
  yk got = call_value(k->captures[0], YK_UNDEFINED, 1, &k->captures[1]);
  /* An ECMAScript module's namespace as it is, once it has been evaluated; a CommonJS or Node's
     module's exports as a namespace. */
  if (is_object(got) && (((yk_object *)PTR(got))->accessors & 2)) {
    if (evaluating_modules != 0) {
      yk_object *m = (yk_object *)PTR(evaluating_modules);
      int64_t i = collection_find(m, got);
      if (i >= 0) {
        yk then = yk_closure_new(import_value, 0, 1, &got);
        return call_method_key(arr(MORE(m)->entries->items[i])->items[1], ascii("then"), 1, &then);
      }
    }
    return got;
  }
  return yk_cjs_namespace_of(got);
}
yk yk_import(yk require, yk spec) {
  yk done = promise_static_resolve(NULL, YK_UNDEFINED, 0, NULL);
  yk load = yk_closure_new(import_job, 0, 2, (yk[]){require, to_string(spec)});
  return call_method_key(done, ascii("then"), 1, &load);
}
static yk promise_static_reject(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  yk p = promise_new();
  reject_promise(p, argc > 0 ? argv[0] : YK_UNDEFINED);
  return p;
}
/* Promise.all / allSettled: each element's settling recorded at its index, once. */
static yk combinator_element(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)self;
  /* captures: the result promise, the values, the index, the remaining count, the called flag,
     the shape (0 all, 1 allSettled fulfilled, 2 allSettled rejected) */
  yk_closure *k = (yk_closure *)c;
  yk_array *called = arr(k->captures[4]);
  if (called->items[0] == YK_TRUE) return YK_UNDEFINED;
  called->items[0] = YK_TRUE;
  yk v = argc > 0 ? argv[0] : YK_UNDEFINED;
  int shape = (int)num(k->captures[5]);
  if (shape != 0) {
    yk keys[2] = {ascii("status"), ascii(shape == 1 ? "value" : "reason")};
    yk values[2] = {ascii(shape == 1 ? "fulfilled" : "rejected"), v};
    v = yk_object_of(2, keys, values);
  }
  arr(k->captures[1])->items[(uint32_t)num(k->captures[2])] = v;
  yk_array *remaining = arr(k->captures[3]);
  remaining->items[0] = yk_number(num(remaining->items[0]) - 1);
  if (num(remaining->items[0]) == 0) resolve_promise(k->captures[0], k->captures[1]);
  return YK_UNDEFINED;
}
static yk promise_combine(uint64_t argc, const yk *argv, int settled) {
  yk result = promise_new(), resolve, reject;
  resolving_functions(result, &resolve, &reject);
  yk_array *items = iterable_items(argc > 0 ? argv[0] : YK_UNDEFINED);
  yk values = BOX(T_ARRAY, new_array(items->len > 0 ? items->len : 1));
  arr(values)->len = items->len;
  for (uint32_t i = 0; i < items->len; i++) arr(values)->items[i] = YK_UNDEFINED;
  yk remaining = yk_array_of(1, (yk[]){yk_number(1)});
  for (uint32_t i = 0; i < items->len; i++) {
    yk next = promise_resolve(items->items[i]);
    yk called = yk_array_of(1, (yk[]){YK_FALSE});
    yk caps[6] = {result, values, yk_number(i), remaining, called, yk_number(settled ? 1 : 0)};
    yk on_fulfil = yk_closure_new(combinator_element, 0, 6, caps);
    yk on_reject = reject;
    if (settled) {
      caps[5] = yk_number(2);
      on_reject = yk_closure_new(combinator_element, 0, 6, caps);
    }
    arr(remaining)->items[0] = yk_number(num(arr(remaining)->items[0]) + 1);
    promise_then(NULL, next, 2, (yk[]){on_fulfil, on_reject});
  }
  arr(remaining)->items[0] = yk_number(num(arr(remaining)->items[0]) - 1);
  if (num(arr(remaining)->items[0]) == 0) resolve_promise(result, values);
  return result;
}
static yk promise_static_all(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  return promise_combine(argc, argv, 0);
}
static yk promise_static_all_settled(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  return promise_combine(argc, argv, 1);
}
/* Promise.any: the first to fulfil; when all reject, an AggregateError of their reasons in order. */
static yk any_rejected(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)self;
  yk_closure *k = (yk_closure *)c; /* result, errors, index, remaining, called */
  yk_array *called = arr(k->captures[4]);
  if (called->items[0] == YK_TRUE) return YK_UNDEFINED;
  called->items[0] = YK_TRUE;
  arr(k->captures[1])->items[(uint32_t)num(k->captures[2])] = argc > 0 ? argv[0] : YK_UNDEFINED;
  yk_array *remaining = arr(k->captures[3]);
  remaining->items[0] = yk_number(num(remaining->items[0]) - 1);
  if (num(remaining->items[0]) == 0) {
    yk args[2] = {k->captures[1], ascii("All promises were rejected")};
    reject_promise(k->captures[0], builtin_aggregate_error(NULL, YK_UNDEFINED, 2, args));
  }
  return YK_UNDEFINED;
}
static yk promise_static_any(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  yk result = promise_new(), resolve, reject;
  resolving_functions(result, &resolve, &reject);
  yk_array *items = iterable_items(argc > 0 ? argv[0] : YK_UNDEFINED);
  yk errors = BOX(T_ARRAY, new_array(items->len > 0 ? items->len : 1));
  arr(errors)->len = items->len;
  for (uint32_t i = 0; i < items->len; i++) arr(errors)->items[i] = YK_UNDEFINED;
  yk remaining = yk_array_of(1, (yk[]){yk_number(items->len)});
  if (items->len == 0) {
    yk args[2] = {errors, ascii("All promises were rejected")};
    reject_promise(result, builtin_aggregate_error(NULL, YK_UNDEFINED, 2, args));
    return result;
  }
  for (uint32_t i = 0; i < items->len; i++) {
    yk caps[5] = {result, errors, yk_number(i), remaining, yk_array_of(1, (yk[]){YK_FALSE})};
    promise_then(NULL, promise_resolve(items->items[i]), 2, (yk[]){resolve, yk_closure_new(any_rejected, 0, 5, caps)});
  }
  return result;
}
static yk promise_static_race(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  yk result = promise_new(), resolve, reject;
  resolving_functions(result, &resolve, &reject);
  yk_array *items = iterable_items(argc > 0 ? argv[0] : YK_UNDEFINED);
  for (uint32_t i = 0; i < items->len; i++)
    promise_then(NULL, promise_resolve(items->items[i]), 2, (yk[]){resolve, reject});
  return result;
}

/* __yakccTryAsync(body, handler, finalizer): the async try primitive, as the TypeScript lowering's
   runtime defines it: try { try { return await body() } catch (t) { …; return await handler(t) } }
   finally { const done = await finalizer(); if (done is [1, …]) return done }. */
/* A block of the async try (an async closure), run as the try's own statements are: in the
   current async function's coroutine, its awaits suspending that function, so it takes no more
   jobs than the source's try does; its result as `await block()` would give it. */
static yk try_async_block(yk f, uint64_t argc, const yk *argv) {
  yk_closure *k = is_closure(f) ? (yk_closure *)PTR(f) : NULL;
  if (k != NULL && k->mode == 1 && !k->is_class && current_coro != NULL && current_coro->kind == 0) {
    yk r = k->code(k, YK_UNDEFINED, argc, argv);
    return is_promise(r) ? yk_await(r) : r;
  }
  return yk_await(call_value(f, YK_UNDEFINED, argc, argv));
}
static yk try_async_body(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  yk body = argv[0], handler_fn = argc > 1 ? argv[1] : YK_UNDEFINED, fin = argc > 2 ? argv[2] : YK_UNDEFINED;
  yk r;
  int threw;
  {
    handler h;
    h.prev = handlers;
    handlers = &h;
    if (setjmp(h.env) == 0) {
      r = try_async_block(body, 0, NULL);
      threw = 0;
    } else {
      r = thrown;
      threw = 1;
    }
    handlers = h.prev;
  }
  if (threw && is_closure(handler_fn) && !is_generator_return(r)) {
    yk exc = r;
    handler h;
    h.prev = handlers;
    handlers = &h;
    if (setjmp(h.env) == 0) {
      r = try_async_block(handler_fn, 1, &exc);
      threw = 0;
    } else {
      r = thrown;
      threw = 1;
    }
    handlers = h.prev;
  }
  if (is_closure(fin)) {
    yk done = try_async_block(fin, 0, NULL);
    if (is_array(done) && arr(done)->len > 0 && strict_equal(arr(done)->items[0], yk_number(1))) return done;
  }
  if (threw) yk_throw(r);
  return r;
}

/* await __yakccTryAsync(…) in an async function: the try run in its coroutine, its completion the
   await's value (the emitter's, #1276). */
yk yk_try_async_now(uint64_t argc, const yk *argv) {
  if (current_coro == NULL || current_coro->kind != 0)
    return yk_await(call_value(yk_global("__yakccTryAsync", 15), YK_UNDEFINED, argc, argv));
  return try_async_body(NULL, YK_UNDEFINED, argc, argv);
}
static yk builtin_queue_microtask(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  yk f = argc > 0 ? argv[0] : YK_UNDEFINED;
  if (!is_closure(f)) type_error("The callback must be a function");
  /* A reaction with no derived promise: the job calls f. */
  reaction *r = alloc(sizeof(reaction));
  *r = (reaction){0, f, 0, NULL};
  enqueue((job){0, r, YK_UNDEFINED, 0, 0, 0});
  return YK_UNDEFINED;
}

/* A closure's mode, set where it is made: async (1) or a generator (2). */
yk yk_closure_mode(yk f, int32_t mode) {
  ((yk_closure *)PTR(f))->mode = mode;
  return f;
}

/* After a call: the jobs run; a promise is its value, or ["rejected", String(reason)], or
   ["pending"] if nothing settles it. */
yk yk_settle(yk v) {
  yk_drain();
  if (!is_promise(v)) return v;
  promise_state *s = pstate(v);
  if (s->state == 1) return s->value;
  if (s->state == 2) return yk_array_of(2, (yk[]){ascii("rejected"), to_string(s->value)});
  return yk_array_of(1, (yk[]){ascii("pending")});
}

/*
 * A global the platform gives, by name: a function value, NaN or Infinity, or undefined when the
 * runtime has none (so a `typeof` probe for it sees what a platform without it gives).
 */
/* --- ArrayBuffer, the typed arrays, DataView and TextEncoder (ECMA-262 25.1-25.3, 23.2; WHATWG
 * Encoding) -----------------------------------------------------------------------------------
 *
 * An ArrayBuffer (object kind 6) owns its bytes; a typed array (kind 7) and a DataView (kind 8) are
 * views of one: its buffer, a byte offset and a length (elements, or bytes for a DataView), so views
 * of one buffer see each other's writes. Elements are stored as the platform's bytes; every target
 * is little-endian, and a DataView reads and writes the order it is told. A typed array's element
 * write converts as ECMA-262's does (ToInt8 … ToUint8Clamp, ToBigInt64 …); an index that is not one
 * of its elements reads undefined and writes nothing.
 */

typedef struct {
  uint32_t len;
  uint8_t *data;
} yk_buffer;
typedef struct {
  yk buffer;
  uint32_t offset, length;
  int32_t type;
} yk_view;

/* The lowering reads these fields itself (emit-llvm-boxed.ts's indexRead and lengthRead, as LLVM
   struct types): each struct's fields up to those keep this order and these types. */
struct yk_array_mirror { uint64_t map; yk props; uint64_t elements; uint32_t smi_low, len; yk *items; uint8_t *holes; uint32_t holes_n, integrity; };
struct yk_object_mirror { uint32_t len, cap; yk *keys, *values; uint16_t error_digits; uint8_t kind, spare; uint32_t accessors; yk proto; void *ext; void *more; };
struct yk_view_mirror { yk buffer; uint32_t offset, length; int32_t type; };
struct yk_buffer_mirror { uint32_t len; uint8_t *data; };
_Static_assert(offsetof(yk_array, len) == offsetof(struct yk_array_mirror, len) &&
                   offsetof(yk_array, elements) == offsetof(struct yk_array_mirror, elements) &&
                   offsetof(yk_array, holes) == offsetof(struct yk_array_mirror, holes) &&
                   offsetof(yk_array, integrity) == offsetof(struct yk_array_mirror, integrity),
               "yk_array's layout is the lowering's");
_Static_assert(offsetof(yk_array, props) == 8 && offsetof(yk_array, elements) == 16 &&
                   offsetof(yk_array, len) == 28,
               "V8's JSArray: map, properties, elements, length (a Smi: its upper half at 28)");
_Static_assert(offsetof(yk_object, kind) == offsetof(struct yk_object_mirror, kind) &&
                   offsetof(yk_object, ext) == offsetof(struct yk_object_mirror, ext),
               "yk_object's layout is the lowering's");
_Static_assert(offsetof(yk_view, buffer) == offsetof(struct yk_view_mirror, buffer) &&
                   offsetof(yk_view, offset) == offsetof(struct yk_view_mirror, offset) &&
                   offsetof(yk_view, length) == offsetof(struct yk_view_mirror, length) &&
                   offsetof(yk_view, type) == offsetof(struct yk_view_mirror, type),
               "yk_view's layout is the lowering's");
_Static_assert(offsetof(yk_buffer, data) == offsetof(struct yk_buffer_mirror, data),
               "yk_buffer's layout is the lowering's");
_Static_assert(offsetof(yk_string, map) == 0 && offsetof(yk_string, hash) == 8 &&
                   offsetof(yk_string, len) == 12 && offsetof(yk_string, u16) == 16,
               "V8's SeqTwoByteString and SeqOneByteString: map, raw hash field, length, units");
_Static_assert(offsetof(yk_rope, len) == offsetof(yk_string, len) && offsetof(yk_rope, first) == 16 &&
                   offsetof(yk_rope, second) == 24 && sizeof(yk_rope) == 32,
               "V8's ConsString: its map, raw hash field, length, first and second parts");
_Static_assert(offsetof(yk_bigint, pad) == 12 && offsetof(yk_bigint, d) == 16,
               "V8's BigInt: its map, bit field (as a .big clone's entry reads it at 8), then its digits");

enum { TA_I8, TA_U8, TA_U8C, TA_I16, TA_U16, TA_I32, TA_U32, TA_F32, TA_F64, TA_BI64, TA_BU64, TA_COUNT };
static const char *const ta_names[TA_COUNT] = {"Int8Array",   "Uint8Array",    "Uint8ClampedArray",
                                               "Int16Array",  "Uint16Array",   "Int32Array",
                                               "Uint32Array", "Float32Array",  "Float64Array",
                                               "BigInt64Array", "BigUint64Array"};
static const uint32_t ta_size[TA_COUNT] = {1, 1, 1, 2, 2, 4, 4, 4, 8, 8, 8};
#define K_BUFFER 6
#define K_TYPED 7
_Static_assert(K_TYPED == 7 && TA_U32 == 6 && TA_U8 == 1, "the kinds and element types the lowering reads");
#define K_DATAVIEW 8

static yk_object *object_of_kind(yk v, int32_t kind) {
  if (!is_object(v)) return NULL;
  yk_object *o = (yk_object *)PTR(v);
  return o->kind == kind ? o : NULL;
}
static yk_buffer *buffer_of(yk v) {
  yk_object *o = object_of_kind(v, K_BUFFER);
  return o == NULL ? NULL : (yk_buffer *)o->ext;
}
static yk_view *typed_of(yk v) {
  yk_object *o = object_of_kind(v, K_TYPED);
  return o == NULL ? NULL : (yk_view *)o->ext;
}
static yk_view *dataview_of(yk v) {
  yk_object *o = object_of_kind(v, K_DATAVIEW);
  return o == NULL ? NULL : (yk_view *)o->ext;
}
static yk new_kind(int32_t kind, void *ext) {
  yk v = yk_object_of(0, NULL, NULL);
  yk_object *o = (yk_object *)PTR(v);
  o->kind = kind;
  o->ext = ext;
  return v;
}
static yk new_buffer(uint32_t len) {
  yk_buffer *b = alloc(sizeof(yk_buffer));
  b->len = len;
  b->data = alloc_noscan(len + 1);
  memset(b->data, 0, len + 1);
  return new_kind(K_BUFFER, b);
}
static yk new_typed(int32_t type, yk buffer, uint32_t offset, uint32_t length) {
  yk_view *t = alloc(sizeof(yk_view));
  *t = (yk_view){buffer, offset, length, type};
  return new_kind(K_TYPED, t);
}
static uint8_t *view_bytes(yk_view *t) { return buffer_of(t->buffer)->data + t->offset; }
static int is_bigint_type(int32_t type) { return type == TA_BI64 || type == TA_BU64; }

/* ToIndex: a RangeError for a negative or too large value. */
static uint32_t to_index(yk v, const char *what) {
  if (v == YK_UNDEFINED) return 0;
  double d = to_number(v);
  if (d != d) d = 0;
  d = trunc(d);
  if (d < 0 || d > 4294967295.0) range_error(what);
  return (uint32_t)d;
}

/* The bits of ToUint32 of a double (modulo 2^32). */
static uint32_t double_to_u32(double d) {
  /* Below 2^63 in magnitude: its int64's low 32 bits (ToUint32's modulo), with no fmod. */
  if (fabs(d) < 9.2e18) return (uint32_t)(int64_t)d;
  if (d != d || isinf(d)) return 0;
  d = fmod(trunc(d), 4294967296.0);
  if (d < 0) d += 4294967296.0;
  return (uint32_t)d;
}
static yk_bigint *want_bigint(yk v) {
  v = to_primitive(v);
  if (v == YK_TRUE) return big(big_from_u64(1, 0));
  if (v == YK_FALSE) return big(big_from_u64(0, 0));
  if (is_string(v)) {
    yk b = big_from_string_v(v);
    if (b == 0) yk_throw(make_error("SyntaxError", ascii("Cannot convert the string to a BigInt")));
    return big(b);
  }
  if (!is_bigint(v)) type_error("Cannot convert the value to a BigInt");
  return big(v);
}

static yk ta_get(yk_view *t, uint32_t i) {
  uint8_t *p = view_bytes(t) + (size_t)i * ta_size[t->type];
  switch (t->type) {
  case TA_I8: return yk_number(*(int8_t *)p);
  case TA_U8:
  case TA_U8C: return yk_number(*p);
  case TA_I16: { int16_t x; memcpy(&x, p, 2); return yk_number(x); }
  case TA_U16: { uint16_t x; memcpy(&x, p, 2); return yk_number(x); }
  case TA_I32: { int32_t x; memcpy(&x, p, 4); return yk_number(x); }
  case TA_U32: { uint32_t x; memcpy(&x, p, 4); return yk_number(x); }
  case TA_F32: { float x; memcpy(&x, p, 4); return yk_number(x); }
  case TA_F64: { double x; memcpy(&x, p, 8); return yk_number(x); }
  case TA_BI64: { int64_t x; memcpy(&x, p, 8); return big_from_i64(x); }
  default: { uint64_t x; memcpy(&x, p, 8); return big_from_u64(x, 0); }
  }
}
/* A value converted as an element of the type: its bytes. */
static void ta_encode(int32_t type, yk value, uint8_t *p) {
  if (is_bigint_type(type)) {
    uint64_t x = big_low64(want_bigint(value));
    memcpy(p, &x, 8);
    return;
  }
  double d = to_number(value);
  switch (type) {
  case TA_I8:
  case TA_U8: *p = (uint8_t)double_to_u32(d); return;
  case TA_U8C: {
    /* ToUint8Clamp: NaN 0; clamped to [0, 255]; rounded half to even. */
    uint8_t c;
    if (d != d || d <= 0) c = 0;
    else if (d >= 255) c = 255;
    else {
      double f = floor(d);
      c = (uint8_t)(f + 0.5 < d ? f + 1 : d < f + 0.5 ? f : ((uint32_t)f % 2 == 0 ? f : f + 1));
    }
    *p = c;
    return;
  }
  case TA_I16:
  case TA_U16: { uint16_t x = (uint16_t)double_to_u32(d); memcpy(p, &x, 2); return; }
  case TA_I32:
  case TA_U32: { uint32_t x = double_to_u32(d); memcpy(p, &x, 4); return; }
  case TA_F32: { float x = (float)d; memcpy(p, &x, 4); return; }
  default: memcpy(p, &d, 8); return;
  }
}
static void ta_set(yk_view *t, uint32_t i, yk value) {
  uint8_t tmp[8];
  /* The value converts first (which may throw), then is stored. */
  ta_encode(t->type, value, tmp);
  memcpy(view_bytes(t) + (size_t)i * ta_size[t->type], tmp, ta_size[t->type]);
}

/* A key of an integer-indexed object: 1 and its index if it is a CanonicalNumericIndexString (or
   a number) that names an element; -1 if it is numeric but names none; 0 if it is not numeric. */
static int typed_index(yk key, uint32_t length, uint32_t *out) {
  double d;
  if (is_number(key)) d = num(key);
  else if (is_string(key)) {
    yk_string *s = str(key);
    if (s->len == 2 && UNIT(s, 0) == '-' && UNIT(s, 1) == '0') return -1;
    d = string_to_number(s);
    if (!string_equal(str(number_to_string(d)), s)) return 0;
  } else
    return 0;
  if (d != d || d != trunc(d) || d < 0 || (d == 0 && 1 / d < 0) || d >= length) return -1;
  *out = (uint32_t)d;
  return 1;
}

/* A typed array made from a source: its elements, each converted. */
static yk typed_from_items(int32_t type, yk_array *items) {
  yk buf = new_buffer(items->len * ta_size[type]);
  yk v = new_typed(type, buf, 0, items->len);
  yk_view *t = typed_of(v);
  for (uint32_t i = 0; i < items->len; i++) ta_set(t, i, items->items[i]);
  return v;
}
static yk_array *typed_items(yk_view *t) {
  yk_array *a = new_array(t->length);
  for (uint32_t i = 0; i < t->length; i++) push(a, ta_get(t, i));
  return a;
}

/* new T(), new T(length), new T(typedArray | arrayLike | iterable), new T(buffer, offset, length). */
static yk typed_construct(int32_t type, uint64_t argc, const yk *argv) {
  yk a0 = argc > 0 ? argv[0] : YK_UNDEFINED;
  uint32_t size = ta_size[type];
  yk_buffer *b = buffer_of(a0);
  if (b != NULL) {
    uint32_t offset = to_index(argc > 1 ? argv[1] : YK_UNDEFINED, "Start offset is out of bounds");
    if (offset % size != 0) range_error("start offset of the typed array should be a multiple of its element size");
    uint32_t length;
    if (argc > 2 && argv[2] != YK_UNDEFINED) {
      length = to_index(argv[2], "Invalid typed array length");
      if ((uint64_t)offset + (uint64_t)length * size > b->len) range_error("Invalid typed array length");
    } else {
      if (b->len % size != 0) range_error("byte length of the typed array should be a multiple of its element size");
      if (offset > b->len) range_error("Start offset is outside the bounds of the buffer");
      length = (b->len - offset) / size;
    }
    return new_typed(type, a0, offset, length);
  }
  yk_view *src = typed_of(a0);
  if (src != NULL) {
    if (is_bigint_type(type) != is_bigint_type(src->type)) type_error("Content types of the typed arrays differ");
    return typed_from_items(type, typed_items(src));
  }
  if (is_reference(a0)) return typed_from_items(type, iterable_items(a0));
  uint32_t n = to_index(a0, "Invalid typed array length");
  return new_typed(type, new_buffer(n * size), 0, n);
}

static int32_t type_of_code(yk_code code);

/* T.from(source, mapFn) and T.of(...items). */
static yk typed_from(int32_t type, uint64_t argc, const yk *argv) {
  yk_array *items = iterable_items(argc > 0 ? argv[0] : YK_UNDEFINED);
  if (argc > 1 && argv[1] != YK_UNDEFINED) {
    if (!is_closure(argv[1])) type_error("the map function is not a function");
    yk_array *mapped = new_array(items->len);
    for (uint32_t i = 0; i < items->len; i++) {
      yk args[2] = {items->items[i], yk_number(i)};
      push(mapped, call_value(argv[1], argc > 2 ? argv[2] : YK_UNDEFINED, 2, args));
    }
    items = mapped;
  }
  return typed_from_items(type, items);
}
static yk typed_of_items(int32_t type, uint64_t argc, const yk *argv) {
  yk_array *items = new_array((uint32_t)argc);
  for (uint64_t i = 0; i < argc; i++) push(items, argv[i]);
  return typed_from_items(type, items);
}

#define TYPED_BUILTINS(k)                                                                       \
  static yk builtin_ta_##k(void *c, yk s, uint64_t argc, const yk *argv) {                       \
    (void)c, (void)s;                                                                            \
    return typed_construct(k, argc, argv);                                                       \
  }                                                                                              \
  static yk builtin_ta_from_##k(void *c, yk s, uint64_t argc, const yk *argv) {                  \
    (void)c, (void)s;                                                                            \
    return typed_from(k, argc, argv);                                                            \
  }                                                                                              \
  static yk builtin_ta_of_##k(void *c, yk s, uint64_t argc, const yk *argv) {                    \
    (void)c, (void)s;                                                                            \
    return typed_of_items(k, argc, argv);                                                        \
  }
TYPED_BUILTINS(0)
TYPED_BUILTINS(1)
TYPED_BUILTINS(2)
TYPED_BUILTINS(3)
TYPED_BUILTINS(4)
TYPED_BUILTINS(5)
TYPED_BUILTINS(6)
TYPED_BUILTINS(7)
TYPED_BUILTINS(8)
TYPED_BUILTINS(9)
TYPED_BUILTINS(10)
static const yk_code ta_codes[TA_COUNT] = {builtin_ta_0, builtin_ta_1, builtin_ta_2, builtin_ta_3,
                                           builtin_ta_4, builtin_ta_5, builtin_ta_6, builtin_ta_7,
                                           builtin_ta_8, builtin_ta_9, builtin_ta_10};
static const yk_code ta_from_codes[TA_COUNT] = {
    builtin_ta_from_0, builtin_ta_from_1, builtin_ta_from_2, builtin_ta_from_3,
    builtin_ta_from_4, builtin_ta_from_5, builtin_ta_from_6, builtin_ta_from_7,
    builtin_ta_from_8, builtin_ta_from_9, builtin_ta_from_10};
static const yk_code ta_of_codes[TA_COUNT] = {builtin_ta_of_0, builtin_ta_of_1, builtin_ta_of_2,
                                              builtin_ta_of_3, builtin_ta_of_4, builtin_ta_of_5,
                                              builtin_ta_of_6, builtin_ta_of_7, builtin_ta_of_8,
                                              builtin_ta_of_9, builtin_ta_of_10};
static int view_type(yk v) { return typed_of(v)->type; }
static uint32_t ta_bytes(int type) { return ta_size[type]; }
static const char *ta_name(int type) { return ta_names[type]; }
static int32_t type_of_code(yk_code code) {
  for (int32_t k = 0; k < TA_COUNT; k++)
    if (ta_codes[k] == code) return k;
  return -1;
}

static yk builtin_array_buffer(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  return new_buffer(to_index(argc > 0 ? argv[0] : YK_UNDEFINED, "Array buffer allocation failed"));
}
static yk builtin_array_buffer_is_view(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk v = argc > 0 ? argv[0] : YK_UNDEFINED;
  return yk_bool(typed_of(v) != NULL || dataview_of(v) != NULL);
}
static yk builtin_data_view(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk_buffer *b = buffer_of(argc > 0 ? argv[0] : YK_UNDEFINED);
  if (b == NULL) type_error("First argument to DataView constructor must be an ArrayBuffer");
  uint32_t offset = to_index(argc > 1 ? argv[1] : YK_UNDEFINED, "Start offset is outside the bounds of the buffer");
  if (offset > b->len) range_error("Start offset is outside the bounds of the buffer");
  uint32_t length = b->len - offset;
  if (argc > 2 && argv[2] != YK_UNDEFINED) {
    length = to_index(argv[2], "Invalid DataView length");
    if ((uint64_t)offset + length > b->len) range_error("Invalid DataView length");
  }
  yk_view *v = alloc(sizeof(yk_view));
  *v = (yk_view){argv[0], offset, length, 0};
  return new_kind(K_DATAVIEW, v);
}

/* UTF-8 of a string's units: a lone surrogate is U+FFFD. */
static yk utf8_bytes(yk_string *s) {
  uint8_t *out = alloc((size_t)s->len * 3 + 1);
  uint32_t n = 0;
  for (uint32_t i = 0; i < s->len; i++) {
    uint32_t c = UNIT(s, i);
    if (c >= 0xD800 && c <= 0xDBFF && i + 1 < s->len && UNIT(s, i + 1) >= 0xDC00 && UNIT(s, i + 1) <= 0xDFFF) {
      c = 0x10000 + ((c - 0xD800) << 10) + (UNIT(s, i + 1) - 0xDC00);
      i++;
    } else if (c >= 0xD800 && c <= 0xDFFF)
      c = 0xFFFD;
    if (c < 0x80) out[n++] = (uint8_t)c;
    else if (c < 0x800) {
      out[n++] = (uint8_t)(0xC0 | (c >> 6));
      out[n++] = (uint8_t)(0x80 | (c & 63));
    } else if (c < 0x10000) {
      out[n++] = (uint8_t)(0xE0 | (c >> 12));
      out[n++] = (uint8_t)(0x80 | ((c >> 6) & 63));
      out[n++] = (uint8_t)(0x80 | (c & 63));
    } else {
      out[n++] = (uint8_t)(0xF0 | (c >> 18));
      out[n++] = (uint8_t)(0x80 | ((c >> 12) & 63));
      out[n++] = (uint8_t)(0x80 | ((c >> 6) & 63));
      out[n++] = (uint8_t)(0x80 | (c & 63));
    }
  }
  yk buf = new_buffer(n);
  memcpy(buffer_of(buf)->data, out, n);
  return new_typed(TA_U8, buf, 0, n);
}
static yk text_encoder_encode(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk v = argc > 0 ? argv[0] : YK_UNDEFINED;
  return utf8_bytes(str(v == YK_UNDEFINED ? ascii("") : to_string(v)));
}
static yk builtin_text_encoder(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s, (void)argc, (void)argv;
  yk o = yk_object_of(0, NULL, NULL);
  own_set((yk_object *)PTR(o), ascii("encoding"), ascii("utf-8"));
  own_set((yk_object *)PTR(o), ascii("encode"), yk_closure_new(text_encoder_encode, 1, 0, NULL));
  return o;
}

/* A property of a buffer or a view: its element, or its own accessors' values; 0 if none. */
static inline __attribute__((always_inline)) int typed_fast_get(yk obj, uint32_t i, yk *out) {
  /* The caller knows obj is a typed array (an object of its kind). */
  yk_view *t = (yk_view *)((yk_object *)PTR(obj))->ext;
  if (i >= t->length) return 0;
  /* The common element types at once; the others through ta_get. */
  uint8_t *p = ((yk_buffer *)((yk_object *)PTR(t->buffer))->ext)->data + t->offset;
  if (t->type == TA_U32) {
    uint32_t x;
    memcpy(&x, p + (size_t)i * 4, 4);
    return *out = yk_number(x), 1;
  }
  if (t->type == TA_U8) return *out = yk_number(p[i]), 1;
  *out = ta_get(t, i);
  return 1;
}
static int buffer_get(yk obj, yk key, yk *out) {
  yk_view *t = typed_of(obj);
  if (t != NULL) {
    uint32_t i;
    int k = typed_index(key, t->length, &i);
    if (k == 1) return *out = ta_get(t, i), 1;
    if (k == -1) return *out = YK_UNDEFINED, 1;
    if (key_is(key, "length")) return *out = yk_number(t->length), 1;
    if (key_is(key, "byteLength")) return *out = yk_number((double)t->length * ta_size[t->type]), 1;
    if (key_is(key, "byteOffset")) return *out = yk_number(t->offset), 1;
    if (key_is(key, "buffer")) return *out = t->buffer, 1;
    if (key_is(key, "BYTES_PER_ELEMENT")) return *out = yk_number(ta_size[t->type]), 1;
    return 0;
  }
  yk_buffer *b = buffer_of(obj);
  if (b != NULL && key_is(key, "byteLength")) return *out = yk_number(b->len), 1;
  yk_view *d = dataview_of(obj);
  if (d != NULL) {
    if (key_is(key, "byteLength")) return *out = yk_number(d->length), 1;
    if (key_is(key, "byteOffset")) return *out = yk_number(d->offset), 1;
    if (key_is(key, "buffer")) return *out = d->buffer, 1;
  }
  return 0;
}
/* A write to a typed array's element (or a numeric key that names none: nothing); 0 otherwise. */
static int buffer_set(yk obj, yk key, yk value) {
  yk_view *t = typed_of(obj);
  if (t == NULL) return 0;
  uint32_t i;
  int k = typed_index(key, t->length, &i);
  if (k == 1) ta_set(t, i, value);
  else if (k == -1) {
    /* Still converted (which may throw), as IntegerIndexedElementSet does. */
    uint8_t tmp[8];
    ta_encode(t->type, value, tmp);
  }
  return k != 0;
}

/* RelativeIndex as slice and fill clamp it. */
static uint32_t clamp_relative(yk v, uint32_t len, uint32_t dflt) {
  if (v == YK_UNDEFINED) return dflt;
  double d = to_number(v);
  if (d != d) d = 0;
  d = trunc(d);
  if (d < 0) d = d + len < 0 ? 0 : d + len;
  return d > len ? len : (uint32_t)d;
}

static int dataview_method(yk_view *d, yk key, uint64_t argc, const yk *argv, yk *out) {
  static const char *const get_names[TA_COUNT] = {"getInt8",   "getUint8",   NULL,         "getInt16",
                                                  "getUint16", "getInt32",   "getUint32",  "getFloat32",
                                                  "getFloat64", "getBigInt64", "getBigUint64"};
  static const char *const set_names[TA_COUNT] = {"setInt8",   "setUint8",   NULL,         "setInt16",
                                                  "setUint16", "setInt32",   "setUint32",  "setFloat32",
                                                  "setFloat64", "setBigInt64", "setBigUint64"};
  /* get<Type> or set<Type>: the prefix once, then the type's name (#1370: a hash's every word). */
  if (!is_string(key)) return 0;
  yk_string *ks = str(key);
  if (ks->len < 7 || ks->len > 12 || UNIT(ks, 1) != 'e' || UNIT(ks, 2) != 't' ||
      (UNIT(ks, 0) != 'g' && UNIT(ks, 0) != 's'))
    return 0;
  int is_set = UNIT(ks, 0) == 's';
  for (int32_t type = 0; type < TA_COUNT; type++) {
    const char *name = get_names[type];
    static const uint8_t name_len[TA_COUNT] = {7, 8, 0, 8, 9, 8, 9, 10, 10, 11, 12};
    if (name == NULL || name_len[type] != ks->len) continue;
    uint32_t k = 3;
    while (k < ks->len && UNIT(ks, k) == (unsigned char)name[k]) k++;
    if (k != ks->len) continue;
    int get = !is_set, set = is_set;
    (void)set_names;
    uint32_t at = to_index(argc > 0 ? argv[0] : YK_UNDEFINED, "Offset is outside the bounds of the DataView");
    yk little = argc > (uint64_t)(get ? 1 : 2) ? argv[get ? 1 : 2] : YK_UNDEFINED;
    uint8_t bytes[8];
    if (set) ta_encode(type, argc > 1 ? argv[1] : YK_UNDEFINED, bytes);
    uint32_t size = ta_size[type];
    if ((uint64_t)at + size > d->length) range_error("Offset is outside the bounds of the DataView");
    uint8_t *p = buffer_of(d->buffer)->data + d->offset + at;
    int le = yk_truthy(little);
    if (set) {
      for (uint32_t i = 0; i < size; i++) p[i] = bytes[le ? i : size - 1 - i];
      return *out = YK_UNDEFINED, 1;
    }
    for (uint32_t i = 0; i < size; i++) bytes[le ? i : size - 1 - i] = p[i];
    yk_view tmp = {0, 0, 1, type};
    (void)tmp;
    uint8_t *saved = bytes;
    switch (type) {
    case TA_I8: return *out = yk_number(*(int8_t *)saved), 1;
    case TA_U8: return *out = yk_number(*saved), 1;
    case TA_I16: { int16_t x; memcpy(&x, saved, 2); return *out = yk_number(x), 1; }
    case TA_U16: { uint16_t x; memcpy(&x, saved, 2); return *out = yk_number(x), 1; }
    case TA_I32: { int32_t x; memcpy(&x, saved, 4); return *out = yk_number(x), 1; }
    case TA_U32: { uint32_t x; memcpy(&x, saved, 4); return *out = yk_number(x), 1; }
    case TA_F32: { float x; memcpy(&x, saved, 4); return *out = yk_number(x), 1; }
    case TA_F64: { double x; memcpy(&x, saved, 8); return *out = yk_number(x), 1; }
    case TA_BI64: { int64_t x; memcpy(&x, saved, 8); return *out = big_from_i64(x), 1; }
    default: { uint64_t x; memcpy(&x, saved, 8); return *out = big_from_u64(x, 0), 1; }
    }
  }
  return 0;
}

/* The methods of a buffer, a typed array and a DataView; 0 if the key is none of them. */
static int buffer_method(yk recv, yk key, uint64_t argc, const yk *argv, yk *out) {
  yk a0 = argc > 0 ? argv[0] : YK_UNDEFINED, a1 = argc > 1 ? argv[1] : YK_UNDEFINED;
  yk_buffer *b = buffer_of(recv);
  if (b != NULL && key_is(key, "slice")) {
    uint32_t from = clamp_relative(a0, b->len, 0), to = clamp_relative(a1, b->len, b->len);
    uint32_t n = to > from ? to - from : 0;
    yk r = new_buffer(n);
    memcpy(buffer_of(r)->data, b->data + from, n);
    return *out = r, 1;
  }
  yk_view *d = dataview_of(recv);
  if (d != NULL) return dataview_method(d, key, argc, argv, out);
  yk_view *t = typed_of(recv);
  if (t == NULL) return 0;
  uint32_t len = t->length, size = ta_size[t->type];
  if (key_is(key, "subarray")) {
    uint32_t from = clamp_relative(a0, len, 0), to = clamp_relative(a1, len, len);
    uint32_t n = to > from ? to - from : 0;
    return *out = new_typed(t->type, t->buffer, t->offset + from * size, n), 1;
  }
  if (key_is(key, "slice")) {
    uint32_t from = clamp_relative(a0, len, 0), to = clamp_relative(a1, len, len);
    uint32_t n = to > from ? to - from : 0;
    yk r = new_typed(t->type, new_buffer(n * size), 0, n);
    memcpy(view_bytes(typed_of(r)), view_bytes(t) + (size_t)from * size, (size_t)n * size);
    return *out = r, 1;
  }
  if (key_is(key, "set")) {
    double off = a1 == YK_UNDEFINED ? 0 : trunc(to_number(a1));
    if (off != off) off = 0;
    if (off < 0) range_error("offset is out of bounds");
    yk_view *src = typed_of(a0);
    if (src != NULL) {
      if (is_bigint_type(src->type) != is_bigint_type(t->type)) type_error("Content types of the typed arrays differ");
      if (off + src->length > len) range_error("offset is out of bounds");
      /* Read every element first: the source may share the target's buffer. */
      yk_array *items = typed_items(src);
      for (uint32_t i = 0; i < items->len; i++) ta_set(t, (uint32_t)off + i, items->items[i]);
      return *out = YK_UNDEFINED, 1;
    }
    if (is_nullish(a0)) type_error("Cannot convert undefined or null to object");
    yk lv = yk_get(a0, ascii("length"));
    double n = lv == YK_UNDEFINED ? 0 : to_number(lv);
    if (n != n) n = 0;
    if (off + n > len) range_error("offset is out of bounds");
    for (uint32_t i = 0; i < (uint32_t)n; i++) ta_set(t, (uint32_t)off + i, yk_get(a0, yk_number(i)));
    return *out = YK_UNDEFINED, 1;
  }
  if (key_is(key, "fill")) {
    uint8_t tmp[8];
    ta_encode(t->type, a0, tmp);
    uint32_t from = clamp_relative(a1, len, 0), to = clamp_relative(argc > 2 ? argv[2] : YK_UNDEFINED, len, len);
    for (uint32_t i = from; i < to; i++) memcpy(view_bytes(t) + (size_t)i * size, tmp, size);
    return *out = recv, 1;
  }
  if (key_is(key, "join") || key_is(key, "toString")) {
    yk sep = key_is(key, "join") && a0 != YK_UNDEFINED ? to_string(a0) : ascii(",");
    return *out = array_join(typed_items(t), str(sep)), 1;
  }
  if (key_is(key, "at")) {
    double d0 = a0 == YK_UNDEFINED ? 0 : trunc(to_number(a0));
    if (d0 != d0) d0 = 0;
    if (d0 < 0) d0 += len;
    return *out = d0 < 0 || d0 >= len ? YK_UNDEFINED : ta_get(t, (uint32_t)d0), 1;
  }
  if (key_is(key, "indexOf") || key_is(key, "includes")) {
    int inc = key_is(key, "includes");
    for (uint32_t i = clamp_relative(a1, len, 0); i < len; i++) {
      yk e = ta_get(t, i);
      if (inc ? same_value_zero(e, a0) : strict_equal(e, a0)) return *out = inc ? YK_TRUE : yk_number(i), 1;
    }
    return *out = inc ? YK_FALSE : yk_number(-1), 1;
  }
  if (key_is(key, "reverse")) {
    yk_array *items = typed_items(t);
    for (uint32_t i = 0; i < len; i++) ta_set(t, i, items->items[len - 1 - i]);
    return *out = recv, 1;
  }
  if (key_is(key, "forEach") || key_is(key, "map") || key_is(key, "every") || key_is(key, "some") ||
      key_is(key, "reduce")) {
    if (!is_closure(a0)) type_error("the callback is not a function");
    if (key_is(key, "reduce")) {
      uint32_t i = 0;
      yk acc;
      if (argc > 1) acc = a1;
      else {
        if (len == 0) type_error("Reduce of empty array with no initial value");
        acc = ta_get(t, i++);
      }
      for (; i < len; i++) {
        yk args[4] = {acc, ta_get(t, i), yk_number(i), recv};
        acc = call_value(a0, YK_UNDEFINED, 4, args);
      }
      return *out = acc, 1;
    }
    int map = key_is(key, "map"), every = key_is(key, "every"), some = key_is(key, "some");
    yk r = map ? new_typed(t->type, new_buffer(len * size), 0, len) : YK_UNDEFINED;
    for (uint32_t i = 0; i < len; i++) {
      yk args[3] = {ta_get(t, i), yk_number(i), recv};
      yk got = call_value(a0, a1, 3, args);
      if (map) ta_set(typed_of(r), i, got);
      if (every && !yk_truthy(got)) return *out = YK_FALSE, 1;
      if (some && yk_truthy(got)) return *out = YK_TRUE, 1;
    }
    return *out = map ? r : every ? YK_TRUE : some ? YK_FALSE : YK_UNDEFINED, 1;
  }
  return 0;
}

static yk_array *typed_items_v(yk v) { return typed_items(typed_of(v)); }
static yk buffer_primitive(yk v) { return array_join(typed_items(typed_of(v)), str(ascii(","))); }

/* --- a program's entry: process, console, JSON.parse (#1333) ------------------------------------
 *
 * A program built by `yakcc build --native` runs its entry module from a generated main:
 * yk_main_begin(argc, argv), the entry's initializer, then yk_main_end(), which runs the jobs left and
 * gives the exit code (process.exitCode, else 0). An exception nothing catches ends the program with
 * exit code 1, as Node's does. These are the interim layer-0 primitives over the C library; #1365
 * moves them onto the system-call leaf.
 */

static int program_mode = 0;
static int program_argc = 0;
static char **program_argv = NULL;
static yk process_value = 0;

/* A string's UTF-8 bytes written to a stream (a lone surrogate as U+FFFD, as Node writes it). */
static void write_utf8(FILE *f, yk_string *s) {
  yk bytes = utf8_bytes(s);
  yk_view *t = typed_of(bytes);
  fwrite(view_bytes(t), 1, t->length, f);
}

/* A primitive as util.inspect writes it; an object stops the program (not in the runtime yet). */
static yk inspect_primitive(yk v, int top) {
  if (is_string(v)) {
    if (top) return v;
    type_error("console formatting of a string inside a structure is not in the native runtime yet");
  }
  if (is_number(v)) {
    double d = num(v);
    if (d == 0 && 1 / d < 0) return ascii("-0");
    return number_to_string(d);
  }
  if (is_bigint(v)) return concat(str(big_to_string_v(v)), str(ascii("n")));
  if (is_reference(v)) {
    fputs("TypeError: console formatting of an object is not in the native runtime yet\n", stderr);
    exit(70);
  }
  return to_string(v);
}

/* util.format: %s %d %i %f %j %o %O %c %% in a first string argument, then the rest, spaced. */
static yk format_args(uint64_t argc, const yk *argv) {
  yk out = ascii("");
  uint64_t next = 0;
  if (argc > 0 && is_string(argv[0])) {
    yk_string *f = str(argv[0]);
    next = 1;
    uint32_t last = 0;
    for (uint32_t i = 0; i + 1 < f->len; i++) {
      if (UNIT(f, i) != '%') continue;
      uint16_t c = UNIT(f, i + 1);
      yk piece = 0;
      if (c == '%') piece = ascii("%");
      else if (next < argc && (c == 's' || c == 'd' || c == 'i' || c == 'f' || c == 'j' || c == 'o' ||
                               c == 'O' || c == 'c')) {
        yk a = argv[next++];
        if (c == 's') piece = is_string(a) ? a : inspect_primitive(a, 1);
        else if (c == 'd') piece = is_bigint(a) ? inspect_primitive(a, 1) : is_reference(a) ? ascii("NaN") : inspect_primitive(yk_number(to_number(a)), 1);
        else if (c == 'i') {
          double d = is_reference(a) ? NAN : trunc(to_number(a));
          piece = is_bigint(a) ? inspect_primitive(a, 1) : inspect_primitive(yk_number(d), 1);
        } else if (c == 'f') piece = inspect_primitive(yk_number(string_to_number(str(to_string(a)))), 1);
        else if (c == 'j') piece = yk_call_method(yk_global("JSON", 4), "stringify", 9, 1, &a);
        else if (c == 'c') piece = ascii("");
        else piece = inspect_primitive(a, 1);
      }
      if (piece == 0) continue;
      yk_string *head = new_string(i - last);
      copy_units(head->u16, f, last, (i - last));
      out = concat(str(out), head);
      out = concat(str(out), str(piece));
      last = i + 2;
      i++;
    }
    yk_string *tail = new_string(f->len - last);
    copy_units(tail->u16, f, last, (f->len - last));
    out = concat(str(out), tail);
  }
  for (uint64_t k = next; k < argc; k++) {
    if (k > 0) out = concat(str(out), str(ascii(" ")));
    out = concat(str(out), str(inspect_primitive(argv[k], 1)));
  }
  return out;
}
static yk console_out(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  write_utf8(stdout, str(format_args(argc, argv)));
  fputc('\n', stdout);
  return YK_UNDEFINED;
}
static yk console_err(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  fflush(stdout);
  write_utf8(stderr, str(format_args(argc, argv)));
  fputc('\n', stderr);
  return YK_UNDEFINED;
}
static yk stream_write(FILE *f, uint64_t argc, const yk *argv) {
  yk v = argc > 0 ? argv[0] : YK_UNDEFINED;
  yk_view *t = typed_of(v);
  if (t != NULL) fwrite(view_bytes(t), 1, (size_t)t->length * ta_size[t->type], f);
  else if (is_string(v)) write_utf8(f, str(v));
  else type_error("The \"chunk\" argument must be of type string or an instance of Buffer or Uint8Array");
  return YK_TRUE;
}
static yk stdout_write(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  return stream_write(stdout, argc, argv);
}
static yk stderr_write(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  fflush(stdout);
  return stream_write(stderr, argc, argv);
}
static int exit_code_of(void) {
  if (process_value == 0) return 0;
  yk code = yk_get(process_value, ascii("exitCode"));
  if (code == YK_UNDEFINED) return 0;
  return (int)(to_int32(code) & 0xff);
}
static yk process_exit(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  if (argc > 0 && argv[0] != YK_UNDEFINED) yk_set(process_value, ascii("exitCode"), argv[0]);
  fflush(stdout);
  fflush(stderr);
  exit(exit_code_of());
}

static yk with_one_method(const char *name, yk_code code) {
  yk o = yk_object_of(0, NULL, NULL);
  own_set((yk_object *)PTR(o), ascii(name), yk_closure_new(code, 0, 0, NULL));
  return o;
}

static yk process_global(void) {
  if (process_value != 0) return process_value;
  extern char **environ;
  yk p = yk_object_of(0, NULL, NULL);
  yk_object *o = (yk_object *)PTR(p);
  /* argv: Node's is [node, script, ...args]; a native program is its own interpreter and script. */
  yk_array *args = new_array(4);
  const char *self = program_argc > 0 ? program_argv[0] : "yakcc-native";
  push(args, ascii(self));
  push(args, ascii(self));
  for (int i = 1; i < program_argc; i++) push(args, ascii(program_argv[i]));
  own_set(o, ascii("argv"), BOX(T_ARRAY, args));
  yk env = yk_object_of(0, NULL, NULL);
  for (char **e = environ; e != NULL && *e != NULL; e++) {
    const char *eq = strchr(*e, '=');
    if (eq == NULL) continue;
    own_set((yk_object *)PTR(env), yk_string_utf8(*e, (uint64_t)(eq - *e)), ascii(eq + 1));
  }
  own_set(o, ascii("env"), env);
  own_set(o, ascii("platform"), ascii("linux"));
  /* os.arch()'s names (Node's for the target the program is built for). */
  own_set(o, ascii("arch"), ascii(
#if defined(__aarch64__)
                                "arm64"
#elif defined(__x86_64__)
                                "x64"
#elif defined(__riscv) && __riscv_xlen == 64
                                "riscv64"
#elif defined(__arm__)
                                "arm"
#else
                                "ia32"
#endif
                                ));
  /* The process's own ids, and the name it was run by (#1361 P2). */
  own_set(o, ascii("pid"), yk_number((double)getpid()));
  own_set(o, ascii("ppid"), yk_number((double)getppid()));
  own_set(o, ascii("argv0"), ascii(self));
  /* release: Node's, as the library this program is built from names it. */
  {
    yk r = yk_object_of(0, NULL, NULL);
    own_set((yk_object *)PTR(r), ascii("name"), ascii("node"));
    own_set((yk_object *)PTR(r), ascii("lts"), ascii("Jod"));
    own_set((yk_object *)PTR(r), ascii("sourceUrl"), ascii("https://nodejs.org/download/release/v22.23.5/node-v22.23.5.tar.gz"));
    own_set((yk_object *)PTR(r), ascii("headersUrl"), ascii("https://nodejs.org/download/release/v22.23.5/node-v22.23.5-headers.tar.gz"));
    own_set(o, ascii("release"), r);
  }
  /* versions: the Node library the program is built from; no OpenSSL (no crypto binding yet). */
  {
    yk v = yk_object_of(0, NULL, NULL);
    own_set((yk_object *)PTR(v), ascii("node"), ascii("22.23.5"));
    own_set((yk_object *)PTR(v), ascii("yakcc"), ascii("native"));
    own_set(o, ascii("versions"), v);
    own_set(o, ascii("version"), ascii("v22.23.5"));
  }
  own_set(o, ascii("exit"), yk_closure_new(process_exit, 0, 0, NULL));
  own_set(o, ascii("stdout"), with_one_method("write", stdout_write));
  own_set(o, ascii("stderr"), with_one_method("write", stderr_write));
  return process_value = p;
}
static yk console_global(void) {
  static yk c = 0;
  if (c != 0) return c;
  c = yk_object_of(0, NULL, NULL);
  yk_object *o = (yk_object *)PTR(c);
  const char *outs[3] = {"log", "info", "debug"};
  const char *errs[2] = {"error", "warn"};
  for (int i = 0; i < 3; i++) own_set(o, ascii(outs[i]), yk_closure_new(console_out, 0, 0, NULL));
  for (int i = 0; i < 2; i++) own_set(o, ascii(errs[i]), yk_closure_new(console_err, 0, 0, NULL));
  return c;
}

/* --- JSON.parse (ECMA-262 25.5.1): the strict grammar, else a SyntaxError; then the reviver --- */

typedef struct {
  yk_string *s;
  uint32_t i;
  int bytes; /* s one-byte: its units read as bytes (JU), the map not compared at each */
  /* Keys already read (#2025), by a hash of their bytes: a key seen again is the same string, as
     V8's JsonParser internalizes its keys (a text of many records holds each key once, not once
     per record). The reader is on the stack, which the collector scans. */
  yk keys[64];
  /* The members of the objects and arrays being read, the innermost last (#2025): each made at its
     size once read, as V8's JsonParser keeps its property and element stacks. */
  yk_array *stack;
} json_reader;
#define JU(r, at) ((r)->bytes ? U8((r)->s)[at] : (r)->s->u16[at])
static _Noreturn void json_error(json_reader *r) {
  (void)r;
  yk_throw(make_error("SyntaxError", ascii("Unexpected token in JSON")));
}
static void json_ws(json_reader *r) {
  while (r->i < r->s->len) {
    uint16_t c = JU(r, r->i);
    if (c != ' ' && c != '\t' && c != '\n' && c != '\r') break;
    r->i++;
  }
}
static int json_word(json_reader *r, const char *w) {
  size_t n = strlen(w);
  if (r->i + n > r->s->len) return 0;
  for (size_t k = 0; k < n; k++)
    if (JU(r, r->i + k) != (uint16_t)w[k]) return 0;
  r->i += (uint32_t)n;
  return 1;
}
static yk json_string(json_reader *r) {
  r->i++; /* the opening quote */
  /* With no escape before its closing quote: its units copied at once. */
  for (uint32_t j = r->i; j < r->s->len; j++) {
    uint16_t c = JU(r, j);
    if (c == '\\' || c < 0x20) break;
    if (c == '"') {
      if (r->bytes) {
        yk_string *s = new_bytes(j - r->i);
        memcpy(U8(s), U8(r->s) + r->i, j - r->i);
        r->i = j + 1;
        return string_of(s);
      }
      yk_string *s = new_string(j - r->i);
      copy_units(s->u16, r->s, r->i, (j - r->i));
      r->i = j + 1;
      return fresh_string(s);
    }
  }
  yk_array *units = new_array(8);
  for (;;) {
    if (r->i >= r->s->len) json_error(r);
    uint16_t c = JU(r, r->i++);
    if (c == '"') break;
    if (c < 0x20) json_error(r);
    if (c != '\\') {
      push(units, yk_number(c));
      continue;
    }
    if (r->i >= r->s->len) json_error(r);
    uint16_t e = JU(r, r->i++);
    uint16_t out;
    switch (e) {
    case '"': out = '"'; break;
    case '\\': out = '\\'; break;
    case '/': out = '/'; break;
    case 'b': out = 8; break;
    case 'f': out = 12; break;
    case 'n': out = 10; break;
    case 'r': out = 13; break;
    case 't': out = 9; break;
    case 'u': {
      if (r->i + 4 > r->s->len) json_error(r);
      out = 0;
      for (int k = 0; k < 4; k++) {
        uint16_t h = JU(r, r->i++);
        int d = h >= '0' && h <= '9' ? h - '0' : h >= 'a' && h <= 'f' ? h - 'a' + 10 : h >= 'A' && h <= 'F' ? h - 'A' + 10 : -1;
        if (d < 0) json_error(r);
        out = (uint16_t)(out * 16 + d);
      }
      break;
    }
    default: json_error(r);
    }
    push(units, yk_number(out));
  }
  yk_string *s = new_string(units->len);
  for (uint32_t k = 0; k < units->len; k++) s->u16[k] = (uint16_t)num(units->items[k]);
  return fresh_string(s);
}
/* An object's key: a short one-byte key with no escape from the reader's keys when read before. */
static yk json_key(json_reader *r) {
  if (r->bytes) {
    const uint8_t *t = U8(r->s);
    uint32_t h = 2166136261u, j = r->i + 1, end = r->s->len;
    for (; j < end && j - r->i <= 32; j++) {
      uint8_t c = t[j];
      if (c == '"' || c == '\\' || c < 0x20) break;
      h = (h ^ c) * 16777619u;
    }
    if (j < end && t[j] == '"') {
      uint32_t n = j - r->i - 1, at = (h ^ (h >> 16)) & 63;
      /* Four slots from its hash's (#2025): keys whose hashes meet each keep a slot, not one
         another's out (a record's ten keys, two of them meeting, were made again for each record). */
      yk *slot = NULL;
      for (uint32_t p = 0; p < 4; p++) {
        yk *q = &r->keys[(at + p) & 63];
        if (*q == 0) {
          if (slot == NULL) slot = q;
          break;
        }
        yk_string *k = (yk_string *)PTR(*q);
        if (k->len == n && memcmp(U8(k), t + r->i + 1, n) == 0) {
          r->i = j + 1;
          return *q;
        }
      }
      if (slot == NULL) slot = &r->keys[at];
      yk k = json_string(r);
      *slot = k;
      return k;
    }
  }
  return json_string(r);
}
static yk json_number(json_reader *r) {
  uint32_t start = r->i;
  if (r->i < r->s->len && JU(r, r->i) == '-') r->i++;
  if (r->i >= r->s->len) json_error(r);
  uint32_t first = r->i; /* its first digit's */
  if (JU(r, r->i) == '0') r->i++;
  else if (JU(r, r->i) >= '1' && JU(r, r->i) <= '9')
    while (r->i < r->s->len && JU(r, r->i) >= '0' && JU(r, r->i) <= '9') r->i++;
  else
    json_error(r);
  /* V8's JsonParser: an integer of at most kMaxSmiLength (9) digits, no fraction or exponent after
     it, is its value at once, not StringToDouble's (#1369); "-0" is -0, as V8 makes it. */
  if (r->i - first <= 9 &&
      !(r->i < r->s->len && (JU(r, r->i) == '.' || JU(r, r->i) == 'e' || JU(r, r->i) == 'E'))) {
    int32_t v = 0;
    for (uint32_t k = first; k < r->i; k++) v = v * 10 + (JU(r, k) - '0');
    return yk_number(first > start ? -(double)v : (double)v);
  }
  if (r->i < r->s->len && JU(r, r->i) == '.') {
    r->i++;
    if (!(r->i < r->s->len && JU(r, r->i) >= '0' && JU(r, r->i) <= '9')) json_error(r);
    while (r->i < r->s->len && JU(r, r->i) >= '0' && JU(r, r->i) <= '9') r->i++;
  }
  if (r->i < r->s->len && (JU(r, r->i) == 'e' || JU(r, r->i) == 'E')) {
    r->i++;
    if (r->i < r->s->len && (JU(r, r->i) == '+' || JU(r, r->i) == '-')) r->i++;
    if (!(r->i < r->s->len && JU(r, r->i) >= '0' && JU(r, r->i) <= '9')) json_error(r);
    while (r->i < r->s->len && JU(r, r->i) >= '0' && JU(r, r->i) <= '9') r->i++;
  }
  /* V8's JsonParser: the number's characters, already checked, to StringToDouble (no flags). */
  uint16_t *owned, buf[WIDE_SMALL];
  double d = units_to_double(wide_small(r->s, start, r->i - start, buf, &owned), r->i - start, 0);
  free(owned);
  return yk_number(d);
}
static yk json_value(json_reader *r) {
  json_ws(r);
  if (r->i >= r->s->len) json_error(r);
  uint16_t c = JU(r, r->i);
  if (c == '"') return json_string(r);
  if (c == '-' || (c >= '0' && c <= '9')) return json_number(r);
  if (json_word(r, "true")) return YK_TRUE;
  if (json_word(r, "false")) return YK_FALSE;
  if (json_word(r, "null")) return YK_NULL;
  yk_array *st = r->stack;
  uint32_t base = st->len;
  if (c == '[') {
    r->i++;
    json_ws(r);
    if (!(r->i < r->s->len && JU(r, r->i) == ']'))
      for (;;) {
        yk v = json_value(r);
        push(st, v);
        json_ws(r);
        if (r->i >= r->s->len) json_error(r);
        uint16_t d = JU(r, r->i++);
        if (d == ']') break;
        if (d != ',') json_error(r);
      }
    else
      r->i++;
    uint32_t n = st->len - base;
    yk_array *a = new_array(n);
    memcpy(a->items, st->items + base, (size_t)n * sizeof(yk));
    a->len = n;
    memset(st->items + base, 0, (size_t)n * sizeof(yk));
    st->len = base;
    return BOX(T_ARRAY, a);
  }
  if (c == '{') {
    r->i++;
    json_ws(r);
    if (!(r->i < r->s->len && JU(r, r->i) == '}'))
      for (;;) {
        json_ws(r);
        if (r->i >= r->s->len || JU(r, r->i) != '"') json_error(r);
        push(st, json_key(r));
        json_ws(r);
        if (r->i >= r->s->len || JU(r, r->i++) != ':') json_error(r);
        yk v = json_value(r);
        push(st, v);
        json_ws(r);
        if (r->i >= r->s->len) json_error(r);
        uint16_t d = JU(r, r->i++);
        if (d == '}') break;
        if (d != ',') json_error(r);
      }
    else
      r->i++;
    uint32_t n = (st->len - base) / 2;
    yk_object *o = object_sized(n);
    /* A key given again keeps its first place and takes the last value (own_set). */
    for (uint32_t k = 0; k < n; k++) own_set(o, st->items[base + 2 * k], st->items[base + 2 * k + 1]);
    memset(st->items + base, 0, (size_t)n * 2 * sizeof(yk));
    st->len = base;
    return BOX(T_OBJECT, o);
  }
  json_error(r);
}
/* InternalizeJSONProperty: the holder's value at name, its elements' or properties' revived first
   (one revived to undefined deleted; an array element set to undefined: no holes here). */
static yk json_revive(yk holder, yk name, yk reviver) {
  yk val = yk_get(holder, name);
  if (is_array(val)) {
    yk_array *a = arr(val);
    for (uint32_t i = 0; i < a->len; i++) a->items[i] = json_revive(val, to_string(yk_number(i)), reviver);
  } else if (is_object(val)) {
    yk_array *keys = enumerable_keys((yk_object *)PTR(val));
    for (uint32_t i = 0; i < keys->len; i++) {
      yk e = json_revive(val, keys->items[i], reviver);
      if (e == YK_UNDEFINED) yk_delete(val, keys->items[i]);
      else own_set((yk_object *)PTR(val), keys->items[i], e);
    }
  }
  yk args[2] = {name, val};
  return call_value(reviver, holder, 2, args);
}
static yk builtin_json_parse(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  json_reader r = {str(to_string(argc > 0 ? argv[0] : YK_UNDEFINED)), 0, 0, {0}, NULL};
  r.bytes = one_byte(r.s);
  r.stack = new_array(64);
  yk v = json_value(&r);
  json_ws(&r);
  if (r.i != r.s->len) json_error(&r);
  if (argc > 1 && is_closure(argv[1])) {
    yk root = yk_object_of(0, NULL, NULL);
    own_set((yk_object *)PTR(root), ascii(""), v);
    return json_revive(root, ascii(""), argv[1]);
  }
  return v;
}

/* The generated main's: the arguments, and what an uncaught exception does. */
void yk_main_begin(int argc, char **argv) {
  program_mode = 1;
  program_argc = argc;
  program_argv = argv;
}
/* The tick hook (#1361 P2): a boot program over Node's library sets it to run process.nextTick's
   queue when the runtime's jobs are done, as Node runs it after a callback, and then a task (a
   port's messages); the jobs it makes are run, and it again, until neither has more and it ran no
   task. __yakccRunMicrotasks is V8's microtask drain. */
static yk tick_hook = 0;
static yk builtin_set_tick_hook(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  tick_hook = arg_or_undefined(argc, argv, 0);
  return YK_UNDEFINED;
}
static yk builtin_run_microtasks(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s, (void)argc, (void)argv;
  yk_drain();
  return YK_UNDEFINED;
}
/* The exit hook (#1361 P2): a boot program sets it to emit process's 'exit' when nothing is left
   to run, before the exit code is read. */
static yk exit_hook = 0;
static yk builtin_on_exit(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  exit_hook = arg_or_undefined(argc, argv, 0);
  return YK_UNDEFINED;
}
static yk builtin_set_reject_hook(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  reject_hook = arg_or_undefined(argc, argv, 0);
  return YK_UNDEFINED;
}
/* With no hook: a promise still rejected with no handler once the jobs are done ends the program,
   its reason thrown uncaught (a reason that is not an Error as Node's ERR_UNHANDLED_REJECTION). */
static void report_unhandled_rejections(void) {
  if (unhandled_rejections == NULL || !program_mode) return;
  for (uint32_t i = 0; i < unhandled_rejections->len; i++) {
    yk p = unhandled_rejections->items[i];
    promise_state *s = pstate(p);
    if (s->handled) continue;
    yk reason = s->value;
    if (is_object(reason) && ((yk_object *)PTR(reason))->error) yk_throw(reason);
    yk e = make_error("Error", concat(str(concat(str(ascii("This error originated either by throwing inside of an async function without a catch block, or by rejecting a promise which was not handled with .catch(). The promise rejected with the reason \"")), str(to_string(is_symbol(reason) ? symbol_descriptive(reason) : reason)))), str(ascii("\"."))));
    yk_set(e, ascii("code"), ascii("ERR_UNHANDLED_REJECTION"));
    yk_set(e, ascii("name"), ascii("UnhandledPromiseRejection"));
    yk_throw(e);
  }
  unhandled_rejections->len = 0;
}
static void run_jobs_and_ticks(void) {
  if (is_closure(tick_hook))
    for (;;) {
      /* true: it ran a task (a port's message), so there may be more. */
      yk more = call_value(tick_hook, YK_UNDEFINED, 0, NULL);
      if (jobs_head >= jobs_tail && more != YK_TRUE) break;
      yk_drain();
    }
  yk_drain();
  report_unhandled_rejections();
}
int yk_main_end(void) {
  run_jobs_and_ticks();
  if (is_closure(exit_hook)) {
    call_value(exit_hook, YK_UNDEFINED, 0, NULL);
    run_jobs_and_ticks();
  }
  fflush(stdout);
  fflush(stderr);
  return exit_code_of();
}

/* --- BigInt(), and the buffers' and views' constructors as global values --- */

/* BigInt(x): a number (an integer, else a RangeError), a string (StringToBigInt, else a
   SyntaxError), a boolean, or a BigInt. */
static yk builtin_bigint(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk v = to_primitive(argc > 0 ? argv[0] : YK_UNDEFINED);
  if (is_number(v)) return big_from_double(num(v));
  return BOX(T_BIGINT, want_bigint(v));
}
/* BigInt.asUintN(bits, x) and asIntN: x modulo 2^bits, then (asIntN) the upper half negative. */
/* BigInt.asIntN(bits, x) and asUintN: V8's BigInt::AsIntN and BigInt::AsUintN, over its library. */
static yk big_as_n(uint64_t argc, const yk *argv, int is_signed) {
  uint32_t n = to_index(argc > 0 ? argv[0] : YK_UNDEFINED, "Invalid value: not (convertible to) a safe integer");
  yk_bigint *x = want_bigint(argc > 1 ? argv[1] : YK_UNDEFINED);
  yk xv = BOX(T_BIGINT, x);
  if (x->len == 0) return xv;
  if (is_signed && n > BIG_MAX_BITS) return xv;
  if (n == 0) return big_from_u64(0, 0);
  v8_digits X = v8d(x);
  int len;
  yk_bigint *r;
  if (is_signed) {
    len = v8int(V8(AsIntNResultLength, v8p(&X), v8b(x->neg), v8i(n)));
    if (len == -1) return xv;
    r = big_new((uint32_t)len);
    v8_digits Z = v8d(r);
    r->neg = V8(AsIntN, v8p(&Z), v8p(&X), v8b(x->neg), v8i(n)) == YK_TRUE;
  } else if (x->neg) {
    if (n > BIG_MAX_BITS) range_error("Maximum BigInt size exceeded");
    r = big_new((uint32_t)v8int(V8(AsUintN_Neg_ResultLength, v8i(n))));
    v8_digits Z = v8d(r);
    V8(AsUintN_Neg, v8p(&Z), v8p(&X), v8i(n));
  } else {
    if (n >= BIG_MAX_BITS) return xv;
    len = v8int(V8(AsUintN_Pos_ResultLength, v8p(&X), v8i(n)));
    if (len < 0) return xv;
    r = big_new((uint32_t)len);
    v8_digits Z = v8d(r);
    V8(AsUintN_Pos, v8p(&Z), v8p(&X), v8i(n));
  }
  return big_box(r);
}
static yk builtin_bigint_as_uint_n(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  return big_as_n(argc, argv, 0);
}
static yk builtin_bigint_as_int_n(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  return big_as_n(argc, argv, 1);
}

/* The constructors of the buffers and views, and TextEncoder, as global values; 0 if none. */
/* %TypedArray%: the typed array constructors' parent, not itself constructible. */
static yk typed_array_abstract(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s, (void)argc, (void)argv;
  type_error("Abstract class TypedArray not directly constructable");
  return YK_UNDEFINED;
}
static yk typed_array_constructor(void) {
  static yk f;
  if (f != 0) return f;
  f = named(yk_closure_new(typed_array_abstract, 0, 0, NULL), ascii("TypedArray"));
  yk p = intrinsic_proto(I_TYPED_ARRAY);
  own_set(own_props(f), ascii("prototype"), p);
  own_set((yk_object *)PTR(p), ascii("constructor"), f);
  return f;
}
static yk buffer_global(const char *name, uint64_t n) {
  static yk fns[TA_COUNT + 3];
  for (int32_t k = 0; k < TA_COUNT; k++)
    if (strlen(ta_names[k]) == n && memcmp(ta_names[k], name, n) == 0) {
      if (fns[k] != 0) return fns[k];
      const char *const names[2] = {"from", "of"};
      const yk_code codes[2] = {ta_from_codes[k], ta_of_codes[k]};
      yk f = with_methods(ta_codes[k], 2, names, codes);
      yk_set(f, ascii("BYTES_PER_ELEMENT"), yk_number(ta_size[k]));
      /* Its prototype inherits %TypedArray.prototype%; it inherits %TypedArray%. */
      yk p = intrinsic_proto(I_TA_BASE + k);
      own_set(own_props(f), ascii("prototype"), p);
      own_set((yk_object *)PTR(p), ascii("constructor"), f);
      ((yk_closure *)PTR(f))->parent = typed_array_constructor();
      return fns[k] = f;
    }
  if (n == 11 && memcmp(name, "ArrayBuffer", 11) == 0) {
    if (fns[TA_COUNT] == 0) {
      static const char *const names[1] = {"isView"};
      static const yk_code codes[1] = {builtin_array_buffer_is_view};
      fns[TA_COUNT] = with_methods(builtin_array_buffer, 1, names, codes);
      yk p = intrinsic_proto(I_ARRAY_BUFFER);
      own_set(own_props(fns[TA_COUNT]), ascii("prototype"), p);
      own_set((yk_object *)PTR(p), ascii("constructor"), fns[TA_COUNT]);
    }
    return fns[TA_COUNT];
  }
  if (n == 6 && memcmp(name, "BigInt", 6) == 0) {
    static yk bigint_fn;
    if (bigint_fn == 0) {
      static const char *const names[2] = {"asUintN", "asIntN"};
      static const yk_code codes[2] = {builtin_bigint_as_uint_n, builtin_bigint_as_int_n};
      bigint_fn = with_methods(builtin_bigint, 2, names, codes);
    }
    return bigint_fn;
  }
  if (n == 8 && memcmp(name, "DataView", 8) == 0) {
    if (fns[TA_COUNT + 1] == 0) {
      fns[TA_COUNT + 1] = yk_closure_new(builtin_data_view, 0, 0, NULL);
      yk p = intrinsic_proto(I_DATA_VIEW);
      own_set(own_props(fns[TA_COUNT + 1]), ascii("prototype"), p);
      own_set((yk_object *)PTR(p), ascii("constructor"), fns[TA_COUNT + 1]);
    }
    return fns[TA_COUNT + 1];
  }
  if (n == 11 && memcmp(name, "TextEncoder", 11) == 0)
    return fns[TA_COUNT + 2] != 0 ? fns[TA_COUNT + 2] : (fns[TA_COUNT + 2] = yk_closure_new(builtin_text_encoder, 0, 0, NULL));
  return 0;
}
/* A buffer or view constructor's code: what `new` calls. */
static int is_buffer_code(yk_code code) {
  return type_of_code(code) >= 0 || code == builtin_array_buffer || code == builtin_data_view ||
         code == builtin_text_encoder;
}

#define N_GLOBALS 42
static yk global_raw(const char *name, uint64_t n);
static yk global_this(void);
static yk reflect_global(void);
static yk function_global(void);
/* A global's value; a built-in constructor's `prototype` is its intrinsic prototype (#1331). */
/* --- the runtime's own internalBinding layer (V8's role for Node: node-platform's BINDINGS,
       layer "runtime"); the others come from shaved code --- */

/* internalBinding('types'): V8's value predicates, over the runtime's object model. */
static const char *const type_predicates[] = {
    "isAnyArrayBuffer", "isArgumentsObject", "isArrayBuffer", "isAsyncFunction", "isBigIntObject",
    "isBooleanObject", "isBoxedPrimitive", "isDataView", "isDate", "isExternal", "isGeneratorFunction",
    "isGeneratorObject", "isMap", "isMapIterator", "isModuleNamespaceObject", "isNativeError",
    "isNumberObject", "isPromise", "isProxy", "isRegExp", "isSet", "isSetIterator",
    "isSharedArrayBuffer", "isStringObject", "isSymbolObject", "isWeakMap", "isWeakSet", NULL};
static yk type_predicate(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)self;
  const char *which = type_predicates[(int)num(((yk_closure *)c)->captures[0])];
  yk v = arg_or_undefined(argc, argv, 0);
  int kind = is_object(v) ? ((yk_object *)PTR(v))->kind : -1;
  yk_object *o = is_object(v) ? (yk_object *)PTR(v) : NULL;
  int weak = o != NULL && (kind == 1 || kind == 2) && o->ext == &weak_marker;
  int mode = is_closure(v) ? ((yk_closure *)PTR(v))->mode : -1;
  int r = 0;
  if (!strcmp(which, "isAnyArrayBuffer") || !strcmp(which, "isArrayBuffer")) r = kind == 6;
  else if (!strcmp(which, "isAsyncFunction")) r = mode == 1 || mode == 3;
  else if (!strcmp(which, "isGeneratorFunction")) r = mode == 2 || mode == 3;
  else if (!strcmp(which, "isGeneratorObject")) r = kind == 5 || kind == 9;
  else if (!strcmp(which, "isDataView")) r = kind == 8;
  else if (!strcmp(which, "isDate")) r = kind == 10;
  else if (!strcmp(which, "isMap")) r = kind == 1 && !weak;
  else if (!strcmp(which, "isSet")) r = kind == 2 && !weak;
  else if (!strcmp(which, "isWeakMap")) r = kind == 1 && weak;
  else if (!strcmp(which, "isWeakSet")) r = kind == 2 && weak;
  else if (!strcmp(which, "isMapIterator")) r = kind == 13 && ((builtin_iter *)o->ext)->type == 2;
  else if (!strcmp(which, "isSetIterator")) r = kind == 13 && ((builtin_iter *)o->ext)->type == 3;
  else if (!strcmp(which, "isNativeError")) r = o != NULL && o->error;
  else if (!strcmp(which, "isPromise")) r = kind == 4;
  else if (!strcmp(which, "isRegExp")) r = kind == 3;
  /* No arguments objects, primitive wrappers, externals, proxies or shared memory in the runtime. */
  return yk_bool(r);
}
/* internalBinding('util')'s members that are V8's object model (the rest are node_util.cc's, shaved). */
static int canonical_index(yk_string *s, uint32_t *out);
static yk util_get_own_non_index_properties(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  yk v = arg_or_undefined(argc, argv, 0);
  int filter = (int)to_number(arg_or_undefined(argc, argv, 1));
  yk_array *r = new_array(4);
  yk_object *o = NULL;
  /* The non-enumerable own ones, when all are asked for: an array's length, a function's name,
     length and prototype. */
  if (!(filter & 2) && !(filter & 8)) {
    if (is_array(v)) push(r, ascii("length"));
    if (is_closure(v)) {
      push(r, ascii("length"));
      push(r, ascii("name"));
      yk_closure *c = (yk_closure *)PTR(v);
      if (c->has_this || c->is_class) push(r, ascii("prototype"));
    }
  }
  if (is_array(v)) o = arr(v)->props != 0 ? (yk_object *)PTR(arr(v)->props) : NULL;
  else if (is_object(v)) o = (yk_object *)PTR(v);
  else if (is_closure(v) && ((yk_closure *)PTR(v))->props != 0) o = (yk_object *)PTR(((yk_closure *)PTR(v))->props);
  if (o == NULL) return BOX(T_ARRAY, r);
  /* V8's PropertyFilter: 8 skips strings, 16 symbols; enumerability is not tracked (all are). */
  if (!(filter & 8)) {
    /* 2 (ONLY_ENUMERABLE): the enumerable ones. */
    yk_array *keys = (filter & 2) ? enumerable_keys(o) : ordered_keys(o);
    for (uint32_t i = 0; i < keys->len; i++) {
      uint32_t k;
      yk key = keys->items[i];
      if (canonical_index(str(key), &k)) continue;
      if (is_closure(v) && (key_is(key, "prototype") || key_is(key, "name") || key_is(key, "length"))) continue;
      push(r, key);
    }
  }
  if (!(filter & 16)) {
    yk_array *syms = symbol_keys(o);
    for (uint32_t i = 0; i < syms->len; i++) push(r, syms->items[i]);
  }
  return BOX(T_ARRAY, r);
}
static yk util_get_promise_details(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  yk p = arg_or_undefined(argc, argv, 0);
  if (!is_promise(p)) return YK_UNDEFINED;
  promise_state *st = (promise_state *)((yk_object *)PTR(p))->ext;
  yk items[2] = {yk_number(st->state), st->value};
  return yk_array_of(st->state == 0 ? 1 : 2, items);
}
static yk util_get_proxy_details(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self, (void)argc, (void)argv;
  return YK_UNDEFINED; /* no proxies in the runtime */
}
/* previewEntries(value, isIterator): a Map's, Set's, weak collection's or their iterator's entries
   (flattened [k, v, …] for a Map's), with whether they are pairs when asked. */
static yk util_preview_entries(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  yk v = arg_or_undefined(argc, argv, 0);
  int pairs_wanted = argc > 1 && yk_truthy(argv[1]);
  if (!is_object(v)) return YK_UNDEFINED;
  yk_object *o = (yk_object *)PTR(v);
  yk_array *r = new_array(4);
  int is_pairs = 0;
  if (o->kind == 1 || o->kind == 2) {
    is_pairs = o->kind == 1;
    for (uint32_t j = 0; j < MORE(o)->entries->len; j++) {
      yk e = MORE(o)->entries->items[j];
      if (o->kind == 1) push(r, arr(e)->items[0]), push(r, arr(e)->items[1]);
      else push(r, e);
    }
  } else if (o->kind == 13) {
    builtin_iter *b = o->ext;
    if (b->src != 0 && b->type >= 2) {
      yk_array *es = MORE(((yk_object *)PTR(b->src)))->entries;
      is_pairs = b->type == 2 && b->mode == 2;
      for (uint32_t j = b->i; j < es->len; j++) {
        yk e = es->items[j];
        if (b->type == 3) push(r, e);
        else if (b->mode == 2) push(r, arr(e)->items[0]), push(r, arr(e)->items[1]);
        else push(r, arr(e)->items[b->mode == 0 ? 0 : 1]);
      }
    }
  } else
    return YK_UNDEFINED;
  if (!pairs_wanted) return BOX(T_ARRAY, r);
  yk items[2] = {BOX(T_ARRAY, r), yk_bool(is_pairs)};
  return yk_array_of(2, items);
}
/* V8's GetConstructorName: the name of the constructor along the value's chain, else "Object". */
static yk util_get_constructor_name(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  yk v = arg_or_undefined(argc, argv, 0);
  for (yk p = v; is_object(p) || is_closure(p) || is_array(p); p = prototype_of(p)) {
    yk ctor;
    if (has_own(p, ascii("constructor")) && is_closure(ctor = yk_get(p, ascii("constructor")))) {
      yk name = yk_get(ctor, ascii("name"));
      if (is_string(name) && str(name)->len > 0) return name;
    }
  }
  return ascii("Object");
}
static yk util_get_external_value(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self, (void)argc, (void)argv;
  return big_from_i64(0);
}
static yk builtin_runtime_binding(void *c, yk self, uint64_t argc, const yk *argv) {
  (void)c, (void)self;
  static yk types, util;
  yk name = arg_or_undefined(argc, argv, 0);
  if (is_string(name) && key_is(name, "util")) {
    if (util != 0) return util;
    static const char *const m[6] = {"getOwnNonIndexProperties", "getPromiseDetails", "getProxyDetails",
                                     "previewEntries", "getConstructorName", "getExternalValue"};
    static const yk_code k[6] = {util_get_own_non_index_properties, util_get_promise_details, util_get_proxy_details,
                                 util_preview_entries, util_get_constructor_name, util_get_external_value};
    util = with_methods(NULL, 6, m, k);
    /* node_util.cc's constants: V8's PropertyFilter and Promise states. */
    static const char *const cn[9] = {"kPending", "kFulfilled", "kRejected", "ALL_PROPERTIES", "ONLY_WRITABLE",
                                      "ONLY_ENUMERABLE", "ONLY_CONFIGURABLE", "SKIP_STRINGS", "SKIP_SYMBOLS"};
    static const int cv[9] = {0, 1, 2, 0, 1, 2, 4, 8, 16};
    yk consts = yk_object_of(0, NULL, NULL);
    for (int i = 0; i < 9; i++) own_set((yk_object *)PTR(consts), ascii(cn[i]), yk_number(cv[i]));
    own_set((yk_object *)PTR(util), ascii("constants"), consts);
    return util;
  }
  if (is_string(name) && key_is(name, "types")) {
    if (types != 0) return types;
    types = yk_object_of(0, NULL, NULL);
    for (int i = 0; type_predicates[i] != NULL; i++) {
      yk cap = yk_number(i), key = ascii(type_predicates[i]);
      own_set((yk_object *)PTR(types), key, named(yk_closure_new(type_predicate, 0, 1, &cap), key));
    }
    return types;
  }
  return YK_UNDEFINED;
}
/* String's statics: fromCharCode, fromCodePoint, raw. */
static yk string_from_char_code(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk_string *r = new_string((uint32_t)argc);
  for (uint64_t i = 0; i < argc; i++) r->u16[i] = (uint16_t)to_uint32(argv[i]);
  return string_of(r);
}
static yk string_from_code_point(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk_string *r = new_string((uint32_t)argc * 2);
  uint32_t n = 0;
  for (uint64_t i = 0; i < argc; i++) {
    double d = to_number(argv[i]);
    if (!(d >= 0 && d <= 0x10FFFF && d == floor(d))) {
      yk m = concat(str(ascii("Invalid code point ")), str(to_string(argv[i])));
      yk_throw(make_error("RangeError", m));
    }
    uint32_t cp = (uint32_t)d;
    if (cp > 0xFFFF) cp -= 0x10000, r->u16[n++] = (uint16_t)(0xD800 + (cp >> 10)), r->u16[n++] = (uint16_t)(0xDC00 + (cp & 0x3FF));
    else r->u16[n++] = (uint16_t)cp;
  }
  r->len = n;
  return string_of(r);
}
static yk string_raw(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk raw = yk_get(arg_or_undefined(argc, argv, 0), ascii("raw"));
  double len = to_number(yk_get(raw, ascii("length")));
  yk out = ascii("");
  for (double i = 0; i < len; i++) {
    out = concat(str(out), str(to_string(yk_get(raw, to_string(yk_number(i))))));
    if (i + 1 < len && (uint64_t)i + 1 < argc) out = concat(str(out), str(to_string(argv[(uint64_t)i + 1])));
  }
  return out;
}
/* Error.captureStackTrace(object): its stack, the header V8 gives and the program's frames. */
static yk error_capture_stack_trace(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk o = arg_or_undefined(argc, argv, 0);
  if (!is_object(o) && !is_closure(o)) type_error("Invalid argument");
  yk name = yk_get(o, ascii("name")), message = yk_get(o, ascii("message"));
  yk n = name == YK_UNDEFINED ? ascii("Error") : to_string(name);
  yk m = message == YK_UNDEFINED ? ascii("") : to_string(message);
  yk header = str(m)->len == 0 ? n : str(n)->len == 0 ? m : concat(str(concat(str(n), str(ascii(": ")))), str(m));
  yk_set(o, ascii("stack"), stack_of(o, header));
  return YK_UNDEFINED;
}
/* Globals a program defines for the runtime (__yakccDefineGlobal): Math as the boot module makes it. */
static yk defined_globals;
static yk global_this(void);
/* __yakccDefineGlobal(name, value, lazy): a global the boot defines; lazy, value is a function the
   first read calls, its result the global's value from then on (Node's lazily loaded globals, such
   as Buffer). */
static yk lazy_globals = 0;
/* Changed whenever a defined global does: a call site's cached global (yk_global_site) is its value
   while this is the same (#1369). Never 0, which is an empty site's. */
uint64_t yk_global_epoch = 1;
static yk builtin_define_global(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  if (defined_globals == 0) defined_globals = yk_object_of(0, NULL, NULL);
  yk name = to_string(arg_or_undefined(argc, argv, 0)), value = arg_or_undefined(argc, argv, 1);
  yk_global_epoch++;
  if (argc > 2 && yk_truthy(argv[2])) {
    if (lazy_globals == 0) lazy_globals = yk_object_of(0, NULL, NULL);
    own_set((yk_object *)PTR(lazy_globals), name, value);
    own_set((yk_object *)PTR(defined_globals), name, value);
    return YK_UNDEFINED;
  }
  if (lazy_globals != 0) yk_delete(lazy_globals, name);
  own_set((yk_object *)PTR(defined_globals), name, value);
  own_set((yk_object *)PTR(global_this()), name, value);
  return value;
}
/* A defined global's value: a lazy one's made now, once. */
static yk defined_value(yk name, yk v) {
  yk f;
  if (lazy_globals == 0 || !own_get((yk_object *)PTR(lazy_globals), name, &f)) return v;
  yk_delete(lazy_globals, name);
  yk made = call_value(f, YK_UNDEFINED, 0, NULL);
  yk_global_epoch++;
  own_set((yk_object *)PTR(defined_globals), name, made);
  own_set((yk_object *)PTR(global_this()), name, made);
  return made;
}
/* Array.of(...items). */
static yk builtin_array_of(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  return yk_array_of(argc, argv);
}
static yk global_uncached(const char *name, uint64_t n);
static yk builtin_set_builtin_require(void *c, yk s, uint64_t argc, const yk *argv);
static yk builtin_import_resolve(void *c, yk s, uint64_t argc, const yk *argv);
static yk builtin_set_tick_hook(void *c, yk s, uint64_t argc, const yk *argv);
static yk builtin_on_exit(void *c, yk s, uint64_t argc, const yk *argv);
static yk builtin_run_microtasks(void *c, yk s, uint64_t argc, const yk *argv);
/* A global's value: a defined global's (__yakccDefineGlobal) as it is now; anything else (the
   runtime's own, fixed once made) from a cache by name, so a read in a loop makes nothing again. */
static yk global_cache = 0;
yk yk_global(const char *name, uint64_t n) {
  if (defined_globals != 0) {
    yk v, key = interned(name, n);
    if (own_get((yk_object *)PTR(defined_globals), key, &v)) return defined_value(key, v);
  }
  if (global_cache == 0) global_cache = yk_object_of(0, NULL, NULL);
  yk key = interned(name, n), v;
  if (own_get((yk_object *)PTR(global_cache), key, &v)) return v;
  v = global_uncached(name, n);
  own_set((yk_object *)PTR(global_cache), key, v);
  return v;
}
/* A global read at a call site: the value the site last found, while no defined global has changed
   since; else yk_global's, kept. `site` is the call site's {value, epoch}. */
yk yk_global_site(const char *name, uint64_t n, uint64_t *site) {
  if (site[1] == yk_global_epoch) return site[0];
  yk v = yk_global(name, n);
  site[0] = v;
  site[1] = yk_global_epoch;
  return v;
}
static yk global_uncached(const char *name, uint64_t n) {
  if (defined_globals != 0) {
    yk v;
    if (own_get((yk_object *)PTR(defined_globals), interned(name, n), &v)) return v;
  }
  if (n == 19 && memcmp(name, "__yakccDefineGlobal", 19) == 0) {
    static yk f;
    return f != 0 ? f : (f = yk_closure_new(builtin_define_global, 0, 0, NULL));
  }
  if (n == 13 && memcmp(name, "__yakccOnExit", 13) == 0) {
    static yk f;
    return f != 0 ? f : (f = yk_closure_new(builtin_on_exit, 0, 0, NULL));
  }
  if (n == 18 && memcmp(name, "__yakccSetTickHook", 18) == 0) {
    static yk f;
    return f != 0 ? f : (f = yk_closure_new(builtin_set_tick_hook, 0, 0, NULL));
  }
  if (n == 27 && memcmp(name, "__yakccSetPromiseRejectHook", 27) == 0) {
    static yk f;
    return f != 0 ? f : (f = yk_closure_new(builtin_set_reject_hook, 0, 0, NULL));
  }
  if (n == 20 && memcmp(name, "__yakccRunMicrotasks", 20) == 0) {
    static yk f;
    return f != 0 ? f : (f = yk_closure_new(builtin_run_microtasks, 0, 0, NULL));
  }
  if (n == 24 && memcmp(name, "__yakccSetBuiltinRequire", 24) == 0) {
    static yk f;
    return f != 0 ? f : (f = yk_closure_new(builtin_set_builtin_require, 0, 0, NULL));
  }
  if (n == 14 && memcmp(name, "__yakccResolve", 14) == 0) {
    static yk f;
    return f != 0 ? f : (f = yk_closure_new(builtin_import_resolve, 0, 0, NULL));
  }
  if (n == 10 && memcmp(name, "globalThis", 10) == 0) return global_this();
  /* Node's `global`, the same object (lodash's _root.js finds the global object through it). */
  if (n == 6 && memcmp(name, "global", 6) == 0) return global_this();
  if (n == 7 && memcmp(name, "Reflect", 7) == 0) return reflect_global();
  if (n == 8 && memcmp(name, "Function", 8) == 0) return function_global();
  yk v = global_raw(name, n);
  if (!is_closure(v)) return v;
  if (((yk_closure *)PTR(v))->fname == 0) {
    named(v, yk_string_utf8(name, n));
    if (n == 6 && memcmp(name, "String", 6) == 0) {
      static const char *const m[3] = {"fromCharCode", "fromCodePoint", "raw"};
      static const yk_code k[3] = {string_from_char_code, string_from_code_point, string_raw};
      for (int i = 0; i < 3; i++) own_set(own_props(v), ascii(m[i]), named(yk_closure_new(k[i], 0, 0, NULL), ascii(m[i])));
    }
    if (n == 5 && memcmp(name, "Error", 5) == 0) {
      own_set(own_props(v), ascii("captureStackTrace"), named(yk_closure_new(error_capture_stack_trace, 0, 0, NULL), ascii("captureStackTrace")));
      own_set(own_props(v), ascii("stackTraceLimit"), yk_number(10));
    }
    /* A built-in constructor's own functions (Array.from, Object.keys, …) are not enumerable. */
    if (((yk_closure *)PTR(v))->props != 0) {
      yk_object *props = (yk_object *)PTR(((yk_closure *)PTR(v))->props);
      for (uint32_t i = 0; i < props->len; i++) set_hidden(props, props->keys[i], 1);
    }
  }
  static const char *const ctors[] = {"Object", "Array", "String", "Number", "Boolean", "Symbol", "BigInt",
                                      "Map", "Set", "Promise", "Error", "TypeError", "RangeError", "SyntaxError",
                                      "EvalError", "ReferenceError", "URIError", "AggregateError", "WeakMap",
                                      "WeakSet", "WeakRef", "FinalizationRegistry", "Date", "RegExp"};
  static const int which[] = {I_OBJECT, I_ARRAY, I_STRING, I_NUMBER, I_BOOLEAN, I_SYMBOL, I_BIGINT,
                              I_MAP, I_SET, I_PROMISE, I_ERROR, I_TYPE_ERROR, I_RANGE_ERROR, I_SYNTAX_ERROR,
                              I_EVAL_ERROR, I_REFERENCE_ERROR, I_URI_ERROR, I_AGGREGATE_ERROR, I_WEAKMAP,
                              I_WEAKSET, I_WEAKREF, I_FINREG, I_DATE, I_REGEXP};
  for (int i = 0; i < 24; i++)
    if (strlen(ctors[i]) == n && memcmp(ctors[i], name, n) == 0 && !has_own(v, ascii("prototype"))) {
      yk p = intrinsic_proto(which[i]);
      own_set(own_props(v), ascii("prototype"), p);
      own_set((yk_object *)PTR(p), ascii("constructor"), v);
      set_hidden((yk_object *)PTR(p), ascii("constructor"), 1);
      if (which[i] == I_WEAKMAP || which[i] == I_WEAKSET) /* not Map's nor Set's */
        ((yk_object *)PTR(p))->proto = intrinsic_proto(I_OBJECT);
    }
  return v;
}
static yk global_raw(const char *name, uint64_t n) {
  {
    yk b = buffer_global(name, n);
    if (b != 0) return b;
  }
  if (n == 7 && memcmp(name, "process", 7) == 0) return process_global();
  if (n == 21 && memcmp(name, "__yakccRuntimeBinding", 21) == 0) {
    static yk f;
    return f != 0 ? f : (f = named(yk_closure_new(builtin_runtime_binding, 0, 0, NULL), ascii("internalBinding")));
  }
  if (n == 7 && memcmp(name, "console", 7) == 0) return console_global();
  if (n == 3 && memcmp(name, "NaN", 3) == 0) return yk_number(NAN);
  if (n == 8 && memcmp(name, "Infinity", 8) == 0) return yk_number(INFINITY);
  static yk fns[N_GLOBALS];
  static const char *names[N_GLOBALS] = {"String", "Number", "Boolean", "parseFloat", "parseInt",
                                         "isNaN", "isFinite", "Array", "globalThis", "__yakccTry",
                                         "Error", "TypeError", "RangeError", "SyntaxError",
                                         "Map", "Set", "Object", "JSON", "Symbol", "Promise",
                                         "__yakccTryAsync", "queueMicrotask", "__yakccTryGen",
                                         "__yakccTryAsyncGen", "encodeURIComponent", "encodeURI",
                                         "decodeURIComponent", "decodeURI", "escape", "unescape", "eval",
                                         "EvalError", "ReferenceError", "URIError", "AggregateError",
                                         "WeakMap", "WeakSet", "WeakRef", "FinalizationRegistry", "Date",
                                         "RegExp", "Proxy"};
  static yk_code codes[N_GLOBALS] = {builtin_string, builtin_number, builtin_boolean,
                                     builtin_parse_float, builtin_parse_int, builtin_is_nan,
                                     builtin_is_finite, builtin_array, NULL, builtin_try,
                                     builtin_error, builtin_type_error, builtin_range_error,
                                     builtin_syntax_error, builtin_map, builtin_set, builtin_object,
                                     NULL, NULL, builtin_promise, try_async_body,
                                     builtin_queue_microtask, try_gen_code, try_async_gen_code,
                                     builtin_encode_uri_component, builtin_encode_uri,
                                     builtin_decode_uri_component, builtin_decode_uri, builtin_escape,
                                     builtin_unescape, builtin_eval, builtin_eval_error,
                                     builtin_reference_error, builtin_uri_error, builtin_aggregate_error,
                                     builtin_weak_map, builtin_weak_set, builtin_weak_ref,
                                     builtin_finalization_registry, builtin_date, builtin_regexp,
                                     builtin_proxy};
  for (int i = 0; i < N_GLOBALS; i++)
    if (strlen(names[i]) == n && memcmp(names[i], name, n) == 0) {
      if (fns[i] != 0) return fns[i];
      if (strcmp(names[i], "JSON") == 0) {
        static const char *const m[2] = {"stringify", "parse"};
        static const yk_code k[2] = {builtin_json_stringify, builtin_json_parse};
        return fns[i] = with_methods(NULL, 2, m, k);
      }
      if (strcmp(names[i], "Symbol") == 0) return fns[i] = symbol_global();
      if (codes[i] == NULL) return YK_UNDEFINED;
      if (codes[i] == builtin_promise) {
        static const char *const m[6] = {"resolve", "reject", "all", "allSettled", "race", "any"};
        static const yk_code k[6] = {promise_static_resolve, promise_static_reject, promise_static_all,
                                     promise_static_all_settled, promise_static_race, promise_static_any};
        return fns[i] = with_methods(builtin_promise, 6, m, k);
      }
      if (codes[i] == try_async_body) return fns[i] = yk_closure_mode(yk_closure_new(try_async_body, 0, 0, NULL), 1);
      if (codes[i] == try_gen_code) return fns[i] = yk_closure_mode(yk_closure_new(try_gen_code, 0, 0, NULL), 2);
      if (codes[i] == try_async_gen_code)
        return fns[i] = yk_closure_mode(yk_closure_new(try_async_gen_code, 0, 0, NULL), 3);
      if (codes[i] == builtin_proxy) {
        static const char *const m[1] = {"revocable"};
        static const yk_code k[1] = {proxy_revocable};
        return fns[i] = with_methods(builtin_proxy, 1, m, k);
      }
      if (codes[i] == builtin_map) {
        static const char *const m[1] = {"groupBy"};
        static const yk_code k[1] = {map_group_by};
        return fns[i] = with_methods(builtin_map, 1, m, k);
      }
      if (codes[i] == builtin_date) {
        static const char *const m[3] = {"now", "parse", "UTC"};
        static const yk_code k[3] = {date_static_now, date_static_parse, date_static_utc};
        return fns[i] = with_methods(builtin_date, 3, m, k);
      }
      if (codes[i] == builtin_array) {
        static const char *const m[3] = {"from", "isArray", "of"};
        static const yk_code k[3] = {builtin_array_from, builtin_array_is_array, builtin_array_of};
        return fns[i] = with_methods(builtin_array, 3, m, k);
      }
      if (codes[i] == builtin_number) {
        static const char *const m[6] = {"isFinite", "isInteger", "isSafeInteger", "isNaN", "parseFloat", "parseInt"};
        static const yk_code k[6] = {builtin_number_is_finite, builtin_number_is_integer,
                                     builtin_number_is_safe_integer, builtin_number_is_nan,
                                     builtin_parse_float, builtin_parse_int};
        yk f = with_methods(builtin_number, 6, m, k);
        static const char *const cn[8] = {"MAX_SAFE_INTEGER", "MIN_SAFE_INTEGER", "EPSILON", "MAX_VALUE",
                                          "MIN_VALUE", "POSITIVE_INFINITY", "NEGATIVE_INFINITY", "NaN"};
        const double cv[8] = {9007199254740991.0, -9007199254740991.0, 2.220446049250313e-16, 1.7976931348623157e308,
                              5e-324, INFINITY, -INFINITY, NAN};
        for (int j = 0; j < 8; j++) yk_set(f, ascii(cn[j]), yk_number(cv[j]));
        return fns[i] = f;
      }
      if (codes[i] == builtin_object) {
        static const char *const m[23] = {"keys", "values", "entries", "assign", "freeze", "is",
                                          "getPrototypeOf", "setPrototypeOf", "getOwnPropertyNames",
                                          "getOwnPropertySymbols", "getOwnPropertyDescriptor",
                                          "getOwnPropertyDescriptors", "defineProperty", "defineProperties",
                                          "create", "hasOwn", "fromEntries", "isFrozen", "isSealed",
                                          "isExtensible", "preventExtensions", "seal", "groupBy"};
        static const yk_code k[23] = {builtin_object_keys, builtin_object_values, builtin_object_entries,
                                      builtin_object_assign, object_freeze, builtin_object_is,
                                      reflect_get_prototype_of, reflect_set_prototype_of,
                                      object_get_own_property_names, object_get_own_property_symbols,
                                      reflect_get_own_property_descriptor, object_get_own_property_descriptors,
                                      object_define_property, object_define_properties, object_create,
                                      object_has_own, object_from_entries, object_is_frozen, object_is_sealed,
                                      object_is_extensible, object_prevent_extensions, object_seal, object_group_by};
        return fns[i] = with_methods(builtin_object, 23, m, k);
      }
      return fns[i] = yk_closure_new(codes[i], 0, 0, NULL);
    }
  return YK_UNDEFINED;
}

/* new F(…): the constructors the runtime has (Array). */
/* --- Proxy (ECMA-262 10.5, 28.2) ---
   A proxy of an object is an object of kind 14 over its target and handler; of a function, a closure
   whose code is proxy_fn_code, its one capture that object. Each internal method a property
   operation reaches asks the handler's trap, else does it on the target. Revoking one clears its
   handler. */
typedef struct {
  yk target;
  yk handler; /* YK_NULL once revoked */
} proxy_data;
static yk proxy_fn_code(void *c, yk self, uint64_t argc, const yk *argv);
static int is_obj_proxy(yk v) { return is_object(v) && ((yk_object *)PTR(v))->kind == 14; }
static int is_fn_proxy(yk v) { return is_closure(v) && ((yk_closure *)PTR(v))->code == proxy_fn_code; }
static int is_proxy(yk v) { return is_obj_proxy(v) || is_fn_proxy(v); }
static proxy_data *proxy_of(yk v) {
  if (is_fn_proxy(v)) v = ((yk_closure *)PTR(v))->captures[0];
  return (proxy_data *)((yk_object *)PTR(v))->ext;
}
/* The handler's trap of the name, or 0 when it has none (a revoked proxy's TypeError). */
static yk proxy_trap(yk proxy, const char *name) {
  proxy_data *p = proxy_of(proxy);
  if (p->handler == YK_NULL) {
    char msg[96];
    snprintf(msg, sizeof msg, "Cannot perform '%s' on a proxy that has been revoked", name);
    type_error(msg);
  }
  yk t = yk_get(p->handler, ascii(name));
  if (is_nullish(t)) return 0;
  if (!is_closure(t)) type_error("a proxy's trap is not a function");
  return t;
}
static yk proxy_target(yk proxy) { return proxy_of(proxy)->target; }
static yk proxy_handler(yk proxy) { return proxy_of(proxy)->handler; }
static yk proxy_get(yk proxy, yk key, yk receiver) {
  yk t = proxy_trap(proxy, "get");
  proxy_data *p = proxy_of(proxy);
  if (t == 0) return yk_get(p->target, key);
  yk args[3] = {p->target, key, receiver};
  return call_value(t, p->handler, 3, args);
}
static void proxy_set(yk proxy, yk key, yk value, yk receiver) {
  yk t = proxy_trap(proxy, "set");
  proxy_data *p = proxy_of(proxy);
  if (t == 0) {
    yk_set(p->target, key, value);
    return;
  }
  yk args[4] = {p->target, key, value, receiver};
  if (!yk_truthy(call_value(t, p->handler, 4, args))) {
    yk m = concat(str(concat(str(ascii("'set' on proxy: trap returned falsish for property '")), str(to_string(is_symbol(key) ? symbol_descriptive(key) : key)))), str(ascii("'")));
    yk_throw(make_error("TypeError", m));
  }
}
yk yk_in(yk key, yk obj);
yk yk_delete(yk obj, yk key);
static yk proxy_has(yk proxy, yk key) {
  yk t = proxy_trap(proxy, "has");
  proxy_data *p = proxy_of(proxy);
  if (t == 0) return yk_in(key, p->target);
  yk args[2] = {p->target, key};
  return yk_bool(yk_truthy(call_value(t, p->handler, 2, args)));
}
static yk proxy_delete(yk proxy, yk key) {
  yk t = proxy_trap(proxy, "deleteProperty");
  proxy_data *p = proxy_of(proxy);
  if (t == 0) return yk_delete(p->target, key);
  yk args[2] = {p->target, key};
  return yk_bool(yk_truthy(call_value(t, p->handler, 2, args)));
}
static yk_array *own_keys_of(yk v);
static yk_array *proxy_own_keys(yk proxy) {
  yk t = proxy_trap(proxy, "ownKeys");
  proxy_data *p = proxy_of(proxy);
  if (t == 0) return own_keys_of(p->target);
  yk got = call_value(t, p->handler, 1, &p->target);
  yk_array *items = iterable_items(got), *out = new_array(items->len);
  for (uint32_t i = 0; i < items->len; i++) {
    yk k = items->items[i];
    if (!is_string(k) && !is_symbol(k)) type_error("a proxy's ownKeys trap gave a value that is not a property key");
    push(out, k);
  }
  return out;
}
static yk reflect_get_own_property_descriptor(void *c, yk s, uint64_t argc, const yk *argv);
static yk proxy_own_descriptor(yk proxy, yk key) {
  yk t = proxy_trap(proxy, "getOwnPropertyDescriptor");
  proxy_data *p = proxy_of(proxy);
  yk args[2] = {p->target, key};
  if (t == 0) return reflect_get_own_property_descriptor(NULL, YK_UNDEFINED, 2, args);
  return call_value(t, p->handler, 2, args);
}
static yk prototype_of(yk v);
static yk proxy_prototype(yk proxy) {
  yk t = proxy_trap(proxy, "getPrototypeOf");
  proxy_data *p = proxy_of(proxy);
  if (t == 0) return prototype_of(p->target);
  return call_value(t, p->handler, 1, &p->target);
}
static yk proxy_fn_code(void *c, yk self, uint64_t argc, const yk *argv) {
  yk proxy = BOX(T_CLOSURE, c);
  yk t = proxy_trap(proxy, "apply");
  proxy_data *p = proxy_of(proxy);
  if (t == 0) return call_value(p->target, self, argc, argv);
  yk args[3] = {p->target, self, yk_array_of(argc, argv)};
  return call_value(t, p->handler, 3, args);
}
static yk proxy_construct(yk proxy, uint64_t argc, const yk *argv) {
  yk t = proxy_trap(proxy, "construct");
  proxy_data *p = proxy_of(proxy);
  if (t == 0) return yk_new(p->target, argc, argv);
  yk args[3] = {p->target, yk_array_of(argc, argv), proxy};
  yk r = call_value(t, p->handler, 3, args);
  if (!is_reference(r)) type_error("proxy [[Construct]] must return an object");
  return r;
}
static yk proxy_new(yk target, yk handler) {
  if (!is_reference(target) || !is_reference(handler))
    type_error("Cannot create proxy with a non-object as target or handler");
  yk o = yk_object_of(0, NULL, NULL);
  yk_object *po = (yk_object *)PTR(o);
  po->kind = 14;
  proxy_data *d = alloc(sizeof(proxy_data));
  d->target = target;
  d->handler = handler;
  po->ext = d;
  if (!is_closure(target)) return o;
  yk f = yk_closure_new(proxy_fn_code, 1, 1, &o);
  return f;
}
static yk builtin_proxy(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s, (void)argc, (void)argv;
  type_error("Constructor Proxy requires 'new'");
  return YK_UNDEFINED;
}
static yk proxy_revoke(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)s, (void)argc, (void)argv;
  yk proxy = ((yk_closure *)c)->captures[0];
  if (proxy != YK_NULL) proxy_of(proxy)->handler = YK_NULL;
  return YK_UNDEFINED;
}
static yk proxy_revocable(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk proxy = proxy_new(arg_or_undefined(argc, argv, 0), arg_or_undefined(argc, argv, 1));
  yk keys[2] = {ascii("proxy"), ascii("revoke")};
  yk vals[2] = {proxy, yk_closure_new(proxy_revoke, 0, 1, &proxy)};
  return yk_object_of(2, keys, vals);
}
/* [[Construct]] of a class or `function` with a new.target: an object inheriting the target's
   prototype, given to the constructor as `this`. */
static yk construct_with_target(yk f, yk target, uint64_t argc, const yk *argv) {
  yk_closure *c = (yk_closure *)PTR(f);
  yk o = yk_object_of(0, NULL, NULL);
  ((yk_object *)PTR(o))->proto = ensure_prototype(target);
  /* A base class's fields are the instance's before its constructor's body runs (#1330). */
  if (c->is_class && c->parent == 0) init_fields(f, o);
  yk saved = constructing;
  constructing = target;
  pending_new = c, pending_target = target;
  yk r = c->code(c, o, argc, argv);
  constructing = saved;
  return is_reference(r) ? r : o;
}
yk yk_new(yk f, uint64_t argc, const yk *argv) {
  if (is_closure(f)) {
    yk_code code = ((yk_closure *)PTR(f))->code;
    if (code == builtin_proxy) return proxy_new(arg_or_undefined(argc, argv, 0), arg_or_undefined(argc, argv, 1));
    if (code == builtin_number || code == builtin_string || code == builtin_boolean)
      return make_wrapper(code(NULL, YK_UNDEFINED, argc, argv)); /* new Number(x): its wrapper */
    if (code == proxy_fn_code) return proxy_construct(f, argc, argv);
    if (code == builtin_promise) return promise_construct(argc, argv);
    if (((yk_closure *)PTR(f))->mode != 0) type_error("this function is not a constructor");
    if (is_buffer_code(code)) return code(NULL, YK_UNDEFINED, argc, argv);
    if (code == builtin_array || code == builtin_error || code == builtin_type_error ||
        code == builtin_range_error || code == builtin_syntax_error || code == builtin_map ||
        code == builtin_set || code == builtin_object || code == builtin_eval_error ||
        code == builtin_reference_error || code == builtin_uri_error || code == builtin_aggregate_error ||
        code == builtin_weak_map || code == builtin_weak_set || code == builtin_weak_ref ||
        code == builtin_finalization_registry || code == builtin_regexp)
      return code(NULL, YK_UNDEFINED, argc, argv);
    if (code == builtin_date) return date_construct(argc, argv);
    /* A class, or a `function`: an object inheriting its prototype, given to it as `this`. */
    yk_closure *c = (yk_closure *)PTR(f);
    if (c->is_class || c->has_this) return construct_with_target(f, f, argc, argv);
  }
  type_error("this constructor is not in the runtime yet");
  return YK_UNDEFINED;
}

/* The built-in constructors whose instances are objects with internal state a subclass's receiver
   can take over (class SafeMap extends Map). */
static int is_adoptable_builtin(yk f) {
  if (!is_closure(f)) return 0;
  yk_code code = ((yk_closure *)PTR(f))->code;
  return code == builtin_map || code == builtin_set || code == builtin_weak_map || code == builtin_weak_set ||
         code == builtin_weak_ref || code == builtin_finalization_registry || code == builtin_promise ||
         code == builtin_date || code == builtin_regexp || is_buffer_code(code);
}
/* a instanceof F, for the constructors the runtime has: Array, and the Error family. */
yk yk_instanceof(yk v, yk f) {
  /* InstanceofOperator: a value's own @@hasInstance first (one defined on the function). */
  if (is_closure(f) && ((yk_closure *)PTR(f))->props != 0) {
    yk h;
    if (own_get((yk_object *)PTR(((yk_closure *)PTR(f))->props), well_known_symbol(1), &h) &&
        is_closure(h = resolve_slot(h, f)))
      return yk_bool(yk_truthy(call_value(h, f, 1, &v)));
  }
  if (!is_closure(f)) type_error("Right-hand side of 'instanceof' is not callable");
  yk_code code = ((yk_closure *)PTR(f))->code;
  if (code == builtin_array) {
    if (is_array(v)) return YK_TRUE;
    /* Array.prototype along another value's chain (a proxy's getPrototypeOf, Object.create). */
    if (!is_object(v) && !is_closure(v)) return YK_FALSE;
    yk ap = intrinsic_proto(I_ARRAY);
    for (yk o = prototype_of(v); is_object(o); o = prototype_of(o))
      if (o == ap) return YK_TRUE;
    return YK_FALSE;
  }
  if (code == builtin_number || code == builtin_string || code == builtin_boolean || code == builtin_symbol || code == builtin_bigint) {
    /* The type's prototype along an object's chain (a wrapper's, or one made from it). */
    if (!is_object(v)) return YK_FALSE;
    yk tp = intrinsic_proto(code == builtin_number ? I_NUMBER : code == builtin_string ? I_STRING
                            : code == builtin_boolean ? I_BOOLEAN : code == builtin_symbol ? I_SYMBOL : I_BIGINT);
    for (yk o = prototype_of(v); is_object(o); o = prototype_of(o))
      if (o == tp) return YK_TRUE;
    return YK_FALSE;
  }
  if (code == builtin_object) {
    /* Object.prototype along the value's chain: any object but one made with a null prototype. */
    if (!is_object(v) && !is_closure(v) && !is_array(v)) return YK_FALSE;
    yk op = intrinsic_proto(I_OBJECT);
    for (yk o = prototype_of(v); is_object(o); o = prototype_of(o))
      if (o == op) return YK_TRUE;
    return YK_FALSE;
  }
  if (type_of_code(code) >= 0) return yk_bool(typed_of(v) != NULL && typed_of(v)->type == type_of_code(code));
  if (code == builtin_array_buffer) return yk_bool(buffer_of(v) != NULL);
  if (code == builtin_data_view) return yk_bool(dataview_of(v) != NULL);
  if (code == builtin_promise) return yk_bool(is_promise(v));
  yk_closure *c = (yk_closure *)PTR(f);
  if (c->is_class || c->has_this || is_adoptable_builtin(f) || is_error_constructor(f)) {
    yk proto = ensure_prototype(f);
    if (!is_object(v) && !is_closure(v)) return YK_FALSE;
    for (yk o = prototype_of(v); is_object(o); o = prototype_of(o))
      if (o == proto) return YK_TRUE;
  }
  return YK_FALSE;
}

/* --- spread: a list's items, each spread one expanded (…xs) --- */

yk yk_spread_list(uint64_t n, const yk *items, const yk *spread) {
  yk_array *r = new_array((uint32_t)n);
  for (uint64_t i = 0; i < n; i++) {
    if (spread[i] != YK_TRUE) {
      push(r, items[i]);
      continue;
    }
    if (is_nullish(items[i])) type_error("the spread value is not iterable");
    yk_array *more = iterable_items(items[i]);
    for (uint32_t j = 0; j < more->len; j++) push(r, more->items[j]);
  }
  return BOX(T_ARRAY, r);
}
yk yk_call_spread(yk f, yk self, yk args) { return call_value(f, self, arr(args)->len, arr(args)->items); }
yk yk_call_method_spread(yk recv, const char *name, uint64_t n, yk args) {
  return yk_call_method(recv, name, n, arr(args)->len, arr(args)->items);
}
/* Math.random: xorshift128+ (as V8's), seeded from the clock and the process, 53 bits in [0, 1). */
yk yk_math_random(void) {
  static uint64_t s0 = 0, s1 = 0;
  if (s0 == 0 && s1 == 0) {
    struct timespec ts;
    clock_gettime(CLOCK_REALTIME, &ts);
    s0 = ((uint64_t)ts.tv_sec * 1000000007u) ^ (uint64_t)ts.tv_nsec ^ ((uint64_t)getpid() << 32);
    s1 = s0 * 0x9E3779B97F4A7C15ull + 1;
    if (s0 == 0) s0 = 1;
  }
  uint64_t x = s0, y = s1;
  s0 = y;
  x ^= x << 23;
  x ^= x >> 17;
  x ^= y ^ (y >> 26);
  s1 = x;
  return yk_number((double)((s0 + s1) >> 11) / 9007199254740992.0);
}
yk yk_new_spread(yk f, yk args) { return yk_new(f, arr(args)->len, arr(args)->items); }
yk yk_super_construct_spread(void *closure, yk self, yk args) {
  return yk_super_construct(closure, self, arr(args)->len, arr(args)->items);
}

/* {…src}: src's own enumerable properties, copied in order (a getter's value, not the getter). */
yk yk_spread_into(yk obj, yk src) {
  if (is_nullish(src) || is_number(src) || is_bool(src)) return obj;
  yk_object *o = (yk_object *)PTR(obj);
  if (is_array(src) || is_string(src)) {
    uint32_t n = is_array(src) ? arr(src)->len : str(src)->len;
    for (uint32_t i = 0; i < n; i++) own_set(o, to_string(yk_number(i)), yk_get(src, yk_number(i)));
    return obj;
  }
  if (is_closure(src) && ((yk_closure *)PTR(src))->props == 0) return obj;
  yk_object *from = own_props(src);
  if (from->kind != 0) return obj;
  yk_array *keys = enumerable_keys(from);
  for (uint32_t i = 0; i < keys->len; i++) {
    yk slot;
    own_get(from, keys->items[i], &slot);
    own_set(o, keys->items[i], resolve_slot(slot, src));
  }
  /* CopyDataProperties copies the symbol-keyed ones too, after the strings. */
  keys = symbol_keys(from);
  for (uint32_t i = 0; i < keys->len; i++) {
    yk slot;
    own_get(from, keys->items[i], &slot);
    own_set(o, keys->items[i], resolve_slot(slot, src));
  }
  return obj;
}

/* {a, b, ...rest} = src: rest is src's own enumerable properties but the keys taken (CopyDataProperties
   with excluded names); src null or undefined is a TypeError, as destructuring it is. */
yk yk_object_rest(yk src, uint64_t n, const yk *taken) {
  if (is_nullish(src)) type_error("Cannot destructure 'undefined' or 'null'.");
  yk obj = yk_object_of(0, NULL, NULL);
  yk_spread_into(obj, src);
  for (uint64_t i = 0; i < n; i++) yk_delete(obj, taken[i]);
  return obj;
}

/* key in obj: an object's own property, an array's index or length. */
yk yk_in(yk key, yk obj) {
  if (is_proxy(obj)) return proxy_has(obj, to_property_key(key));
  if (is_object(obj)) {
    /* Its own properties, then its prototype's (HasProperty follows the chain). */
    yk v, k = to_property_key(key);
    for (yk o = obj; is_object(o); o = ((yk_object *)PTR(o))->proto)
      if (own_get((yk_object *)PTR(o), k, &v)) return YK_TRUE;
    /* A chain that ends with no prototype of its own goes on into its kind's intrinsic one. */
    yk t = tail_proto(obj);
    return yk_bool(t != 0 && chain_get(t, k, &v));
  }
  if (is_array(obj)) {
    if (is_symbol(key)) {
      /* Its own symbol keys, then Array.prototype's. */
      yk v;
      if (arr(obj)->props != 0 && own_get((yk_object *)PTR(arr(obj)->props), key, &v)) return YK_TRUE;
      return yk_bool(chain_get(intrinsic_proto(I_ARRAY), key, &v));
    }
    if (key_is(to_string(key), "length")) return YK_TRUE;
    int64_t i = index_of_key(key);
    return yk_bool(i >= 0 && i < arr(obj)->len && !array_hole(arr(obj), (uint32_t)i));
  }
  if (is_closure(obj)) {
    yk v, k = to_property_key(key);
    if (has_own(obj, k)) return YK_TRUE;
    return yk_bool(chain_get(obj, k, &v) || chain_get(prototype_of(obj), k, &v));
  }
  type_error("Cannot use 'in' operator to search for a key in a primitive");
  return YK_FALSE;
}

/* Whether a value is the string given in UTF-8 (a require's specifier). */
int yk_string_is(yk v, const char *p, uint64_t n) {
  return is_string(v) && string_equal(str(v), str(yk_string_utf8(p, n)));
}

void yk_fail(const char *message) {
  fprintf(stderr, "%s\n", message);
  exit(70);
}
/* The require of a module none of the program's own modules is (#1361 P2): a boot program over
   Node's library sets it (__yakccSetBuiltinRequire) to its realm's loader of the modules users may
   require; without it, or when it gives nothing, Node's MODULE_NOT_FOUND. */
static yk builtin_require_hook = 0;
static yk builtin_set_builtin_require(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  builtin_require_hook = arg_or_undefined(argc, argv, 0);
  return YK_UNDEFINED;
}
_Noreturn void yk_module_not_found(yk spec, const char *from, uint64_t n);
yk yk_require_unresolved(yk spec, const char *from, uint64_t n) {
  if (is_closure(builtin_require_hook) && is_string(spec)) {
    yk got = call_value(builtin_require_hook, YK_UNDEFINED, 1, &spec);
    if (got != YK_UNDEFINED) return got;
  }
  yk_module_not_found(spec, from, n);
}
/* require.resolve of a program's module (#1361 P2): the boot program's hook, asked to resolve (its
   arguments the specifier, the requiring module's id and true), gives the file Node's resolution
   finds; without it, or when it gives nothing, Node's MODULE_NOT_FOUND. */
yk yk_require_resolve(yk spec, const char *from, uint64_t n) {
  if (is_closure(builtin_require_hook) && is_string(spec)) {
    yk args[3] = {spec, yk_string_utf8(from, n), YK_TRUE};
    yk got = call_value(builtin_require_hook, YK_UNDEFINED, 3, args);
    if (got != YK_UNDEFINED) return got;
  }
  yk_module_not_found(spec, from, n);
}
/* import.meta.resolve of a program's ECMAScript module (#1361 P2): the boot program's hook, asked
   to resolve as an import does (its arguments the specifier, the module's URL and "import"), gives
   the URL Node's ESM resolution finds; without it, Node's MODULE_NOT_FOUND. */
static yk builtin_import_resolve(void *c, yk s, uint64_t argc, const yk *argv) {
  (void)c, (void)s;
  yk spec = arg_or_undefined(argc, argv, 0);
  yk from = arg_or_undefined(argc, argv, 1);
  if (is_closure(builtin_require_hook) && is_string(spec)) {
    yk args[3] = {spec, from, ascii("import")};
    yk got = call_value(builtin_require_hook, YK_UNDEFINED, 3, args);
    if (got != YK_UNDEFINED) return got;
  }
  yk message = concat(str(ascii("Cannot find module '")), str(to_string(spec)));
  message = concat(str(message), str(ascii("' imported from ")));
  message = concat(str(message), str(to_string(from)));
  yk e = make_error("Error", message);
  yk_set(e, ascii("code"), ascii("ERR_MODULE_NOT_FOUND"));
  yk_throw(e);
}
/* require of a module the program does not have (#1370): Node's error, which a try catches (an
   optional dependency), its code MODULE_NOT_FOUND. */
_Noreturn void yk_module_not_found(yk spec, const char *from, uint64_t n) {
  yk message = concat(str(ascii("Cannot find module '")), str(to_string(spec)));
  message = concat(str(message), str(ascii("' (required from ")));
  message = concat(str(message), str(yk_string_utf8(from, n)));
  message = concat(str(message), str(ascii(")")));
  yk e = make_error("Error", message);
  yk_set(e, ascii("code"), ascii("MODULE_NOT_FOUND"));
  yk_throw(e);
}

/* Number.prototype.toFixed (0), toPrecision (1) and toExponential (2): the argument's checks of V8's
   builtins-number.cc, the digits V8's DoubleToFixedCString, DoubleToPrecisionCString and
   DoubleToExponentialCString. */
#define V8_DOUBLE_TO_FIXED_CSTRING _ZN2v88internal20DoubleToFixedCStringEdi
#define V8_DOUBLE_TO_PRECISION_CSTRING _ZN2v88internal24DoubleToPrecisionCStringEdi
#define V8_DOUBLE_TO_EXPONENTIAL_CSTRING _ZN2v88internal26DoubleToExponentialCStringEdi
static yk number_format(double x, int which, yk arg) {
  static const char *const names[3] = {"toFixed() digits argument", "toPrecision() argument", "toExponential() argument"};
  if (which == 1 && arg == YK_UNDEFINED) return to_string(yk_number(x));
  double f = arg == YK_UNDEFINED ? 0 : trunc(to_number(arg));
  if (f != f) f = 0;
  if (!isfinite(x)) return to_string(yk_number(x));
  int lo = which == 1 ? 1 : 0;
  if (!(f >= lo && f <= 100)) {
    char msg[96];
    snprintf(msg, sizeof msg, "%s must be between %d and 100", names[which], lo);
    range_error(msg);
  }
  if (which == 0 && fabs(x) >= 1e21) return to_string(yk_number(x));
  yk fv = v8i(which == 2 && arg == YK_UNDEFINED ? -1 : (int)f);
  char *p = v8str(which == 0   ? V8_(V8_DOUBLE_TO_FIXED_CSTRING, yk_number(x), fv)
                  : which == 1 ? V8_(V8_DOUBLE_TO_PRECISION_CSTRING, yk_number(x), fv)
                               : V8_(V8_DOUBLE_TO_EXPONENTIAL_CSTRING, yk_number(x), fv));
  yk r = ascii(p);
  v8_delete_array(p);
  return r;
}

/* --- Math, with JavaScript's results --- */

yk yk_math1(const char *name, yk a) {
  double x = to_number(a);
  if (strcmp(name, "sign") == 0) return yk_number(x > 0 ? 1 : x < 0 ? -1 : x);
  if (strcmp(name, "round") == 0) {
    double r = floor(x);
    if (x - r >= 0.5) r += 1;
    return yk_number(r == 0 ? copysign(0, x) : r);
  }
  return yk_number(NAN);
}

static double minmax(int max, double a, double b) {
  if (a != a || b != b) return NAN;
  if (a == b) {
    uint64_t x, y, r;
    memcpy(&x, &a, 8);
    memcpy(&y, &b, 8);
    r = max ? (x & y) : (x | y);
    memcpy(&a, &r, 8);
    return a;
  }
  return max ? (a > b ? a : b) : (a < b ? a : b);
}

yk yk_math_minmax(int max, uint64_t argc, const yk *argv);
/* Math.min(...xs) / Math.max(...xs): the expanded list. */
yk yk_math_minmax_list(int max, yk list) { return yk_math_minmax(max, arr(list)->len, arr(list)->items); }
yk yk_math_minmax(int max, uint64_t argc, const yk *argv) {
  double r = max ? -INFINITY : INFINITY;
  for (uint64_t i = 0; i < argc; i++) r = minmax(max, r, to_number(argv[i]));
  return yk_number(r);
}

/* --- the host boundary: values in a line-oriented text form --- */
/*   n<16 hex digits>  a number, by its bits    s<count>:<4 hex digits per code unit>  a string
 *   u  undefined   l  null   t  true   f  false   a<count> then the elements
 *   b<decimal digits>  a BigInt                                                         */

/* The host form's numbers: whitespace, then up to max digits of a base (at least one). */
static int read_digits(FILE *in, int base, int max, unsigned long long *out) {
  int c;
  do c = fgetc(in);
  while (c == ' ' || c == '\n' || c == '\t' || c == '\r');
  unsigned long long v = 0;
  int n = 0;
  for (; n < max; n++) {
    int d = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : 99;
    if (d >= base) break;
    v = v * (unsigned)base + (unsigned)d;
    c = fgetc(in);
  }
  ungetc(c, in);
  *out = v;
  return n > 0;
}
static unsigned read_count(FILE *in) {
  unsigned long long v;
  if (!read_digits(in, 10, 10, &v)) exit(65);
  return (unsigned)v;
}
yk yk_read(FILE *in) {
  int c;
  do c = fgetc(in);
  while (c == ' ' || c == '\n');
  if (c == EOF) exit(0);
  if (c == 'n') {
    unsigned long long bits;
    if (!read_digits(in, 16, 16, &bits)) exit(65);
    double d;
    memcpy(&d, &bits, 8);
    return yk_number(d);
  }
  if (c == 's') {
    unsigned len = read_count(in);
    int colon = fgetc(in);
    if (colon != ':') ungetc(colon, in);
    yk_string *s = new_string(len);
    for (unsigned i = 0; i < len; i++) {
      unsigned long long u;
      if (!read_digits(in, 16, 4, &u)) exit(65);
      s->u16[i] = (uint16_t)u;
    }
    return string_of(s);
  }
  if (c == 'a') {
    unsigned len = read_count(in);
    yk_array *a = new_array(len);
    for (unsigned i = 0; i < len; i++) push(a, yk_read(in));
    return BOX(T_ARRAY, a);
  }
  if (c == 'o') {
    unsigned len = read_count(in);
    yk_object *o = alloc(sizeof(yk_object));
    o->len = o->cap = 0;
    o->error = 0;
    o->keys = o->values = NULL;
    for (unsigned i = 0; i < len; i++) {
      yk k = yk_read(in);
      own_set(o, k, yk_read(in));
    }
    return BOX(T_OBJECT, o);
  }
  if (c == 'b') {
    /* A BigInt: its decimal digits, a minus first if negative. */
    char buf[4096];
    size_t bn = 0;
    int ch;
    while (bn < sizeof buf - 1 && ((ch = fgetc(in)) == '-' || (ch >= '0' && ch <= '9'))) buf[bn++] = (char)ch;
    if (bn < sizeof buf - 1) ungetc(ch, in);
    if (bn == 0) exit(65);
    buf[bn] = 0;
    int neg = buf[0] == '-';
    size_t n = strlen(buf + neg);
    uint16_t *u = alloc(n * 2 + 2);
    for (size_t i = 0; i < n; i++) u[i] = (uint8_t)buf[neg + i];
    yk v = big_from_units(u, (uint32_t)n, 1);
    return neg ? big_negate(v) : v;
  }
  if (c == 'u') return YK_UNDEFINED;
  if (c == 'l') return YK_NULL;
  if (c == 't') return YK_TRUE;
  if (c == 'f') return YK_FALSE;
  exit(65);
}

void yk_write(FILE *out, yk v) {
  if (is_number(v)) {
    double d = num(v);
    unsigned long long bits;
    memcpy(&bits, &d, 8);
    fprintf(out, "n%016llx", bits);
  } else if (is_string(v)) {
    yk_string *s = str(v);
    fprintf(out, "s%u:", s->len);
    for (uint32_t i = 0; i < s->len; i++) fprintf(out, "%04x", UNIT(s, i));
  } else if (is_array(v)) {
    yk_array *a = arr(v);
    fprintf(out, "a%u", a->len);
    for (uint32_t i = 0; i < a->len; i++) {
      fputc(' ', out);
      yk_write(out, a->items[i]);
    }
  } else if (is_object(v) && ((yk_object *)PTR(v))->kind == 7) {
    /* A typed array: its elements, as an array's. */
    yk_write(out, BOX(T_ARRAY, typed_items_v(v)));
  } else if (is_object(v)) {
    yk_object *o = (yk_object *)PTR(v);
    yk_array *keys = enumerable_keys(o);
    fprintf(out, "o%u", keys->len);
    for (uint32_t i = 0; i < keys->len; i++) {
      yk value;
      own_get(o, keys->items[i], &value);
      value = resolve_slot(value, v);
      fputc(' ', out);
      yk_write(out, keys->items[i]);
      fputc(' ', out);
      yk_write(out, value);
    }
  } else if (is_closure(v))
    fputc('F', out);
  else if (is_bigint(v)) {
    yk_string *s = str(big_to_string_v(v));
    fputc('b', out);
    for (uint32_t i = 0; i < s->len; i++) fputc((char)UNIT(s, i), out);
  } else
    fputc(v == YK_UNDEFINED ? 'u' : v == YK_NULL ? 'l' : v == YK_TRUE ? 't' : 'f', out);
}
