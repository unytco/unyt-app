//! Running a test network whose definitions tile time.
//!
//! Only one definition is in force at a time: a replacement starts exactly where
//! the one it replaces ends. Two things follow for a test, and they are the same
//! two a live network lives with.
//!
//! New terms arrive at the next boundary, never at the moment they are written.
//! A test that measures new terms calls [`await_terms`] after writing them.
//!
//! A network must be written to before its window ends or it freezes. Every
//! spend after a window ends is refused, and a replacement of the same length
//! restarts the network only within one window of the lapse. A live network
//! rotates on its cadence for this reason; a test calls [`keep_network_alive`]
//! once per phase for the same reason, and `TestEnv::await_consistency` calls it
//! too, rate limited, on a network that opted into a short window: see the note
//! there, since it is a write the test did not ask for.
//!
//! **The two cannot both be free, and here is the trade this module takes.** A
//! write is placed at the *newest* definition's expiry, so a replacement left
//! sitting there pushes the next write a window further out and that crossing
//! then costs two windows instead of one. Leaving the network unwritten instead
//! avoids that, but a scenario's window only advances when the scenario writes,
//! so its **tail after the last configuration change is one long unwritten
//! stretch**, and the window would have to be sized over the whole test rather
//! than over the gap between two writes. The only thing that would give both is
//! letting a replacement take a pending definition's window, which puts two
//! definitions in one window and is the hole this whole rule closes.
//!
//! So: keep the network alive. A keep-alive in a tail costs nothing, because the
//! scenario never writes again and there is no crossing behind it to push out.
//! Where one does precede a crossing it costs a second window, which is bounded,
//! visible and slow rather than a freeze, which is none of those.

use crate::unyt_agent::UnytAgent;
use crate::zome_call_trait::TransactorZomeCalls;
use anyhow::{bail, Result};
use holochain::core::ActionHash;
use rave_engine::types::ext_types::InitializeGlobalDefinition;
use rave_engine::types::{GlobalDefinition, GlobalDefinitionExt};
use std::time::Duration;

/// The window a test network's definitions get, balancing the two costs of the
/// rule against each other. A change of terms waits out the window in force, and
/// out a second one when a replacement is already waiting, so short is cheap; a
/// stretch that outruns its window freezes the network, so short is dangerous.
/// One value for the whole suite: per scenario guesses are what a slower machine
/// turns into a flaky suite.
pub const TEST_WINDOW: Duration = Duration::from_secs(180);

/// How long [`await_terms`] waits for a boundary before failing. Comfortably
/// over one window, so a slow machine does not read as a broken rule.
const BOUNDARY_TIMEOUT: Duration = TEST_WINDOW.saturating_mul(4);
const BOUNDARY_POLL: Duration = Duration::from_millis(500);

/// Writes the newest definition again, unchanged, so the network still has one
/// when the window in force ends. Call it once at the start of a phase: the
/// replacement is pending until the boundary and then takes over, which costs
/// the phase nothing and changes no terms.
///
/// Does nothing when a successor already exists. A write is placed at the
/// *newest* definition's expiry, so writing one behind a definition that is
/// already pending queues a second window rather than keeping this one alive,
/// and everything waiting for a boundary then waits for two.
pub async fn keep_network_alive(progenitor: &UnytAgent) -> Result<()> {
    // A network with no definition at all has none to keep alive: the migration
    // scenarios reach here between installing a successor and writing its first.
    let Some(newest) = latest(progenitor).await? else {
        return Ok(());
    };
    let in_force = progenitor.get_current_global_definition().await?.result;
    if newest.id != in_force.id {
        return Ok(());
    }
    progenitor
        .initialize_global_definition(InitializeGlobalDefinition {
            global_definition: GlobalDefinition::from(newest),
            new_unit_definitions: vec![],
            migration: None,
        })
        .await?
        .expect();
    Ok(())
}

/// `None` on a network with no definition yet, told apart from a failed read by
/// the extern's wire message.
async fn latest(progenitor: &UnytAgent) -> Result<Option<GlobalDefinitionExt>> {
    match progenitor.get_latest_global_definition().await {
        Ok(latest) => Ok(Some(latest.result)),
        Err(e) if format!("{e:?}").contains("No Global Definition found") => Ok(None),
        Err(e) => Err(e),
    }
}

/// The definition in force for `agent` now, which a RAVE has to name. One
/// read earlier and held stops being in force at its window's end.
pub async fn definition_in_force(agent: &impl TransactorZomeCalls) -> Result<ActionHash> {
    Ok(agent
        .get_current_global_definition()
        .await?
        .result
        .id
        .into())
}

/// Waits until what is pending has taken effect: the definition in force starts
/// where the newest one does. Polls the network rather than sleeping a span, and
/// fails with what it saw rather than hanging.
pub async fn await_terms(progenitor: &UnytAgent) -> Result<()> {
    let pending = progenitor
        .get_latest_global_definition()
        .await?
        .result
        .lane_def
        .effective_start_date;
    let deadline = tokio::time::Instant::now() + BOUNDARY_TIMEOUT;
    let mut last;
    loop {
        match progenitor.get_current_global_definition().await {
            Ok(current) => {
                let in_force = current.result;
                if in_force.lane_def.effective_start_date >= pending {
                    // The boundary has just passed and the network has no
                    // successor again. Give it one here, so a stretch that never
                    // pauses for consistency cannot run past the next window.
                    return keep_network_alive(progenitor).await;
                }
                last = format!(
                    "the definition in force runs to {:?}",
                    in_force.lane_def.expiration_date
                );
            }
            Err(e) => last = format!("{e:?}"),
        }
        if tokio::time::Instant::now() >= deadline {
            bail!(
                "waited {BOUNDARY_TIMEOUT:?} for the terms starting {pending:?} to take effect \
                 and they never did: {last}. Either a stretch outran its window, so the network \
                 froze, or the window is longer than this wait"
            );
        }
        tokio::time::sleep(BOUNDARY_POLL).await;
    }
}

/// [`await_terms`] for a lane, whose boundaries are its own: waits until
/// `replacement`, written behind the version of its lane in force, has taken
/// over.
pub async fn await_lane_terms(progenitor: &UnytAgent, replacement: &ActionHash) -> Result<()> {
    let deadline = tokio::time::Instant::now() + BOUNDARY_TIMEOUT;
    loop {
        let in_force = progenitor
            .get_lane_definitions_in_force(vec![replacement.clone()])
            .await?
            .result;
        if in_force == [replacement.clone()] {
            return Ok(());
        }
        if tokio::time::Instant::now() >= deadline {
            bail!(
                "waited {BOUNDARY_TIMEOUT:?} for lane definition {replacement:?} to take effect \
                 and it never did: the version in force is {in_force:?}"
            );
        }
        tokio::time::sleep(BOUNDARY_POLL).await;
    }
}
