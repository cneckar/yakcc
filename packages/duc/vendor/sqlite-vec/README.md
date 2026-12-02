# sqlite-vec (vendored)

[sqlite-vec](https://github.com/asg017/sqlite-vec) v0.1.9's amalgamation (`sqlite-vec.c`,
`sqlite-vec.h`, from the release's `sqlite-vec-0.1.9-amalgamation.tar.gz`), unmodified, under its
licenses (MIT OR Apache-2.0: `LICENSE-MIT`, `LICENSE-APACHE`).

yakcc's registry loads sqlite-vec into SQLite (the npm package `sqlite-vec`, a prebuilt loadable
extension). Natively (#1361 P2) there is no loading: it is shaved from this source with
`-DSQLITE_CORE` (calling SQLite's API directly, as one program with it) and its
`sqlite3_vec_init` registered on the database as the extension's entry.
