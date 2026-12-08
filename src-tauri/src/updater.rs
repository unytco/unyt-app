//! Same-lineage in-app updates through Tauri's updater plugin.
//!
//! The webview only names a version, and [`fetch_from`] refuses a manifest announcing another. The
//! plugin refuses an artifact that the key this build's Tauri configuration pins did not sign for
//! the version its manifest announces, [`download`] refuses one signed as any file but this build's
//! own release asset or signed in minisign's legacy mode, and [`accepts_update`] refuses anything
//! but a newer stable release on the running `major.minor`: a lineage bump is a migration, which
//! stays the close/open ceremony.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use minisign_verify::Signature;
use semver::Version;
use tauri::utils::{config::BundleType, platform::bundle_type};
use tauri::{plugin::TauriPlugin, AppHandle, Runtime, Url};
use tauri_plugin_updater::{Config, Error, Update, UpdaterExt};

use crate::arc_factor::is_zero_arc;

pub fn plugin<R: Runtime>() -> TauriPlugin<R, Config> {
    tauri_plugin_updater::Builder::new()
        .default_version_comparator(|current, offered| accepts_update(&current, &offered.version))
        .build()
}

fn accepts_update(current: &Version, offered: &Version) -> bool {
    offered.pre.is_empty()
        && offered.major == current.major
        && offered.minor == current.minor
        && offered > current
}

/// Why an update did not install. The frontend sends the user to the release page after a
/// `Failed`, but never after a `Refused`: that release failed its checks.
#[derive(Debug, serde::Serialize)]
#[serde(tag = "kind", content = "message", rename_all = "lowercase")]
pub enum InstallError {
    Refused(String),
    Failed(String),
}

fn arc(arc_factor: &str) -> &'static str {
    if is_zero_arc(arc_factor) {
        "zero"
    } else {
        "default"
    }
}

/// The manifest the release pipeline publishes in `repo` for one arc factor; the file name is
/// shared with it.
fn manifest_url(
    repo: Option<&str>,
    version: &Version,
    arc_factor: &str,
) -> Result<Url, InstallError> {
    let repo = repo.ok_or_else(|| {
        InstallError::Failed("this build names no release repo to update from".into())
    })?;
    format!(
        "https://github.com/{repo}/releases/download/v{version}/updater-{}-arc.json",
        arc(arc_factor)
    )
    .parse()
    .map_err(|e| InstallError::Failed(format!("no release URL for v{version}: {e}")))
}

/// The product name as GitHub renames it in an uploaded asset's name, as `release_product` in the
/// release pipeline's `updater-verify.sh` does.
fn release_product(name: &str) -> String {
    name.replace([' ', '(', ')', '[', ']', '{', '}'], ".")
        .replace("..", ".")
}

/// Must match the name the release pipeline publishes and signs each asset under.
fn release_asset(
    product: &str,
    version: &str,
    arc_factor: &str,
    target: &str,
    bundle: BundleType,
) -> Option<String> {
    let platform = match (target, bundle) {
        ("linux-x86_64", BundleType::Deb) => "amd64_linux.deb",
        ("linux-x86_64", BundleType::AppImage) => "amd64_linux.AppImage",
        ("darwin-aarch64", BundleType::App) => "aarch64_darwin.app.tar.gz",
        ("darwin-x86_64", BundleType::App) => "x64_darwin.app.tar.gz",
        ("windows-x86_64", BundleType::Msi) => "x64_windows.msi",
        ("windows-x86_64", BundleType::Nsis) => "x64_windows.exe",
        _ => return None,
    };
    Some(format!(
        "unyt_{version}_{product}_{}-arc_{platform}",
        arc(arc_factor)
    ))
}

fn decode_minisig(signature: &str) -> Option<String> {
    String::from_utf8(BASE64.decode(signature).ok()?).ok()
}

/// Unverified here: `Update::download` then verifies this trusted comment under the pinned key,
/// parsed by the same minisign-verify, so a name the key did not sign never installs.
fn signed_file(minisig: &str) -> Option<String> {
    Signature::decode(minisig)
        .ok()?
        .trusted_comment()
        .split('\t')
        .find_map(|field| field.strip_prefix("file:"))
        .map(str::to_owned)
}

/// Tauri signs a hash of the file. The plugin also verifies minisign's legacy mode, which signs the
/// file itself, and no signature covers the mode a signature claims: a genuine signature relabelled
/// as legacy verifies the file's 64 byte hash as the whole update.
fn prehashed(minisig: &str) -> bool {
    minisig
        .lines()
        .nth(1)
        .and_then(|line| BASE64.decode(line).ok())
        .is_some_and(|line| line.starts_with(b"ED"))
}

/// `hidden` turns true once the plugin hides the app's windows to hand over to a Windows installer.
async fn check_update<R: Runtime>(
    app: &AppHandle<R>,
    manifest: Url,
    hidden: Arc<AtomicBool>,
) -> Result<Update, InstallError> {
    let handle = app.clone();
    app.updater_builder()
        .on_before_exit(move || {
            hidden.store(true, Ordering::SeqCst);
            handle.cleanup_before_exit();
        })
        // Per read, not per request: a whole installer may take minutes, but a stalled one never ends.
        .configure_client(|client| {
            client
                .connect_timeout(Duration::from_secs(30))
                .read_timeout(Duration::from_secs(60))
        })
        .endpoints(vec![manifest.clone()])
        .and_then(|updater| updater.build())
        .map_err(|e| InstallError::Failed(format!("updater setup failed: {e}")))?
        .check()
        .await
        .map_err(|e| match e {
            Error::ReleaseNotFound => {
                InstallError::Failed(format!("no update manifest served at {manifest}"))
            }
            e => InstallError::Failed(format!("update check at {manifest} failed: {e}")),
        })?
        .ok_or_else(|| {
            InstallError::Refused(format!(
                "{manifest} offers no newer release on this lineage"
            ))
        })
}

/// Download the update, which is where the plugin verifies its signature.
async fn download(update: &Update, asset: &str) -> Result<Vec<u8>, InstallError> {
    let minisig = decode_minisig(&update.signature).unwrap_or_default();
    let signed = signed_file(&minisig);
    if signed.as_deref() != Some(asset) {
        return Err(InstallError::Refused(format!(
            "v{} is signed for {}, not {asset}",
            update.version,
            signed.as_deref().unwrap_or("no file")
        )));
    }
    if !prehashed(&minisig) {
        return Err(InstallError::Refused(format!(
            "v{} is signed in minisign's legacy mode",
            update.version
        )));
    }
    update
        .download(|_, _| {}, || {})
        .await
        .map_err(|e| match e {
            Error::Minisign(_)
            | Error::SignedVersionMismatch { .. }
            | Error::MissingSignedVersion
            | Error::Base64(_)
            | Error::SignatureUtf8(_) => {
                InstallError::Refused(format!("v{} failed verification: {e}", update.version))
            }
            e => InstallError::Failed(format!("v{} did not download: {e}", update.version)),
        })
}

/// `installed` is the updater target and the bundle this build was installed from.
async fn fetch_from<R: Runtime>(
    app: &AppHandle<R>,
    manifest: Url,
    requested: &Version,
    arc_factor: &str,
    installed: Option<(String, BundleType)>,
    hidden: Arc<AtomicBool>,
) -> Result<(Update, Vec<u8>), InstallError> {
    let update = check_update(app, manifest, hidden).await?;
    if Version::parse(&update.version).ok().as_ref() != Some(requested) {
        return Err(InstallError::Refused(format!(
            "the manifest for v{requested} announces v{}",
            update.version
        )));
    }
    let asset = installed
        .and_then(|(target, bundle)| {
            let product = release_product(&app.package_info().name);
            release_asset(&product, &update.version, arc_factor, &target, bundle)
        })
        .ok_or_else(|| {
            InstallError::Failed("this build was not installed from a release asset".into())
        })?;
    let bytes = download(&update, &asset).await?;
    Ok((update, bytes))
}

async fn fetch(
    app: &AppHandle,
    version: &str,
    hidden: Arc<AtomicBool>,
) -> Result<(Update, Vec<u8>), InstallError> {
    let version = Version::parse(version)
        .map_err(|e| InstallError::Failed(format!("{version:?} is not a release version: {e}")))?;
    let arc_factor = crate::consts::HOLOCHAIN_ARC_FACTOR;
    let installed = tauri_plugin_updater::target().zip(bundle_type());
    fetch_from(
        app,
        manifest_url(crate::consts::RELEASE_REPO, &version, arc_factor)?,
        &version,
        arc_factor,
        installed,
        hidden,
    )
    .await
}

/// Held for a whole install, which a reloaded webview would otherwise start a second time.
static INSTALLING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Returns only on failure: success relaunches the app.
#[tauri::command]
pub async fn install_update(app: AppHandle, version: String) -> Result<(), InstallError> {
    let _installing = INSTALLING.lock().await;
    let hidden = Arc::new(AtomicBool::new(false));
    let (update, bytes) = fetch(&app, &version, hidden.clone())
        .await
        .inspect_err(|e| match e {
            InstallError::Refused(message) => {
                tracing::error!(target: "unyt", "updater: refused: {message}")
            }
            InstallError::Failed(message) => tracing::warn!(target: "unyt", "updater: {message}"),
        })?;
    tracing::info!(target: "unyt", "updater: installing v{}", update.version);
    if let Err(e) = update.install(bytes) {
        let message = format!("installing v{} failed: {e}", update.version);
        tracing::error!(target: "unyt", "updater: {message}");
        if hidden.load(Ordering::SeqCst) {
            crate::deep_link::restart(&app)
        }
        return Err(InstallError::Failed(message));
    }
    crate::deep_link::restart(&app)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    use tauri::test::{mock_builder, mock_context, noop_assets, MockRuntime};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    // The secret keys behind these are discarded, so a new fixture needs a new key pair.
    pub(crate) const PUBKEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXkgNTBDN0EzNEE2NEJGMzQ3NApSV1IwTkw5a1NxUEhVQXIzem93OGF5VVE2WGtsbUlCVVpJRmNDVTFsbTJ6RG84RjczdTVET2FTSAo=";
    const SIGNED_FOR_0_108_3: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVSME5MOWtTcVBIVVBjZnN0b2duZ1JPYW5NNTM2dy9RLzB3UFk0ZjBNTTEvdlE2WURWT09aQ2VpczV2VVVRWm43OXp6RXdBYkFqUzlHWFBiSG5pR3VIOStnam9ia1R3S3dVPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzkwMDAwMDAwCWZpbGU6dW55dF8wLjEwOC4zX1VueXRfZGVmYXVsdC1hcmNfYW1kNjRfbGludXguQXBwSW1hZ2UJdmVyc2lvbjowLjEwOC4zClBNWHBkWUFSd0dRTzMzNlRYejg2ZjZJRDV3Q3ZQOUM3SkIxcDh2QTJCSXE4cUVPQVNCRnhZUTAydjNYazM0YlJ6QUZtb1hvaWoxejNmRG5JNytHQ0RnPT0K";
    const SIGNED_FOR_0_108_1: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVSME5MOWtTcVBIVVBjZnN0b2duZ1JPYW5NNTM2dy9RLzB3UFk0ZjBNTTEvdlE2WURWT09aQ2VpczV2VVVRWm43OXp6RXdBYkFqUzlHWFBiSG5pR3VIOStnam9ia1R3S3dVPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzkwMDAwMDAwCWZpbGU6dW55dF8wLjEwOC4xX1VueXRfZGVmYXVsdC1hcmNfYW1kNjRfbGludXguQXBwSW1hZ2UJdmVyc2lvbjowLjEwOC4xClRmOWtTRFVHSEZMZElLQmZ5Q2JaeXFoblhrelhuSjRxTitzeVVVY2phdDB0WkdEb3lYRkE0V05EWnRvK1hSU0VMZTlnNWpSZkErVkZTSjFiOFhOZUJBPT0K";
    const SIGNED_WITHOUT_VERSION: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVSME5MOWtTcVBIVVBjZnN0b2duZ1JPYW5NNTM2dy9RLzB3UFk0ZjBNTTEvdlE2WURWT09aQ2VpczV2VVVRWm43OXp6RXdBYkFqUzlHWFBiSG5pR3VIOStnam9ia1R3S3dVPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzkwMDAwMDAwCWZpbGU6dW55dF8wLjEwOC4zX1VueXRfZGVmYXVsdC1hcmNfYW1kNjRfbGludXguQXBwSW1hZ2UKeFpKenBkdWpBMVZxdE4yZjYvWkdieUdkdk5IZk01TDRPZFpkdjlqWGVWTGsrSE9yMnRLdkhuRG9obkQ0eFp1Q0lDdUpQQkQ5NVU1Qkd2OEtlVzNGQlE9PQo=";
    const OTHER_KEY_FOR_0_108_3: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVSaGV2RTY2Z3k0UUpSREJ6eDhVZjQwOGdQdlA1QmdIUVc2UHFXR2pnM0ZaQlE1UWNCRDNkSEN2UUxvUjRsY3hRRERnL2xLdFVwWUNIZWpmTHIzS2ovdzhMeWcyVkxWSmdnPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzkwMDAwMDAwCWZpbGU6dW55dF8wLjEwOC4zX1VueXRfZGVmYXVsdC1hcmNfYW1kNjRfbGludXguQXBwSW1hZ2UJdmVyc2lvbjowLjEwOC4zCkEvbzlKUnp6ZkdTSko5aXNTajJBaW5PNzZLT2F6c3Zxc2Nmc1A1ZDgvVDJBZ3pLbzR6UXE0OVQ0K29VOE9tb0svOGFmQ2wrRWJWTEZ0VVNHTXFidkNnPT0K";
    const DEB_SIGNED_FOR_0_108_3: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVSME5MOWtTcVBIVVBjZnN0b2duZ1JPYW5NNTM2dy9RLzB3UFk0ZjBNTTEvdlE2WURWT09aQ2VpczV2VVVRWm43OXp6RXdBYkFqUzlHWFBiSG5pR3VIOStnam9ia1R3S3dVPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzkwMDAwMDAwCWZpbGU6dW55dF8wLjEwOC4zX1VueXRfZGVmYXVsdC1hcmNfYW1kNjRfbGludXguZGViCXZlcnNpb246MC4xMDguMwpmbE5hMTArRHk1a2hUUndqZDVEdmw0Zkt2bXZZbXNmTmRNQ1pSYnFpY1dNQXhYNUZ0eXpKUU5tYjRhSUxGNVVCaG04U0pTckNqTExaTjFFc2pUK2ZDdz09Cg==";
    const ARTIFACT: &[u8] = b"unyt update payload";
    const CONFIG: &str = include_str!("../tauri.conf.json");
    /// The product the fixtures are signed for.
    const SIGNED_PRODUCT: &str = "Unyt";
    const RUNNING: &str = "0.108.2";
    const APPIMAGE: (&str, BundleType) = ("", BundleType::AppImage);

    fn v(s: &str) -> Version {
        Version::parse(s).unwrap()
    }

    fn conf(file: &str) -> serde_json::Value {
        serde_json::from_str(file).unwrap()
    }

    fn app(pubkey: Option<&str>) -> tauri::App<MockRuntime> {
        app_named(SIGNED_PRODUCT, pubkey)
    }

    fn app_named(product: &str, pubkey: Option<&str>) -> tauri::App<MockRuntime> {
        let mut updater = conf(CONFIG)["plugins"]["updater"].clone();
        if let Some(pubkey) = pubkey {
            updater["pubkey"] = pubkey.into();
        }
        let mut context = mock_context(noop_assets());
        context.package_info_mut().name = product.into();
        context.package_info_mut().version = v(RUNNING);
        context
            .config_mut()
            .plugins
            .0
            .insert("updater".into(), updater);
        mock_builder().plugin(plugin()).build(context).unwrap()
    }

    /// Over plain HTTP, which the plugin accepts only with debug assertions on.
    async fn serve_release(
        version: &str,
        signature: &str,
        artifact: &'static [u8],
    ) -> (Url, Arc<AtomicUsize>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let platform =
            serde_json::json!({ "url": format!("{base}/artifact"), "signature": signature });
        let platforms =
            serde_json::Map::from_iter([(tauri_plugin_updater::target().unwrap(), platform)]);
        let manifest = serde_json::json!({ "version": version, "platforms": platforms })
            .to_string()
            .into_bytes();
        let downloads = Arc::new(AtomicUsize::new(0));
        let downloaded = downloads.clone();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let mut request = [0; 1024];
                let read = socket.read(&mut request).await.unwrap_or(0);
                let (status, body) = match &request[..read] {
                    r if r.starts_with(b"GET /artifact ") => {
                        downloaded.fetch_add(1, Ordering::SeqCst);
                        ("200 OK", artifact)
                    }
                    r if r.starts_with(b"GET /manifest.json ") => ("200 OK", &manifest[..]),
                    _ => ("404 Not Found", &b""[..]),
                };
                let head = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = socket.write_all(head.as_bytes()).await;
                let _ = socket.write_all(body).await;
            }
        });
        (format!("{base}/manifest.json").parse().unwrap(), downloads)
    }

    fn served_to(
        app: tauri::App<MockRuntime>,
        build: (&str, BundleType),
        version: &str,
        signature: &str,
        artifact: &'static [u8],
    ) -> (Result<Vec<u8>, InstallError>, usize) {
        asked_for(app, build, version, version, signature, artifact)
    }

    /// Always as a 64-bit Linux build, whatever the host: the fixtures are signed for Linux asset
    /// names.
    fn asked_for(
        app: tauri::App<MockRuntime>,
        (arc_factor, bundle): (&str, BundleType),
        requested: &str,
        announced: &str,
        signature: &str,
        artifact: &'static [u8],
    ) -> (Result<Vec<u8>, InstallError>, usize) {
        tauri::async_runtime::block_on(async {
            let (manifest, downloads) = serve_release(announced, signature, artifact).await;
            let installed = Some(("linux-x86_64".to_owned(), bundle));
            let fetched = fetch_from(
                app.handle(),
                manifest,
                &v(requested),
                arc_factor,
                installed,
                Default::default(),
            )
            .await;
            (
                fetched.map(|(_, bytes)| bytes),
                downloads.load(Ordering::SeqCst),
            )
        })
    }

    fn served(
        version: &str,
        signature: &str,
        artifact: &'static [u8],
    ) -> Result<Vec<u8>, InstallError> {
        served_to(app(Some(PUBKEY)), APPIMAGE, version, signature, artifact).0
    }

    fn refused_before_downloading(build: (&str, BundleType), signature: &str, reason: &str) {
        let (refused, downloads) =
            served_to(app(Some(PUBKEY)), build, "0.108.3", signature, ARTIFACT);
        refused_with(refused, reason);
        assert_eq!(downloads, 0);
    }

    fn refused_with(refused: Result<Vec<u8>, InstallError>, reason: &str) {
        assert!(
            matches!(&refused, Err(InstallError::Refused(message)) if message.contains(reason)),
            "{refused:?}"
        );
    }

    #[test]
    fn installs_a_release_the_pinned_key_signed_for_its_version() {
        for (build, signature) in [
            (APPIMAGE, SIGNED_FOR_0_108_3),
            (("", BundleType::Deb), DEB_SIGNED_FOR_0_108_3),
        ] {
            let (installed, _) =
                served_to(app(Some(PUBKEY)), build, "0.108.3", signature, ARTIFACT);
            assert_eq!(installed.unwrap(), ARTIFACT);
        }
    }

    #[test]
    fn refuses_an_artifact_that_is_not_the_one_signed() {
        refused_with(
            served("0.108.3", SIGNED_FOR_0_108_3, b"another payload"),
            "The signature verification failed",
        );
    }

    #[test]
    fn refuses_a_release_signed_by_another_key() {
        refused_with(
            served("0.108.3", OTHER_KEY_FOR_0_108_3, ARTIFACT),
            "created with a different key",
        );
    }

    #[test]
    fn a_build_that_pins_no_key_installs_nothing() {
        let (refused, _) = served_to(app(None), APPIMAGE, "0.108.3", SIGNED_FOR_0_108_3, ARTIFACT);
        assert!(
            matches!(&refused, Err(InstallError::Refused(message))
                if message.contains("failed verification") && !message.contains("different key")),
            "{refused:?}"
        );
    }

    #[test]
    fn refuses_an_unsigned_release() {
        refused_before_downloading(APPIMAGE, "", "is signed for no file");
    }

    #[test]
    fn refuses_an_older_release_announced_as_a_newer_version() {
        refused_before_downloading(
            APPIMAGE,
            SIGNED_FOR_0_108_1,
            "is signed for unyt_0.108.1_Unyt_default-arc_amd64_linux.AppImage, not unyt_0.108.3_",
        );
    }

    #[test]
    fn refuses_a_genuine_release_other_than_the_version_asked_for_before_downloading_it() {
        for requested in ["0.108.4", "0.108.1"] {
            let (refused, downloads) = asked_for(
                app(Some(PUBKEY)),
                APPIMAGE,
                requested,
                "0.108.3",
                SIGNED_FOR_0_108_3,
                ARTIFACT,
            );
            refused_with(
                refused,
                &format!("the manifest for v{requested} announces v0.108.3"),
            );
            assert_eq!(downloads, 0);
        }
    }

    #[test]
    fn refuses_another_installers_release_before_downloading_it() {
        refused_before_downloading(
            APPIMAGE,
            DEB_SIGNED_FOR_0_108_3,
            "is signed for unyt_0.108.3_Unyt_default-arc_amd64_linux.deb, \
             not unyt_0.108.3_Unyt_default-arc_amd64_linux.AppImage",
        );
        refused_before_downloading(
            ("", BundleType::Deb),
            SIGNED_FOR_0_108_3,
            "is signed for unyt_0.108.3_Unyt_default-arc_amd64_linux.AppImage, \
             not unyt_0.108.3_Unyt_default-arc_amd64_linux.deb",
        );
    }

    #[test]
    fn refuses_the_default_arc_release_to_a_zero_arc_build_before_downloading_it() {
        refused_before_downloading(
            ("zero", BundleType::AppImage),
            SIGNED_FOR_0_108_3,
            "is signed for unyt_0.108.3_Unyt_default-arc_amd64_linux.AppImage, \
             not unyt_0.108.3_Unyt_zero-arc_amd64_linux.AppImage",
        );
    }

    #[test]
    fn refuses_a_file_name_edited_after_signing() {
        let genuine = decode_minisig(DEB_SIGNED_FOR_0_108_3).unwrap();
        let edited = BASE64.encode(genuine.replace("linux.deb", "linux.AppImage"));
        refused_with(
            served("0.108.3", &edited, ARTIFACT),
            "The signature verification failed",
        );
    }

    #[test]
    fn refuses_a_signature_relabelled_as_legacy_mode_before_downloading_it() {
        // BLAKE2b-512 of ARTIFACT, which the relabelled signature verifies as the whole update.
        const ARTIFACT_HASH: &[u8] = &[
            0x84, 0x1a, 0x43, 0xd2, 0x1f, 0xd2, 0x28, 0x46, 0xdd, 0xd6, 0x06, 0xb8, 0x09, 0x0f,
            0x36, 0x4a, 0x26, 0x54, 0xd8, 0x9a, 0xb3, 0x0f, 0xc3, 0x74, 0xee, 0x7a, 0x04, 0x21,
            0xbe, 0x88, 0x32, 0x46, 0x99, 0xdd, 0xd8, 0x0c, 0x2f, 0x35, 0x03, 0x4b, 0x92, 0xe1,
            0x21, 0xcc, 0x42, 0x2d, 0xd1, 0x1d, 0xdd, 0xd7, 0x6a, 0x18, 0x46, 0xbe, 0xf5, 0x1f,
            0xe7, 0xd9, 0x97, 0x2c, 0xc8, 0x1d, 0xc8, 0x5f,
        ];
        let genuine = decode_minisig(SIGNED_FOR_0_108_3).unwrap();
        let mut lines: Vec<String> = genuine.lines().map(str::to_owned).collect();
        let mut signature = BASE64.decode(&lines[1]).unwrap();
        signature[..2].copy_from_slice(b"Ed");
        lines[1] = BASE64.encode(signature);
        let relabelled = BASE64.encode(lines.join("\n") + "\n");
        let (refused, downloads) = served_to(
            app(Some(PUBKEY)),
            APPIMAGE,
            "0.108.3",
            &relabelled,
            ARTIFACT_HASH,
        );
        refused_with(refused, "is signed in minisign's legacy mode");
        assert_eq!(downloads, 0);
    }

    #[test]
    fn a_build_the_release_publishes_nothing_for_fails_rather_than_being_refused() {
        let (failed, downloads) = served_to(
            app(Some(PUBKEY)),
            ("", BundleType::Rpm),
            "0.108.3",
            SIGNED_FOR_0_108_3,
            ARTIFACT,
        );
        assert!(
            matches!(&failed, Err(InstallError::Failed(message)) if message.contains("not installed from a release asset")),
            "{failed:?}"
        );
        assert_eq!(downloads, 0);
    }

    #[test]
    fn refuses_a_signature_that_names_no_version() {
        refused_with(
            served("0.108.3", SIGNED_WITHOUT_VERSION, ARTIFACT),
            "does not specify the version it was signed for",
        );
    }

    #[test]
    fn refuses_an_older_signed_release_before_downloading_it() {
        refused_with(
            served("0.108.1", SIGNED_FOR_0_108_1, ARTIFACT),
            "offers no newer release",
        );
    }

    #[test]
    fn refuses_another_lineage_or_a_prerelease_before_downloading_it() {
        for offered in ["0.109.0", "1.108.3", "0.108.3-dev.1"] {
            refused_with(
                served(offered, SIGNED_FOR_0_108_3, ARTIFACT),
                "offers no newer release",
            );
        }
    }

    #[test]
    fn a_release_without_a_manifest_fails_rather_than_being_refused() {
        let app = app(Some(PUBKEY));
        let failed = tauri::async_runtime::block_on(async {
            let (manifest, _) = serve_release("0.108.3", SIGNED_FOR_0_108_3, ARTIFACT).await;
            check_update(
                app.handle(),
                manifest.join("missing.json").unwrap(),
                Default::default(),
            )
            .await
        });
        assert!(
            matches!(&failed, Err(InstallError::Failed(message)) if message.contains("no update manifest served at")),
            "{:?}",
            failed.map(|update| update.version)
        );
    }

    #[test]
    fn offers_only_a_newer_stable_release_on_the_running_lineage() {
        let running = v(RUNNING);
        assert!(accepts_update(&running, &v("0.108.3")));
        for refused in [
            "0.108.2",
            "0.108.1",
            "0.107.9",
            "0.109.0",
            "1.108.3",
            "0.108.3-dev.1",
        ] {
            assert!(!accepts_update(&running, &v(refused)), "{refused}");
        }
    }

    #[test]
    fn the_manifest_is_the_named_releases_one_in_the_build_repo_for_this_builds_arc() {
        for repo in ["example/app", "a-1/b_2.c"] {
            let at = |arc_factor| {
                manifest_url(Some(repo), &v("0.108.3"), arc_factor)
                    .unwrap()
                    .to_string()
            };
            let release = format!("https://github.com/{repo}/releases/download/v0.108.3");
            assert_eq!(at(""), format!("{release}/updater-default-arc.json"));
            assert_eq!(at("zero"), format!("{release}/updater-zero-arc.json"));
            assert_eq!(at("0"), format!("{release}/updater-zero-arc.json"));
        }
    }

    #[test]
    fn a_build_that_names_no_release_repo_fetches_nothing() {
        assert!(matches!(
            manifest_url(None, &v("0.108.3"), ""),
            Err(InstallError::Failed(message)) if message.contains("names no release repo")
        ));
    }

    #[test]
    fn the_build_bakes_the_release_repo_it_was_built_with() {
        assert_eq!(
            crate::consts::RELEASE_REPO,
            option_env!("UNYT_RELEASE_REPO").filter(|repo| !repo.is_empty())
        );
    }

    #[test]
    fn names_the_product_as_github_renames_it_in_an_asset_name() {
        assert_eq!(release_product("Unyt"), "Unyt");
        assert_eq!(
            release_asset(
                &release_product("Unyt Dev"),
                "0.110.0",
                "",
                "linux-x86_64",
                BundleType::Deb
            ),
            Some("unyt_0.110.0_Unyt.Dev_default-arc_amd64_linux.deb".into())
        );
        assert_eq!(release_product("Unyt (Dev)"), "Unyt.Dev.");
        assert_eq!(release_product("Unyt [Dev] {1}"), "Unyt.Dev..1.");
    }

    #[test]
    fn a_two_word_product_asks_for_its_asset_under_the_name_github_publishes() {
        let product = conf(CONFIG)["productName"].as_str().unwrap().to_owned();
        assert_eq!(product, "Unyt Dev");
        let (refused, downloads) = served_to(
            app_named(&product, Some(PUBKEY)),
            APPIMAGE,
            "0.108.3",
            SIGNED_FOR_0_108_3,
            ARTIFACT,
        );
        refused_with(
            refused,
            "is signed for unyt_0.108.3_Unyt_default-arc_amd64_linux.AppImage, \
             not unyt_0.108.3_Unyt.Dev_default-arc_amd64_linux.AppImage",
        );
        assert_eq!(downloads, 0);
    }

    #[test]
    fn each_build_updates_from_the_asset_the_release_publishes_for_it() {
        let asset = |arc_factor, target, bundle| {
            release_asset("Unyt", "0.109.1", arc_factor, target, bundle)
        };
        for (target, bundle, published) in [
            ("linux-x86_64", BundleType::Deb, "amd64_linux.deb"),
            ("linux-x86_64", BundleType::AppImage, "amd64_linux.AppImage"),
            (
                "darwin-aarch64",
                BundleType::App,
                "aarch64_darwin.app.tar.gz",
            ),
            ("darwin-x86_64", BundleType::App, "x64_darwin.app.tar.gz"),
            ("windows-x86_64", BundleType::Msi, "x64_windows.msi"),
            ("windows-x86_64", BundleType::Nsis, "x64_windows.exe"),
        ] {
            assert_eq!(
                asset("", target, bundle.clone()),
                Some(format!("unyt_0.109.1_Unyt_default-arc_{published}"))
            );
            assert_eq!(
                asset("zero", target, bundle),
                Some(format!("unyt_0.109.1_Unyt_zero-arc_{published}"))
            );
        }
        assert_eq!(asset("", "linux-x86_64", BundleType::Rpm), None);
        assert_eq!(asset("", "linux-aarch64", BundleType::Deb), None);
    }
}
