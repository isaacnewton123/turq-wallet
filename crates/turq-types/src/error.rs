//! Error types for `turq-types`.

use thiserror::Error;

/// Errors produced when parsing or validating shared Turq domain types.
#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum TypesError {
    /// Invalid Stellar StrKey address or unexpected StrKey version byte.
    #[error("invalid Stellar {expected} StrKey address: {address}")]
    InvalidAddress {
        /// Expected StrKey kind (`G...`, `C...`, or `G.../C...`).
        expected: &'static str,
        /// Rejected input string.
        address: String,
    },

    /// Failed to parse a base-10 stroop integer or 7-decimal Stellar unit string.
    #[error("invalid stroop amount: {0}")]
    InvalidStroopAmount(String),

    /// Checked integer arithmetic overflowed `i128`.
    #[error("stroop arithmetic overflow")]
    ArithmeticOverflow,
}
