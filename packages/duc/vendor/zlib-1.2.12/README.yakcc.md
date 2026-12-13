# zlib 1.2.12, a known-vulnerable fixture (#1693)

**Not a library for anything to use.** This is zlib 1.2.12's inflate and what it needs, kept
because it has a published vulnerability: CVE-2022-37434, a heap buffer overflow in `inflate()`
when a caller has set a gzip header buffer with `inflateGetHeader()`, fixed in 1.2.13
(madler/zlib commit `eff308af425b67093bab25f80f1ae950166bece1`). It is the subject of the first
finding ([docs/FINDINGS.md](../../../../docs/FINDINGS.md)): the ship gate's `audit-finding-zlib`
step shaves this directory, submits the finding in `finding/`, and audits roots that do and do
not reach the vulnerable `inflate`. The library yakcc shaves for use is `../zlib` (1.3.1).

From https://github.com/madler/zlib, tag `v1.2.12` (commit
`21767c654d31d2dccdde4330529775c6c5fd5389`): `inflate.c`, `inftrees.c`, `inffast.c`,
`adler32.c`, `crc32.c`, `zutil.c` and the headers they include, unmodified, under zlib's license
(`LICENSE`, as `zlib.h` states it).

`cve_2022_37434_probe.c` is ours (Apache-2.0): the finding's probe, a function that sets up the
header buffer and feeds `inflate()` a gzip header whose extra field is longer than that buffer, in
two calls. Natively, under AddressSanitizer, it fails on a copy of about 4 GiB in 1.2.12 and runs
clean in 1.3.1. Shaved and run over the C memory model, it traps on a store just past the 16-byte
buffer in 1.2.12 and returns `Z_OK` in 1.3.1.

`gzip_header_reader.c` is ours too (Apache-2.0): `yk_read_gzip_header(in, len)`, which reads the
gzip header of bytes its caller hands it with a header buffer set, as an application inflating a
stream it was sent does. `yakcc audit` says the finding is triggerable from it, by its parameter 0,
and not from the probe, whose bytes are its own constants.
