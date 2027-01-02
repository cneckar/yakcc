use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Op {
    Put { key: Vec<u8>, value: Vec<u8> },
    Delete { key: Vec<u8> },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Record {
    pub seq: u64,
    pub op: Op,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub key: Vec<u8>,
    pub seq: u64,
    pub value: Option<Vec<u8>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StopReason {
    Clean,
    Truncated,
    BadChecksum,
    Malformed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Replay {
    pub records: Vec<Record>,
    pub valid_len: usize,
    pub stop: StopReason,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StoreError {
    ZeroSegmentSize,
    ZeroInterval,
    BadPolicy,
}

fn checksum(data: &[u8]) -> u32 {
    data.iter()
        .fold(2166136261u32, |h, &b| (h ^ b as u32).wrapping_mul(16777619))
}

pub fn encode_record(record: &Record) -> Vec<u8> {
    let (kind, key, value) = match &record.op {
        Op::Put { key, value } => (1u8, key, Some(value)),
        Op::Delete { key } => (2u8, key, None),
    };
    let mut body = record.seq.to_le_bytes().to_vec();
    body.push(kind);
    body.extend((key.len() as u32).to_le_bytes());
    body.extend(key);
    if let Some(v) = value {
        body.extend((v.len() as u32).to_le_bytes());
        body.extend(v);
    }
    let mut out = checksum(&body).to_le_bytes().to_vec();
    out.extend((body.len() as u32).to_le_bytes());
    out.extend(body);
    out
}

fn take<'a>(data: &mut &'a [u8], n: usize) -> Option<&'a [u8]> {
    if data.len() < n {
        return None;
    }
    let (a, b) = data.split_at(n);
    *data = b;
    Some(a)
}

fn take_u32(data: &mut &[u8]) -> Option<u32> {
    Some(u32::from_le_bytes(take(data, 4)?.try_into().ok()?))
}

fn take_field(data: &mut &[u8]) -> Option<Vec<u8>> {
    let n = take_u32(data)? as usize;
    Some(take(data, n)?.to_vec())
}

fn decode_body(mut d: &[u8]) -> Option<Record> {
    let seq = u64::from_le_bytes(take(&mut d, 8)?.try_into().ok()?);
    let kind = take(&mut d, 1)?[0];
    let key = take_field(&mut d)?;
    let op = match kind {
        1 => Op::Put { key, value: take_field(&mut d)? },
        2 => Op::Delete { key },
        _ => return None,
    };
    d.is_empty().then_some(Record { seq, op })
}

pub fn replay(log: &[u8]) -> Replay {
    let mut records = Vec::new();
    let mut rest = log;
    let mut valid_len = 0;
    let stop = loop {
        if rest.is_empty() {
            break StopReason::Clean;
        }
        let (Some(sum), Some(len)) = (take_u32(&mut rest), take_u32(&mut rest)) else {
            break StopReason::Truncated;
        };
        let Some(body) = take(&mut rest, len as usize) else {
            break StopReason::Truncated;
        };
        if checksum(body) != sum {
            break StopReason::BadChecksum;
        }
        let Some(r) = decode_body(body) else {
            break StopReason::Malformed;
        };
        records.push(r);
        valid_len = log.len() - rest.len();
    };
    Replay { records, valid_len, stop }
}

pub fn build_memtable(records: &[Record]) -> Vec<Entry> {
    let mut map: BTreeMap<Vec<u8>, Entry> = BTreeMap::new();
    for r in records {
        let (key, value) = match &r.op {
            Op::Put { key, value } => (key, Some(value.clone())),
            Op::Delete { key } => (key, None),
        };
        if map.get(key).map_or(true, |e| r.seq >= e.seq) {
            map.insert(key.clone(), Entry { key: key.clone(), seq: r.seq, value });
        }
    }
    map.into_values().collect()
}

fn merge(layers: &[Vec<Entry>]) -> BTreeMap<&[u8], &Entry> {
    let mut map: BTreeMap<&[u8], &Entry> = BTreeMap::new();
    for e in layers.iter().flatten() {
        let slot = map.entry(&e.key).or_insert(e);
        if e.seq > slot.seq {
            *slot = e;
        }
    }
    map
}

pub fn get(layers: &[Vec<Entry>], key: &[u8]) -> Option<Vec<u8>> {
    merge(layers).get(key).and_then(|e| e.value.clone())
}

pub fn scan(
    layers: &[Vec<Entry>],
    start: &[u8],
    end: Option<&[u8]>,
    limit: usize,
) -> Vec<(Vec<u8>, Vec<u8>)> {
    merge(layers)
        .into_values()
        .filter(|e| e.key.as_slice() >= start && end.map_or(true, |x| e.key.as_slice() < x))
        .filter_map(|e| e.value.clone().map(|v| (e.key.clone(), v)))
        .take(limit)
        .collect()
}

pub fn compact(
    layers: &[Vec<Entry>],
    drop_tombstones: bool,
    max_entries: usize,
) -> Result<Vec<Vec<Entry>>, StoreError> {
    if max_entries == 0 {
        return Err(StoreError::ZeroSegmentSize);
    }
    let all: Vec<Entry> = merge(layers)
        .into_values()
        .filter(|e| !drop_tombstones || e.value.is_some())
        .cloned()
        .collect();
    Ok(all.chunks(max_entries).map(|c| c.to_vec()).collect())
}

pub fn build_index(
    segment: &[Entry],
    interval: usize,
) -> Result<Vec<(Vec<u8>, usize)>, StoreError> {
    if interval == 0 {
        return Err(StoreError::ZeroInterval);
    }
    Ok(segment
        .iter()
        .enumerate()
        .step_by(interval)
        .map(|(i, e)| (e.key.clone(), i))
        .collect())
}

pub fn index_range(
    index: &[(Vec<u8>, usize)],
    segment_len: usize,
    key: &[u8],
) -> Option<(usize, usize)> {
    let next = index.partition_point(|(k, _)| k.as_slice() <= key);
    if next == 0 {
        return None;
    }
    let end = index.get(next).map_or(segment_len, |x| x.1);
    Some((index[next - 1].1, end))
}

pub fn pick_compaction(
    sizes: &[u64],
    min_files: usize,
    max_files: usize,
) -> Result<Option<(usize, usize)>, StoreError> {
    if min_files < 2 || max_files < min_files {
        return Err(StoreError::BadPolicy);
    }
    for start in 0..sizes.len() {
        let (mut lo, mut hi, mut end) = (sizes[start], sizes[start], start);
        while end < sizes.len() && end - start < max_files {
            lo = lo.min(sizes[end]);
            hi = hi.max(sizes[end]);
            if hi as u128 > 2 * lo as u128 {
                break;
            }
            end += 1;
        }
        if end - start >= min_files {
            return Ok(Some((start, end)));
        }
    }
    Ok(None)
}
