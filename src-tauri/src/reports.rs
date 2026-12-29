// A failed scan leaves the previous report alive, but not its pending requests.
#[derive(Default)]
pub(crate) struct Reports {
    sequence: u64,
    active: u64,
    last_query: u64,
    pending: Option<u64>,
}
impl Reports {
    pub fn cancel_queries(&mut self) {
        self.pending = None
    }
    pub fn replace(&mut self) -> u64 {
        self.sequence += 1;
        self.active = self.sequence;
        self.last_query = 0;
        self.cancel_queries();
        self.active
    }
    pub fn disconnect(&mut self) -> u64 {
        self.cancel_queries();
        std::mem::take(&mut self.active)
    }
    pub fn begin(&mut self, report: u64, query: u64) -> Result<(), String> {
        if report == 0 || report != self.active || query <= self.last_query {
            return Err("目录查询已失效".into());
        }
        self.last_query = query;
        self.pending = Some(query);
        Ok(())
    }
    pub fn current(&self, report: u64, query: u64) -> bool {
        report == self.active && self.pending == Some(query)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn old_pages_never_replace_new_results() {
        let mut reports = Reports::default();
        let a = reports.replace();
        reports.begin(a, 2).unwrap();
        assert!(reports.begin(a, 1).is_err());
        reports.begin(a, 3).unwrap();
        assert!(!reports.current(a, 2));
        reports.cancel_queries();
        assert!(!reports.current(a, 3));
        reports.begin(a, 4).unwrap();
        assert!(reports.current(a, 4));
        let b = reports.replace();
        assert!(reports.begin(a, 5).is_err());
        reports.begin(b, 1).unwrap();
        assert_eq!(reports.disconnect(), b);
        assert!(!reports.current(b, 1));
        assert!(reports.begin(b, 2).is_err());
        assert!(reports.replace() > b);
    }
}
