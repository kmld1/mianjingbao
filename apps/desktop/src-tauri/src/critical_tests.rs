use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};

use crate::db::{Database, LibraryManager};
use crate::db::{models::UpdateReportInput, repo::report};
use crate::migration::{ImportRequest, import_legacy};
use crate::providers::secrets::{KeyringSecretStore, MemorySecretStore, SecretStore};

fn temp() -> PathBuf {
    let root = std::env::temp_dir().join(format!("mjb-critical-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&root).unwrap();
    root
}

fn request(root: &Path, changed: bool) -> ImportRequest {
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../testdata/g2-fixture-01-021");
    ImportRequest {
        library_dir: root.to_path_buf(),
        source_path: if changed {
            root.join("alternate.db")
        } else {
            fixture.join("legacy-large.db")
        },
        reports_dir: fixture.join("reports"),
    }
}

fn launch(root: &Path, action: &str, checkpoint: &str) -> Child {
    Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "critical_tests::worker", "--nocapture"])
        .env("MJB_CRITICAL_TEST_DIR", root)
        .env("MJB_CRITICAL_TEST_ACTION", action)
        .env("MJB_TEST_CHECKPOINT", checkpoint)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap()
}

struct CheckpointChild(Option<Child>);

impl Drop for CheckpointChild {
    fn drop(&mut self) {
        if let Some(mut child) = self.0.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn at_checkpoint(root: &Path, action: &str, checkpoint: &str) -> CheckpointChild {
    let mut worker = CheckpointChild(Some(launch(root, action, checkpoint)));
    let stdout = worker.0.as_mut().unwrap().stdout.take().unwrap();
    let mut reader = BufReader::new(stdout);
    let mut line = String::new();
    loop {
        let n = reader.read_line(&mut line).unwrap();
        if n == 0 {
            let output = worker.0.take().unwrap().wait_with_output().unwrap();
            panic!(
                "worker missed {checkpoint}: {}",
                String::from_utf8_lossy(&output.stderr)
            );
        }
        if line.contains(&format!("CHECKPOINT {checkpoint}")) {
            worker.0.as_mut().unwrap().stdout = Some(reader.into_inner());
            return worker;
        }
        line.clear();
    }
}

fn terminate(mut worker: CheckpointChild) {
    let mut child = worker.0.take().unwrap();
    child.kill().unwrap();
    let status = child.wait().unwrap();
    assert!(!status.success());
    println!("terminated test process: {status}");
}

fn successful(child: Child) {
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "worker failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

fn sample(markdown: &str) -> report::NewReport {
    report::NewReport {
        kind: "analysis".into(),
        source_id: "synthetic".into(),
        title: "fixture".into(),
        markdown: markdown.into(),
        source_route: String::new(),
        related_links: serde_json::json!([]),
        generated_revision: "v1".into(),
    }
}

async fn update(db: &Database, dir: &Path, markdown: &str) -> Result<(), crate::error::AppError> {
    let id = report::list(db.pool(), false, 1).await?.remove(0).id;
    let current = report::get(db.pool(), dir, &id).await?.unwrap();
    report::update(
        db.pool(),
        dir,
        &UpdateReportInput {
            id,
            expected_revision: current.revision,
            title: None,
            markdown: Some(markdown.into()),
            adopt_external: false,
        },
    )
    .await?;
    Ok(())
}

#[tokio::test]
async fn worker() {
    let Some(root) = std::env::var_os("MJB_CRITICAL_TEST_DIR") else {
        return;
    };
    let root = PathBuf::from(root);
    match std::env::var("MJB_CRITICAL_TEST_ACTION")
        .as_deref()
        .unwrap()
    {
        "import" => {
            import_legacy(request(&root, false)).await.unwrap();
        }
        "contend-same" | "contend-other" => {
            let changed = std::env::var("MJB_CRITICAL_TEST_ACTION").unwrap() == "contend-other";
            assert_eq!(
                import_legacy(request(&root, changed))
                    .await
                    .unwrap_err()
                    .code,
                "CONFLICT"
            );
        }
        "report" => {
            let db = Database::open(&root.join(crate::db::DEFAULT_DATABASE_FILE))
                .await
                .unwrap();
            update(&db, &root.join("reports"), "updated").await.unwrap();
        }
        "backup-restore" => {
            let manager = LibraryManager::open(root.join("library")).await.unwrap();
            manager
                .restore_backup(
                    &root.join("fixture.mjbbackup"),
                    &root.join("library"),
                    &crate::backup::RestoreOptions {
                        allow_replace: true,
                        ..Default::default()
                    },
                    &crate::providers::secrets::MemorySecretStore::new(),
                )
                .await
                .unwrap();
        }
        "recovery" => {
            LibraryManager::open(root).await.unwrap();
        }
        action if action.starts_with("cross-") => cross_resource_worker(&root, action).await,
        action => crate::providers::secrets::test_worker(&root, action),
    }
}

const FIXTURE_ORIGIN: &str = "https://fixture.invalid";
const FIXTURE_PROVIDERS: [(&str, &str); 3] = [
    ("alpha", "synthetic-alpha"),
    ("beta", "synthetic-beta"),
    ("gamma", "synthetic-gamma"),
];
const RESTORE_CHECKPOINTS: [&str; 11] = [
    "credential-restore-intent-created",
    "backup-restore-intent-created",
    "backup-restore-before-old-move",
    "backup-restore-old-moved",
    "backup-restore-before-new-move",
    "backup-restore-new-moved",
    "credential-restore-written-1",
    "credential-restore-written-2",
    "credential-restore-written-3",
    "credential-restore-before-commit",
    "credential-restore-committed",
];

#[tokio::test]
async fn credential_namespaces_keep_same_provider_and_origin_separate() {
    let root = temp();
    let default_library = uuid::Uuid::new_v4().to_string();
    let secondary_library = uuid::Uuid::new_v4().to_string();
    let old = KeyringSecretStore::restore_test_store(&root, "");
    old.set("alpha", FIXTURE_ORIGIN, "old-default")
        .await
        .unwrap();
    let base = KeyringSecretStore::restore_test_store(&root, "")
        .with_library_namespaces(Some(default_library.clone()));
    let first = base.for_library(&default_library);
    let second = base.for_library(&secondary_library);
    assert_eq!(
        first.get("alpha", FIXTURE_ORIGIN).await.unwrap().as_deref(),
        Some("old-default")
    );
    assert!(second.get("alpha", FIXTURE_ORIGIN).await.unwrap().is_none());
    second
        .set("alpha", FIXTURE_ORIGIN, "new-secondary")
        .await
        .unwrap();
    assert_eq!(
        second
            .get("alpha", FIXTURE_ORIGIN)
            .await
            .unwrap()
            .as_deref(),
        Some("new-secondary")
    );
    assert_eq!(
        first.get("alpha", FIXTURE_ORIGIN).await.unwrap().as_deref(),
        Some("old-default")
    );
}

async fn cross_resource_worker(root: &Path, action: &str) {
    let library = root.join("library");
    let store = KeyringSecretStore::restore_test_store(root, action.rsplit('-').next().unwrap());
    if action == "cross-busy" || action == "cross-pending" {
        let error = LibraryManager::open(library).await.err().unwrap();
        assert_eq!(
            error.code,
            if action == "cross-busy" {
                "CONFLICT"
            } else {
                "CREDENTIAL_RESTORE_PENDING"
            }
        );
        if action == "cross-pending" {
            let error = store.get("alpha", FIXTURE_ORIGIN).await.unwrap_err();
            assert_eq!(error.code, "CREDENTIAL_RESTORE_PENDING");
        }
    } else if action.starts_with("cross-recovery") {
        let result = store.recover_pending_restore();
        if action == "cross-recovery-delete" {
            assert_eq!(result.unwrap_err().code, "SECURE_STORAGE_UNAVAILABLE");
        } else {
            result.unwrap();
        }
    } else {
        let manager = LibraryManager::open(library.clone()).await.unwrap();
        let result = manager
            .restore_backup(
                &root.join("encrypted.mjbbackup"),
                &library,
                &crate::backup::RestoreOptions {
                    allow_replace: true,
                    restore_credentials: true,
                    expected_manifest: None,
                    passphrase: Some(zeroize::Zeroizing::new(
                        "passphrase for synthetic test data".into(),
                    )),
                },
                &store,
            )
            .await;
        if action.ends_with("-read") || action.ends_with("-write") || action.ends_with("-storage") {
            assert_eq!(result.unwrap_err().code, "SECURE_STORAGE_UNAVAILABLE");
        } else {
            assert!(result.unwrap().credentials_restored);
        }
    }
}

async fn make_cross_resource_backup() -> PathBuf {
    let root = temp();
    let manager = LibraryManager::open(root.join("source")).await.unwrap();
    let db = manager.db().await.unwrap();
    let fixture_store = MemorySecretStore::new();
    for (id, value) in FIXTURE_PROVIDERS {
        let config = serde_json::json!({
            "providerId": id, "baseUrl": FIXTURE_ORIGIN, "model": "test", "networkScope": "cloud",
            "enabled": true, "cloudConsent": true,
        });
        crate::db::repo::config::set(db.pool(), &format!("ai.provider.{id}"), &config, "ai")
            .await
            .unwrap();
        fixture_store.set(id, FIXTURE_ORIGIN, value).await.unwrap();
    }
    report::upsert_generated(db.pool(), &manager.reports_dir(), sample("restored report"))
        .await
        .unwrap();
    let backup = root.join("fixture.mjbbackup");
    let summary = crate::backup::create_backup(
        db.pool(),
        db.path(),
        &manager.directory(),
        &manager.reports_dir(),
        &backup,
        &crate::backup::BackupOptions {
            include_credentials: true,
            passphrase: Some(zeroize::Zeroizing::new(
                "passphrase for synthetic test data".into(),
            )),
            preferences_path: None,
        },
        Some(&fixture_store),
    )
    .await
    .unwrap();
    assert!(summary.credentials_included);
    db.close().await;
    backup
}

async fn cross_resource_case(root: &Path, backup: &Path) -> String {
    std::fs::copy(backup, root.join("encrypted.mjbbackup")).unwrap();
    let manager = LibraryManager::open(root.join("library")).await.unwrap();
    let db = manager.db().await.unwrap();
    report::upsert_generated(db.pool(), &manager.reports_dir(), sample("original report"))
        .await
        .unwrap();
    let store = KeyringSecretStore::restore_test_store(root, "");
    store
        .set("alpha", FIXTURE_ORIGIN, "original-alpha")
        .await
        .unwrap();
    store
        .set("unrelated", FIXTURE_ORIGIN, "unrelated-value")
        .await
        .unwrap();
    db.close().await;
    manager.library_id()
}

async fn assert_cross_resource_state(root: &Path, id: &str, committed: bool) {
    let directory = root.join("library");
    let store = KeyringSecretStore::restore_test_store(root, "");
    for _ in 0..2 {
        store.recover_pending_restore().unwrap();
        let manager = LibraryManager::open_checked(directory.clone(), Some(id))
            .await
            .unwrap()
            .0;
        let db = manager.db().await.unwrap();
        crate::backup::verify_database_file(db.path(), Some(crate::db::APP_SCHEMA_VERSION), None)
            .await
            .unwrap();
        let reports = report::list(db.pool(), false, 8).await.unwrap();
        assert_eq!(reports.len(), 1);
        let detail = report::get(db.pool(), &manager.reports_dir(), &reports[0].id)
            .await
            .unwrap()
            .unwrap();
        let report_path = manager.reports_dir().join(&detail.file_name);
        assert_eq!(
            std::fs::read_to_string(report_path).unwrap(),
            if committed {
                "restored report"
            } else {
                "original report"
            }
        );
        db.close().await;
    }
    for (id, value) in FIXTURE_PROVIDERS {
        let result = store.get(id, FIXTURE_ORIGIN).await.unwrap();
        let expected = if committed {
            Some(value)
        } else if id == "alpha" {
            Some("original-alpha")
        } else {
            None
        };
        assert_eq!(result.as_deref(), expected);
    }
    assert_eq!(
        store
            .get("unrelated", FIXTURE_ORIGIN)
            .await
            .unwrap()
            .as_deref(),
        Some("unrelated-value")
    );
    assert!(!root.join(".credential-restore.json").exists());
    assert!(!root.join(".library.restore-intent.json").exists());
}

#[tokio::test]
async fn cross_resource_restarts_after_real_process_termination() {
    let backup = make_cross_resource_backup().await;
    for checkpoint in RESTORE_CHECKPOINTS {
        let root = temp();
        let id = cross_resource_case(&root, &backup).await;
        let child = at_checkpoint(&root, "cross-restore", checkpoint);
        if checkpoint == "credential-restore-written-2" {
            successful(launch(&root, "cross-busy", ""));
        }
        terminate(child);
        if checkpoint == "credential-restore-written-2" {
            successful(launch(&root, "cross-pending", ""));
            terminate(at_checkpoint(
                &root,
                "cross-recovery",
                "credential-restore-compensated-1",
            ));
        }
        let committed = checkpoint == "credential-restore-committed";
        assert_cross_resource_state(&root, &id, committed).await;
        println!(
            "cross-resource: {checkpoint} -> {}",
            if committed {
                "committed"
            } else {
                "rolled back"
            }
        );
    }
}

#[tokio::test]
async fn cross_resource_fails_closed_on_vault_failures_and_can_retry() {
    let backup = make_cross_resource_backup().await;
    for action in [
        "cross-restore-read",
        "cross-restore-write",
        "cross-restore-storage",
        "cross-recovery-delete",
    ] {
        let root = temp();
        let id = cross_resource_case(&root, &backup).await;
        if action == "cross-recovery-delete" {
            terminate(at_checkpoint(
                &root,
                "cross-restore",
                "credential-restore-written-3",
            ));
        }
        successful(launch(&root, action, ""));
        assert_cross_resource_state(&root, &id, false).await;
        println!("cross-resource: {action} -> rolled back");
        successful(launch(&root, "cross-restore", ""));
        successful(launch(&root, "cross-restore", ""));
        assert_cross_resource_state(&root, &id, true).await;
    }
}

#[cfg(any(windows, target_os = "macos"))]
#[tokio::test]
#[ignore = "requires a host operating-system credential store in a random test namespace"]
async fn cross_resource_native_vault() {
    use futures_util::FutureExt;

    let backup = make_cross_resource_backup().await;
    for checkpoint in RESTORE_CHECKPOINTS {
        let root = temp();
        std::fs::write(
            root.join("test-vault-namespace"),
            uuid::Uuid::new_v4().to_string(),
        )
        .unwrap();
        let result = std::panic::AssertUnwindSafe(async {
            let id = cross_resource_case(&root, &backup).await;
            terminate(at_checkpoint(&root, "cross-restore", checkpoint));
            if checkpoint == "credential-restore-written-2" {
                successful(launch(&root, "cross-pending", ""));
                terminate(at_checkpoint(
                    &root,
                    "cross-recovery",
                    "credential-restore-compensated-1",
                ));
            }
            assert_cross_resource_state(&root, &id, checkpoint == "credential-restore-committed")
                .await;
            println!("native vault: {checkpoint} -> consistent after restart");
        })
        .catch_unwind()
        .await;
        let store = KeyringSecretStore::restore_test_store(&root, "");
        let recovery = store.recover_pending_restore();
        let mut removed = true;
        for id in ["alpha", "beta", "gamma", "unrelated"] {
            removed &= store.clear_provider(id).await.is_ok();
        }
        let index = store.remove_test_index();
        result.unwrap();
        assert!(
            recovery.is_ok() && removed && index.is_ok(),
            "native test namespace cleanup failed"
        );
    }
}

#[tokio::test]
async fn backup_restore_restarts_after_kills_at_both_directory_renames() {
    for checkpoint in ["backup-restore-old-moved", "backup-restore-new-moved"] {
        let root = temp();
        let directory = root.join("library");
        {
            let manager = LibraryManager::open(directory.clone()).await.unwrap();
            let db = manager.db().await.unwrap();
            crate::backup::create_backup(
                db.pool(),
                db.path(),
                &directory,
                &directory.join("reports"),
                &root.join("fixture.mjbbackup"),
                &Default::default(),
                None,
            )
            .await
            .unwrap();
            sqlx::query("INSERT INTO resume(id,owner_id,title,content,created_at,updated_at)
                         VALUES ('kept','local_owner','synthetic','fixture','2026-01-01','2026-01-01')")
                .execute(db.pool()).await.unwrap();
            db.close().await;
        }
        terminate(at_checkpoint(&root, "backup-restore", checkpoint));
        for _ in 0..2 {
            let manager = LibraryManager::open(directory.clone()).await.unwrap();
            let db = manager.db().await.unwrap();
            assert_eq!(db.counts().await.unwrap().resumes, 1);
            db.close().await;
        }
        assert!(!root.join(".library.restore-intent.json").exists());
    }
}

#[tokio::test]
async fn import_restarts_after_kills_at_sql_and_publication_boundaries() {
    for checkpoint in [
        "import-before-sqlite-commit",
        "import-after-sqlite-commit",
        "import-before-publish",
        "import-after-publish",
    ] {
        let root = temp();
        let original = Database::open(&root.join(crate::db::DEFAULT_DATABASE_FILE))
            .await
            .unwrap();
        original.close().await;
        let child = at_checkpoint(&root, "import", checkpoint);
        if checkpoint == "import-before-publish" {
            std::fs::copy(request(&root, false).source_path, root.join("alternate.db")).unwrap();
            let alternate = std::fs::OpenOptions::new()
                .append(true)
                .open(root.join("alternate.db"))
                .unwrap();
            (&alternate).write_all(b"different fingerprint").unwrap();
            successful(launch(&root, "contend-same", ""));
            successful(launch(&root, "contend-other", ""));
        }
        terminate(child);
        let library = LibraryManager::open(root.clone()).await.unwrap();
        let db = library.db().await.unwrap();
        let committed = checkpoint == "import-after-publish";
        assert_eq!(db.migration_summary().await.unwrap().is_some(), committed);
        let before: i64 = sqlx::query_scalar("SELECT count(*) FROM analysis")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(before > 0, committed);
        let attempt = library.import_legacy(request(&root, false)).await;
        if committed {
            assert_eq!(attempt.unwrap_err().code, "ALREADY_IMPORTED");
        } else {
            attempt.unwrap();
        }
        let db = library.db().await.unwrap();
        let count: i64 = sqlx::query_scalar("SELECT count(*) FROM analysis")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(count, 40);
        let indexed: i64 = sqlx::query_scalar("SELECT count(*) FROM analysis_fts")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(indexed, count);
        let integrity: String = sqlx::query_scalar("PRAGMA integrity_check")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(integrity, "ok");
        assert!(
            sqlx::query("PRAGMA foreign_key_check")
                .fetch_all(db.pool())
                .await
                .unwrap()
                .is_empty()
        );
        assert!(root.join("reports").read_dir().unwrap().count() > 0);
        assert_eq!(
            library
                .import_legacy(request(&root, false))
                .await
                .unwrap_err()
                .code,
            "ALREADY_IMPORTED"
        );
    }
}

#[tokio::test]
async fn report_recovers_both_sides_of_commit_and_second_interruption() {
    for (checkpoint, expected, revisions) in [
        ("report-file-published", "original", 1),
        ("report-sqlite-committed", "updated", 2),
    ] {
        let root = temp();
        let dir = root.join("reports");
        let db = Database::open(&root.join(crate::db::DEFAULT_DATABASE_FILE))
            .await
            .unwrap();
        let original = report::upsert_generated(db.pool(), &dir, sample("original"))
            .await
            .unwrap();
        db.close().await;
        terminate(at_checkpoint(&root, "report", checkpoint));
        if checkpoint == "report-sqlite-committed" {
            std::fs::remove_file(dir.join(&original.file_name)).unwrap();
        }
        terminate(at_checkpoint(
            &root,
            "recovery",
            "report-recovered-before-confirmation",
        ));
        let library = LibraryManager::open(root.clone()).await.unwrap();
        let db = library.db().await.unwrap();
        let actual = report::get(db.pool(), &dir, &original.id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(actual.markdown, expected);
        assert_eq!(
            std::fs::read_to_string(dir.join(actual.file_name)).unwrap(),
            expected
        );
        assert!(!actual.external_modified);
        let history: Vec<String> =
            sqlx::query_scalar("SELECT markdown FROM report_revision ORDER BY rowid")
                .fetch_all(db.pool())
                .await
                .unwrap();
        assert_eq!(history.len(), revisions);
        assert_eq!(history[0], "original");
        assert_eq!(history.last().unwrap(), expected);
        assert_eq!(std::fs::read_dir(dir).unwrap().count(), 1);
    }
}

#[tokio::test]
async fn report_sqlite_commit_error_restores_file_and_keeps_original_history() {
    let root = temp();
    let dir = root.join("reports");
    let db = Database::open(&root.join(crate::db::DEFAULT_DATABASE_FILE))
        .await
        .unwrap();
    let first = report::upsert_generated(db.pool(), &dir, sample("original"))
        .await
        .unwrap();
    sqlx::raw_sql("CREATE TABLE injected_parent(id INTEGER PRIMARY KEY);
        CREATE TABLE injected_child(id INTEGER REFERENCES injected_parent(id) DEFERRABLE INITIALLY DEFERRED);
        CREATE TRIGGER injected_commit_error AFTER UPDATE OF markdown ON report_document
        BEGIN INSERT INTO injected_child VALUES (99); END;")
        .execute(db.pool()).await.unwrap();
    assert!(update(&db, &dir, "rejected").await.is_err());
    let actual = report::get(db.pool(), &dir, &first.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(actual.revision, first.revision);
    assert_eq!(
        std::fs::read_to_string(dir.join(first.file_name)).unwrap(),
        "original"
    );
    let histories: i64 = sqlx::query_scalar("SELECT count(*) FROM report_revision")
        .fetch_one(db.pool())
        .await
        .unwrap();
    assert_eq!(histories, 1);
    assert_eq!(std::fs::read_dir(dir).unwrap().count(), 1);
}

#[tokio::test]
async fn report_concurrent_same_revision_has_one_winner_and_retry_is_safe() {
    let root = temp();
    let dir = root.join("reports");
    let db = Database::open(&root.join(crate::db::DEFAULT_DATABASE_FILE))
        .await
        .unwrap();
    let first = report::upsert_generated(db.pool(), &dir, sample("original"))
        .await
        .unwrap();
    let input = |markdown: &str| UpdateReportInput {
        id: first.id.clone(),
        expected_revision: first.revision.clone(),
        title: None,
        markdown: Some(markdown.into()),
        adopt_external: false,
    };
    let a = input("writer-a");
    let b = input("writer-b");
    let (a, b) = tokio::join!(
        report::update(db.pool(), &dir, &a),
        report::update(db.pool(), &dir, &b)
    );
    assert_ne!(a.is_ok(), b.is_ok());
    let winner = a.or(b).unwrap();
    assert_eq!(
        report::update(db.pool(), &dir, &input(&winner.markdown))
            .await
            .unwrap_err()
            .code,
        "CONFLICT"
    );
    assert_eq!(
        std::fs::read_to_string(dir.join(&winner.file_name)).unwrap(),
        winner.markdown
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM report_revision")
            .fetch_one(db.pool())
            .await
            .unwrap(),
        2
    );
}

#[cfg(windows)]
#[tokio::test]
async fn report_windows_sharing_violation_does_not_commit() {
    use std::os::windows::fs::OpenOptionsExt;
    let root = temp();
    let dir = root.join("reports");
    let db = Database::open(&root.join(crate::db::DEFAULT_DATABASE_FILE))
        .await
        .unwrap();
    let first = report::upsert_generated(db.pool(), &dir, sample("original"))
        .await
        .unwrap();
    let blocker = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(0x1 | 0x2)
        .open(dir.join(&first.file_name))
        .unwrap();
    assert!(update(&db, &dir, "rejected").await.is_err());
    drop(blocker);
    let current = report::get(db.pool(), &dir, &first.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(current.revision, first.revision);
    assert_eq!(
        std::fs::read_to_string(dir.join(first.file_name)).unwrap(),
        "original"
    );
}

#[test]
fn credential_processes_serialize_and_recover_tombstones() {
    let root = temp();
    exercise_credential_processes(&root);
}

// Explicit stand-alone execution exercises a random test-only system vault.
// The ordinary full suite uses the synthetic vault for portable regression.
#[cfg(any(windows, target_os = "macos"))]
#[test]
#[ignore = "exercise an isolated OS credential-store namespace explicitly"]
fn credential_native_vault() {
    let root = temp();
    let id = uuid::Uuid::new_v4().to_string();
    std::fs::write(root.join("test-vault-namespace"), id).unwrap();
    let result = std::panic::catch_unwind(|| exercise_credential_processes(&root));
    let cleanup = launch(&root, "cleanup", "").wait_with_output().unwrap();
    assert!(
        cleanup.status.success(),
        "synthetic credential cleanup failed"
    );
    result.unwrap();
}

fn exercise_credential_processes(root: &Path) {
    let mut first = at_checkpoint(root, "set-one", "credential-index-prepared");
    let second = launch(root, "set-two", "");
    first
        .0
        .as_mut()
        .unwrap()
        .stdin
        .take()
        .unwrap()
        .write_all(b"1")
        .unwrap();
    successful(first.0.take().unwrap());
    successful(second);
    successful(launch(root, "verify-two", ""));
    terminate(at_checkpoint(root, "clear-one", "credential-tombstoned"));
    successful(launch(root, "verify-one-hidden", ""));
    terminate(at_checkpoint(root, "set-one", "credential-secret-written"));
    successful(launch(root, "verify-one-hidden", ""));
    successful(launch(root, "set-one", ""));
    successful(launch(root, "verify-two", ""));
}
