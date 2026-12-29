use super::*;

#[tauri::command]
pub async fn cloud_check(state: tauri::State<'_, Cloud>) -> Result<Value> {
    normal()?;
    let session = state.session.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut s = session.try_lock().map_err(|_| "busy")?;
        let result = s
            .account
            .as_mut()
            .filter(|a| a.ready)
            .ok_or("auth")?
            .check();
        if result == Err("auth") {
            s.account = None;
        }
        result
    })
    .await
    .map_err(|_| BAD)?
}

#[tauri::command]
pub fn cloud_cancel(state: tauri::State<'_, Cloud>, token: u64, consent: u64) {
    let mut p = state.snapshot.lock().unwrap();
    if p.token == token
        && (p.consent == consent || (p.staged.is_none() && p.consent == consent.saturating_add(1)))
    {
        p.consent += 1;
        p.staged = None;
        p.missed.clear();
    }
}

fn unique(rows: &[(usize, Feature, PathBuf)]) -> Vec<Feature> {
    let mut features = vec![];
    for (_, f, _) in rows {
        if !features.contains(f) {
            features.push(*f)
        }
    }
    features
}
impl Snapshot {
    fn selected(&self, ids: &[usize], feedback: bool) -> Result<Vec<(usize, Feature, PathBuf)>> {
        if ids.is_empty()
            || ids.len() > 100
            || ids.iter().collect::<HashSet<_>>().len() != ids.len()
            || feedback && ids.len() != 1
        {
            return Err(BAD);
        }
        ids.iter()
            .map(|id| {
                let f = *self.candidates.get(id).ok_or("stale")?;
                if feedback && !self.missed.contains(&f) {
                    return Err("stale");
                }
                let path = self
                    .paths
                    .iter()
                    .find(|r| r.0 == *id)
                    .ok_or("stale")?
                    .1
                    .clone();
                Ok((*id, f, path))
            })
            .collect()
    }
    fn take_stage(
        &mut self,
        token: u64,
        consent: u64,
    ) -> Result<(Vec<(usize, Feature, PathBuf)>, bool)> {
        if self.token != token || self.consent != consent {
            return Err("stale");
        }
        let (ids, feedback) = self.staged.take().ok_or("stale")?;
        self.consent += 1;
        Ok((self.selected(&ids, feedback)?, feedback))
    }
}

#[tauri::command]
pub fn cloud_stage(
    state: tauri::State<'_, Cloud>,
    token: u64,
    consent: u64,
    ids: Vec<usize>,
    feedback: bool,
) -> Result<Value> {
    normal()?;
    let mut p = state.snapshot.lock().unwrap();
    if p.token != token || p.consent != consent {
        return Err("stale");
    }
    let features = unique(&p.selected(&ids, feedback)?);
    let request = if feedback {
        json!({"software":features[0].software,"zone":features[0].zone,"signal":features[0].signal,"consent":true})
    } else {
        payload(&features)?
    };
    p.consent += 1;
    p.staged = Some((ids, feedback));
    Ok(json!({"consent":p.consent,"request":request}))
}

#[tauri::command]
pub async fn cloud_send(state: tauri::State<'_, Cloud>, token: u64, consent: u64) -> Result<Value> {
    normal()?;
    let (rows, feedback) = state.snapshot.lock().unwrap().take_stage(token, consent)?;
    let session = state.session.clone();
    let snapshot = state.snapshot.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let features = unique(&rows);
        let valid = || {
            let roots = crate::analysis::Roots::current();
            rows.iter().all(|(_, f, path)| {
                roots.permits_feature(path, f.zone == "system")
                    && local_directory(path)
                    && identify(path) == Some(*f)
            })
        };
        let current = |p: &Snapshot| p.token == token && p.consent == consent + 1;
        if !valid() {
            return Err("stale");
        }
        let mut s = session.try_lock().map_err(|_| "busy")?;
        let a = s.account.as_mut().filter(|a| a.ready).ok_or("auth")?;
        if !current(&snapshot.lock().unwrap()) {
            return Err("stale");
        }
        let result = if feedback {
            a.feedback(features[0]).map(|_| vec![])
        } else {
            a.batch(&features)
        };
        if matches!(result, Err("auth")) {
            s.account = None;
            return Err("auth");
        }
        let answers = result?;
        let intact = valid();
        let mut p = snapshot.lock().unwrap();
        if !intact || !current(&p) {
            for f in features {
                a.cache.remove(&f);
            }
            return Err("stale");
        }
        p.missed.clear();
        if feedback {
            return Ok(json!(true));
        }
        let mut mapped = serde_json::Map::new();
        for (id, f, _) in rows {
            let answer = &answers[features.iter().position(|x| *x == f).ok_or(BAD)?];
            if answer["advice"]["matched"] == false {
                p.missed.insert(f);
            }
            mapped.insert(id.to_string(), answer.clone());
        }
        Ok(Value::Object(mapped))
    })
    .await
    .map_err(|_| BAD)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn deduplicate_and_consume_once() {
        let f = feature("npm", "project", "dependency");
        let mut p = Snapshot::default();
        for id in 1..=2 {
            p.paths.push((id, "sample".into()));
            p.candidates.insert(id, f);
        }
        assert!(p.selected(&[1, 1], false).is_err());
        assert!(p.selected(&[1], true).is_err());
        p.staged = Some((vec![1, 2], false));
        assert!(p.take_stage(1, 0).is_err());
        let (rows, _) = p.take_stage(0, 0).unwrap();
        assert_eq!(unique(&rows), vec![f]);
        assert!(p.take_stage(0, 0).is_err());
    }
}
