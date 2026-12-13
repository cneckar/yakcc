// SPDX-License-Identifier: Apache-2.0
#include <string.h>
#include "zlib.h"

/*
 * A program's use of inflate() that CVE-2022-37434 is triggerable from (#1693, docs/FINDINGS.md,
 * "Triggerable"): it reads the gzip header of bytes its caller hands it, with a header buffer set
 * by inflateGetHeader(), as an application inflating a stream it was sent does. Whoever calls it
 * chooses the bytes, so `yakcc audit` says the finding is triggerable by its parameter 0; the
 * probe, whose bytes are its own constants, is not.
 */
int yk_read_gzip_header(const unsigned char *in, unsigned len) {
  z_stream s;
  memset(&s, 0, sizeof s);
  if (inflateInit2(&s, 31) != Z_OK) return -1;
  unsigned char extra[16];
  gz_header h;
  memset(&h, 0, sizeof h);
  h.extra = extra;
  h.extra_max = sizeof extra;
  inflateGetHeader(&s, &h);
  unsigned char out[64];
  s.next_in = (unsigned char *)in;
  s.avail_in = len;
  s.next_out = out;
  s.avail_out = sizeof out;
  int r = inflate(&s, Z_NO_FLUSH);
  inflateEnd(&s);
  return r;
}
