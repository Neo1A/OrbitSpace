use super::restore;

#[repr(C)]
#[derive(Default, Clone)]
pub struct Node {
    logical: i64,
    allocated: i64,
    attrs: u32,
    sequence: u16,
    links: u16,
}
#[repr(C)]
#[derive(Default, Clone)]
pub struct Edge {
    parent: u64,
    child: u64,
}
// Hard limits are independent of allocator rounding.
const EDGES_PER_SLOT: usize = 2;
const MASK: u64 = (1 << 48) - 1;
fn u16at(b: &[u8], i: usize) -> Option<u16> {
    Some(u16::from_le_bytes(b.get(i..i + 2)?.try_into().ok()?))
}
fn u32at(b: &[u8], i: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(i..i + 4)?.try_into().ok()?))
}
fn u64at(b: &[u8], i: usize) -> Option<u64> {
    Some(u64::from_le_bytes(b.get(i..i + 8)?.try_into().ok()?))
}

fn local_stream(mut list: &[u8], id: u64) -> bool {
    let mut seen = false;
    while list.len() >= 26 {
        let Some(len) = u16at(list, 4) else {
            return false;
        };
        if len < 26 || len as usize > list.len() {
            return false;
        }
        if u32at(list, 0) == Some(0x80) {
            if seen
                || list.get(6) != Some(&0)
                || u64at(list, 8) != Some(0)
                || u64at(list, 16) != Some(id)
            {
                return false;
            }
            seen = true;
        }
        let Some(rest) = list.get(len as usize..) else {
            return false;
        };
        list = rest;
    }
    seen && list.is_empty()
}

struct Graph<'a> {
    nodes: &'a mut [Node],
    edges: &'a mut Vec<Edge>,
}
impl Graph<'_> {
    fn record(&mut self, b: &mut [u8], slot: usize) -> Option<()> {
        if u32at(b, 0)? != 0x454c4946 || u16at(b, 22)? & 1 == 0 {
            return Some(());
        }
        if !restore(b) || u32at(b, 44)? as usize != slot {
            return None;
        }
        let base = u64at(b, 32)?;
        let seq = u16at(b, 16)?;
        let id = if base == 0 {
            slot as u64 | ((seq as u64) << 48)
        } else {
            base
        };
        if id & MASK < 16 && id & MASK != 5 {
            return Some(());
        }
        let dir = u16at(b, 22)? & 2 != 0;
        let mut node = Node {
            sequence: seq,
            links: u16at(b, 18)?,
            // Unknown default streams must fall back to a live listing. In
            // particular, an unsupported stream is not a zero-length file.
            logical: if dir { 0 } else { -1 },
            allocated: -1,
            ..Node::default()
        };
        let mut complex = false;

        let mut standard = false;
        let mut pos = u16at(b, 20)? as usize;
        let end = u32at(b, 24)? as usize;
        if end > b.len() || pos < 48 || pos > end {
            return None;
        }
        loop {
            let kind = u32at(b, pos)?;
            if kind == u32::MAX {
                break;
            }
            let len = u32at(b, pos + 4)? as usize;
            if len < 24 || pos > end || len > end - pos || !len.is_multiple_of(8) {
                return None;
            }
            let a = b.get(pos..pos + len)?;
            pos += len;
            let resident = *a.get(8)? == 0;
            let v = if resident {
                let off = u16at(a, 20)? as usize;
                a.get(off..off.checked_add(u32at(a, 16)? as usize)?)?
            } else {
                &[]
            };
            match kind {
                0x10 if base == 0 => {
                    node.attrs = (u32at(v, 32)? & 0xffff) | if dir { 16 } else { 0 };
                    standard = true;
                }
                0x30 if id & MASK != 5 => {
                    if *v.get(65)? == 2 {
                        continue;
                    } // DOS-only alias
                    let n = *v.get(64)? as usize;
                    let raw = v.get(66..66 + n * 2)?;
                    // Validate the raw names but never retain a second copy.
                    // Visible paths come exclusively from the live directory walk.
                    if n == 0
                        || self.edges.len() >= self.nodes.len() * EDGES_PER_SLOT
                        || matches!(raw, [46, 0] | [46, 0, 46, 0])
                        || raw
                            .as_chunks::<2>()
                            .0
                            .iter()
                            .any(|&pair| matches!(u16::from_le_bytes(pair), 0 | 47 | 58 | 92))
                    {
                        return None;
                    }
                    self.edges.push(Edge {
                        parent: u64at(v, 0)?,
                        child: id,
                    });
                }
                // A resident attribute list can reference many hard-link names.
                // Accept a local, complete unnamed stream only when the list
                // proves that there are no other DATA attributes.
                0x20 => complex |= !resident || !local_stream(v, id),
                0x80 if base == 0 && !dir => {
                    if *a.get(9)? != 0 || u16at(a, 12)? != 0 {
                        complex = true;
                        continue;
                    }
                    if resident {
                        node.logical = v.len() as i64;
                        node.allocated = (node.logical + 7) & !7;
                    } else if u64at(a, 16)? == 0 {
                        node.logical = u64at(a, 48)? as i64;
                        node.allocated = u64at(a, 40)? as i64;
                    }
                }
                0xc0 if resident => {
                    u32at(v, 0)?;
                }
                _ => {}
            }
        }
        if base == 0 {
            if !standard {
                return None;
            }
            if complex || node.attrs & 0x4e00 != 0 {
                node.allocated = -1
            }
            *self.nodes.get_mut(slot)? = node;
        }
        Some(())
    }

    fn orphan_count(&self) -> Option<usize> {
        let mut orphans = 0;
        if self.nodes.get(5)?.attrs & 16 == 0 {
            return None;
        }
        for e in self.edges.iter() {
            let p = usize::try_from(e.parent & MASK).ok()?;
            let c = usize::try_from(e.child & MASK).ok()?;
            if p < 16 && p != 5 {
                continue;
            }
            if !self
                .nodes
                .get(c)
                .is_some_and(|n| n.sequence as u64 == e.child >> 48 && n.links > 0)
                || !self
                    .nodes
                    .get(p)
                    .is_some_and(|n| n.sequence as u64 == e.parent >> 48 && n.attrs & 16 != 0)
            {
                orphans += 1;
            }
        }
        Some(orphans)
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hard_links_can_have_two_parents_but_not_a_reused_parent() {
        let mut nodes: [Node; 18] = core::array::from_fn(|_| Node::default());
        for i in [5, 16] {
            nodes[i].attrs = 16;
            nodes[i].sequence = 3;
        }
        nodes[17].sequence = 7;
        nodes[17].links = 2;
        let edge = |parent: u64| Edge {
            parent,
            child: 7 << 48 | 17,
        };
        let mut edges = vec![edge(3 << 48 | 5), edge(3 << 48 | 16), edge(2 << 48 | 16)];
        let g = Graph {
            nodes: &mut nodes,
            edges: &mut edges,
        };
        assert_eq!(g.orphan_count(), Some(1));
    }
}

/// A bounded index of raw records. Fail closed on broken parent relations.
pub struct Index {
    pub(crate) serial: u32,
    nodes: Vec<Node>,
    edges: Vec<Edge>,
    next: usize,
}
impl Index {
    pub fn new(count: usize) -> Option<Self> {
        if !(17..=2_000_000).contains(&count) {
            return None;
        }
        Some(Self {
            serial: 0,
            nodes: vec![Node::default(); count],
            // Reserve the same upper bounds, initialize only records actually read.
            edges: Vec::with_capacity(count * EDGES_PER_SLOT),
            next: 0,
        })
    }
    fn graph(&mut self) -> Graph<'_> {
        Graph {
            nodes: &mut self.nodes,
            edges: &mut self.edges,
        }
    }
    pub fn feed(&mut self, record: &mut [u8]) -> Option<()> {
        let slot = self.next;
        if slot >= self.nodes.len() {
            return None;
        }
        self.graph().record(record, slot)?;
        self.next += 1;
        Some(())
    }
    pub fn finish(&mut self) -> Option<()> {
        if self.next != self.nodes.len() {
            return None;
        }
        let valid = self.graph().orphan_count()? == 0;
        if !valid {
            return None;
        }
        self.edges = Vec::new();
        Some(())
    }
    pub(crate) fn slots(&self) -> usize {
        self.nodes.len()
    }
    pub(crate) fn matching_slot(&self, volume: u32, id: u64) -> Option<usize> {
        if volume != self.serial {
            return None;
        }
        let slot = usize::try_from(id & MASK).ok()?;
        let n = self.nodes.get(slot)?;
        (n.links > 0 && n.sequence as u64 == id >> 48).then_some(slot)
    }
    pub fn lookup(&self, id: u64, logical: u64) -> Option<u64> {
        let n = self.nodes.get(usize::try_from(id & MASK).ok()?)?;
        if n.sequence as u64 != id >> 48
            || n.logical < 0
            || n.logical as u64 != logical
            || n.links == 0
            || n.attrs & 0x410 != 0
        {
            return None;
        }
        n.allocated.try_into().ok()
    }
}

#[cfg(test)]
mod index_tests {
    use super::*;

    #[test]
    fn slot_bitmap_matches_full_volume_and_reference_keys() {
        let mut i = Index::new(130).unwrap();
        i.serial = 123;
        for slot in [17, 63, 64, 128, 129] {
            i.nodes[slot].links = 1;
            i.nodes[slot].sequence = 8;
        }
        let mut seen = crate::FileIds::new(Some(&i));
        let mut expected = std::collections::HashSet::new();
        for _ in 0..3 {
            for vol in [123, 124] {
                for seq in [8u64, 7] {
                    for slot in [17, 63, 64, 65, 128, 129, 130, 5000] {
                        let key = (seq << 48) | slot;
                        assert_eq!(seen.insert(vol, key), expected.insert((vol, key)));
                    }
                }
            }
        }
        assert_eq!(seen.other.len() + 5, expected.len());
        assert!(std::mem::size_of::<Node>() <= 24);
    }

    #[test]
    fn incomplete_index_does_not_override_live_rows_or_link_ownership() {
        use crate::{reconcile, Identity, Node as TreeNode, Stats};
        use std::sync::atomic::AtomicBool;
        let mut index = Index::new(20).unwrap();
        index.serial = 42;
        index.nodes[16] = Node {
            sequence: 3,
            links: 2,
            logical: 9,
            allocated: 16,
            ..Node::default()
        };
        index.nodes[18] = Node {
            sequence: 1,
            links: 1,
            logical: 4,
            allocated: 8,
            ..Node::default()
        };
        index.nodes[17] = Node {
            sequence: 1,
            links: 1,
            logical: 4,
            allocated: 8,
            ..Node::default()
        };
        // One present file and its alias, missing file, stale length, reused
        // slot, different volume, same length with changed allocation.
        let items = [
            (42, 3, 16, 9, 16, 0),
            (42, 1, 19, 8, 24, 0),
            (42, 1, 17, 6, 8, 0),
            (42, 3, 16, 9, 16, 1),
            (42, 4, 16, 9, 16, 1),
            (24, 3, 16, 9, 16, 1),
            (42, 1, 18, 4, 16, 2),
        ];
        for idx in [Some(&index), None] {
            let mut stats = Stats::default();
            let mut live = Vec::new();
            let mut pending = Vec::new();
            for (row, (volume, seq, slot, logical, allocated, parent)) in
                items.into_iter().enumerate()
            {
                let mut node = TreeNode::default();
                node.row.id = row;
                node.row.logical = logical;
                node.row.allocated = allocated;
                node.row.parent = parent;
                live.push(node);
                pending.push(Identity {
                    row,
                    volume,
                    key: (seq << 48) | slot,
                });
            }
            assert!(
                reconcile(&mut live, &pending, idx, &mut stats, &AtomicBool::new(true)).is_err()
            );
            reconcile(
                &mut live,
                &pending,
                idx,
                &mut stats,
                &AtomicBool::new(false),
            )
            .unwrap();
            assert_eq!(stats.allocated, 96);
            assert_eq!(stats.aliases, 1);
            assert_eq!(
                (stats.verified, stats.indexed_dirs),
                if idx.is_some() { (2, 2) } else { (0, 0) }
            );
            assert_eq!(
                live.iter().map(|n| n.row.allocated).collect::<Vec<_>>(),
                [16, 24, 8, 0, 16, 16, 16]
            );
            assert_eq!(live[2].row.logical, 6);
            assert_eq!(live[3].row.flags, 8);
        }
    }

    // A small, valid FILE record with a single resident default stream.
    fn record() -> [u8; 1024] {
        let mut b = [0u8; 1024];
        b[..4].copy_from_slice(b"FILE");
        b[4] = 48;
        b[6] = 3;
        b[16] = 1;
        b[18] = 1;
        b[20] = 56;
        b[22] = 1;
        b[24] = 156;
        b[44] = 16;
        b[48] = 8;
        b[510] = 8;
        b[1022] = 8;
        b[56] = 16;
        b[60] = 64;
        b[72] = 36;
        b[76] = 24;
        b[120] = 128;
        b[124] = 32;
        b[136] = 5;
        b[140] = 24;
        b[152..156].fill(255);
        b
    }
    #[test]
    fn unsupported_streams_do_not_report_a_fake_empty_file() {
        let mut i = Index::new(17).unwrap();
        let mut empty = record();
        empty[136] = 0;
        i.graph().record(&mut empty, 16).unwrap();
        assert_eq!(i.lookup(1 << 48 | 16, 0), Some(0));
        let mut complex = record();
        complex[132] = 1;
        i.graph().record(&mut complex, 16).unwrap();
        assert_eq!(i.nodes[16].logical, -1);
        assert_eq!(i.lookup(1 << 48 | 16, 0), None);
    }

    #[test]
    fn validates_named_edges_before_releasing_them() {
        let mut i = Index::new(17).unwrap();
        for _ in 0..5 {
            i.feed(&mut [0; 1024]).unwrap();
        }
        let mut root = record();
        root[22] = 3;
        root[44] = 5;
        i.feed(&mut root).unwrap();
        for _ in 6..16 {
            i.feed(&mut [0; 1024]).unwrap();
        }
        let mut child = record();
        child.copy_within(120..156, 216);
        child[120..216].fill(0);
        child[24] = 252;
        child[120] = 48;
        child[124] = 96;
        child[136] = 68;
        child[140] = 24;
        child[144] = 5;
        child[150] = 1;
        child[208] = 1;
        child[209] = 1;
        child[210] = 65;
        i.feed(&mut child).unwrap();
        assert_eq!(i.edges.len(), 1);
        i.finish().unwrap();
        assert!(i.edges.is_empty());
        assert_eq!(i.lookup(1 << 48 | 16, 5), Some(8));
    }
}
