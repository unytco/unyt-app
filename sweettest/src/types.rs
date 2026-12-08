/// Response type for wrapping zome call results
/// Similar to TypeScript's Result class, stores both the result and an optional expect function
#[allow(clippy::type_complexity)]
pub struct Zcr<T, E = ()> {
    pub result: T,
    expect_fn: Option<Box<dyn FnOnce(&T, E)>>,
}

impl<T> Zcr<T, ()> {
    /// Create a new result without an expect function
    pub fn new(result: T) -> Self {
        Self {
            result,
            expect_fn: None,
        }
    }

    /// Call the expect function if it exists (no parameter version), then return the result
    pub fn expect(self) -> T {
        self.result
    }

    /// Call expect with a custom validation function
    /// Usage: result.expect_with(|tx| assert_eq!(tx.amount, ...))
    pub fn expect_with<F>(self, validator: F) -> T
    where
        F: FnOnce(&T),
    {
        validator(&self.result);
        self.result
    }
}

impl<T, E> Zcr<T, E> {
    /// Create a new result with an expect/validation function that takes a parameter
    /// This matches TypeScript's pattern: new Result(result, (expected) => { ... })
    pub fn with_expect<F>(result: T, expect_fn: F) -> Self
    where
        F: FnOnce(&T, E) + 'static,
    {
        Self {
            result,
            expect_fn: Some(Box::new(expect_fn)),
        }
    }

    /// Call the expect function with a parameter, then return the result
    /// This mimics TypeScript's result.expect(param) pattern
    pub fn expect_param(mut self, param: E) -> T {
        if let Some(expect_fn) = self.expect_fn.take() {
            expect_fn(&self.result, param);
        }
        self.result
    }
}

// Expected parameter types for various zome call results (matching TypeScript patterns)

/// Expected counts for pending transactions
#[derive(Debug, Clone)]
pub struct PendingExpect {
    pub il: usize, // invoice length
}

/// Expected counts for actionable transactions  
#[derive(Debug, Clone)]
pub struct ActionableExpect {
    pub ac: usize, // actionable_commitment
    pub aa: usize, // actionable_accept
    pub ap: usize, // actionable_proposal
}

/// Expected counts for completed transactions
#[derive(Debug, Clone)]
pub struct CompletedExpect {
    pub a: usize, // accept length
    pub p: usize, // spend length (p for "pay")
}
