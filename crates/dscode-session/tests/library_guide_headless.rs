use dscode_session::ConfigurationStore;
use std::path::PathBuf;

#[test]
fn library_guide_headless_example_uses_public_api() {
    let guide = include_str!("../../../docs/library-guide.md");
    assert!(
        !guide.contains("add_folder"),
        "library guide still documents `add_folder`, which WorkspaceManager does not provide"
    );
    assert!(
        !guide.contains("default_in_dir"),
        "library guide still documents the crate-private `default_in_dir`"
    );

    let config = ConfigurationStore::new(PathBuf::from(
        "/nonexistent-dscode-test/.dscode/settings.json",
    ))
    .expect("headless configuration store should load without an existing file");
    assert!(config.snapshot(None).is_object());
}
