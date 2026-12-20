#![cfg(unix)]

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;

const MANIFESTS: &str = "src-tauri/gen/schemas/acl-manifests.json";

struct Build {
    succeeded: bool,
    manifests: Option<String>,
    copies_left: Vec<String>,
    yarn_args: String,
}

/// Runs the repo's `make <target>` in a copy that holds `manifests`, with a `yarn` whose Android
/// build records its arguments, rewrites the manifests, runs `after_build` and exits with
/// `build_status`.
fn android_build(
    target: &str,
    manifests: Option<&str>,
    build_status: i32,
    after_build: &str,
) -> Build {
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let copy = tempfile::tempdir().unwrap();
    let at = |path: &str| copy.path().join(path);
    fs::copy(repo.join("Makefile"), at("Makefile")).unwrap();
    fs::create_dir_all(at("scripts")).unwrap();
    fs::copy(
        repo.join("scripts/keep-file.sh"),
        at("scripts/keep-file.sh"),
    )
    .unwrap();
    fs::create_dir_all(at("node_modules")).unwrap();
    let schemas = at(MANIFESTS).parent().unwrap().to_path_buf();
    fs::create_dir_all(&schemas).unwrap();
    if let Some(manifests) = manifests {
        fs::write(at(MANIFESTS), manifests).unwrap();
    }
    fs::create_dir_all(at("bin")).unwrap();
    fs::write(
        at("bin/yarn"),
        format!(
            "#!/bin/sh\ncase \"$*\" in *android*) echo \"$*\" > yarn-args; echo '{{\"android\":true}}' > {MANIFESTS}; {after_build}; exit {build_status};; esac\n"
        ),
    )
    .unwrap();
    fs::set_permissions(at("bin/yarn"), fs::Permissions::from_mode(0o755)).unwrap();

    let path = format!("{}:{}", at("bin").display(), std::env::var("PATH").unwrap());
    let built = Command::new("make")
        .arg(target)
        .current_dir(copy.path())
        .env("PATH", path)
        .output()
        .unwrap();
    fs::set_permissions(&schemas, fs::Permissions::from_mode(0o755)).unwrap();
    let copies_left = fs::read_dir(&schemas)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .filter(|name| name != "acl-manifests.json")
        .map(|name| fs::read_to_string(schemas.join(name)).unwrap())
        .collect();
    Build {
        succeeded: built.status.success(),
        manifests: fs::read_to_string(at(MANIFESTS)).ok(),
        copies_left,
        yarn_args: fs::read_to_string(at("yarn-args")).unwrap_or_default(),
    }
}

#[test]
fn an_android_build_puts_back_the_acl_manifests_it_found_however_it_ends() {
    let edited = "{\"a developer's edit\":true}\n";
    for target in ["build-android", "build-android-release"] {
        for (status, succeeds) in [(0, true), (3, false)] {
            let build = android_build(target, Some(edited), status, ":");
            assert_eq!(
                (build.succeeded, build.manifests.as_deref()),
                (succeeds, Some(edited)),
                "{target} exiting {status}"
            );
            assert!(build.copies_left.is_empty(), "{target} exiting {status}");
            let args: Vec<&str> = build.yarn_args.split_whitespace().collect();
            assert_eq!(args[..3], ["tauri", "android", "build"], "{target}");
            assert_eq!(
                args.contains(&"--debug"),
                target == "build-android",
                "{target}: {args:?}"
            );
        }
        let build = android_build(target, None, 0, ":");
        assert_eq!(
            (build.succeeded, build.manifests),
            (true, None),
            "{target} with no manifests"
        );
    }
}

#[test]
fn an_android_build_that_cannot_put_the_manifests_back_fails_and_keeps_them() {
    let edited = "{\"a developer's edit\":true}\n";
    let build = android_build(
        "build-android",
        Some(edited),
        0,
        "chmod a-w src-tauri/gen/schemas",
    );
    assert!(!build.succeeded);
    assert_eq!(build.copies_left, [edited]);
}
