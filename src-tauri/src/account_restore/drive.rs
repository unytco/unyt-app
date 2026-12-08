use std::future::Future;
use std::ops::ControlFlow;
use std::path::Path;
use std::pin::Pin;
use std::time::Duration;

use holochain::prelude::{AppStatus, DisabledAppReason};
use tokio::sync::mpsc;
use tokio::time::Instant;

use super::join_fresh::{settle as settle_join_fresh, JoinFresh, Probe};
use super::marker::{
    drop_join_fresh, finish_marker, mark_chain_returned, mark_no_genesis, read_present,
};
use super::release::{ReleaseApp, ReleaseNetwork};
use crate::account_check::verdict::Verdict;
use crate::account_check::{settle, Settled};
use crate::runtime::status::{EnvRuntimeStatus, RestoreFailure, RestoreStep, StatusSink};

const POLL: Duration = Duration::from_secs(5);
/// A conductor call still running after this fails with `install`, which offers Try
/// again. Without it, a stalled call would hold the screen with no action.
pub(super) const CONDUCTOR_LIMIT: Duration = Duration::from_secs(60);

pub trait Conductor: Sync {
    fn installed(&self) -> impl Future<Output = Result<Option<ReleaseApp>, String>> + Send;
    fn display_name(&self, app_id: &str) -> String;
    /// Reads `/v1/info`, which only an install needs.
    fn release(&self) -> impl Future<Output = Result<ReleaseNetwork, RestoreFailure>> + Send;
    fn install(&self, network: ReleaseNetwork) -> impl Future<Output = Result<(), String>> + Send;
    fn enable(&self, app: ReleaseApp) -> impl Future<Output = Result<(), String>> + Send;
    fn uninstall(&self, app: ReleaseApp) -> impl Future<Output = Result<(), String>> + Send;
    fn check(&self, app: ReleaseApp) -> impl Future<Output = Verdict> + Send;
    fn grant(&self, app: ReleaseApp) -> impl Future<Output = Result<(), String>> + Send;
}

#[derive(PartialEq)]
enum Ended {
    Granted,
    /// `Disabled(User)` with no press waiting in this run, which a press whose mark went
    /// leaves.
    Disabled,
}

#[derive(Debug, PartialEq)]
pub enum Next {
    Wait,
    Enable,
    Check,
    Fail(RestoreFailure),
}

pub fn next_step(status: &AppStatus) -> Next {
    match status {
        AppStatus::AwaitingRestore => Next::Wait,
        AppStatus::Disabled(_) => Next::Enable,
        AppStatus::Enabled => Next::Check,
        AppStatus::Unrecoverable(..) => Next::Fail(RestoreFailure::Warranted),
        AppStatus::AwaitingMemproofs => Next::Fail(RestoreFailure::Install),
    }
}

type Change<'a> = Pin<Box<dyn Future<Output = Result<(), String>> + Send + 'a>>;

/// A change with no answer in time goes on running. Until it ends, the restore reads no
/// status and starts no other change, so no second change overlaps it.
#[derive(Default)]
struct Changes<'a> {
    running: Option<(&'static str, Change<'a>)>,
}

impl<'a> Changes<'a> {
    async fn make(
        &mut self,
        name: &'static str,
        change: impl Future<Output = Result<(), String>> + Send + 'a,
    ) -> Result<(), RestoreFailure> {
        self.answer(name, change)
            .await?
            .map_err(|e| refused(name, e))
    }

    async fn answer(
        &mut self,
        name: &'static str,
        change: impl Future<Output = Result<(), String>> + Send + 'a,
    ) -> Result<Result<(), String>, RestoreFailure> {
        self.wait().await?;
        self.running = Some((name, Box::pin(change)));
        self.end().await
    }

    async fn wait(&mut self) -> Result<(), RestoreFailure> {
        let Some(&(name, _)) = self.running.as_ref() else {
            return Ok(());
        };
        match self.end().await? {
            Ok(()) => tracing::info!(target: "unyt::runtime", "a late {name} of the restore ended"),
            Err(e) => {
                tracing::error!(target: "unyt::runtime", "a late {name} of the restore failed: {e}")
            }
        }
        Ok(())
    }

    async fn end(&mut self) -> Result<Result<(), String>, RestoreFailure> {
        let Some((name, change)) = &mut self.running else {
            return Ok(Ok(()));
        };
        let name = *name;
        let ended = tokio::time::timeout(CONDUCTOR_LIMIT, change)
            .await
            .map_err(|_| {
                refused(
                    name,
                    format!("{}, and the change goes on running", no_answer()),
                )
            })?;
        self.running = None;
        Ok(ended)
    }
}

struct Progress {
    step: RestoreStep,
    awaiting_since: Option<Instant>,
    chain_returned: bool,
    network_name: Option<String>,
}

impl Progress {
    fn status(&self) -> EnvRuntimeStatus {
        EnvRuntimeStatus::Restoring {
            step: self.step,
            waiting_secs: self
                .awaiting_since
                .map_or(0, |since| since.elapsed().as_secs()),
            chain_returned: self.chain_returned,
            network_name: self.network_name.clone(),
        }
    }
}

/// After a join fresh the marker stays. The caller removes it once it forgets the network
/// metadata of the restore.
pub async fn restore(
    sink: &dyn StatusSink,
    again: &mut mpsc::Receiver<()>,
    retry: &mut mpsc::Receiver<()>,
    conductor: &impl Conductor,
    holochain_dir: &Path,
) -> Result<JoinFresh, String> {
    let marker = read_present(holochain_dir).unwrap_or_default();
    let mut progress = Progress {
        step: RestoreStep::Joining,
        awaiting_since: None,
        chain_returned: marker.chain_returned,
        network_name: None,
    };
    sink.set_status(progress.status());
    let mut changes = Changes::default();
    let mut settling = marker.join_fresh;
    loop {
        if settling {
            let settled = loop {
                match join_fresh(conductor, holochain_dir, &mut changes).await {
                    Ok(settled) => break settled,
                    Err(reason) => fail(sink, retry, reason, progress.status()).await,
                }
            };
            if settled == JoinFresh::Joined {
                return Ok(JoinFresh::Joined);
            }
            drop_join_fresh(holochain_dir)?;
        }
        let ended = drive(
            sink,
            again,
            retry,
            conductor,
            holochain_dir,
            &mut progress,
            &mut changes,
        )
        .await;
        if ended == Ended::Granted {
            break;
        }
        settling = true;
    }
    finish_marker(holochain_dir)
        .map_err(|e| format!("The restore is done, but its marker is still on disk: {e}"))?;
    Ok(JoinFresh::Restore)
}

/// Once the marker says the history came back, no join starts: an app with no genesis is
/// uninstalled and restored again. With no app and no genesis found before, nothing shows
/// that this join fresh uninstalled the app, so the restore goes on.
async fn join_fresh<'a>(
    conductor: &'a impl Conductor,
    holochain_dir: &Path,
    changes: &mut Changes<'a>,
) -> Result<JoinFresh, RestoreFailure> {
    let marker = read_present(holochain_dir).unwrap_or_default();
    let joins = !marker.chain_returned;
    let Some(app) = read_installed(conductor, changes).await? else {
        return Ok(if joins && marker.no_genesis {
            JoinFresh::Joined
        } else {
            JoinFresh::Restore
        });
    };
    let status = app.status.clone();
    let mut probe = Probing {
        conductor,
        holochain_dir,
        joins,
        app,
        changes,
    };
    let settled = settle_join_fresh(&status, &mut probe)
        .await
        .map_err(|e| refused("join fresh", e))?;
    Ok(if joins { settled } else { JoinFresh::Restore })
}

struct Probing<'c, 'a, C> {
    conductor: &'a C,
    holochain_dir: &'c Path,
    joins: bool,
    app: ReleaseApp,
    changes: &'c mut Changes<'a>,
}

impl<'a, C: Conductor> Probing<'_, 'a, C> {
    async fn answer(
        &mut self,
        name: &'static str,
        change: impl Future<Output = Result<(), String>> + Send + 'a,
    ) -> Result<(), String> {
        self.changes
            .answer(name, change)
            .await
            .map_err(|_| no_answer())?
    }
}

impl<C: Conductor> Probe for Probing<'_, '_, C> {
    async fn enable(&mut self) -> Result<(), String> {
        let enable = self.conductor.enable(self.app.clone());
        self.answer("enable", enable).await
    }

    /// The mark goes first, so the next pass reads a missing app as joined even when this
    /// uninstall gives no answer.
    async fn uninstall(&mut self) -> Result<(), String> {
        if self.joins {
            mark_no_genesis(self.holochain_dir)?;
        }
        let uninstall = self.conductor.uninstall(self.app.clone());
        self.answer("uninstall", uninstall).await
    }
}

/// `trying_again` shows once Try again is pressed, so a second failure of the same kind is
/// a change of status that the screen receives.
pub async fn fail(
    sink: &dyn StatusSink,
    retry: &mut mpsc::Receiver<()>,
    reason: RestoreFailure,
    trying_again: EnvRuntimeStatus,
) {
    while retry.try_recv().is_ok() {}
    sink.set_status(EnvRuntimeStatus::RestoreFailed { reason });
    retry.recv().await;
    sink.set_status(trying_again);
}

/// Shows `unreachable` until Try again gets an answer from the auth server, then the screen
/// of that answer, or the error of a conductor that did not start again.
pub async fn until_admitted<F: Future<Output = Result<EnvRuntimeStatus, String>>>(
    sink: &dyn StatusSink,
    retry: &mut mpsc::Receiver<()>,
    trying_again: EnvRuntimeStatus,
    mut answer: impl FnMut() -> F,
) {
    loop {
        fail(
            sink,
            retry,
            RestoreFailure::Unreachable,
            trying_again.clone(),
        )
        .await;
        let status = match answer().await {
            Ok(EnvRuntimeStatus::RestoreFailed { .. }) => continue,
            Ok(status) => status,
            Err(e) => EnvRuntimeStatus::ConductorError(e),
        };
        return sink.set_status(status);
    }
}

async fn drive<'a>(
    sink: &dyn StatusSink,
    again: &mut mpsc::Receiver<()>,
    retry: &mut mpsc::Receiver<()>,
    conductor: &'a impl Conductor,
    holochain_dir: &Path,
    progress: &mut Progress,
    changes: &mut Changes<'a>,
) -> Ended {
    let mut pending = None;
    loop {
        if let Some(reason) = pending.take() {
            fail(sink, retry, reason, progress.status()).await;
            if let Err(reason) = start_again(conductor, changes).await {
                pending = Some(reason);
                continue;
            }
        }
        match round(sink, again, conductor, holochain_dir, progress, changes).await {
            Ok(ControlFlow::Break(ended)) => return ended,
            Ok(ControlFlow::Continue(())) => tokio::time::sleep(POLL).await,
            Err(reason) => pending = Some(reason),
        }
    }
}

async fn round<'a>(
    sink: &dyn StatusSink,
    again: &mut mpsc::Receiver<()>,
    conductor: &'a impl Conductor,
    holochain_dir: &Path,
    progress: &mut Progress,
    changes: &mut Changes<'a>,
) -> Result<ControlFlow<Ended>, RestoreFailure> {
    let Some(app) = read_installed(conductor, changes).await? else {
        progress.awaiting_since = None;
        progress.step = RestoreStep::Joining;
        sink.set_status(progress.status());
        let network = conductor.release().await?;
        progress.network_name = Some(network.name.clone());
        changes.make("install", conductor.install(network)).await?;
        return Ok(ControlFlow::Continue(()));
    };
    progress
        .network_name
        .get_or_insert_with(|| conductor.display_name(&app.installed_app_id));
    if app.status == AppStatus::Disabled(DisabledAppReason::User) {
        let pressed = read_present(holochain_dir).is_some_and(|marker| marker.join_fresh);
        return Ok(if pressed {
            ControlFlow::Continue(())
        } else {
            ControlFlow::Break(Ended::Disabled)
        });
    }
    let next = next_step(&app.status);
    if matches!(next, Next::Enable | Next::Check) && !note_chain_returned(holochain_dir, progress)?
    {
        return Ok(ControlFlow::Continue(()));
    }
    if next != Next::Wait {
        progress.awaiting_since = None;
    }
    match next {
        Next::Wait => {
            progress.step = RestoreStep::Downloading;
            progress.awaiting_since.get_or_insert_with(Instant::now);
        }
        Next::Enable => {
            progress.step = RestoreStep::Checking;
            sink.set_status(progress.status());
            changes
                .make("enable", conductor.enable(app.clone()))
                .await?;
            return check_and_grant(sink, again, conductor, app, progress, changes).await;
        }
        Next::Check => {
            return check_and_grant(sink, again, conductor, app, progress, changes).await;
        }
        Next::Fail(reason) => return Err(reason),
    }
    sink.set_status(progress.status());
    Ok(ControlFlow::Continue(()))
}

/// The marker notes it before anything else runs, since a join fresh after the chain
/// returned starts a second chain. `Disabled(User)` does not show a chain, so only its
/// enable notes it.
fn note_chain_returned(
    holochain_dir: &Path,
    progress: &mut Progress,
) -> Result<bool, RestoreFailure> {
    if !progress.chain_returned {
        progress.chain_returned = mark_chain_returned(holochain_dir)
            .map_err(|e| refused("note of the returned chain", e))?;
    }
    Ok(progress.chain_returned)
}

/// A behind network is uninstalled, so the next round restores it again.
async fn check_and_grant<'a>(
    sink: &dyn StatusSink,
    again: &mut mpsc::Receiver<()>,
    conductor: &'a impl Conductor,
    app: ReleaseApp,
    progress: &mut Progress,
    changes: &mut Changes<'a>,
) -> Result<ControlFlow<Ended>, RestoreFailure> {
    progress.step = RestoreStep::Checking;
    match settle(sink, again, &progress.status(), || {
        conductor.check(app.clone())
    })
    .await
    {
        Settled::InStep => {
            changes.make("grant", conductor.grant(app)).await?;
            Ok(ControlFlow::Break(Ended::Granted))
        }
        Settled::Behind => {
            changes.make("uninstall", conductor.uninstall(app)).await?;
            progress.step = RestoreStep::Joining;
            Ok(ControlFlow::Continue(()))
        }
    }
}

/// Try again uninstalls a network that waits for a membrane proof, so the next round
/// installs it with restore again.
async fn start_again<'a>(
    conductor: &'a impl Conductor,
    changes: &mut Changes<'a>,
) -> Result<(), RestoreFailure> {
    let installed = read_installed(conductor, changes).await?;
    if let Some(app) = installed.filter(|app| app.status == AppStatus::AwaitingMemproofs) {
        changes.make("uninstall", conductor.uninstall(app)).await?;
    }
    Ok(())
}

async fn read_installed(
    conductor: &impl Conductor,
    changes: &mut Changes<'_>,
) -> Result<Option<ReleaseApp>, RestoreFailure> {
    changes.wait().await?;
    tokio::time::timeout(CONDUCTOR_LIMIT, conductor.installed())
        .await
        .unwrap_or_else(|_| Err(no_answer()))
        .map_err(|e| refused("read of the app status", e))
}

fn refused(what: &str, e: String) -> RestoreFailure {
    tracing::error!(target: "unyt::runtime", "the {what} of the restore failed: {e}");
    RestoreFailure::Install
}

fn no_answer() -> String {
    format!("no answer in {} s", CONDUCTOR_LIMIT.as_secs())
}

#[cfg(test)]
mod tests {
    use super::super::marker::{
        chain_returned, mark_join_fresh, marker_path, read_marker, write_marker, RestoreMarker,
    };
    use super::super::release::tests::{alliance, app_info, info};
    use super::super::release::{release_app, release_network};
    use super::*;
    use crate::consts::APP_ID_PREFIX;
    use crate::runtime::status::CheckState;
    use holochain::prelude::{
        AgentPubKey, AppManifest, CellId, DisabledAppReason, DnaHash, Timestamp,
        UnrecoverableCellReason, WarrantSummary,
    };
    use std::collections::VecDeque;
    use std::path::PathBuf;
    use std::sync::Mutex;

    fn warranted(cell: CellId) -> AppStatus {
        let agent = cell.agent_pubkey().clone();
        let warrant = WarrantSummary {
            author: agent.clone(),
            warrantee: agent,
            timestamp: Timestamp::now(),
        };
        AppStatus::Unrecoverable(
            cell,
            UnrecoverableCellReason::ChainForkWarrant(warrant.into()),
        )
    }

    #[test]
    fn each_app_status_has_its_next_step() {
        let cell = CellId::new(
            DnaHash::from_raw_32(vec![1; 32]),
            AgentPubKey::from_raw_32(vec![2; 32]),
        );
        assert_eq!(next_step(&AppStatus::AwaitingRestore), Next::Wait);
        assert_eq!(
            next_step(&AppStatus::Disabled(DisabledAppReason::NeverStarted)),
            Next::Enable
        );
        assert_eq!(next_step(&AppStatus::Enabled), Next::Check);
        assert_eq!(
            next_step(&warranted(cell)),
            Next::Fail(RestoreFailure::Warranted)
        );
        assert_eq!(
            next_step(&AppStatus::AwaitingMemproofs),
            Next::Fail(RestoreFailure::Install)
        );
    }

    enum Install {
        /// The restore ends after this many status reads.
        Restores(usize),
        Memproofs,
        /// The install ends this long after it starts, and the network waits for a
        /// membrane proof.
        MemproofsAfter(Duration),
    }

    struct Fake {
        holochain_dir: PathBuf,
        releases: Mutex<VecDeque<RestoreFailure>>,
        /// The id and the recorded name of the release app, while `app` holds its status.
        installed_as: Mutex<(String, String)>,
        app: Mutex<Option<AppStatus>>,
        downloads: Mutex<usize>,
        installs: Mutex<VecDeque<Install>>,
        verdicts: Mutex<VecDeque<Verdict>>,
        /// Refusals of the next enables, which then change nothing.
        enables: Mutex<VecDeque<String>>,
        /// Refusals of the next uninstalls, which Holochain can give after the app is gone.
        uninstalls: Mutex<VecDeque<String>>,
        /// Every enable fails with no genesis until the app is uninstalled.
        without_genesis: Mutex<bool>,
        calls: Mutex<Vec<&'static str>>,
        late: Mutex<Option<Instant>>,
        overlaps: Mutex<Vec<&'static str>>,
        chain_returned_at_grant: Mutex<Option<bool>>,
    }

    impl Fake {
        fn new(holochain_dir: &Path, installs: Vec<Install>, verdicts: Vec<Verdict>) -> Self {
            write_marker(holochain_dir, &RestoreMarker::default()).unwrap();
            Self {
                holochain_dir: holochain_dir.to_path_buf(),
                releases: Mutex::new(VecDeque::new()),
                installed_as: Mutex::new((String::new(), String::new())),
                app: Mutex::new(None),
                downloads: Mutex::new(0),
                installs: Mutex::new(installs.into()),
                verdicts: Mutex::new(verdicts.into()),
                enables: Mutex::new(VecDeque::new()),
                uninstalls: Mutex::new(VecDeque::new()),
                without_genesis: Mutex::new(false),
                calls: Mutex::new(Vec::new()),
                late: Mutex::new(None),
                overlaps: Mutex::new(Vec::new()),
                chain_returned_at_grant: Mutex::new(None),
            }
        }

        fn call(&self, name: &'static str) {
            self.reach(name);
            self.calls.lock().unwrap().push(name);
        }

        /// A late install ends on time whether or not the restore still waits for it.
        fn reach(&self, name: &'static str) {
            let mut late = self.late.lock().unwrap();
            match late.take() {
                Some(end) if Instant::now() >= end => {
                    *self.app.lock().unwrap() = Some(AppStatus::AwaitingMemproofs);
                }
                Some(running) => {
                    *late = Some(running);
                    self.overlaps.lock().unwrap().push(name);
                }
                None => {}
            }
        }
    }

    fn network() -> ReleaseNetwork {
        release_network(&info("seed-alpha"), &alliance(), "1.0").unwrap()
    }

    impl Conductor for Fake {
        /// Lists another network of ours first, which this app's bundle does not make.
        async fn installed(&self) -> Result<Option<ReleaseApp>, String> {
            self.reach("status");
            let mut app = self.app.lock().unwrap();
            let mut left = self.downloads.lock().unwrap();
            *left = left.saturating_sub(1);
            if *left == 0 && *app == Some(AppStatus::AwaitingRestore) {
                *app = Some(AppStatus::Disabled(DisabledAppReason::NeverStarted));
            }
            let network = network();
            let other = DnaHash::from_raw_32(vec![9; 32]);
            let mut apps = vec![app_info(
                &format!("{APP_ID_PREFIX}-other-1.0"),
                &network,
                other,
                AppStatus::Enabled,
            )];
            apps.extend(app.clone().map(|status| {
                let app_id = &self.installed_as.lock().unwrap().0;
                app_info(app_id, &network, network.dna_hash.clone(), status)
            }));
            Ok(release_app(&apps, &alliance()))
        }

        fn display_name(&self, _: &str) -> String {
            self.installed_as.lock().unwrap().1.clone()
        }

        async fn release(&self) -> Result<ReleaseNetwork, RestoreFailure> {
            self.call("release");
            match self.releases.lock().unwrap().pop_front() {
                Some(reason) => Err(reason),
                None => Ok(network()),
            }
        }

        async fn install(&self, network: ReleaseNetwork) -> Result<(), String> {
            self.call("install");
            *self.installed_as.lock().unwrap() = (network.installed_app_id, network.name);
            let install = self.installs.lock().unwrap().pop_front();
            let status = match install.unwrap_or(Install::Restores(1)) {
                Install::Restores(reads) => {
                    *self.downloads.lock().unwrap() = reads;
                    AppStatus::AwaitingRestore
                }
                Install::Memproofs => AppStatus::AwaitingMemproofs,
                Install::MemproofsAfter(after) => {
                    let end = Instant::now() + after;
                    *self.late.lock().unwrap() = Some(end);
                    tokio::time::sleep_until(end).await;
                    self.reach("install ends");
                    return Ok(());
                }
            };
            *self.app.lock().unwrap() = Some(status);
            Ok(())
        }

        async fn enable(&self, _: ReleaseApp) -> Result<(), String> {
            self.call("enable");
            if let Some(refusal) = self.enables.lock().unwrap().pop_front() {
                return Err(refusal);
            }
            if *self.without_genesis.lock().unwrap() {
                return Err(NO_GENESIS.to_string());
            }
            *self.app.lock().unwrap() = Some(AppStatus::Enabled);
            Ok(())
        }

        async fn uninstall(&self, _: ReleaseApp) -> Result<(), String> {
            self.call("uninstall");
            *self.app.lock().unwrap() = None;
            *self.without_genesis.lock().unwrap() = false;
            self.uninstalls
                .lock()
                .unwrap()
                .pop_front()
                .map_or(Ok(()), Err)
        }

        async fn check(&self, _: ReleaseApp) -> Verdict {
            self.call("check");
            self.verdicts
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or(Verdict::InStep)
        }

        async fn grant(&self, _: ReleaseApp) -> Result<(), String> {
            self.call("grant");
            *self.chain_returned_at_grant.lock().unwrap() =
                Some(chain_returned(&self.holochain_dir));
            Ok(())
        }
    }

    /// Presses Try again on each failure.
    struct Screen {
        shown: Mutex<Vec<EnvRuntimeStatus>>,
        retry: mpsc::Sender<()>,
    }

    impl StatusSink for Screen {
        fn set_status(&self, status: EnvRuntimeStatus) {
            if matches!(status, EnvRuntimeStatus::RestoreFailed { .. }) {
                let _ = self.retry.try_send(());
            }
            self.shown.lock().unwrap().push(status);
        }
    }

    async fn run(fake: &Fake) -> Vec<EnvRuntimeStatus> {
        let (ended, shown) = ended(fake, std::future::pending()).await.unwrap();
        assert_eq!(ended, JoinFresh::Restore);
        assert!(!marker_path(&fake.holochain_dir).exists());
        shown
    }

    /// The restore, or `None` if `besides` ends first.
    async fn ended(
        fake: &Fake,
        besides: impl Future<Output = ()>,
    ) -> Option<(JoinFresh, Vec<EnvRuntimeStatus>)> {
        let (retry_tx, mut retry) = mpsc::channel(1);
        let (_again_tx, mut again) = mpsc::channel(1);
        let screen = Screen {
            shown: Mutex::new(Vec::new()),
            retry: retry_tx,
        };
        let restore = restore(&screen, &mut again, &mut retry, fake, &fake.holochain_dir);
        let ended = tokio::select! {
            ended = restore => ended.unwrap(),
            () = besides => return None,
        };
        Some((ended, screen.shown.into_inner().unwrap()))
    }

    const NO_GENESIS: &str = "InternalError(\"Conductor returned an error while using a \
        ConductorApi: InternalCellError(CellWithoutGenesis(CellId(...)))\")";

    fn joining_fresh(fake: Fake, app: Option<AppStatus>) -> Fake {
        let join_fresh = RestoreMarker {
            join_fresh: true,
            ..RestoreMarker::default()
        };
        write_marker(&fake.holochain_dir, &join_fresh).unwrap();
        *fake.app.lock().unwrap() = app;
        fake
    }

    #[tokio::test(start_paused = true)]
    async fn a_join_fresh_with_no_chain_here_uninstalls_only_the_waiting_app() {
        for refused in [false, true] {
            let dir = tempfile::tempdir().unwrap();
            let fake = joining_fresh(
                Fake::new(dir.path(), Vec::new(), Vec::new()),
                Some(AppStatus::Disabled(DisabledAppReason::User)),
            );
            fake.enables
                .lock()
                .unwrap()
                .push_back(NO_GENESIS.to_string());
            if refused {
                fake.uninstalls
                    .lock()
                    .unwrap()
                    .push_back("database is locked".to_string());
            }

            let (ended, shown) = ended(&fake, std::future::pending()).await.unwrap();

            assert_eq!(ended, JoinFresh::Joined, "refused: {refused}");
            assert_eq!(*fake.calls.lock().unwrap(), ["enable", "uninstall"]);
            assert_eq!(failures(&shown).len(), usize::from(refused));
            assert_eq!(
                read_marker(dir.path()),
                Ok(Some(RestoreMarker {
                    join_fresh: true,
                    no_genesis: true,
                    ..RestoreMarker::default()
                }))
            );
        }
    }

    /// The enable of the probe fails on the first cell with no genesis, so it shows that no
    /// chain is here only while the app has one cell.
    #[test]
    fn the_app_has_the_one_cell_that_the_probe_of_a_join_fresh_enables() {
        let manifest: AppManifest =
            yaml_serde::from_str(include_str!("../../../workdir/happ.yaml")).unwrap();
        assert_eq!(manifest.app_roles().len(), 1);
    }

    /// The restore set its status before the restart, the restore wrote the chain but not
    /// its status, the press did not disable the app, or no probe of this join fresh
    /// uninstalled the missing app. Each keeps what is here and opens the restored account.
    #[tokio::test(start_paused = true)]
    async fn a_join_fresh_keeps_any_chain_here_and_the_restore_opens_it() {
        let cases = [
            (
                Some(AppStatus::Disabled(DisabledAppReason::NeverStarted)),
                &["enable", "check", "grant"][..],
            ),
            (
                Some(AppStatus::Disabled(DisabledAppReason::User)),
                &["enable", "check", "grant"],
            ),
            (
                Some(AppStatus::AwaitingRestore),
                &["enable", "check", "grant"],
            ),
            (None, &["release", "install", "enable", "check", "grant"]),
        ];
        for (app, calls) in cases {
            let dir = tempfile::tempdir().unwrap();
            let fake = joining_fresh(Fake::new(dir.path(), Vec::new(), Vec::new()), app.clone());
            *fake.downloads.lock().unwrap() = 2;

            run(&fake).await;

            assert_eq!(*fake.calls.lock().unwrap(), calls, "{app:?}");
            assert_eq!(*fake.chain_returned_at_grant.lock().unwrap(), Some(true));
        }
    }

    #[tokio::test(start_paused = true)]
    async fn an_enable_that_fails_otherwise_keeps_the_app_until_try_again() {
        let dir = tempfile::tempdir().unwrap();
        let fake = joining_fresh(
            Fake::new(dir.path(), Vec::new(), Vec::new()),
            Some(AppStatus::Disabled(DisabledAppReason::User)),
        );
        fake.enables
            .lock()
            .unwrap()
            .push_back("database is locked".to_string());

        let shown = run(&fake).await;

        assert_eq!(failures(&shown), [RestoreFailure::Install]);
        assert_eq!(
            *fake.calls.lock().unwrap(),
            ["enable", "enable", "check", "grant"]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_join_fresh_pressed_in_this_run_stops_every_change_until_the_restart() {
        for reason in [DisabledAppReason::NeverStarted, DisabledAppReason::User] {
            let dir = tempfile::tempdir().unwrap();
            let fake = Fake::new(dir.path(), vec![Install::Restores(usize::MAX)], Vec::new());
            let press = async {
                tokio::time::sleep(Duration::from_secs(7)).await;
                mark_join_fresh(dir.path()).unwrap();
                *fake.app.lock().unwrap() = Some(AppStatus::Disabled(reason.clone()));
                tokio::time::sleep(Duration::from_secs(3600)).await;
            };

            assert!(ended(&fake, press).await.is_none());

            assert_eq!(*fake.calls.lock().unwrap(), ["release", "install"]);
            assert_eq!(
                read_marker(dir.path()),
                Ok(Some(RestoreMarker {
                    join_fresh: true,
                    ..RestoreMarker::default()
                }))
            );
        }
    }

    /// A press whose mark went leaves `Disabled(User)` and no join fresh in the marker.
    #[tokio::test(start_paused = true)]
    async fn a_press_whose_mark_went_settles_as_a_join_fresh_with_no_loop() {
        let cases = [
            (false, true, JoinFresh::Joined, &["enable", "uninstall"][..]),
            (
                false,
                false,
                JoinFresh::Restore,
                &["enable", "check", "grant"],
            ),
            (
                true,
                true,
                JoinFresh::Restore,
                &[
                    "enable",
                    "uninstall",
                    "release",
                    "install",
                    "enable",
                    "check",
                    "grant",
                ],
            ),
        ];
        for (chain_returned, without_genesis, settled, calls) in cases {
            let dir = tempfile::tempdir().unwrap();
            let fake = Fake::new(dir.path(), Vec::new(), Vec::new());
            let marker = RestoreMarker {
                chain_returned,
                ..RestoreMarker::default()
            };
            write_marker(dir.path(), &marker).unwrap();
            *fake.app.lock().unwrap() = Some(AppStatus::Disabled(DisabledAppReason::User));
            *fake.without_genesis.lock().unwrap() = without_genesis;

            let (ended, shown) = ended(&fake, std::future::pending()).await.unwrap();

            assert_eq!(ended, settled, "chain_returned: {chain_returned}");
            assert_eq!(*fake.calls.lock().unwrap(), calls);
            assert_eq!(failures(&shown), []);
        }
    }

    fn failures(shown: &[EnvRuntimeStatus]) -> Vec<RestoreFailure> {
        shown
            .iter()
            .filter_map(|status| match status {
                EnvRuntimeStatus::RestoreFailed { reason } => Some(*reason),
                _ => None,
            })
            .collect()
    }

    fn restoring(
        step: RestoreStep,
        waiting_secs: u64,
        chain_returned: bool,
        network_name: Option<&str>,
    ) -> EnvRuntimeStatus {
        EnvRuntimeStatus::Restoring {
            step,
            waiting_secs,
            chain_returned,
            network_name: network_name.map(str::to_string),
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_network_behind_after_its_restore_is_restored_again_then_granted() {
        let dir = tempfile::tempdir().unwrap();
        let fake = Fake::new(
            dir.path(),
            vec![Install::Restores(3), Install::Restores(2)],
            vec![Verdict::NotSettled, Verdict::Behind, Verdict::InStep],
        );

        let shown = run(&fake).await;

        assert_eq!(
            *fake.calls.lock().unwrap(),
            [
                "release",
                "install",
                "enable",
                "check",
                "check",
                "uninstall",
                "release",
                "install",
                "enable",
                "check",
                "grant"
            ]
        );
        assert_eq!(*fake.chain_returned_at_grant.lock().unwrap(), Some(true));
        let name = Some("Alpha Net");
        for status in [
            restoring(RestoreStep::Downloading, 0, false, name),
            restoring(RestoreStep::Downloading, 5, false, name),
            restoring(RestoreStep::Checking, 0, true, name),
            restoring(RestoreStep::Joining, 0, true, name),
            restoring(RestoreStep::Downloading, 0, true, name),
        ] {
            assert!(shown.contains(&status), "{status:?} shows");
        }
        assert!(shown.contains(&EnvRuntimeStatus::AccountCheck {
            state: CheckState::BehindAfterRestore,
            next_attempt_in_secs: Some(30),
        }));
    }

    #[tokio::test]
    async fn try_again_before_admission_ends_at_an_answer_or_at_the_conductor_error() {
        let joining = restoring(RestoreStep::Joining, 0, false, None);
        let unreachable = EnvRuntimeStatus::RestoreFailed {
            reason: RestoreFailure::Unreachable,
        };
        let cases = [
            (
                vec![Ok(unreachable.clone()), Ok(EnvRuntimeStatus::LairReady)],
                EnvRuntimeStatus::LairReady,
            ),
            (
                vec![Err("restart failed".to_string())],
                EnvRuntimeStatus::ConductorError("restart failed".into()),
            ),
        ];
        for (answers, last) in cases {
            let tries = answers.len();
            let answers = Mutex::new(VecDeque::from(answers));
            let (retry_tx, mut retry) = mpsc::channel(1);
            let screen = Screen {
                shown: Mutex::new(Vec::new()),
                retry: retry_tx,
            };

            until_admitted(&screen, &mut retry, joining.clone(), || {
                let next = answers.lock().unwrap().pop_front().unwrap();
                async move { next }
            })
            .await;

            let mut expected: Vec<_> = [unreachable.clone(), joining.clone()]
                .into_iter()
                .cycle()
                .take(2 * tries)
                .collect();
            expected.push(last);
            assert_eq!(screen.shown.into_inner().unwrap(), expected);
        }
    }

    #[tokio::test(start_paused = true)]
    async fn try_again_reads_v1_info_again_until_the_release_network_installs() {
        let dir = tempfile::tempdir().unwrap();
        let fake = Fake::new(dir.path(), Vec::new(), Vec::new());
        *fake.releases.lock().unwrap() =
            VecDeque::from([RestoreFailure::Unreachable, RestoreFailure::Install]);

        let mut shown = run(&fake).await;
        shown.dedup();

        let joining = restoring(RestoreStep::Joining, 0, false, None);
        let failed = |reason| EnvRuntimeStatus::RestoreFailed { reason };
        assert_eq!(
            shown[..5],
            [
                joining.clone(),
                failed(RestoreFailure::Unreachable),
                joining.clone(),
                failed(RestoreFailure::Install),
                joining
            ]
        );
        assert_eq!(
            *fake.calls.lock().unwrap(),
            ["release", "release", "release", "install", "enable", "check", "grant"]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_changed_network_name_installs_no_second_app() {
        let dir = tempfile::tempdir().unwrap();
        let fake = Fake::new(dir.path(), Vec::new(), Vec::new());
        *fake.installed_as.lock().unwrap() = (
            format!("{APP_ID_PREFIX}-old-name-1.0"),
            "Old Name".to_string(),
        );
        *fake.app.lock().unwrap() = Some(AppStatus::AwaitingRestore);
        *fake.downloads.lock().unwrap() = 2;

        let shown = run(&fake).await;

        assert_eq!(*fake.calls.lock().unwrap(), ["enable", "check", "grant"]);
        let downloading = restoring(RestoreStep::Downloading, 0, false, Some("Old Name"));
        assert!(shown.contains(&downloading));
    }

    #[tokio::test(start_paused = true)]
    async fn try_again_waits_for_a_change_that_gave_no_answer_then_goes_on_from_where_it_ended() {
        let dir = tempfile::tempdir().unwrap();
        let fake = Fake::new(
            dir.path(),
            vec![
                Install::MemproofsAfter(Duration::from_secs(150)),
                Install::Memproofs,
                Install::Restores(1),
            ],
            Vec::new(),
        );

        let shown = run(&fake).await;

        assert_eq!(*fake.overlaps.lock().unwrap(), Vec::<&str>::new());
        assert_eq!(failures(&shown), [RestoreFailure::Install; 3]);
        assert_eq!(
            *fake.calls.lock().unwrap(),
            [
                "release",
                "install",
                "uninstall",
                "release",
                "install",
                "uninstall",
                "release",
                "install",
                "enable",
                "check",
                "grant"
            ]
        );
    }
}
