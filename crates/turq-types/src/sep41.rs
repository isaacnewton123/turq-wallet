//! Canonical SEP-41 token method classifications and argument-index mappings.

/// Returns `true` for SEP-41 methods that move, approve, or burn token value.
#[must_use]
pub fn is_sep41_value_moving_method(method: &str) -> bool {
    matches!(
        method,
        "transfer" | "transfer_muxed" | "transfer_from" | "approve" | "burn" | "burn_from"
    )
}

/// Returns the argument index carrying the `i128` token amount for known SEP-41 and vault methods.
#[must_use]
pub fn sep41_amount_arg_index(method: &str) -> Option<usize> {
    match method {
        "transfer" | "transfer_muxed" | "approve" | "deposit" | "burn_from" => Some(2),
        "transfer_from" => Some(3),
        "burn" => Some(1),
        _ => None,
    }
}

/// Returns the argument index carrying the recipient/spender address for known SEP-41 methods.
#[must_use]
pub fn sep41_recipient_arg_index(method: &str) -> Option<usize> {
    match method {
        "transfer" | "transfer_muxed" | "approve" => Some(1),
        "transfer_from" => Some(2),
        _ => None,
    }
}
