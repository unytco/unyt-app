/// The UI picks its line by `kind`. `message` is for the log.
#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(tag = "kind", content = "message", rename_all = "snake_case")]
pub enum CommandError {
    /// Another folder can fix it.
    Write(String),
    /// No folder fixes it: the account key or the keystore does not read.
    Keystore(String),
    NotAdmitted(String),
    Unreachable(String),
    Blocked(String),
    HistoryReturned(String),
    Failed(String),
}

impl From<String> for CommandError {
    fn from(message: String) -> Self {
        Self::Failed(message)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_ui_receives_a_kind_and_a_message() {
        assert_eq!(
            serde_json::to_value(CommandError::NotAdmitted("pending".into())).unwrap(),
            serde_json::json!({ "kind": "not_admitted", "message": "pending" })
        );
    }
}
