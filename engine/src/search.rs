use super::{Report, Row};
use serde::{Deserialize, Serialize};

#[derive(Default, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Search {
    pub root: usize,
    pub direct: bool,
    pub pattern: String,
    pub extensions: String,
    pub exclude: String,
    pub kind: String,
    pub min: u64,
    pub max: Option<u64>,
    pub after: u64,
    pub before: Option<u64>,
    pub logical: bool,
    pub limit: usize,
}
#[derive(Serialize, Deserialize)]
pub struct Hits {
    pub done: bool,
    pub total: usize,
    pub items: Vec<(Row, String)>,
}
#[derive(Default)]
pub(super) struct Index {
    key: Option<Search>,
    next: usize,
    included: Vec<bool>,
    ids: Vec<usize>,
}

fn matches(name: &str, pattern: &str) -> bool {
    if !pattern.contains(['*', '?']) {
        return name.contains(pattern);
    }
    let (mut n, mut p) = (name, pattern);
    let mut star = None;
    while let Some(c) = n.chars().next() {
        match p.chars().next() {
            Some('*') => {
                p = &p[1..];
                star = Some((n, p));
            }
            Some(x) if x == '?' || x == c => {
                n = &n[c.len_utf8()..];
                p = &p[x.len_utf8()..];
            }
            _ => {
                let Some((rest, suffix)) = star else {
                    return false;
                };
                let Some(first) = rest.chars().next() else {
                    return false;
                };
                n = &rest[first.len_utf8()..];
                p = suffix;
                star = Some((n, p));
            }
        }
    }
    p.trim_matches('*').is_empty()
}
fn terms(s: &str) -> Vec<String> {
    s.split([',', '，', ';'])
        .map(|v| v.trim().to_lowercase())
        .filter(|v| !v.is_empty())
        .collect()
}
impl Report {
    // Parents precede children in the arena. Yield between batches so page reads and cancellation can interleave.
    pub fn search(&self, key: Search, offset: usize) -> Option<Hits> {
        if !self.nodes.get(key.root)?.row.folder
            || key.pattern.len() > 512
            || key.extensions.len() + key.exclude.len() > 2048
        {
            return None;
        }
        let mut lock = self.search.lock().ok()?;
        let idx = &mut *lock;
        if idx.key.as_ref() != Some(&key) {
            *idx = Index {
                key: Some(key.clone()),
                next: key.root + 1,
                included: vec![false; self.nodes.len()],
                ids: vec![],
            };
            idx.included[key.root] = true;
        }
        let size = |r: &Row| if key.logical { r.logical } else { r.allocated };
        let excluded = terms(&key.exclude);
        let extensions = terms(&key.extensions);
        let pattern = key.pattern.trim().to_lowercase();
        let end = (idx.next + 32768).min(self.nodes.len());
        for i in idx.next..end {
            let r = &self.nodes[i].row;
            if !idx.included[r.parent] {
                continue;
            }
            let name = r.name.to_lowercase();
            if r.folder {
                if excluded.contains(&name) {
                    continue;
                }
                idx.included[i] = !key.direct;
            }
            if (key.kind == "file" && r.folder)
                || (key.kind == "folder" && !r.folder)
                || size(r) < key.min
                || key.max.is_some_and(|max| size(r) > max)
            {
                continue;
            }
            if (key.after > 0 || key.before.is_some())
                && (r.modified == 0
                    || r.modified < key.after
                    || key.before.is_some_and(|b| r.modified >= b))
            {
                continue;
            }
            if !extensions.is_empty()
                && (r.folder
                    || !name.rsplit_once('.').is_some_and(|(_, ext)| {
                        extensions.iter().any(|x| x.trim_start_matches('.') == ext)
                    }))
            {
                continue;
            }
            if matches(&name, &pattern) {
                idx.ids.push(i)
            }
        }
        idx.next = end;
        let total = if key.limit == 0 {
            idx.ids.len()
        } else {
            idx.ids.len().min(key.limit)
        };
        let done = end == self.nodes.len();
        let mut items = vec![];
        if done && offset < total {
            // Only order the requested window. The ID tie-breaker makes separate pages disjoint.
            let rank = |&id: &usize| (std::cmp::Reverse(size(&self.nodes[id].row)), id);
            let ids = &mut idx.ids;
            if offset > 0 {
                ids.select_nth_unstable_by_key(offset, rank);
            }
            let tail = &mut ids[offset..];
            let count = (total - offset).min(100);
            if count < tail.len() {
                tail.select_nth_unstable_by_key(count, rank);
            }
            tail[..count].sort_unstable_by_key(rank);
            for &id in &tail[..count] {
                let mut parts = vec![];
                let mut j = id;
                while j != 0 {
                    parts.push(&self.nodes[j].row.name);
                    j = self.nodes[j].row.parent
                }
                let mut path = std::path::PathBuf::from(&self.nodes[0].row.name);
                path.extend(parts.into_iter().rev());
                items.push((self.nodes[id].row.clone(), path.display().to_string()));
            }
        }
        Some(Hits { done, total, items })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::Node;
    #[test]
    fn scopes_and_stable_pages() {
        let mut nodes = vec![];
        for id in 0..33000 {
            let row = Row {
                id,
                parent: if id < 3 { 0 } else { 1 },
                folder: id < 2,
                name: if id == 1 {
                    "skip".into()
                } else {
                    format!("文{id}.TXT")
                },
                modified: 50,
                allocated: 5,
                ..Default::default()
            };
            nodes.push(Node {
                row,
                ..Default::default()
            });
        }
        let r = Report {
            nodes,
            stats: Default::default(),
            index: Default::default(),
            search: Default::default(),
        };
        let mut q = Search {
            kind: "file".into(),
            pattern: "?*.txt".into(),
            extensions: ".TXT".into(),
            after: 50,
            ..Default::default()
        };
        let run = |q: &Search, o| loop {
            let h = r.search(q.clone(), o).unwrap();
            if h.done {
                break h;
            }
        };
        assert!(!r.search(q.clone(), 0).unwrap().done);
        assert_eq!(run(&q, 0).total, 32998);
        assert_eq!(run(&q, 100).items[0].0.id, 102);
        assert_eq!(run(&q, 0).items[99].0.id, 101);
        q.direct = true;
        assert_eq!(run(&q, 0).total, 1);
        q.direct = false;
        q.exclude = "SKIP".into();
        assert_eq!(run(&q, 0).total, 1);
        q.root = 1;
        q.limit = 100;
        assert_eq!(run(&q, 0).total, 100);
        q.before = Some(50);
        assert_eq!(run(&q, 0).total, 0);
    }
}
