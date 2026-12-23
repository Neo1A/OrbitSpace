use super::restore;

#[repr(C)]
#[derive(Default, Clone)]
pub struct Node {
    created: i64,
    modified: i64,
    logical: i64,
    allocated: i64,
    attrs: u32,
    tag: u32,
    first: u32,
    sequence: u16,
    links: u16,
}
#[repr(C)]
#[derive(Default, Clone)]
pub struct Edge {
    parent: u64,
    child: u64,
    offset: u32,
    next: u32,
}
#[repr(C)]
#[derive(Default)]
pub struct Cursor {
    edges: u32,
    words: u32,
    invalid: u32,
    orphans: u32,
}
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
    edges: &'a mut [Edge],
    names: &'a mut [u16],
    cursor: &'a mut Cursor,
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
            if len < 24 || pos > end || len > end - pos || len % 8 != 0 {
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
                    node.created = u64at(v, 0)? as i64;
                    node.modified = u64at(v, 8)? as i64;
                    node.attrs = (u32at(v, 32)? & 0xffff) | if dir { 16 } else { 0 };
                    standard = true;
                }
                0x30 if id & MASK != 5 => {
                    if *v.get(65)? == 2 {
                        continue;
                    } // DOS-only alias
                    let n = *v.get(64)? as usize;
                    let raw = v.get(66..66 + n * 2)?;
                    let offset = self.cursor.words as usize;
                    let dst = self.names.get_mut(offset..offset + n + 1)?;
                    if n == 0 {
                        return None;
                    }
                    *dst.first_mut()? = n as u16;
                    for (i, pair) in raw.chunks_exact(2).enumerate() {
                        let c = u16at(pair, 0)?;
                        if matches!(c, 0 | 47 | 58 | 92) {
                            return None;
                        }
                        *dst.get_mut(i + 1)? = c;
                    }
                    if (n == 1 || n == 2) && dst.iter().skip(1).all(|&c| c == 46) {
                        return None;
                    }
                    *self.edges.get_mut(self.cursor.edges as usize)? = Edge {
                        parent: u64at(v, 0)?,
                        child: id,
                        offset: offset as u32,
                        next: 0,
                    };
                    self.cursor.edges += 1;
                    self.cursor.words += n as u32 + 1;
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
                0xc0 if resident => node.tag = u32at(v, 0)?,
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

    fn link(&mut self) -> Option<()> {
        if self.nodes.get(5)?.attrs & 16 == 0 {
            return None;
        }
        for i in (0..self.cursor.edges as usize).rev() {
            let e = self.edges.get_mut(i)?;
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
                self.cursor.orphans += 1;
                continue;
            }
            let parent = self.nodes.get_mut(p)?;
            e.next = parent.first;
            parent.first = i as u32 + 1;
        }
        Some(())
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
            offset: 0,
            next: 0,
        };
        let mut edges = [edge(3 << 48 | 5), edge(3 << 48 | 16), edge(2 << 48 | 16)];
        let mut cursor = Cursor {
            edges: 3,
            words: 0,
            invalid: 0,
            orphans: 0,
        };
        let mut g = Graph {
            nodes: &mut nodes,
            edges: &mut edges,
            names: &mut [],
            cursor: &mut cursor,
        };
        g.link().unwrap();
        assert_eq!(g.nodes[5].first, 1);
        assert_eq!(g.nodes[16].first, 2);
        assert_eq!(g.edges[1].next, 0);
        assert_eq!(g.cursor.orphans, 1);
    }
}

/// A bounded index of raw records. Fail closed on broken parent relations.
pub struct Index {
    pub(crate) serial: u32,
    nodes: Vec<Node>,
    edges: Vec<Edge>,
    names: Vec<u16>,
    cursor: Cursor,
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
            edges: vec![Edge::default(); count * 2],
            names: vec![0; count * 40],
            cursor: Cursor::default(),
            next: 0,
        })
    }
    fn graph(&mut self) -> Graph<'_> {
        Graph {
            nodes: &mut self.nodes,
            edges: &mut self.edges,
            names: &mut self.names,
            cursor: &mut self.cursor,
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
        self.graph().link()?;
        (self.cursor.orphans == 0).then_some(())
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

#[cfg(windows)]
impl Index {
    pub(crate) fn directory(
        &self,
        dir: u64,
        vol: u32,
        stop: &std::sync::atomic::AtomicBool,
    ) -> Option<Vec<crate::Entry>> {
        use std::os::windows::ffi::OsStringExt;
        let parent = self.nodes.get((dir & MASK) as usize)?;
        if parent.attrs & 0x410 != 16 || parent.sequence as u64 != dir >> 48 {
            return None;
        }
        let mut next = parent.first;
        let mut list = Vec::new();
        while next != 0 {
            if stop.load(std::sync::atomic::Ordering::Relaxed) || list.len() >= self.edges.len() {
                return None;
            }
            let edge = self.edges.get((next - 1) as usize)?;
            if edge.parent != dir {
                return None;
            }
            let slot = (edge.child & MASK) as usize;
            let node = self.nodes.get(slot)?;
            if node.sequence as u64 != edge.child >> 48 || node.logical < 0 || edge.child == dir {
                return None;
            }
            let off = edge.offset as usize;
            let len = *self.names.get(off)? as usize;
            let name = std::ffi::OsString::from_wide(self.names.get(off + 1..off + 1 + len)?);
            let cached = self
                .lookup(edge.child, node.logical as u64)
                .map(|bytes| (vol, edge.child, bytes, true));
            list.push(crate::Entry {
                name,
                attrs: node.attrs,
                len: node.logical as u64,
                cached,
            });
            next = edge.next;
        }
        // An empty or stale index must not hide the live directory.
        (!list.is_empty()).then_some(list)
    }
}
#[test]
#[cfg(windows)]
fn graph_materializes_and_rejects_reused_directory() {
    let mut i = Index::new(18).unwrap();
    i.nodes[16] = Node {
        sequence: 4,
        attrs: 16,
        first: 1,
        ..Default::default()
    };
    i.nodes[17] = Node {
        sequence: 7,
        logical: 10,
        allocated: 16,
        links: 1,
        ..Default::default()
    };
    let parent = 4 << 48 | 16;
    i.edges[0] = Edge {
        parent,
        child: 7 << 48 | 17,
        offset: 0,
        next: 0,
    };
    i.names[..2].copy_from_slice(&[1, 65]);
    let stop = std::sync::atomic::AtomicBool::new(false);
    let v = i.directory(parent, 3, &stop).unwrap();
    assert_eq!(v[0].name, "A");
    assert_eq!(v[0].cached.unwrap().2, 16);
    assert!(i.directory(5 << 48 | 16, 3, &stop).is_none());
}
