use orbit_engine::Page;
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    io::Read,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

const ORIGIN: &str = "https://10.220.2.62";
const AUTH: &str = "/api/v1/r/4f8c2d91a6b7";
const API: &str = "/api/v1/r/e46a1c8f7392/orbitspace/v2";
const BAD: &str = "invalid";
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Clone, Copy, Serialize, Debug, Eq, Hash, PartialEq)]
struct Feature {
    software: &'static str,
    zone: &'static str,
    signal: &'static str,
}

fn feature(software: &'static str, zone: &'static str, signal: &'static str) -> Feature {
    Feature {
        software,
        zone,
        signal,
    }
}

fn identify(path: &Path) -> Option<Feature> {
    let name = path.file_name()?.to_str()?.to_ascii_lowercase();
    let parent = path.parent()?;
    let exact = |var: &str, suffix: &str| {
        std::env::var_os(var).is_some_and(|root| {
            PathBuf::from(root)
                .join(suffix)
                .as_os_str()
                .eq_ignore_ascii_case(path.as_os_str())
        })
    };
    for (var, suffix, app, zone, signal) in [
        ("SystemRoot", r"WinSxS", "windows", "system", "dependency"),
        ("SystemRoot", r"Temp", "windows", "system", "temporary"),
        ("LOCALAPPDATA", r"Temp", "windows", "app_data", "temporary"),
        ("APPDATA", r"Code\Cache", "vscode", "app_data", "cache"),
        ("APPDATA", r"Code\logs", "vscode", "app_data", "logs"),
        (
            "USERPROFILE",
            r".rustup\toolchains",
            "rust",
            "app_data",
            "dependency",
        ),
        (
            "USERPROFILE",
            r".nuget\packages",
            "nuget",
            "app_data",
            "dependency",
        ),
    ] {
        if exact(var, suffix) {
            return Some(feature(app, zone, signal));
        }
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let profile = parent.file_name()?.to_str()?;
        if let Ok(relative) = path.strip_prefix(&local) {
            if matches!(relative.components().count(), 3 | 4)
                && matches!(name.as_str(), "cache" | "logs")
                && !relative.starts_with("Microsoft")
                && !relative.starts_with("Google")
                && !relative.starts_with("Mozilla")
            {
                return Some(feature(
                    "other",
                    "app_data",
                    if name == "cache" { "cache" } else { "logs" },
                ));
            }
        }
        let base = parent.parent();
        for (suffix, app) in [
            (r"Google\Chrome\User Data", "chrome"),
            (r"Microsoft\Edge\User Data", "edge"),
        ] {
            if name == "cache"
                && (profile == "Default"
                    || profile
                        .strip_prefix("Profile ")
                        .is_some_and(|v| !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit())))
                && base.is_some_and(|b| {
                    b.as_os_str()
                        .eq_ignore_ascii_case(Path::new(&local).join(suffix).as_os_str())
                })
            {
                return Some(feature(app, "app_data", "cache"));
            }
        }
        if name == "cache2"
            && base.is_some_and(|b| {
                b.as_os_str().eq_ignore_ascii_case(
                    Path::new(&local)
                        .join(r"Mozilla\Firefox\Profiles")
                        .as_os_str(),
                )
            })
        {
            return Some(feature("firefox", "app_data", "cache"));
        }
    }
    let marker = |file: &str| {
        parent
            .join(file)
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && !m.is_symlink())
    };
    let (app, signal) = match name.as_str() {
        "target" if marker("Cargo.toml") && !marker("pom.xml") => ("cargo", "build"),
        "target" if marker("pom.xml") && !marker("Cargo.toml") => ("maven", "build"),
        "node_modules" if marker("package.json") => ("npm", "dependency"),
        ".gradle"
            if marker("build.gradle")
                || marker("build.gradle.kts")
                || marker("settings.gradle")
                || marker("settings.gradle.kts") =>
        {
            ("gradle", "cache")
        }
        "__pycache__"
            if marker("pyproject.toml") || marker("__init__.py") || marker("setup.py") =>
        {
            ("python", "cache")
        }
        ".next"
            if marker("package.json")
                && (marker("next.config.js")
                    || marker("next.config.mjs")
                    || marker("next.config.ts")) =>
        {
            ("nextjs", "build")
        }
        _ => return None,
    };
    Some(feature(app, "project", signal))
}

fn local_directory(p: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if crate::worker::local_target(&p.to_string_lossy()).is_err() {
            return false;
        }
        return p.ancestors().all(|a| {
            a.symlink_metadata()
                .is_ok_and(|m| m.is_dir() && m.file_attributes() & 0x400 == 0)
        });
    }
    #[cfg(not(windows))]
    {
        p.is_dir()
    }
}

#[derive(Default)]
struct Snapshot {
    token: u64,
    paths: Vec<(usize, PathBuf)>,
    candidates: HashMap<usize, Feature>,
    consent: u64,
    missed: HashSet<Feature>,
}
#[derive(Default)]
pub struct Cloud {
    snapshot: Mutex<Snapshot>,
    session: Arc<Mutex<Session>>,
}
impl Cloud {
    pub fn invalidate(&self) -> u64 {
        let mut s = self.snapshot.lock().unwrap();
        *s = Snapshot {
            token: s.token + 1,
            ..Default::default()
        };
        s.token
    }
    pub fn remember(&self, token: u64, page: &Page) {
        let mut s = self.snapshot.lock().unwrap();
        if token != s.token {
            return;
        }
        let Some(first) = page.crumbs.first() else {
            return;
        };
        let mut path = PathBuf::from(&first.name);
        for c in page.crumbs.iter().skip(1) {
            path.push(&c.name)
        }
        s.paths.push((page.here.id, path.clone()));
        for row in &page.items {
            if row.folder && row.flags & 4 == 0 {
                s.paths.push((row.id, path.join(&row.name)))
            }
        }
    }
}
#[derive(Serialize)]
struct Candidate {
    id: usize,
    #[serde(flatten)]
    feature: Feature,
}

#[tauri::command]
pub async fn cloud_preview(state: tauri::State<'_, Cloud>, token: u64) -> Result<Value> {
    let paths = {
        let s = state.snapshot.lock().unwrap();
        if s.token != token {
            return Err("stale");
        }
        s.paths.clone()
    };
    let rows = tauri::async_runtime::spawn_blocking(move || {
        paths
            .into_iter()
            .filter_map(|(id, path)| {
                if !local_directory(&path) {
                    return None;
                }
                identify(&path).map(|feature| Candidate { id, feature })
            })
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|_| BAD)?;
    let mut s = state.snapshot.lock().unwrap();
    if s.token != token {
        return Err("stale");
    }
    s.consent += 1;
    s.candidates = rows.iter().map(|r| (r.id, r.feature)).collect();
    s.missed.clear();
    let session = state.session.try_lock().map_err(|_| "busy")?;
    let user = session
        .account
        .as_ref()
        .filter(|a| a.ready)
        .map(|a| a.user.clone());
    Ok(json!({"rows":rows,"consent":s.consent,"origin":ORIGIN,"user":user}))
}

struct Account {
    client: Client,
    origin: String,
    csrf: (String, String),
    ready: bool,
    user: String,
    revision: u32,
    cache: HashMap<Feature, (Instant, Advice)>,
}
#[derive(Default)]
struct Session {
    account: Option<Account>,
}

#[derive(Deserialize, Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Advice {
    #[serde(rename = "ref")]
    id: u32,
    matched: bool,
    risk: String,
    explanation: String,
    rule_revision: u32,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Batch {
    schema: u8,
    revision: u32,
    ttl_seconds: u32,
    results: Vec<Advice>,
}

fn validate(data: Value, f: Feature, known: u32) -> Result<(Advice, u32, u32)> {
    let mut batch: Batch = serde_json::from_value(data).map_err(|_| BAD)?;
    if batch.schema != 2 || batch.revision < known || batch.results.len() != 1 {
        return Err(BAD);
    }
    let a = batch.results.pop().ok_or(BAD)?;
    if a.id != 1 || a.rule_revision > batch.revision {
        return Err(BAD);
    }
    if a.matched {
        if a.rule_revision == 0
            || a.explanation.trim().is_empty()
            || a.explanation.chars().count() > 300
            || a.explanation
                .chars()
                .any(|c| c.is_control() || "<>/\\".contains(c))
            || !matches!(a.risk.as_str(), "protected" | "review" | "app_managed")
            || ((f.zone == "system" || f.software == "rust") && a.risk != "protected")
            || (a.risk == "app_managed"
                && (f.zone != "app_data" || f.signal != "cache" || f.software == "other"))
        {
            return Err(BAD);
        }
    } else if a.risk != "unknown" || a.rule_revision != 0 || !a.explanation.is_empty() {
        return Err(BAD);
    }
    let ttl = batch.ttl_seconds.min(if a.matched { 86400 } else { 600 });
    Ok((a, batch.revision, ttl))
}

impl Account {
    fn new() -> Result<Self> {
        Ok(Self {
            client: Client::builder()
                .add_root_certificate(
                    reqwest::Certificate::from_pem(include_bytes!("enterprise-ca.pem"))
                        .map_err(|_| BAD)?,
                )
                .cookie_store(true)
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(8))
                .build()
                .map_err(|_| "offline")?,
            origin: ORIGIN.into(),
            csrf: Default::default(),
            ready: false,
            user: String::new(),
            revision: 0,
            cache: HashMap::new(),
        })
    }
    fn call(&self, base: &str, path: &str, body: Option<Value>) -> Result<Value> {
        let url = format!("{}{base}/{path}", self.origin);
        let mut req = if let Some(data) = body {
            self.client
                .post(url)
                .header(&self.csrf.0, &self.csrf.1)
                .json(&data)
        } else {
            self.client.get(url)
        };
        if base == API {
            req = req.timeout(Duration::from_secs(3))
        }
        let res = req
            .header("X-Enterprise-Application", "FILES")
            .send()
            .map_err(|_| "offline")?;
        #[cfg(test)]
        if base == AUTH {
            println!("AUTH_STEP {} {}", path, res.status().as_u16());
        }
        match res.status().as_u16() {
            401 | 403 => return Err("auth"),
            409 => return Err("changed"),
            429 => return Err("limit"),
            200 => {}
            _ => return Err(if base == AUTH { "auth" } else { "offline" }),
        }
        let mut buf = Vec::new();
        res.take(131073)
            .read_to_end(&mut buf)
            .map_err(|_| "offline")?;
        if buf.len() > 131072 {
            return Err(BAD);
        }
        let mut v: Value = serde_json::from_slice(&buf).map_err(|_| BAD)?;
        if v["code"] != 200 {
            return Err(if base == AUTH { "auth" } else { BAD });
        }
        Ok(v["data"].take())
    }
    fn refresh(&mut self) -> Result<()> {
        let data = self.call(AUTH, "0af31d7c8e42", None)?;
        let key = data["headerName"].as_str().ok_or(BAD)?;
        let token = data["token"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or(BAD)?;
        if !matches!(key, "X-XSRF-TOKEN" | "X-CSRF-TOKEN") {
            return Err(BAD);
        }
        self.csrf = (key.into(), token.into());
        Ok(())
    }
    fn authenticate(&mut self, user: String, password: String, otp: String) -> Result<Value> {
        if otp.is_empty() {
            self.user = user.clone()
        }
        self.refresh()?;
        let data = if otp.is_empty() {
            self.call(
                AUTH,
                "e52a09c7f13b",
                Some(json!({"username":user,"password":password})),
            )?
        } else {
            self.call(AUTH, "c70e351a8d24", Some(json!({"code":otp})))?
        };
        match data["nextStep"].as_str() {
            Some("TWO_FACTOR_SETUP") => Err("setup"),
            Some("TWO_FACTOR_REQUIRED") => Ok(json!({"otp":true})),
            Some("AUTHENTICATED") => {
                self.refresh()?;
                let info = self.call(AUTH, "91c6e2a70b5d", None)?;
                if info["user"]["id"].as_u64().unwrap_or_default() == 0 {
                    return Err("auth");
                }
                self.ready = true;
                Ok(json!({"otp":false}))
            }
            _ => Err("auth"),
        }
    }
    fn query(&mut self, f: Feature) -> Result<Value> {
        if let Some((until, a)) = self.cache.get(&f) {
            if *until > Instant::now() {
                return Ok(json!({"advice":a,"cached":true,"revision":self.revision}));
            }
        }
        let request = json!({"schema":2,"platform":"windows","items":[{"ref":1,"software":f.software,"zone":f.zone,"signal":f.signal}]});
        let (a, revision, ttl) = validate(
            self.call(API, "classifications:batch", Some(request))?,
            f,
            self.revision,
        )?;
        if revision > self.revision {
            self.cache.clear();
            self.revision = revision
        }
        if ttl > 0 {
            self.cache.insert(
                f,
                (Instant::now() + Duration::from_secs(ttl.into()), a.clone()),
            );
        }
        Ok(json!({"advice":a,"cached":false,"revision":revision}))
    }
    fn feedback(&mut self, f: Feature) -> Result<Value> {
        let result = self.call(
            API,
            "feedback",
            Some(json!({"software":f.software,"zone":f.zone,"signal":f.signal,"consent":true})),
        );
        self.cache.remove(&f);
        if result? != true {
            return Err(BAD);
        }
        Ok(json!(true))
    }
}

fn normal() -> Result<()> {
    if crate::admin::is_elevated() != Ok(false) {
        return Err("admin");
    }
    Ok(())
}
#[tauri::command]
pub async fn cloud_login(
    state: tauri::State<'_, Cloud>,
    user: String,
    password: String,
    otp: String,
) -> Result<Value> {
    normal()?;
    let session = state.session.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut s = session.try_lock().map_err(|_| "busy")?;
        let mut account = if otp.is_empty() {
            s.account = None;
            Account::new()?
        } else {
            s.account.take().filter(|a| !a.ready).ok_or("auth")?
        };
        let result = account.authenticate(user, password, otp)?;
        s.account = Some(account);
        Ok(result)
    })
    .await
    .map_err(|_| BAD)?
}

#[tauri::command]
pub async fn cloud_logout(state: tauri::State<'_, Cloud>, clear_only: bool) -> Result<()> {
    let session = state.session.clone();
    {
        let mut s = state.snapshot.lock().unwrap();
        s.consent += 1;
        s.missed.clear();
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut s = session.lock().unwrap();
        if clear_only {
            if let Some(a) = s.account.as_mut() {
                a.cache.clear()
            }
        } else if let Some(a) = s.account.take() {
            if a.ready {
                let _ = a.call(AUTH, "28a6f9c10e53", Some(json!({})));
            }
        }
    })
    .await
    .map_err(|_| BAD)
}

#[tauri::command]
pub async fn cloud_send(
    state: tauri::State<'_, Cloud>,
    token: u64,
    consent: u64,
    id: usize,
    feedback: bool,
) -> Result<Value> {
    normal()?;
    let (f, path) = {
        let mut s = state.snapshot.lock().unwrap();
        if s.token != token || s.consent != consent {
            return Err("stale");
        }
        let f = *s.candidates.get(&id).ok_or("stale")?;
        if feedback && !s.missed.contains(&f) {
            return Err("stale");
        }
        let path = s.paths.iter().find(|r| r.0 == id).ok_or("stale")?.1.clone();
        s.consent += 1;
        (f, path)
    };
    let session = state.session.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        if !local_directory(&path) || identify(&path) != Some(f) {
            return Err("stale");
        }
        let mut s = session.try_lock().map_err(|_| "busy")?;
        let a = s.account.as_mut().filter(|a| a.ready).ok_or("auth")?;
        let result = if feedback { a.feedback(f) } else { a.query(f) };
        if result == Err("auth") {
            s.account = None
        }
        result
    })
    .await
    .map_err(|_| BAD)??;
    let mut s = state.snapshot.lock().unwrap();
    if s.token != token || s.consent != consent + 1 {
        return Err("stale");
    }
    if feedback {
        s.missed.remove(&f);
    } else if result["advice"]["matched"] == false {
        s.missed.insert(f);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Write},
        net::TcpListener,
    };

    #[test]
    #[ignore = "Explicit live HTTPS check only"]
    fn production_connection() {
        let mut account = Account::new().unwrap();
        account.refresh().expect("Enterprise CSRF");
        assert_eq!(account.call(API, "catalog", None), Err("auth"));
    }

    #[test]
    #[ignore = "Interactive production smoke test; pass credentials through stdin only"]
    fn production_session() {
        let read = || {
            let mut line = String::new();
            std::io::stdin().read_line(&mut line).unwrap();
            line.trim_end_matches(['\r', '\n']).to_owned()
        };
        let mut a = Account::new().unwrap();
        let mut result = a
            .authenticate(read(), read(), String::new())
            .expect("Login");
        if result["otp"] == true {
            println!("OTP_REQUIRED");
            std::io::stdout().flush().unwrap();
            result = a
                .authenticate(String::new(), String::new(), read())
                .expect("OTP");
        }
        assert_eq!(result["otp"], false);
        let checks = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let catalog = a.call(API, "catalog", None).expect("Catalog");
            assert_eq!(catalog["schema"], 2);
            let count = catalog["software"].as_array().unwrap().len();
            println!("CATALOG {count}");
            assert!(count >= 14);
            let project = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
            for (path, risk) in [
                (project.join("node_modules"), "review"),
                (
                    PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("WinSxS"),
                    "protected",
                ),
            ] {
                assert!(local_directory(&path));
                let f = identify(&path).expect("local feature");
                let response = a.query(f).expect("Live classification");
                assert_eq!(response["cached"], false);
                assert_eq!(response["advice"]["matched"], true);
                assert_eq!(response["advice"]["risk"], risk);
                assert_eq!(a.query(f).unwrap()["cached"], true);
                println!("MATCH {} {} {} CACHE_OK", f.software, risk, a.revision);
            }
        }));
        a.call(AUTH, "28a6f9c10e53", Some(json!({})))
            .expect("Logout");
        assert_eq!(a.call(API, "catalog", None), Err("auth"));
        println!("LOGOUT_OK");
        assert!(checks.is_ok());
    }

    #[test]
    fn known_folders_require_context() {
        let app = PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap());
        assert_eq!(
            identify(&app.join(r"Microsoft\Edge\User Data\Default\Cache")),
            Some(feature("edge", "app_data", "cache"))
        );
        assert_eq!(
            identify(&app.join(r"Google\Chrome\User Data\Profile 2\Cache")),
            Some(feature("chrome", "app_data", "cache"))
        );
        assert_eq!(
            identify(&app.join(r"Backup\Google\Chrome\User Data\Default\Cache")),
            None
        );
        assert_eq!(identify(Path::new(r"C:\Backup\Cache")), None);
        let project = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        assert_eq!(
            identify(&project.join("target")),
            Some(feature("cargo", "project", "build"))
        );
        assert_eq!(
            identify(&project.join("node_modules")),
            Some(feature("npm", "project", "dependency"))
        );
        assert_eq!(identify(&project.join("docs/target")), None);
        assert!(local_directory(project));
    }

    #[test]
    fn initial_catalog_matches_local_features() {
        let mut actual = Vec::new();
        for (root, suffix) in [
            ("SystemRoot", r"WinSxS"),
            ("SystemRoot", r"Temp"),
            ("LOCALAPPDATA", r"Temp"),
            ("LOCALAPPDATA", r"Google\Chrome\User Data\Default\Cache"),
            ("LOCALAPPDATA", r"Microsoft\Edge\User Data\Default\Cache"),
            (
                "LOCALAPPDATA",
                r"Mozilla\Firefox\Profiles\sample.default\cache2",
            ),
            ("APPDATA", r"Code\Cache"),
            ("APPDATA", r"Code\logs"),
            ("USERPROFILE", r".rustup\toolchains"),
            ("USERPROFILE", r".nuget\packages"),
        ] {
            actual.push(
                identify(&PathBuf::from(std::env::var_os(root).unwrap()).join(suffix)).unwrap(),
            );
        }
        let base = std::env::temp_dir().join(format!("orbit-markers-{}", std::process::id()));
        std::fs::create_dir(&base).unwrap();
        for (dir, markers) in [
            ("target", vec!["Cargo.toml"]),
            ("target", vec!["pom.xml"]),
            ("node_modules", vec!["package.json"]),
            (".gradle", vec!["build.gradle"]),
            ("__pycache__", vec!["pyproject.toml"]),
            (".next", vec!["package.json", "next.config.js"]),
        ] {
            assert_eq!(identify(&base.join(dir)), None);
            for m in &markers {
                std::fs::write(base.join(m), []).unwrap()
            }
            actual.push(identify(&base.join(dir)).unwrap());
            for m in markers {
                std::fs::remove_file(base.join(m)).unwrap()
            }
        }
        std::fs::remove_dir(base).unwrap();
        let mut keys = actual
            .iter()
            .map(|f| format!("{}:{}:{}", f.software, f.zone, f.signal))
            .collect::<Vec<_>>();
        keys.sort();
        assert_eq!(
            keys,
            [
                "cargo:project:build",
                "chrome:app_data:cache",
                "edge:app_data:cache",
                "firefox:app_data:cache",
                "gradle:project:cache",
                "maven:project:build",
                "nextjs:project:build",
                "npm:project:dependency",
                "nuget:app_data:dependency",
                "python:project:cache",
                "rust:app_data:dependency",
                "vscode:app_data:cache",
                "vscode:app_data:logs",
                "windows:app_data:temporary",
                "windows:system:dependency",
                "windows:system:temporary",
            ]
        );
    }

    #[test]
    fn reject_invalid_results_and_downgrades() {
        let f = feature("windows", "system", "dependency");
        let mut data = json!({"schema":2,"revision":7,"ttlSeconds":3600,"results":[{"ref":1,"matched":true,
            "risk":"protected","explanation":"系统保护","ruleRevision":3}]});
        assert!(validate(data.clone(), f, 7).is_ok());
        assert!(validate(data.clone(), f, 8).is_err());
        for (field, value) in [
            ("ref", json!(2)),
            ("risk", json!("review")),
            ("ruleRevision", json!(8)),
            ("explanation", json!("<b>")),
            ("command", json!("test")),
        ] {
            let mut wrong = data.clone();
            wrong["results"][0][field] = value;
            assert!(validate(wrong, f, 0).is_err());
        }
        data["results"] = json!([]);
        assert!(validate(data, f, 0).is_err());
    }

    #[test]
    fn loopback_login_otp_cache_feedback_logout() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut a = Account::new().unwrap();
        a.origin = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let csrf = json!({"headerName":"X-CSRF-TOKEN","token":"sample"});
            let missing = json!({"schema":2,"revision":7,"ttlSeconds":600,"results":[
                {"ref":1,"matched":false,"risk":"unknown","explanation":"","ruleRevision":0}]});
            for (index, (endpoint, reply)) in [
                ("0af31d7c8e42", csrf.clone()),
                ("e52a09c7f13b", json!({"nextStep":"TWO_FACTOR_REQUIRED"})),
                ("0af31d7c8e42", csrf.clone()),
                ("c70e351a8d24", json!({"nextStep":"AUTHENTICATED"})),
                ("0af31d7c8e42", csrf),
                ("91c6e2a70b5d", json!({"user":{"id":3}})),
                ("classifications:batch", missing),
                ("feedback", json!(true)),
                ("28a6f9c10e53", json!(true)),
            ]
            .into_iter()
            .enumerate()
            {
                let (mut stream, _) = listener.accept().unwrap();
                let mut r = BufReader::new(&stream);
                let mut headers = String::new();
                while !headers.ends_with("\r\n\r\n") {
                    assert!(r.read_line(&mut headers).unwrap() > 0)
                }
                let headers = headers.to_lowercase();
                assert!(headers
                    .lines()
                    .next()
                    .unwrap()
                    .contains(&format!("/{endpoint} ")));
                assert!(headers.contains("x-enterprise-application: files"));
                if index > 0 {
                    assert!(headers.contains("cookie: test=one"))
                }
                if headers.starts_with("post ") {
                    assert!(headers.contains("x-csrf-token: sample"))
                }
                let size = headers
                    .lines()
                    .find_map(|s| s.strip_prefix("content-length: "))
                    .unwrap_or("0")
                    .parse()
                    .unwrap();
                let mut bytes = vec![0; size];
                r.read_exact(&mut bytes).unwrap();
                if index == 6 {
                    assert_eq!(
                        serde_json::from_slice::<Value>(&bytes).unwrap(),
                        json!({"schema":2,"platform":"windows",
                        "items":[{"ref":1,"software":"other","zone":"app_data","signal":"logs"}]})
                    );
                }
                if index == 7 {
                    assert_eq!(
                        serde_json::from_slice::<Value>(&bytes).unwrap(),
                        json!({"consent":true,"software":"other","zone":"app_data","signal":"logs"})
                    );
                }
                let body = json!({"code":200,"data":reply}).to_string();
                write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nSet-Cookie: test=one; Path=/\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",body.len(),body).unwrap();
            }
        });
        assert_eq!(
            a.authenticate("demo".into(), "test".into(), String::new())
                .unwrap()["otp"],
            true
        );
        assert_eq!(
            a.authenticate(String::new(), String::new(), "000000".into())
                .unwrap()["otp"],
            false
        );
        assert!(a.ready);
        let f = feature("other", "app_data", "logs");
        assert_eq!(a.query(f).unwrap()["cached"], false);
        assert_eq!(a.query(f).unwrap()["cached"], true);
        assert_eq!(a.feedback(f).unwrap(), true);
        assert!(a.cache.is_empty());
        a.call(AUTH, "28a6f9c10e53", Some(json!({}))).unwrap();
        server.join().unwrap();
    }
}
