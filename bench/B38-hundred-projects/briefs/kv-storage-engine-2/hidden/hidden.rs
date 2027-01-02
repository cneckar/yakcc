use project::*;

fn b(s: &str) -> Vec<u8> { s.as_bytes().to_vec() }
fn e(k: &str, v: &str) -> (Vec<u8>, Vec<u8>) { (b(k), b(v)) }

#[test]
fn encoding() {
    assert_eq!(encode_block(&[], 4), Ok(vec![0, 0, 0, 0]));
    assert_eq!(
        encode_block(&[e("app", "1"), e("apple", "2"), e("apply", "")], 2),
        Ok(vec![
            0, 3, 1, b'a', b'p', b'p', b'1',
            3, 2, 1, b'l', b'e', b'2',
            0, 5, 0, b'a', b'p', b'p', b'l', b'y',
            0, 0, 0, 0, 13, 0, 0, 0, 2, 0, 0, 0
        ])
    );
    assert_eq!(encode_block(&[e("b", ""), e("a", "")], 0), Err(BlockError::ZeroInterval));
    assert_eq!(encode_block(&[e("a", ""), e("a", "")], 1), Err(BlockError::Unsorted));
    let long = encode_block(&[(b("k"), vec![7; 300])], 1).unwrap();
    assert_eq!(&long[..4], &[0, 1, 0xAC, 0x02]);
}

#[test]
fn decoding() {
    let entries = vec![(vec![], b("x")), e("ab", ""), (b("abc"), vec![9; 200]), e("b", "z")];
    for interval in [1, 3, 100] {
        let enc = encode_block(&entries, interval).unwrap();
        assert_eq!(decode_block(&enc), Ok(entries.clone()));
    }
    let bad = |v: &[u8]| assert_eq!(decode_block(v), Err(BlockError::Corrupt), "{v:?}");
    // too short
    bad(&[0, 0, 0]);
    // value runs past the entry data
    bad(&[0, 1, 5, b'a', 0, 0, 0, 0, 1, 0, 0, 0]);
    // restart entry with shared != 0
    bad(&[0, 1, 0, b'a', 1, 1, 0, b'b', 0, 0, 0, 0, 4, 0, 0, 0, 2, 0, 0, 0]);
    // restarts declared with no entry data
    bad(&[0, 0, 0, 0, 1, 0, 0, 0]);
    // restart count too large
    bad(&[5, 0, 0, 0]);
    // entries but no restarts
    bad(&[0, 1, 0, b'a', 0, 0, 0, 0]);
    // restart offset that is not an entry start
    bad(&[0, 1, 0, b'a', 0, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0]);
    // shared longer than previous key
    bad(&[0, 1, 0, b'a', 2, 1, 0, b'b', 0, 0, 0, 0, 1, 0, 0, 0]);
    // keys out of order
    bad(&[0, 1, 0, b'b', 0, 1, 0, b'a', 0, 0, 0, 0, 1, 0, 0, 0]);
    // six-byte varint
    bad(&[0x80, 0x80, 0x80, 0x80, 0x80, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0]);
    // non-minimal varint is accepted
    assert_eq!(decode_block(&[0x80, 0, 1, 0, b'a', 0, 0, 0, 0, 1, 0, 0, 0]), Ok(vec![e("a", "")]));
}

const FILTER_A: [u8; 9] = [16, 4, 0, 0, 0, 16, 4, 65, 6];
const FILTER_CD: [u8; 9] = [128, 2, 0, 0, 0, 0, 0, 0, 1];

#[test]
fn filters() {
    assert_eq!(build_filter(&[], 10), vec![0, 0, 0, 0, 0, 0, 0, 0, 6]);
    assert_eq!(build_filter(&[b("a")], 10), FILTER_A.to_vec());
    assert_eq!(build_filter(&[b("cat"), b("dog")], 1), FILTER_CD.to_vec());
    assert_eq!(build_filter(&[], 100).last(), Some(&30));
    let keys: Vec<Vec<u8>> = (0..20).map(|i| format!("key{i}").into_bytes()).collect();
    let f = build_filter(&keys, 13);
    assert_eq!(f.len(), 34); // 260 bits rounds up to 264
    assert!(keys.iter().all(|k| may_contain(&f, k)));
    assert!(!may_contain(&FILTER_A, b"b"));
    assert!(may_contain(&[], b"a"));
    assert!(may_contain(&[0, 31], b"a"));
}

fn v(k: &str, seq: u64, val: Option<&str>) -> Version {
    Version { key: b(k), seq, value: val.map(b) }
}

#[test]
fn gc() {
    let input = [v("b", 1, Some("x")), v("a", 2, Some("2")), v("a", 9, Some("9")), v("a", 5, None)];
    assert_eq!(gc_versions(&input, &[], false), vec![v("a", 9, Some("9")), v("b", 1, Some("x"))]);
    assert_eq!(
        gc_versions(&input, &[6, 3, 6, 0], false),
        vec![v("a", 9, Some("9")), v("a", 5, None), v("a", 2, Some("2")), v("b", 1, Some("x"))]
    );
    // tombstone that is the oldest kept version goes at the bottom
    assert_eq!(gc_versions(&input, &[5], true), vec![v("a", 9, Some("9")), v("b", 1, Some("x"))]);
    // but not when an older value survives under it
    assert_eq!(gc_versions(&input, &[5, 2], true).len(), 4);
    let dead = [v("k", 3, None), v("k", 2, None), v("k", 1, Some("v"))];
    assert_eq!(gc_versions(&dead, &[2], true), vec![]);
}

#[test]
fn manifest() {
    use Edit::*;
    let add = |level, id| Add { level, id };
    let rm = |level, id| Remove { level, id };
    assert_eq!(replay_manifest(&[]), Ok(vec![]));
    assert_eq!(
        replay_manifest(&[add(0, 2), add(0, 1), Commit, rm(0, 1), add(2, 1), Commit, add(5, 9), rm(0, 77)]),
        Ok(vec![vec![2], vec![], vec![1]])
    );
    assert_eq!(
        replay_manifest(&[add(0, 1), add(1, 1), Commit]),
        Err(ManifestError::DuplicateFile(1))
    );
    assert_eq!(
        replay_manifest(&[add(0, 1), rm(1, 1), Commit]),
        Err(ManifestError::MissingFile(1))
    );
    assert_eq!(
        replay_manifest(&[rm(0, 3), add(0, 3), Commit]),
        Err(ManifestError::MissingFile(3))
    );
}

#[test]
fn lookup() {
    let f = |id, level, s: &str, l: &str| FileMeta { id, level, smallest: b(s), largest: b(l) };
    let files = [f(10, 2, "a", "z"), f(3, 0, "c", "m"), f(7, 1, "n", "p"), f(5, 0, "a", "d"), f(8, 1, "a", "d")];
    assert_eq!(files_for_key(&files, b"d"), vec![5, 3, 8, 10]);
    assert_eq!(files_for_key(&files, b"da"), vec![3, 10]);
    assert_eq!(files_for_key(&files, b"zz"), Vec::<u64>::new());
}

#[test]
fn tiered() {
    assert_eq!(pick_tiered(&[1000, 100, 110, 90, 5], 3, 10, 150), Some((1, 4)));
    assert_eq!(pick_tiered(&[10, 10, 10, 10, 10], 2, 3, 100), Some((0, 3)));
    // boundaries are inclusive, compared with the run's average
    assert_eq!(pick_tiered(&[100, 150], 2, 4, 150), Some((0, 2)));
    assert_eq!(pick_tiered(&[100, 151], 2, 4, 150), None);
    assert_eq!(pick_tiered(&[100, 150, 187], 3, 4, 150), Some((0, 3)));
    // lower bound is inclusive too, and huge sizes do not overflow
    assert_eq!(
        (pick_tiered(&[150, 100], 2, 4, 150), pick_tiered(&[u64::MAX, u64::MAX], 2, 2, 100)),
        (Some((0, 2)), Some((0, 2)))
    );
    for (min, max, ratio) in [(1, 5, 150), (3, 2, 150), (2, 5, 99)] {
        assert_eq!(pick_tiered(&[10, 10, 10], min, max, ratio), None);
    }
}
