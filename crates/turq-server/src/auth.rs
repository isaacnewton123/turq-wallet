//! Replay-protected ML-DSA-65 browser-to-server administrative proof verification.

use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine;
use http::{HeaderMap, Method, Uri};
use turq_crypto::{
    verify_admin_proof, ADMIN_PROOF_MAX_SKEW_SECS, ML_DSA_65_PK_LEN, ML_DSA_65_SIG_LEN,
};
use turq_types::validate_c_address;

use crate::{db::TurqDb, error::AppError};

/// HTTP header carrying the owner's `C...` Smart Account address.
pub const HEADER_ADDRESS: &str = "x-turq-address";
/// HTTP header carrying the Unix epoch timestamp (seconds).
pub const HEADER_TIMESTAMP: &str = "x-turq-timestamp";
/// HTTP header carrying the single-use random proof nonce.
pub const HEADER_NONCE: &str = "x-turq-nonce";
/// HTTP header carrying the base64 or hex-encoded 3,309-byte ML-DSA-65 signature.
pub const HEADER_SIGNATURE: &str = "x-turq-signature";

/// Verifies a browser-signed ML-DSA-65 administrative proof bound to method, canonical path+query,
/// body SHA-256, timestamp skew (`<= 60s`), and a single-use SQLite nonce (`admin_nonces`).
///
/// Returns the authenticated owner `C...` address on success.
pub async fn verify_admin_request(
    db: &TurqDb,
    headers: &HeaderMap,
    method: &Method,
    uri: &Uri,
    raw_body: &[u8],
    expected_c_address: Option<&str>,
) -> Result<String, AppError> {
    let c_address = header_str(headers, HEADER_ADDRESS)?;
    validate_c_address(c_address)
        .map_err(|_| AppError::unauthorized("UNAUTHORIZED", "invalid X-Turq-Address header"))?;

    if expected_c_address.is_some_and(|exp| exp != c_address) {
        return Err(AppError::forbidden(
            "FORBIDDEN",
            "authenticated wallet address does not match target resource wallet",
        ));
    }

    let timestamp: u64 = header_str(headers, HEADER_TIMESTAMP)?
        .parse()
        .map_err(|_| AppError::unauthorized("UNAUTHORIZED", "invalid X-Turq-Timestamp header"))?;

    let nonce = header_str(headers, HEADER_NONCE)?;
    if nonce.len() < 8 || nonce.len() > 128 || nonce.bytes().any(|b| !b.is_ascii_graphic()) {
        return Err(AppError::unauthorized(
            "UNAUTHORIZED",
            "X-Turq-Nonce must be 8..=128 printable ASCII characters",
        ));
    }

    let sig_raw = header_str(headers, HEADER_SIGNATURE)?;
    let sig_arr = decode_ml_dsa_signature(sig_raw)?;

    let wallet = db
        .get_wallet(c_address)
        .await?
        .ok_or_else(|| AppError::unauthorized("UNAUTHORIZED", "wallet is not registered"))?;
    let pk_arr = decode_stored_ml_dsa_pk_hex(&wallet.ml_dsa_pk_hex)?;

    let now_unix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| AppError::Internal("system clock before Unix epoch".to_owned()))?
        .as_secs();

    let canonical_path_and_query = uri
        .path_and_query()
        .map_or_else(|| uri.path(), http::uri::PathAndQuery::as_str);

    verify_admin_proof(
        &pk_arr,
        c_address,
        timestamp,
        now_unix,
        method.as_str(),
        canonical_path_and_query,
        raw_body,
        nonce,
        &sig_arr,
    )
    .map_err(|e| {
        AppError::unauthorized("UNAUTHORIZED", format!("invalid ML-DSA admin proof: {e}"))
    })?;

    let expires_at = i64::try_from(timestamp.saturating_add(ADMIN_PROOF_MAX_SKEW_SECS))
        .map_err(|_| AppError::unauthorized("UNAUTHORIZED", "timestamp overflow"))?;
    let now_i64 = i64::try_from(now_unix)
        .map_err(|_| AppError::Internal("clock timestamp overflow".to_owned()))?;

    db.consume_admin_nonce(c_address, nonce, expires_at, now_i64)
        .await?;

    Ok(c_address.to_owned())
}

fn header_str<'a>(headers: &'a HeaderMap, name: &str) -> Result<&'a str, AppError> {
    let val = headers.get(name).ok_or_else(|| {
        AppError::unauthorized("UNAUTHORIZED", format!("missing required {name} header"))
    })?;
    val.to_str().map(str::trim).map_err(|_| {
        AppError::unauthorized("UNAUTHORIZED", format!("invalid {name} header encoding"))
    })
}

fn decode_ml_dsa_signature(encoded: &str) -> Result<[u8; ML_DSA_65_SIG_LEN], AppError> {
    let bytes = if encoded.len() == ML_DSA_65_SIG_LEN * 2 {
        hex::decode(encoded)
            .map_err(|_| AppError::unauthorized("UNAUTHORIZED", "invalid hex ML-DSA signature"))?
    } else {
        base64::engine::general_purpose::STANDARD
            .decode(encoded)
            .or_else(|_| base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(encoded))
            .map_err(|_| {
                AppError::unauthorized("UNAUTHORIZED", "invalid base64 ML-DSA signature")
            })?
    };

    bytes.try_into().map_err(|_| {
        AppError::unauthorized(
            "UNAUTHORIZED",
            "ML-DSA-65 signature must decode to exactly 3,309 bytes",
        )
    })
}

enum MlDsaPkDecodeError {
    InvalidHex,
    InvalidLength,
    AllZeros,
}

fn decode_ml_dsa_pk_hex_inner(
    hex_str: &str,
    reject_all_zeros: bool,
) -> Result<[u8; ML_DSA_65_PK_LEN], MlDsaPkDecodeError> {
    let bytes = hex::decode(hex_str.trim()).map_err(|_| MlDsaPkDecodeError::InvalidHex)?;
    let arr: [u8; ML_DSA_65_PK_LEN] = bytes
        .try_into()
        .map_err(|_| MlDsaPkDecodeError::InvalidLength)?;
    if reject_all_zeros && arr.iter().all(|&b| b == 0) {
        return Err(MlDsaPkDecodeError::AllZeros);
    }
    Ok(arr)
}

/// Decodes a user-supplied hex ML-DSA-65 public key, rejecting all-zero keys with HTTP 400.
pub(crate) fn decode_user_ml_dsa_pk_hex(hex_str: &str) -> Result<[u8; ML_DSA_65_PK_LEN], AppError> {
    decode_ml_dsa_pk_hex_inner(hex_str, true).map_err(|err| match err {
        MlDsaPkDecodeError::InvalidHex => {
            AppError::invalid_input("ml_dsa_public_key_hex must be valid hex")
        }
        MlDsaPkDecodeError::InvalidLength => {
            AppError::invalid_input("ml_dsa_public_key_hex must decode to exactly 1,952 bytes")
        }
        MlDsaPkDecodeError::AllZeros => {
            AppError::invalid_input("ML-DSA-65 public key must not be all zeros")
        }
    })
}

/// Decodes a persisted hex ML-DSA-65 public key from SQLite, mapping corruption to HTTP 500.
pub(crate) fn decode_stored_ml_dsa_pk_hex(
    hex_str: &str,
) -> Result<[u8; ML_DSA_65_PK_LEN], AppError> {
    decode_ml_dsa_pk_hex_inner(hex_str, false).map_err(|err| match err {
        MlDsaPkDecodeError::InvalidHex => {
            AppError::Internal("corrupt stored ml_dsa_pk_hex".to_owned())
        }
        MlDsaPkDecodeError::InvalidLength => {
            AppError::Internal("corrupt stored ml_dsa_pk length".to_owned())
        }
        MlDsaPkDecodeError::AllZeros => {
            AppError::Internal("corrupt stored ml_dsa_pk (all zeros)".to_owned())
        }
    })
}

#[cfg(test)]
mod tests {
    use axum::{http::StatusCode, response::IntoResponse};

    use super::*;

    #[test]
    fn decode_user_ml_dsa_pk_hex_validates_format_length_and_all_zeros() {
        let mut raw = [0u8; ML_DSA_65_PK_LEN];
        raw[0] = 0x42;
        raw[ML_DSA_65_PK_LEN - 1] = 0x99;
        let valid_hex = format!("  {}  ", hex::encode(raw));
        assert_eq!(decode_user_ml_dsa_pk_hex(&valid_hex).unwrap(), raw);

        for bad in [
            "not-valid-hex!".to_owned(),
            hex::encode([0x11u8; ML_DSA_65_PK_LEN - 1]),
            hex::encode([0x00u8; ML_DSA_65_PK_LEN]),
        ] {
            let err = decode_user_ml_dsa_pk_hex(&bad).unwrap_err();
            assert!(
                matches!(
                    err,
                    AppError::BadRequest {
                        code: "INVALID_INPUT",
                        ..
                    }
                ),
                "expected INVALID_INPUT BadRequest, got {err:?}"
            );
            assert_eq!(err.into_response().status(), StatusCode::BAD_REQUEST);
        }
    }

    #[test]
    fn decode_stored_ml_dsa_pk_hex_maps_corruption_to_internal_error() {
        let raw = [0xABu8; ML_DSA_65_PK_LEN];
        assert_eq!(decode_stored_ml_dsa_pk_hex(&hex::encode(raw)).unwrap(), raw);

        for corrupt in [
            "zzzz".to_owned(),
            hex::encode([0xABu8; ML_DSA_65_PK_LEN - 1]),
        ] {
            let err = decode_stored_ml_dsa_pk_hex(&corrupt).unwrap_err();
            assert!(
                matches!(err, AppError::Internal(_)),
                "expected Internal error, got {err:?}"
            );
            assert_eq!(
                err.into_response().status(),
                StatusCode::INTERNAL_SERVER_ERROR
            );
        }
    }
}
