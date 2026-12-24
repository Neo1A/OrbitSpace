//! NTFS file record parsing and directory indexing.
mod tree;

pub use tree::Index;
fn parse(data: &[u8], id: u64, logical: i64) -> Option<(i64, u32)> {
    let word = |i: usize| Some(u16::from_le_bytes(data.get(i..i + 2)?.try_into().ok()?));
    let dword = |i: usize| Some(u32::from_le_bytes(data.get(i..i + 4)?.try_into().ok()?));
    let quad = |i: usize| Some(u64::from_le_bytes(data.get(i..i + 8)?.try_into().ok()?));
    if data.get(..4)? != b"FILE"
        || word(16)? as u64 != id >> 48
        || word(22)? & 3 != 1
        || quad(32)? != 0
    {
        return None;
    }
    let links = word(18)? as u32;
    let end = dword(24)? as usize;
    let mut pos = word(20)? as usize;
    if links == 0 || end > data.len() || pos < 48 {
        return None;
    }
    let mut size = None;
    while pos + 4 <= end {
        let kind = dword(pos)?;
        if kind == u32::MAX {
            return Some((size?, links));
        }
        let len = dword(pos + 4)? as usize;
        if len < 24 || !len.is_multiple_of(8) || len > end - pos || kind == 0x20 || kind == 0xc0 {
            return None;
        }
        if kind == 0x80 {
            if size.is_some() || *data.get(pos + 9)? != 0 || word(pos + 12)? != 0 {
                return None;
            }
            size = Some(match *data.get(pos + 8)? {
                0 if dword(pos + 16)? as i64 == logical
                    && word(pos + 20)? as usize + logical as usize <= len =>
                {
                    (logical + 7) & !7
                }
                1 if len >= 64 && quad(pos + 16)? == 0 && quad(pos + 48)? == logical as u64 => {
                    i64::try_from(quad(pos + 40)?).ok()?
                }
                _ => return None,
            });
        }
        pos += len;
    }
    None
}
#[cfg(test)]
mod tests {
    use super::*;
    const ID: u64 = 7 << 48 | 22;
    fn record() -> [u8; 128] {
        let mut data = [0; 128];
        data[..4].copy_from_slice(b"FILE");
        data[16] = 7;
        data[18] = 2;
        data[20] = 48;
        data[22] = 1;
        data[24] = 116;
        data[48] = 0x80;
        data[52] = 64;
        data[56] = 1;
        data[88..96].copy_from_slice(&4096u64.to_le_bytes());
        data[96..104].copy_from_slice(&2000u64.to_le_bytes());
        data[112..116].fill(255);
        data
    }

    #[test]
    fn checks_identity_size_and_links() {
        let data = record();
        assert_eq!(parse(&data, ID, 2000), Some((4096, 2)));
        assert_eq!(parse(&data, ID + (1 << 48), 2000), None);
        assert_eq!(parse(&data, ID, 2001), None);
        for end in 0..116 {
            assert_eq!(parse(&data[..end], ID, 2000), None)
        }
    }
    #[test]
    fn rejects_complex_or_malformed_records() {
        for (pos, value) in [
            (18, 0),
            (22, 3),
            (32, 1),
            (48, 0x20),
            (52, 0),
            (52, 255),
            (57, 1),
            (60, 1),
            (64, 1),
            (112, 0x80),
        ] {
            let mut data = record();
            data[pos] = value;
            assert_eq!(parse(&data, ID, 2000), None);
        }
    }
    #[test]
    fn resident_data_uses_aligned_length() {
        let mut data = record();
        data[56] = 0;
        data[64] = 9;
        data[68] = 24;
        assert_eq!(parse(&data, ID, 9), Some((16, 2)));
    }
}

// A raw NTFS FILE record has an update sequence number at every 512-byte
// boundary. Reject torn records before using any attribute offsets.
fn restore(record: &mut [u8]) -> bool {
    if record.len() < 512 || !record.len().is_multiple_of(512) || !record.starts_with(b"FILE") {
        return false;
    }
    let off = u16::from_le_bytes([record[4], record[5]]) as usize;
    let count = u16::from_le_bytes([record[6], record[7]]) as usize;
    if count != record.len() / 512 + 1 || off < 42 || off + 2 * count > 510 {
        return false;
    }
    let marker = [record[off], record[off + 1]];
    if record
        .as_chunks::<512>()
        .0
        .iter()
        .any(|s| s[510..] != marker)
    {
        return false;
    }
    for sector in 1..count {
        let src = off + 2 * sector;
        record.copy_within(src..src + 2, sector * 512 - 2);
    }
    true
}
#[repr(C)]
pub struct Metadata {
    logical: i64,
    allocated: i64,
    sequence: u32,
    links: u32,
}

fn decode(record: &mut [u8], number: u32) -> Option<Metadata> {
    if !restore(record) {
        return None;
    }
    let word = |i: usize| Some(u16::from_le_bytes(record.get(i..i + 2)?.try_into().ok()?));
    let dword = |i: usize| Some(u32::from_le_bytes(record.get(i..i + 4)?.try_into().ok()?));
    if dword(44)? != number || word(22)? & 3 != 1 {
        return None;
    }
    let sequence = word(16)? as u32;
    let mut pos = word(20)? as usize;
    while pos + 24 <= record.len() {
        let len = dword(pos + 4)? as usize;
        if len < 24 || pos + len > record.len() {
            return None;
        }
        if dword(pos)? == 0x80 {
            let logical = match *record.get(pos + 8)? {
                0 => dword(pos + 16)? as i64,
                1 if len >= 64 => {
                    i64::from_le_bytes(record.get(pos + 48..pos + 56)?.try_into().ok()?)
                }
                _ => return None,
            };
            if logical < 0 {
                return None;
            }
            let (allocated, links) = parse(record, (sequence as u64) << 48, logical)?;
            return Some(Metadata {
                logical,
                allocated,
                sequence,
                links,
            });
        }
        pos += len;
    }
    None
}
#[cfg(test)]
mod raw_tests {
    use super::*;
    #[test]
    fn rejects_torn_sectors_and_wrong_slot() {
        let mut b = [0u8; 1024];
        b[..4].copy_from_slice(b"FILE");
        b[4] = 48;
        b[6] = 3;
        b[16] = 4;
        b[18] = 1;
        b[20] = 56;
        b[22] = 1;
        b[24] = 92;
        b[44] = 7;
        b[48] = 8;
        b[510] = 8;
        b[1022] = 8;
        b[56] = 128;
        b[60] = 32;
        b[72] = 5;
        b[76] = 24;
        b[88..92].fill(255);
        assert!(decode(&mut b.clone(), 8).is_none());
        let meta = decode(&mut b.clone(), 7).unwrap();
        assert_eq!((meta.logical, meta.allocated, meta.sequence), (5, 8, 4));
        b[1022] = 0;
        assert!(decode(&mut b, 7).is_none());
    }
}

pub fn record_metadata(bytes: &mut [u8], slot: u32) -> Option<(i64, i64, u32, u32)> {
    let m = decode(bytes, slot)?;
    Some((m.logical, m.allocated, m.sequence, m.links))
}
#[cfg(windows)]
pub mod volume;
