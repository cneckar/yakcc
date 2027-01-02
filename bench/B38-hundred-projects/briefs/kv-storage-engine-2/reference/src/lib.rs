#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BlockError { ZeroInterval, Unsorted, Corrupt }

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Version { pub key: Vec<u8>, pub seq: u64, pub value: Option<Vec<u8>> }

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Edit { Add { level: usize, id: u64 }, Remove { level: usize, id: u64 }, Commit }

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ManifestError { DuplicateFile(u64), MissingFile(u64) }

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileMeta { pub id: u64, pub level: usize, pub smallest: Vec<u8>, pub largest: Vec<u8> }

fn put(out: &mut Vec<u8>, mut v: u32) {
    while v >= 128 { out.push(v as u8 | 128); v >>= 7; }
    out.push(v as u8);
}

fn get(b: &[u8], p: &mut usize) -> Result<usize, BlockError> {
    let mut v = 0u64;
    for i in 0..5 {
        let c = *b.get(*p).ok_or(BlockError::Corrupt)?;
        *p += 1;
        v |= ((c & 127) as u64) << (7 * i);
        if c < 128 {
            return u32::try_from(v).map(|x| x as usize).map_err(|_| BlockError::Corrupt);
        }
    }
    Err(BlockError::Corrupt)
}

pub fn encode_block(entries: &[(Vec<u8>, Vec<u8>)], restart_interval: usize) -> Result<Vec<u8>, BlockError> {
    if restart_interval == 0 { return Err(BlockError::ZeroInterval); }
    if entries.windows(2).any(|w| w[0].0 >= w[1].0) { return Err(BlockError::Unsorted); }
    let mut out = Vec::new();
    let mut restarts = Vec::new();
    let mut prev: &[u8] = &[];
    for (i, (k, v)) in entries.iter().enumerate() {
        let shared = if i % restart_interval == 0 {
            restarts.push(out.len() as u32);
            0
        } else {
            prev.iter().zip(k).take_while(|(a, b)| a == b).count()
        };
        put(&mut out, shared as u32);
        put(&mut out, (k.len() - shared) as u32);
        put(&mut out, v.len() as u32);
        out.extend_from_slice(&k[shared..]);
        out.extend_from_slice(v);
        prev = k;
    }
    for r in &restarts { out.extend_from_slice(&r.to_le_bytes()); }
    out.extend_from_slice(&(restarts.len() as u32).to_le_bytes());
    Ok(out)
}

pub fn decode_block(bytes: &[u8]) -> Result<Vec<(Vec<u8>, Vec<u8>)>, BlockError> {
    let bad = BlockError::Corrupt;
    let word = |p: usize| u32::from_le_bytes(bytes[p..p + 4].try_into().unwrap()) as usize;
    if bytes.len() < 4 { return Err(bad); }
    let n = word(bytes.len() - 4);
    if n > (bytes.len() - 4) / 4 { return Err(bad); }
    let end = bytes.len() - 4 - 4 * n;
    let data = &bytes[..end];
    let restarts: Vec<usize> = (0..n).map(|i| word(end + 4 * i)).collect();
    let mut out: Vec<(Vec<u8>, Vec<u8>)> = Vec::new();
    let (mut p, mut next) = (0, 0);
    while p < end {
        let start = p;
        let shared = get(data, &mut p)?;
        let unshared = get(data, &mut p)?;
        let vlen = get(data, &mut p)?;
        if next < n && restarts[next] == start {
            if shared != 0 { return Err(bad); }
            next += 1;
        } else if start == 0 {
            return Err(bad);
        }
        if unshared > end - p || vlen > end - p - unshared { return Err(bad); }
        let prev: &[u8] = out.last().map_or(&[], |e| &e.0);
        if shared > prev.len() { return Err(bad); }
        let mut key = prev[..shared].to_vec();
        key.extend_from_slice(&data[p..p + unshared]);
        p += unshared;
        if !out.is_empty() && key.as_slice() <= prev { return Err(bad); }
        out.push((key, data[p..p + vlen].to_vec()));
        p += vlen;
    }
    if next != n { return Err(bad); }
    Ok(out)
}

fn probes(key: &[u8], k: u8, m: usize) -> impl Iterator<Item = usize> {
    let h = key.iter().fold(2166136261u32, |h, &b| (h ^ b as u32).wrapping_mul(16777619));
    let d = h.rotate_right(17);
    (0..k as u32).map(move |i| (h.wrapping_add(i.wrapping_mul(d)) as u64 % m as u64) as usize)
}

pub fn build_filter(keys: &[Vec<u8>], bits_per_key: usize) -> Vec<u8> {
    let m = (keys.len() * bits_per_key).max(64).div_ceil(8) * 8;
    let k = (bits_per_key * 69 / 100).clamp(1, 30) as u8;
    let mut out = vec![0u8; m / 8];
    for key in keys {
        for p in probes(key, k, m) { out[p / 8] |= 1 << (p % 8); }
    }
    out.push(k);
    out
}

pub fn may_contain(filter: &[u8], key: &[u8]) -> bool {
    if filter.len() < 2 { return true; }
    let k = filter[filter.len() - 1];
    if k == 0 || k > 30 { return true; }
    probes(key, k, (filter.len() - 1) * 8).all(|p| filter[p / 8] & (1 << (p % 8)) != 0)
}

pub fn gc_versions(versions: &[Version], snapshots: &[u64], bottommost: bool) -> Vec<Version> {
    let mut all = versions.to_vec();
    all.sort_by(|a, b| a.key.cmp(&b.key).then(b.seq.cmp(&a.seq)));
    let mut out = Vec::new();
    for group in all.chunk_by(|a, b| a.key == b.key) {
        let mut keep = vec![false; group.len()];
        keep[0] = true;
        for s in snapshots {
            if let Some(i) = group.iter().position(|v| v.seq <= *s) { keep[i] = true; }
        }
        let mut kept: Vec<Version> =
            group.iter().zip(keep).filter(|x| x.1).map(|x| x.0.clone()).collect();
        if bottommost {
            while kept.last().is_some_and(|v| v.value.is_none()) { kept.pop(); }
        }
        out.extend(kept);
    }
    out
}

pub fn replay_manifest(edits: &[Edit]) -> Result<Vec<Vec<u64>>, ManifestError> {
    let mut live = std::collections::BTreeMap::<u64, usize>::new();
    let mut start = 0;
    for (i, e) in edits.iter().enumerate() {
        if *e != Edit::Commit { continue; }
        for e in &edits[start..i] {
            match *e {
                Edit::Add { level, id } => {
                    if live.insert(id, level).is_some() { return Err(ManifestError::DuplicateFile(id)); }
                }
                Edit::Remove { level, id } => {
                    if live.get(&id) != Some(&level) { return Err(ManifestError::MissingFile(id)); }
                    live.remove(&id);
                }
                Edit::Commit => {}
            }
        }
        start = i + 1;
    }
    let mut out = vec![Vec::new(); live.values().max().map_or(0, |l| l + 1)];
    for (id, level) in live { out[level].push(id); }
    Ok(out)
}

pub fn files_for_key(files: &[FileMeta], key: &[u8]) -> Vec<u64> {
    let mut hit: Vec<&FileMeta> = files
        .iter()
        .filter(|f| f.smallest.as_slice() <= key && key <= f.largest.as_slice())
        .collect();
    hit.sort_by_key(|f| (f.level, std::cmp::Reverse(f.id)));
    hit.iter().map(|f| f.id).collect()
}

pub fn pick_tiered(sizes: &[u64], min_files: usize, max_files: usize, ratio_percent: u32) -> Option<(usize, usize)> {
    if min_files < 2 || max_files < min_files || ratio_percent < 100 { return None; }
    let r = ratio_percent as u128;
    for start in 0..sizes.len() {
        let mut sum = sizes[start] as u128;
        let mut count = 1usize;
        while count < max_files && start + count < sizes.len() {
            let s = sizes[start + count] as u128 * count as u128;
            if s * 100 > sum * r || s * r < sum * 100 { break; }
            sum += sizes[start + count] as u128;
            count += 1;
        }
        if count >= min_files { return Some((start, start + count)); }
    }
    None
}
