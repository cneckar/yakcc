use project::*;

fn v(s: &str) -> Vec<u8> {
    s.as_bytes().to_vec()
}
fn put(seq: u64, k: &str, val: &str) -> Record {
    Record { seq, op: Op::Put { key: v(k), value: v(val) } }
}
fn del(seq: u64, k: &str) -> Record {
    Record { seq, op: Op::Delete { key: v(k) } }
}
fn e(k: &str, seq: u64, val: Option<&str>) -> Entry {
    Entry { key: v(k), seq, value: val.map(v) }
}
fn frame(body: &[u8]) -> Vec<u8> {
    let sum = body.iter().fold(2166136261u32, |h, &b| (h ^ b as u32).wrapping_mul(16777619));
    let mut out = sum.to_le_bytes().to_vec();
    out.extend((body.len() as u32).to_le_bytes());
    out.extend(body);
    out
}
fn layers() -> Vec<Vec<Entry>> {
    vec![
        vec![e("b", 4, None)],
        vec![e("a", 1, Some("1")), e("b", 2, Some("2")), e("c", 3, Some("3"))],
    ]
}

const A: [u8; 28] = [116, 241, 158, 168, 20, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 97, 2, 0, 0, 0, 120, 121];
const B: [u8; 22] = [109, 219, 204, 7, 14, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 2, 1, 0, 0, 0, 97];

#[test]
fn encoding() {
    let got = (encode_record(&put(1, "a", "xy")), encode_record(&del(2, "a")));
    assert_eq!(got, (A.to_vec(), B.to_vec()));
}

#[test]
fn replay_good_and_torn() {
    let log = [&A[..], &B[..]].concat();
    assert_eq!(replay(&log), Replay { records: vec![put(1, "a", "xy"), del(2, "a")], valid_len: 50, stop: StopReason::Clean });
    assert_eq!(replay(&[]), Replay { records: vec![], valid_len: 0, stop: StopReason::Clean });
    let first = Replay { records: vec![put(1, "a", "xy")], valid_len: 28, stop: StopReason::Truncated };
    assert_eq!(replay(&log[..33]), first);
    let empty = [put(9, "", ""), put(3, "", "")];
    let log: Vec<u8> = empty.iter().flat_map(encode_record).collect();
    assert_eq!(replay(&log).records, empty.to_vec());
}

#[test]
fn replay_bad_frames() {
    let mut bad = B.to_vec();
    bad[21] ^= 1;
    let log = [&A[..], &bad[..], &A[..]].concat();
    assert_eq!(replay(&log), Replay { records: vec![put(1, "a", "xy")], valid_len: 28, stop: StopReason::BadChecksum });
    assert_eq!(replay(&[0, 0, 0, 0, 255, 255, 255, 255]).stop, StopReason::Truncated);
    let good = &B[8..];
    let mut kind = good.to_vec();
    kind[8] = 3;
    let mut long_key = good.to_vec();
    long_key[9] = 200;
    let mut extra = good.to_vec();
    extra.push(0);
    for body in [kind, long_key, extra, good[..5].to_vec(), vec![]] {
        let log = [&A[..], &frame(&body)[..], &B[..]].concat();
        let r = replay(&log);
        assert_eq!((r.records.len(), r.valid_len, r.stop), (1, 28, StopReason::Malformed));
    }
}

#[test]
fn memtable() {
    assert_eq!(
        build_memtable(&[put(1, "b", "1"), put(2, "a", "2"), del(3, "b")]),
        vec![e("a", 2, Some("2")), e("b", 3, None)]
    );
    assert_eq!(build_memtable(&[put(5, "k", "new"), put(4, "k", "old")]), vec![e("k", 5, Some("new"))]);
    assert_eq!(build_memtable(&[put(7, "k", "x"), put(7, "k", "y")]), vec![e("k", 7, Some("y"))]);
    assert_eq!(
        build_memtable(&[put(1, "ab", ""), put(2, "a", "z")]),
        vec![e("a", 2, Some("z")), e("ab", 1, Some(""))]
    );
}

#[test]
fn lookup() {
    assert_eq!(get(&layers(), b"a"), Some(v("1")));
    assert_eq!(get(&layers(), b"b"), None);
    assert_eq!(get(&layers(), b"z"), None);
    let l = vec![vec![e("a", 1, Some("old"))], vec![e("a", 2, Some(""))]];
    assert_eq!(get(&l, b"a"), Some(v("")));
    let tie = vec![vec![e("a", 2, Some("first"))], vec![e("a", 2, Some("second"))]];
    assert_eq!(get(&tie, b"a"), Some(v("first")));
}

#[test]
fn scanning() {
    let ac = vec![(v("a"), v("1")), (v("c"), v("3"))];
    assert_eq!(scan(&layers(), b"", None, 10), ac);
    assert_eq!(scan(&layers(), b"a", Some(b"c"), 10), ac[..1].to_vec());
    assert_eq!(scan(&layers(), b"b", None, 1), ac[1..].to_vec());
    assert_eq!(scan(&layers(), b"c", Some(b"a"), 10), vec![]);
    assert_eq!(scan(&layers(), b"", None, 0), vec![]);
}

#[test]
fn compaction() {
    assert_eq!(
        compact(&layers(), false, 2),
        Ok(vec![vec![e("a", 1, Some("1")), e("b", 4, None)], vec![e("c", 3, Some("3"))]])
    );
    assert_eq!(compact(&layers(), true, 2), Ok(vec![vec![e("a", 1, Some("1")), e("c", 3, Some("3"))]]));
    assert_eq!(compact(&[vec![e("a", 1, None)]], true, 4), Ok(vec![]));
    assert_eq!(compact(&[], false, 0), Err(StoreError::ZeroSegmentSize));
}

#[test]
fn sparse_index() {
    let seg: Vec<Entry> = ["b", "d", "f", "h", "j"].iter().map(|k| e(k, 1, None)).collect();
    let idx = vec![(v("b"), 0), (v("f"), 2), (v("j"), 4)];
    assert_eq!(build_index(&seg, 2), Ok(idx.clone()));
    assert_eq!(build_index(&seg, 10), Ok(vec![(v("b"), 0)]));
    assert_eq!(build_index(&[], 3), Ok(vec![]));
    assert_eq!(build_index(&seg, 0), Err(StoreError::ZeroInterval));
    assert_eq!(index_range(&idx, 5, b"f"), Some((2, 4)));
    assert_eq!(index_range(&idx, 5, b"z"), Some((4, 5)));
    assert_eq!((index_range(&idx, 5, b"a"), index_range(&[], 0, b"a")), (None, None));
}

#[test]
fn picking() {
    assert_eq!(pick_compaction(&[1000, 100, 150, 200, 900], 3, 10), Ok(Some((1, 4))));
    assert_eq!(pick_compaction(&[10, 100, 1000], 2, 4), Ok(None));
    assert_eq!(pick_compaction(&[5, 5, 100, 100, 100], 2, 5), Ok(Some((0, 2))));
    assert_eq!(pick_compaction(&[8, 8, 8, 8], 2, 3), Ok(Some((0, 3))));
    assert_eq!(pick_compaction(&[0, 1, 0, 0], 2, 4), Ok(Some((2, 4))));
    assert_eq!(pick_compaction(&[u64::MAX, u64::MAX], 2, 2), Ok(Some((0, 2))));
    let bad = Err(StoreError::BadPolicy);
    assert_eq!((pick_compaction(&[], 1, 4), pick_compaction(&[1, 1], 3, 2)), (bad, bad));
}
