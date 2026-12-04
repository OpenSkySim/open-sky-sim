// The terrain importer's desktop shell.
//
// The bake pipeline is Node and Python (tools/areaImport.ts and the stages it
// runs), so this shell does not reimplement any of it: it starts
// tools/importer_server.ts as a sidecar on a free loopback port, waits for it
// to answer, and opens a window on it. Closing the window stops the server,
// which stops any bake it was running.
//
// The sidecar runs from the repository checkout, since that is where the
// tools, their caches and assets/terrain live. It is found at build time from
// this crate's location; RFS_ROOT overrides it.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};
use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

const READY_PREFIX: &str = "importer listening on ";
const READY_TIMEOUT: Duration = Duration::from_secs(60);

struct Sidecar(Mutex<Option<Child>>);

fn project_root() -> PathBuf {
    if let Ok(root) = std::env::var("RFS_ROOT") {
        return PathBuf::from(root);
    }
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("..")
}

/// Start the server and return it with the URL it reported.
fn start_sidecar() -> Result<(Child, String), String> {
    let root = project_root();
    let mut cmd = Command::new("node");
    cmd.args([
        "--import",
        "tsx",
        "tools/importer_server.ts",
        "--port",
        "0",
        "--exit-with-stdin",
    ])
    .current_dir(&root)
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::inherit());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("could not start node in {}: {e}", root.display()))?;

    let stdout = child.stdout.take().expect("stdout is piped");
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut tx = Some(tx);
        // Keep draining after the ready line, or the server blocks on a full pipe.
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            println!("[importer] {line}");
            if let Some(url) = line.strip_prefix(READY_PREFIX) {
                if let Some(tx) = tx.take() {
                    let _ = tx.send(url.trim().to_string());
                }
            }
        }
    });

    match rx.recv_timeout(READY_TIMEOUT) {
        Ok(url) => Ok((child, url)),
        Err(_) => {
            stop_sidecar(child);
            Err(format!(
                "the importer server did not start within {}s (is `npm install` done in {}?)",
                READY_TIMEOUT.as_secs(),
                root.display()
            ))
        }
    }
}

/// Close its stdin so it exits on its own and ends its bake; force the whole
/// tree down if it has not after a few seconds.
fn stop_sidecar(mut child: Child) {
    drop(child.stdin.take());
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        if let Ok(Some(_)) = child.try_wait() {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    #[cfg(windows)]
    {
        let _ = Command::new("taskkill")
            .args(["/PID", &child.id().to_string(), "/T", "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn main() {
    let app = tauri::Builder::default()
        .setup(|app| {
            let (child, url) = start_sidecar()?;
            app.manage(Sidecar(Mutex::new(Some(child))));
            let url = url.parse().map_err(|e| format!("bad server url {url}: {e}"))?;
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("Terrain Importer")
                .inner_size(1100.0, 860.0)
                .min_inner_size(640.0, 480.0)
                .build()?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building the terrain importer");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            if let Some(state) = handle.try_state::<Sidecar>() {
                if let Some(child) = state.0.lock().unwrap().take() {
                    stop_sidecar(child);
                }
            }
        }
    });
}
