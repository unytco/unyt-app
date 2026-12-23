pub mod calls;
pub mod verdict;

use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock};
use std::time::Duration;

use holochain::conductor::api::{AppInfo, AppRequest, AppResponse};
use holochain::prelude::{AppStatus, CellId, ExternIO, InstalledAppId, ZomeCallParams};
use tauri::{AppHandle, Manager};
use tauri_plugin_holochain::Runtime;
use tokio::sync::{mpsc, Mutex, MutexGuard};
use tokio::time::Instant;

use crate::runtime::status::{CheckState, EnvRuntimeStatus, EnvStatusManager, StatusSink};
// calls.rs reads super::zome_types, which sweettest points at the DNA's own types.
use crate::zome_types;
use calls::{network_verdict, FirstSeqs, ZomeCaller};
use verdict::{worst, Verdict};

const CHECKING_LIMIT: Duration = Duration::from_secs(30);
const RETRY_PAUSE: Duration = Duration::from_secs(5);
const NEXT_ATTEMPT_SECS: u32 = 30;

static PASSED: AtomicBool = AtomicBool::new(false);

/// Presses of one button that its waiting loop has not taken yet. One press is enough.
pub struct Presses {
    tx: mpsc::Sender<()>,
    rx: Mutex<mpsc::Receiver<()>>,
}

impl Presses {
    pub fn new() -> Self {
        let (tx, rx) = mpsc::channel(1);
        Self {
            tx,
            rx: Mutex::new(rx),
        }
    }

    pub fn press(&self) {
        let _ = self.tx.try_send(());
    }

    pub async fn take(&self) -> MutexGuard<'_, mpsc::Receiver<()>> {
        self.rx.lock().await
    }
}

/// Check again and Try again now.
pub static AGAIN: LazyLock<Presses> = LazyLock::new(Presses::new);

/// Gossip moves the local sequence number of a device whose arc holds the agent, so a
/// start compares with the first read of the run.
static FIRST_SEQS_OF_RUN: LazyLock<FirstSeqs> = LazyLock::new(FirstSeqs::default);

pub fn passed() -> bool {
    PASSED.load(Ordering::SeqCst)
}

pub fn mark_passed() {
    PASSED.store(true, Ordering::SeqCst);
}

#[tauri::command]
pub fn check_account_again() {
    AGAIN.press();
}

/// The first screen after unlock. A restore in progress runs first, and `Ready` waits for
/// a pass of the old-copy check in this run.
pub async fn first_screen(app_handle: &AppHandle) -> Result<EnvRuntimeStatus, String> {
    let state = app_handle.state::<Arc<EnvStatusManager>>();
    let sink: &EnvStatusManager = state.inner();
    let mut again = AGAIN.take().await;
    crate::account_restore::continue_restore(app_handle, sink, &mut again).await?;
    let status = crate::joining::resolve_first_screen(app_handle).await?;
    if !passed() {
        let runtime = crate::utils::holochain::try_runtime(app_handle)?;
        let apps = crate::joining::retrying("list_apps", || async {
            runtime.list_apps().await.map_err(|e| e.to_string())
        })
        .await?;
        let networks: Vec<_> = apps
            .iter()
            .filter(|app| {
                app.status == AppStatus::Enabled
                    && app.installed_app_id.starts_with(crate::APP_ID_PREFIX)
            })
            .filter_map(|app| RuntimeCaller::for_network(&runtime, app))
            .collect();
        pass(sink, &mut again, &networks, &FIRST_SEQS_OF_RUN).await;
    }
    Ok(status)
}

/// The check of a start. Only a proven old copy or a fork blocks it, and a start that
/// cannot decide in 30 s opens.
async fn pass(
    sink: &dyn StatusSink,
    again: &mut mpsc::Receiver<()>,
    networks: &[(impl ZomeCaller, CellId)],
    first_seqs: &FirstSeqs,
) {
    if networks.is_empty() {
        return mark_passed();
    }
    loop {
        sink.set_status(account_check(CheckState::Checking, None));
        while again.try_recv().is_ok() {}
        let verdicts = decided(networks, first_seqs).await;
        let proven_behind = verdicts.contains(&Verdict::Behind);
        match worst(verdicts) {
            Verdict::InStep => break,
            Verdict::Behind => return stay_behind(sink).await,
            Verdict::Conflict => {
                sink.set_status(account_check(CheckState::Conflict, None));
                again.recv().await;
                if proven_behind {
                    return stay_behind(sink).await;
                }
            }
            undecided => {
                tracing::warn!(target: "unyt::runtime", "the old-copy check gave {undecided:?} for 30 s, so this device opens");
                break;
            }
        }
    }
    mark_passed();
}

async fn stay_behind(sink: &dyn StatusSink) {
    tracing::warn!(target: "unyt::runtime", "this device holds an old copy of the account, so it stays closed");
    sink.set_status(account_check(CheckState::Behind, None));
    std::future::pending().await
}

async fn decided(networks: &[(impl ZomeCaller, CellId)], first_seqs: &FirstSeqs) -> Vec<Verdict> {
    let deadline = Instant::now() + CHECKING_LIMIT;
    loop {
        let verdicts = verdicts(networks, first_seqs, Some(deadline)).await;
        if !matches!(
            worst(verdicts.iter().copied()),
            Verdict::Unreachable | Verdict::NotSettled
        ) {
            return verdicts;
        }
        tokio::time::sleep_until(deadline.min(Instant::now() + RETRY_PAUSE)).await;
        if Instant::now() >= deadline {
            return verdicts;
        }
    }
}

/// A network that still runs at `deadline` gives `NotSettled`, so it does not count.
async fn verdicts(
    networks: &[(impl ZomeCaller, CellId)],
    first_seqs: &FirstSeqs,
    deadline: Option<Instant>,
) -> Vec<Verdict> {
    let verdicts = futures::future::join_all(networks.iter().map(|(caller, cell_id)| async move {
        let verdict = network_verdict(caller, cell_id, first_seqs);
        let verdict = match deadline {
            Some(deadline) => tokio::time::timeout_at(deadline, verdict).await,
            None => Ok(verdict.await),
        };
        match verdict {
            Ok(Ok(verdict)) => verdict,
            Ok(Err(e)) => {
                tracing::warn!(target: "unyt::runtime", "the old-copy check of {cell_id} got no answer: {e}");
                Verdict::Unreachable
            }
            Err(_) => Verdict::NotSettled,
        }
    }))
    .await;
    tracing::info!(target: "unyt::runtime", "old-copy check: {verdicts:?}");
    verdicts
}

pub async fn attempt(networks: &[(impl ZomeCaller, CellId)], first_seqs: &FirstSeqs) -> Verdict {
    worst(verdicts(networks, first_seqs, None).await)
}

#[derive(Debug, PartialEq)]
pub enum Settled {
    InStep,
    Behind,
}

fn account_check(state: CheckState, next_attempt_in_secs: Option<u32>) -> EnvRuntimeStatus {
    EnvRuntimeStatus::AccountCheck {
        state,
        next_attempt_in_secs,
    }
}

/// The check after a restore.
pub async fn settle<F: Future<Output = Verdict>>(
    sink: &dyn StatusSink,
    again: &mut mpsc::Receiver<()>,
    checking: &EnvRuntimeStatus,
    mut attempt: impl FnMut() -> F,
) -> Settled {
    loop {
        sink.set_status(checking.clone());
        while again.try_recv().is_ok() {}
        match checking_phase(&mut attempt).await {
            Verdict::InStep => return Settled::InStep,
            Verdict::Behind => {
                count_down(sink, again, CheckState::BehindAfterRestore).await;
                return Settled::Behind;
            }
            Verdict::Conflict => {
                sink.set_status(account_check(CheckState::Conflict, None));
                again.recv().await;
            }
            Verdict::Unreachable => count_down(sink, again, CheckState::Unreachable).await,
            Verdict::NotSettled => tokio::time::sleep(RETRY_PAUSE).await,
        }
    }
}

async fn checking_phase<F: Future<Output = Verdict>>(attempt: &mut impl FnMut() -> F) -> Verdict {
    let deadline = Instant::now() + CHECKING_LIMIT;
    loop {
        let verdict = tokio::time::timeout_at(deadline, attempt())
            .await
            .unwrap_or(Verdict::Unreachable);
        if verdict != Verdict::Unreachable || Instant::now() + RETRY_PAUSE >= deadline {
            return verdict;
        }
        tokio::time::sleep(RETRY_PAUSE).await;
    }
}

async fn count_down(sink: &dyn StatusSink, again: &mut mpsc::Receiver<()>, state: CheckState) {
    for secs in (1..=NEXT_ATTEMPT_SECS).rev() {
        sink.set_status(account_check(state, Some(secs)));
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_secs(1)) => {}
            _ = again.recv() => return,
        }
    }
}

pub struct RuntimeCaller {
    runtime: Runtime,
    app_id: InstalledAppId,
}

impl RuntimeCaller {
    pub fn new(runtime: Runtime, app_id: InstalledAppId) -> Self {
        Self { runtime, app_id }
    }

    pub fn for_network(runtime: &Runtime, app: &AppInfo) -> Option<(Self, CellId)> {
        let cell_id = crate::joining::alliance_cell(app)?.cell_id.clone();
        let caller = Self::new(runtime.clone(), app.installed_app_id.clone());
        Some((caller, cell_id))
    }
}

impl ZomeCaller for RuntimeCaller {
    async fn call(&self, params: ZomeCallParams) -> Result<ExternIO, String> {
        let signed = self
            .runtime
            .sign_zome_call(params)
            .await
            .map_err(|e| e.to_string())?;
        let request = AppRequest::CallZome(Box::new(signed));
        match self
            .runtime
            .handle_app_request(self.app_id.clone(), request)
            .await
            .map_err(|e| e.to_string())?
        {
            AppResponse::ZomeCalled(output) => Ok(*output),
            other => Err(format!("{other:?}")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::status::{RestoreFailure, RestoreStep};
    use crate::zome_types::{AgentSlice, ChainStanding, UnitMap};
    use holochain::prelude::*;
    use std::collections::VecDeque;
    use std::sync::Mutex as StdMutex;

    fn head(action_seq: u32) -> ChainHead {
        ChainHead {
            action_seq,
            hash: ActionHash::from_raw_36(vec![action_seq as u8; 36]),
        }
    }

    fn cell() -> CellId {
        CellId::new(
            DnaHash::from_raw_36(vec![1; 36]),
            AgentPubKey::from_raw_36(vec![2; 36]),
        )
    }

    fn other_cell() -> CellId {
        CellId::new(
            DnaHash::from_raw_36(vec![3; 36]),
            cell().agent_pubkey().clone(),
        )
    }

    fn record_by(author: &AgentPubKey, action_seq: u32) -> Details {
        let action = Action {
            header: ActionHeader {
                author: author.clone(),
                timestamp: Timestamp::from_micros(0),
                action_seq,
                prev_action: Some(ActionHash::from_raw_36(vec![0; 36])),
            },
            data: ActionData::InitZomesComplete(InitZomesCompleteData {}),
        };
        let signed = SignedActionHashed::with_presigned(
            ActionHashed::from_content_sync(action),
            Signature([0; 64]),
        );
        Details::Record(RecordDetails {
            record: Record::new(signed, RecordEntry::NA),
            validation_status: ValidationStatus::Valid,
            deletes: vec![],
            updates: vec![],
        })
    }

    struct Answers {
        local_seq: Option<u32>,
        standing: Result<ChainStatus, String>,
        from_network: Option<Details>,
        held_here: Option<Details>,
        delay: Duration,
    }

    impl Answers {
        fn new(local_seq: Option<u32>, standing: Result<ChainStatus, String>) -> Self {
            Self {
                local_seq,
                standing,
                from_network: None,
                held_here: None,
                delay: Duration::ZERO,
            }
        }
    }

    fn caught_up(from_network: Option<Details>) -> Answers {
        Answers {
            from_network,
            ..Answers::new(Some(5), Ok(ChainStatus::Valid(head(5))))
        }
    }

    #[derive(Debug, serde::Deserialize)]
    struct GetInput {
        hash: AnyDhtHash,
        option: GetOptions,
    }

    /// The first two calls wait for each other, so they finish only when they run together.
    struct FakeCaller {
        answers: StdMutex<Answers>,
        calls: StdMutex<Vec<ZomeCallParams>>,
        together: tokio::sync::Barrier,
    }

    impl FakeCaller {
        fn new(answers: Answers) -> Self {
            Self {
                answers: StdMutex::new(answers),
                calls: StdMutex::new(Vec::new()),
                together: tokio::sync::Barrier::new(2),
            }
        }

        fn calls(&self) -> Vec<(String, Option<GetInput>)> {
            let calls = self.calls.lock().unwrap();
            let read = |call: &ZomeCallParams| {
                (call.fn_name.0 == "hdk_get_details").then(|| call.payload.decode().unwrap())
            };
            calls
                .iter()
                .map(|call| (call.fn_name.0.clone(), read(call)))
                .collect()
        }

        fn attempts(&self) -> usize {
            let calls = self.calls.lock().unwrap();
            calls
                .iter()
                .filter(|call| call.fn_name.0 == "get_agent_summary")
                .count()
        }
    }

    impl ZomeCaller for FakeCaller {
        async fn call(&self, params: ZomeCallParams) -> Result<ExternIO, String> {
            self.calls.lock().unwrap().push(params.clone());
            if params.fn_name.0 != "hdk_get_details" {
                self.together.wait().await;
            }
            if params.fn_name.0 != "get_agent_summary" {
                let delay = self.answers.lock().unwrap().delay;
                tokio::time::sleep(delay).await;
            }
            let answers = self.answers.lock().unwrap();
            let output = match params.fn_name.0.as_str() {
                "get_agent_summary" => ExternIO::encode(AgentSlice {
                    action_seq: answers.local_seq,
                    is_warranted: false,
                    is_chain_closed: false,
                    balance: UnitMap::default(),
                }),
                "get_chain_standing" => ExternIO::encode(ChainStanding {
                    status: answers.standing.clone()?,
                    warrants: vec![],
                    rejected: vec![],
                }),
                _ => {
                    let input: GetInput = params.payload.decode().unwrap();
                    if input.option == GetOptions::network() {
                        ExternIO::encode(&answers.from_network)
                    } else {
                        ExternIO::encode(&answers.held_here)
                    }
                }
            };
            Ok(output.unwrap())
        }
    }

    /// Each row of the verdict table, read against a first local sequence number of 3.
    fn rows() -> Vec<(&'static str, Answers, Verdict, Option<GetOptions>)> {
        use Verdict::*;
        let agent = cell().agent_pubkey().clone();
        let valid = |seq| Ok(ChainStatus::Valid(head(seq)));
        let fork = ChainStatus::Forked(ChainFork {
            fork_seq: 3,
            first_action: head(3).hash,
            second_action: ActionHash::from_raw_36(vec![9; 36]),
        });
        let network = Some(GetOptions::network());
        let local = Some(GetOptions::local());
        vec![
            ("1", Answers::new(None, valid(3)), Conflict, None),
            (
                "1 offline",
                Answers::new(None, Err("no peer".into())),
                Conflict,
                None,
            ),
            (
                "1 empty",
                Answers::new(None, Ok(ChainStatus::Empty)),
                Conflict,
                None,
            ),
            (
                "1 no answer",
                Answers {
                    delay: Duration::from_secs(60),
                    ..Answers::new(None, valid(3))
                },
                Conflict,
                None,
            ),
            (
                "2",
                Answers::new(Some(3), Err("no peer".into())),
                Unreachable,
                None,
            ),
            (
                "3",
                Answers::new(Some(3), Ok(ChainStatus::Empty)),
                Unreachable,
                None,
            ),
            ("4 forked", Answers::new(Some(3), Ok(fork)), Conflict, None),
            (
                "4 invalid",
                Answers::new(Some(3), Ok(ChainStatus::Invalid(head(3)))),
                Conflict,
                None,
            ),
            (
                "5",
                caught_up(Some(record_by(&agent, 5))),
                Behind,
                network.clone(),
            ),
            (
                "5 closed",
                Answers {
                    from_network: Some(record_by(&agent, 4)),
                    ..Answers::new(Some(3), Ok(ChainStatus::Closed(head(4))))
                },
                Behind,
                network.clone(),
            ),
            (
                "6 another agent",
                caught_up(Some(record_by(&AgentPubKey::from_raw_36(vec![8; 36]), 5))),
                NotSettled,
                network.clone(),
            ),
            ("6 no record", caught_up(None), NotSettled, network.clone()),
            (
                "6 not above",
                caught_up(Some(record_by(&agent, 3))),
                NotSettled,
                network,
            ),
            (
                "7",
                Answers::new(Some(3), valid(3)),
                NotSettled,
                local.clone(),
            ),
            (
                "8",
                Answers {
                    held_here: Some(record_by(&agent, 3)),
                    ..Answers::new(Some(3), valid(3))
                },
                InStep,
                local,
            ),
        ]
    }

    async fn verdict_of(answers: Answers) -> (Verdict, FakeCaller) {
        let first_seqs = FirstSeqs::default();
        first_seqs.keep(&cell(), Some(3));
        let networks = [(FakeCaller::new(answers), cell())];
        let verdict = tokio::time::timeout(Duration::from_secs(5), attempt(&networks, &first_seqs))
            .await
            .expect("the first two calls run together, and row 1 does not wait for the network");
        let [(caller, _)] = networks;
        (verdict, caller)
    }

    #[tokio::test]
    async fn each_row_of_the_verdict_table_gives_its_verdict() {
        for (row, answers, expected, _) in rows() {
            assert_eq!(verdict_of(answers).await.0, expected, "row {row}");
        }
    }

    #[tokio::test]
    async fn only_rows_5_and_6_read_the_head_from_the_network_and_only_rows_7_and_8_here() {
        for (row, answers, _, read) in rows() {
            let head = match &answers.standing {
                Ok(ChainStatus::Valid(head) | ChainStatus::Closed(head)) => Some(head.hash.clone()),
                _ => None,
            };
            let calls = verdict_of(answers).await.1.calls();
            let names: Vec<_> = calls.iter().map(|(name, _)| name.as_str()).collect();
            let expected = ["get_agent_summary", "get_chain_standing", "hdk_get_details"];
            assert_eq!(
                names,
                expected[..2 + usize::from(read.is_some())],
                "row {row}"
            );
            if let Some(option) = read {
                let input = calls[2].1.as_ref().unwrap();
                assert_eq!(input.option, option, "row {row}");
                assert_eq!(input.hash, AnyDhtHash::from(head.unwrap()), "row {row}");
            }
        }
    }

    #[test]
    fn the_worst_verdict_of_several_networks_wins() {
        use Verdict::*;
        assert_eq!(worst([]), InStep);
        assert_eq!(worst([InStep, NotSettled, InStep]), NotSettled);
        assert_eq!(worst([NotSettled, Unreachable, InStep]), Unreachable);
        assert_eq!(worst([Unreachable, Behind, NotSettled]), Behind);
        assert_eq!(worst([Behind, Conflict, Unreachable]), Conflict);
    }

    #[tokio::test]
    async fn every_call_is_the_agent_on_its_own_cell_with_no_capability_secret() {
        for (_, answers, _, _) in rows() {
            let caller = verdict_of(answers).await.1;
            for call in caller.calls.lock().unwrap().iter() {
                assert_eq!(&call.provenance, cell().agent_pubkey());
                assert_eq!(call.cell_id, cell());
                assert_eq!(call.zome_name.0.as_ref(), "transactor");
                assert_eq!(call.cap_secret, None);
            }
        }
    }

    struct SilentCaller;

    impl ZomeCaller for SilentCaller {
        async fn call(&self, _: ZomeCallParams) -> Result<ExternIO, String> {
            std::future::pending().await
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_call_with_no_answer_in_20_s_is_row_2() {
        let start = Instant::now();
        assert!(
            network_verdict(&SilentCaller, &cell(), &FirstSeqs::default())
                .await
                .is_err()
        );
        assert_eq!(start.elapsed(), Duration::from_secs(20));
    }

    struct Screen {
        start: Instant,
        shown: StdMutex<Vec<(u64, EnvRuntimeStatus)>>,
    }

    impl Screen {
        fn new() -> Arc<Self> {
            Arc::new(Self {
                start: Instant::now(),
                shown: StdMutex::new(Vec::new()),
            })
        }

        fn shown(&self) -> Vec<(u64, EnvRuntimeStatus)> {
            self.shown.lock().unwrap().clone()
        }
    }

    impl StatusSink for Screen {
        fn set_status(&self, status: EnvRuntimeStatus) {
            let secs = self.start.elapsed().as_secs();
            self.shown.lock().unwrap().push((secs, status));
        }
    }

    /// Gives the scripted verdicts in order, then `InStep`, and records the whole seconds
    /// elapsed at each attempt.
    fn scripted(
        start: Instant,
        verdicts: impl IntoIterator<Item = Verdict>,
    ) -> (
        Arc<StdMutex<Vec<u64>>>,
        impl FnMut() -> std::future::Ready<Verdict>,
    ) {
        let attempts = Arc::new(StdMutex::new(Vec::new()));
        let kept = attempts.clone();
        let mut verdicts: VecDeque<_> = verdicts.into_iter().collect();
        (attempts, move || {
            kept.lock().unwrap().push(start.elapsed().as_secs());
            std::future::ready(verdicts.pop_front().unwrap_or(Verdict::InStep))
        })
    }

    fn checking() -> EnvRuntimeStatus {
        account_check(CheckState::Checking, None)
    }

    #[tokio::test(start_paused = true)]
    async fn an_unreachable_network_is_tried_for_30_s_then_counts_down_from_30() {
        let screen = Screen::new();
        let (_tx, mut rx) = mpsc::channel(1);
        let (attempts, attempt) = scripted(screen.start, [Verdict::Unreachable; 7]);

        let settled = settle(&*screen, &mut rx, &checking(), attempt).await;

        assert_eq!(settled, Settled::InStep);
        assert_eq!(*attempts.lock().unwrap(), [0, 5, 10, 15, 20, 25, 55, 60]);
        let shown = screen.shown();
        assert_eq!(shown[0], (0, checking()));
        let countdown = account_check(CheckState::Unreachable, Some(30));
        assert_eq!(shown[1], (25, countdown));
        assert_eq!(
            shown[2],
            (26, account_check(CheckState::Unreachable, Some(29)))
        );
        assert_eq!(
            shown[30],
            (54, account_check(CheckState::Unreachable, Some(1)))
        );
        assert_eq!(shown[31], (55, checking()));
    }

    #[tokio::test(start_paused = true)]
    async fn not_settled_tries_again_5_s_after_each_attempt_ends_with_no_limit_and_stays_checking()
    {
        let screen = Screen::new();
        let (_tx, mut rx) = mpsc::channel(1);
        let (attempts, mut verdicts) = scripted(screen.start, [Verdict::NotSettled; 12]);
        let attempt = || {
            let verdict = verdicts();
            async move {
                tokio::time::sleep(Duration::from_secs(1)).await;
                verdict.await
            }
        };

        let settled = settle(&*screen, &mut rx, &checking(), attempt).await;

        assert_eq!(settled, Settled::InStep);
        let every_6_s: Vec<u64> = (0..13).map(|n| n * 6).collect();
        assert_eq!(*attempts.lock().unwrap(), every_6_s);
        assert!(screen.shown().iter().all(|(_, shown)| *shown == checking()));
    }

    #[tokio::test(start_paused = true)]
    async fn a_start_keeps_the_first_read_also_when_the_rest_of_that_attempt_fails() {
        let screen = Screen::new();
        let (_tx, mut rx) = mpsc::channel(1);
        let networks = [(
            FakeCaller::new(Answers::new(Some(3), Err("no peer".into()))),
            cell(),
        )];
        let gossip_catches_up = async {
            tokio::time::sleep(Duration::from_secs(1)).await;
            *networks[0].0.answers.lock().unwrap() =
                caught_up(Some(record_by(cell().agent_pubkey(), 5)));
            tokio::time::sleep(Duration::from_secs(60)).await;
        };

        let first_seqs = FirstSeqs::default();
        tokio::select! {
            _ = pass(&*screen, &mut rx, &networks, &first_seqs) => {
                panic!("an old copy passed")
            }
            _ = gossip_catches_up => {}
        }

        assert_eq!(
            screen.shown().last().unwrap(),
            &(5, account_check(CheckState::Behind, None))
        );
    }

    /// Unreachable, not settled, and an attempt that would prove behind at 32 s.
    #[tokio::test(start_paused = true)]
    async fn a_start_that_cannot_decide_in_30_s_opens_as_in_step() {
        let slow = |secs, answers| Answers {
            delay: Duration::from_secs(secs),
            ..answers
        };
        let cases = [
            (slow(3, Answers::new(Some(3), Err("no peer".into()))), 4),
            (
                slow(3, Answers::new(Some(3), Ok(ChainStatus::Valid(head(3))))),
                3,
            ),
            (
                slow(16, caught_up(Some(record_by(cell().agent_pubkey(), 5)))),
                1,
            ),
        ];
        for (answers, attempts) in cases {
            let screen = Screen::new();
            let (_tx, mut rx) = mpsc::channel(1);
            let networks = [(FakeCaller::new(answers), cell())];
            let first_seqs = FirstSeqs::default();
            first_seqs.keep(&cell(), Some(3));

            pass(&*screen, &mut rx, &networks, &first_seqs).await;

            assert_eq!(screen.start.elapsed(), Duration::from_secs(30));
            assert_eq!(screen.shown(), [(0, checking())]);
            assert_eq!(networks[0].0.attempts(), attempts);
        }
    }

    #[tokio::test(start_paused = true)]
    async fn behind_at_a_start_is_final_and_the_next_start_checks_again() {
        let still_running = Answers {
            delay: Duration::from_secs(16),
            ..Answers::new(Some(3), Ok(ChainStatus::Valid(head(3))))
        };
        let networks = [
            (
                FakeCaller::new(caught_up(Some(record_by(cell().agent_pubkey(), 5)))),
                cell(),
            ),
            (FakeCaller::new(still_running), other_cell()),
        ];
        let first_seqs = FirstSeqs::default();
        first_seqs.keep(&cell(), Some(3));
        let screen = Screen::new();
        let (tx, mut rx) = mpsc::channel(1);
        let check_again = async {
            tokio::time::sleep(Duration::from_secs(35)).await;
            tx.try_send(()).unwrap();
            tokio::time::sleep(Duration::from_secs(100)).await;
        };

        tokio::select! {
            _ = pass(&*screen, &mut rx, &networks, &first_seqs) => {
                panic!("an old copy passed")
            }
            _ = check_again => {}
        }

        let behind = account_check(CheckState::Behind, None);
        assert_eq!(screen.shown(), [(0, checking()), (30, behind)]);
        let made: usize = networks.iter().map(|(caller, _)| caller.attempts()).sum();
        assert_eq!(made, 2);

        let in_step = Answers {
            held_here: Some(record_by(cell().agent_pubkey(), 3)),
            ..Answers::new(Some(3), Ok(ChainStatus::Valid(head(3))))
        };
        let next_start = [(FakeCaller::new(in_step), cell())];
        let screen = Screen::new();

        let first_seqs = FirstSeqs::default();
        let next = pass(&*screen, &mut rx, &next_start, &first_seqs);
        tokio::time::timeout(Duration::from_secs(60), next)
            .await
            .expect("the next start opens");

        assert_eq!(screen.shown(), [(0, checking())]);
        assert_eq!(next_start[0].0.attempts(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn a_behind_that_shows_as_a_conflict_blocks_after_check_again() {
        let screen = Screen::new();
        let (tx, mut rx) = mpsc::channel(1);
        let first_seqs = FirstSeqs::default();
        first_seqs.keep(&cell(), Some(3));
        let invalid = Answers::new(Some(3), Ok(ChainStatus::Invalid(head(3))));
        let networks = [
            (
                FakeCaller::new(caught_up(Some(record_by(cell().agent_pubkey(), 5)))),
                cell(),
            ),
            (FakeCaller::new(invalid), other_cell()),
        ];
        let check_again = async {
            tokio::time::sleep(Duration::from_secs(10)).await;
            tx.try_send(()).unwrap();
            tokio::time::sleep(Duration::from_secs(100)).await;
        };

        tokio::select! {
            _ = pass(&*screen, &mut rx, &networks, &first_seqs) => {
                panic!("an old copy passed")
            }
            _ = check_again => {}
        }

        let shown = |state| account_check(state, None);
        assert_eq!(
            screen.shown(),
            [
                (0, checking()),
                (0, shown(CheckState::Conflict)),
                (10, shown(CheckState::Behind))
            ]
        );
        let made: usize = networks.iter().map(|(caller, _)| caller.attempts()).sum();
        assert_eq!(made, 2);
    }

    #[tokio::test(start_paused = true)]
    async fn check_again_on_a_conflict_at_a_start_runs_a_new_start_check() {
        let screen = Screen::new();
        let (tx, mut rx) = mpsc::channel(1);
        let invalid = Answers::new(Some(3), Ok(ChainStatus::Invalid(head(3))));
        let networks = [(FakeCaller::new(invalid), cell())];
        let check_again = async {
            tokio::time::sleep(Duration::from_secs(10)).await;
            assert_eq!(
                networks[0].0.attempts(),
                1,
                "conflict waits for check again"
            );
            *networks[0].0.answers.lock().unwrap() =
                Answers::new(Some(3), Ok(ChainStatus::Valid(head(3))));
            tx.try_send(()).unwrap();
            std::future::pending::<()>().await
        };

        let first_seqs = FirstSeqs::default();
        tokio::select! {
            _ = pass(&*screen, &mut rx, &networks, &first_seqs) => {}
            _ = check_again => {}
        }

        assert_eq!(screen.start.elapsed(), Duration::from_secs(40));
        let conflict = account_check(CheckState::Conflict, None);
        assert_eq!(
            screen.shown(),
            [(0, checking()), (0, conflict), (10, checking())]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn an_attempt_that_never_answers_ends_the_checking_phase_at_30_s() {
        let screen = Screen::new();
        let (_tx, mut rx) = mpsc::channel(1);
        let mut first = true;
        let attempt = move || {
            let hang = std::mem::take(&mut first);
            async move {
                if hang {
                    std::future::pending::<()>().await;
                }
                Verdict::InStep
            }
        };

        settle(&*screen, &mut rx, &checking(), attempt).await;

        let countdown = account_check(CheckState::Unreachable, Some(30));
        assert_eq!(screen.shown()[1], (30, countdown));
    }

    #[tokio::test(start_paused = true)]
    async fn check_account_again_starts_an_attempt_at_once() {
        let screen = Screen::new();
        let (tx, mut rx) = mpsc::channel(1);
        let verdicts = [Verdict::Unreachable; 6]
            .into_iter()
            .chain([Verdict::Conflict]);
        let (attempts, attempt) = scripted(screen.start, verdicts);
        let shown = screen.clone();
        let check =
            tokio::spawn(async move { settle(&*shown, &mut rx, &checking(), attempt).await });

        tokio::time::sleep(Duration::from_millis(40_500)).await;
        tx.try_send(()).unwrap();
        tokio::time::sleep(Duration::from_secs(100)).await;
        assert_eq!(
            screen.shown().last().unwrap(),
            &(40, account_check(CheckState::Conflict, None)),
            "conflict waits for check again"
        );
        tx.try_send(()).unwrap();

        assert_eq!(check.await.unwrap(), Settled::InStep);
        assert_eq!(*attempts.lock().unwrap(), [0, 5, 10, 15, 20, 25, 40, 140]);
    }

    #[tokio::test(start_paused = true)]
    async fn behind_after_a_restore_counts_down_and_hands_the_network_back() {
        let screen = Screen::new();
        let (_tx, mut rx) = mpsc::channel(1);
        let (_, attempt) = scripted(screen.start, [Verdict::Behind]);

        let settled = settle(&*screen, &mut rx, &checking(), attempt).await;

        assert_eq!(settled, Settled::Behind);
        let shown = screen.shown();
        let countdown = account_check(CheckState::BehindAfterRestore, Some(30));
        assert_eq!(shown[1], (0, countdown));
        assert_eq!(shown.len(), 31);
    }

    #[tokio::test]
    async fn with_no_enabled_network_the_check_passes_at_once() {
        let screen = Screen::new();
        let (_tx, mut rx) = mpsc::channel(1);
        let none: &[(SilentCaller, CellId)] = &[];
        pass(&*screen, &mut rx, none, &FirstSeqs::default()).await;
        assert!(passed());
        assert!(screen.shown().is_empty());
    }

    #[test]
    fn the_new_statuses_keep_the_status_and_data_form() {
        let check = account_check(CheckState::BehindAfterRestore, Some(30));
        assert_eq!(
            serde_json::to_value(check).unwrap(),
            serde_json::json!({
                "status": "AccountCheck",
                "data": { "state": "behind_after_restore", "next_attempt_in_secs": 30 },
            })
        );
        let restoring = EnvRuntimeStatus::Restoring {
            step: RestoreStep::Downloading,
            waiting_secs: 125,
            chain_returned: false,
            network_name: Some("Alpha Net".into()),
        };
        assert_eq!(
            serde_json::to_value(restoring).unwrap(),
            serde_json::json!({
                "status": "Restoring",
                "data": {
                    "step": "downloading",
                    "waiting_secs": 125,
                    "chain_returned": false,
                    "network_name": "Alpha Net",
                },
            })
        );
        let failed = EnvRuntimeStatus::RestoreFailed {
            reason: RestoreFailure::Unreachable,
        };
        assert_eq!(
            serde_json::to_value(failed).unwrap(),
            serde_json::json!({
                "status": "RestoreFailed",
                "data": { "reason": "unreachable" },
            })
        );
    }
}
