//! Unified HTTP and domain error mapping for `turq-server`.

use axum::{
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::Serialize;
use turq_types::McpErrorCode;

/// Machine-readable REST error envelope returned on non-2xx responses.
#[derive(Debug, Serialize)]
struct ErrorEnvelope {
    error: ErrorBody,
}

#[derive(Debug, Serialize)]
struct ErrorBody {
    code: &'static str,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    technical_detail: Option<String>,
}

/// HTTP and domain error returned by server handlers.
#[derive(Debug, Clone, thiserror::Error)]
pub enum AppError {
    /// Structural validation error or malformed payload (`400 Bad Request`).
    #[error("bad request ({code}): {message}")]
    BadRequest {
        /// Stable machine-readable error code.
        code: &'static str,
        /// Caller-safe explanation.
        message: String,
        /// Optional raw protocol or parser diagnostic for power users and developers.
        technical_detail: Option<String>,
    },

    /// Missing or invalid authentication proof (`401 Unauthorized`).
    #[error("unauthorized ({code}): {message}")]
    Unauthorized {
        /// Stable machine-readable error code.
        code: &'static str,
        /// Caller-safe explanation.
        message: String,
        /// Optional diagnostic detail.
        technical_detail: Option<String>,
    },

    /// Forbidden operation, freeze block, or relayer security rejection (`403 Forbidden`).
    #[error("forbidden ({code}): {message}")]
    Forbidden {
        /// Stable machine-readable error code.
        code: &'static str,
        /// Caller-safe explanation.
        message: String,
        /// Optional diagnostic detail.
        technical_detail: Option<String>,
    },

    /// Target resource does not exist (`404 Not Found`).
    #[error("not found ({code}): {message}")]
    NotFound {
        /// Stable machine-readable error code.
        code: &'static str,
        /// Caller-safe explanation.
        message: String,
        /// Optional diagnostic detail.
        technical_detail: Option<String>,
    },

    /// Invalid state transition, already-settled approval, or duplicate submission (`409 Conflict`).
    #[error("conflict ({code}): {message}")]
    Conflict {
        /// Stable machine-readable error code.
        code: &'static str,
        /// Caller-safe explanation.
        message: String,
        /// Optional diagnostic detail.
        technical_detail: Option<String>,
    },

    /// Simulation or on-chain validation failure (`422 Unprocessable Entity`).
    #[error("unprocessable ({code}): {message}")]
    Unprocessable {
        /// Stable machine-readable error code.
        code: &'static str,
        /// Caller-safe explanation.
        message: String,
        /// Optional raw RPC, simulation, or XDR diagnostic detail.
        technical_detail: Option<String>,
    },

    /// Rate limit or cooldown exceeded (`429 Too Many Requests`).
    #[error("rate limited: {message}")]
    RateLimited {
        /// Suggested retry delay in seconds.
        retry_after_secs: u64,
        /// Caller-safe explanation.
        message: String,
    },

    /// Upstream Soroban RPC, Horizon, or Friendbot error (`502 Bad Gateway`).
    #[error("upstream stellar error: {0}")]
    UpstreamRpc(String),

    /// Internal server or persistence error (`500 Internal Server Error`).
    #[error("internal error: {0}")]
    Internal(String),
}

impl AppError {
    /// Constructs a `400 Bad Request` error with `INVALID_INPUT`.
    #[must_use]
    pub fn invalid_input(message: impl Into<String>) -> Self {
        Self::BadRequest {
            code: "INVALID_INPUT",
            message: message.into(),
            technical_detail: None,
        }
    }

    /// Constructs a `401 Unauthorized` error.
    #[must_use]
    pub fn unauthorized(code: &'static str, message: impl Into<String>) -> Self {
        Self::Unauthorized {
            code,
            message: message.into(),
            technical_detail: None,
        }
    }

    /// Constructs a `403 Forbidden` error.
    #[must_use]
    pub fn forbidden(code: &'static str, message: impl Into<String>) -> Self {
        Self::Forbidden {
            code,
            message: message.into(),
            technical_detail: None,
        }
    }

    /// Constructs a `403 Forbidden` error with a separate technical diagnostic string.
    #[must_use]
    pub fn forbidden_with_detail(
        code: &'static str,
        message: impl Into<String>,
        technical_detail: impl Into<String>,
    ) -> Self {
        Self::Forbidden {
            code,
            message: message.into(),
            technical_detail: Some(technical_detail.into()),
        }
    }

    /// Constructs a `404 Not Found` error.
    #[must_use]
    pub fn not_found(code: &'static str, message: impl Into<String>) -> Self {
        Self::NotFound {
            code,
            message: message.into(),
            technical_detail: None,
        }
    }

    /// Constructs a `409 Conflict` error.
    #[must_use]
    pub fn conflict(code: &'static str, message: impl Into<String>) -> Self {
        Self::Conflict {
            code,
            message: message.into(),
            technical_detail: None,
        }
    }

    /// Constructs a `422 Unprocessable Entity` error with a separate technical diagnostic string.
    #[must_use]
    pub fn unprocessable_with_detail(
        code: &'static str,
        message: impl Into<String>,
        technical_detail: impl Into<String>,
    ) -> Self {
        Self::Unprocessable {
            code,
            message: message.into(),
            technical_detail: Some(technical_detail.into()),
        }
    }

    /// Maps an `McpErrorCode` and explanation into an HTTP `AppError`.
    #[must_use]
    pub fn from_mcp(code: McpErrorCode, message: impl Into<String>) -> Self {
        let msg = message.into();
        match code {
            McpErrorCode::Unauthorized => Self::unauthorized("UNAUTHORIZED", msg),
            McpErrorCode::TokenRevoked => Self::unauthorized("TOKEN_REVOKED", msg),
            McpErrorCode::TokenExpired => Self::unauthorized("TOKEN_EXPIRED", msg),
            McpErrorCode::AdminProofReplayed => Self::unauthorized("ADMIN_PROOF_REPLAYED", msg),
            McpErrorCode::InsufficientScope => Self::forbidden("INSUFFICIENT_SCOPE", msg),
            McpErrorCode::WalletFrozen => Self::forbidden("WALLET_FROZEN", msg),
            McpErrorCode::PolicyLimitExceeded => Self::forbidden("POLICY_LIMIT_EXCEEDED", msg),
            McpErrorCode::RecipientNotAllowlisted => {
                Self::forbidden("RECIPIENT_NOT_ALLOWLISTED", msg)
            }
            McpErrorCode::ContractNotAllowlisted => {
                Self::forbidden("CONTRACT_NOT_ALLOWLISTED", msg)
            }
            McpErrorCode::SimulationFailed => Self::unprocessable_with_detail(
                "SIMULATION_FAILED",
                "This transaction could not be simulated. Check your balance and try again.",
                msg,
            ),
            McpErrorCode::NotFound => Self::not_found("NOT_FOUND", msg),
            McpErrorCode::InvalidInput => Self::invalid_input(msg),
        }
    }
}

fn error_response(
    status: StatusCode,
    code: &'static str,
    message: String,
    technical_detail: Option<String>,
) -> Response {
    let technical_detail = technical_detail.filter(|detail| !detail.trim().is_empty());
    (
        status,
        Json(ErrorEnvelope {
            error: ErrorBody {
                code,
                message,
                technical_detail,
            },
        }),
    )
        .into_response()
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        match self {
            Self::BadRequest {
                code,
                message,
                technical_detail,
            } => error_response(StatusCode::BAD_REQUEST, code, message, technical_detail),
            Self::Unauthorized {
                code,
                message,
                technical_detail,
            } => error_response(StatusCode::UNAUTHORIZED, code, message, technical_detail),
            Self::Forbidden {
                code,
                message,
                technical_detail,
            } => error_response(StatusCode::FORBIDDEN, code, message, technical_detail),
            Self::NotFound {
                code,
                message,
                technical_detail,
            } => error_response(StatusCode::NOT_FOUND, code, message, technical_detail),
            Self::Conflict {
                code,
                message,
                technical_detail,
            } => error_response(StatusCode::CONFLICT, code, message, technical_detail),
            Self::Unprocessable {
                code,
                message,
                technical_detail,
            } => error_response(
                StatusCode::UNPROCESSABLE_ENTITY,
                code,
                message,
                technical_detail,
            ),
            Self::RateLimited {
                retry_after_secs,
                message,
            } => {
                let mut resp =
                    error_response(StatusCode::TOO_MANY_REQUESTS, "RATE_LIMITED", message, None);
                if let Ok(val) = HeaderValue::from_str(&retry_after_secs.max(1).to_string()) {
                    resp.headers_mut().insert(header::RETRY_AFTER, val);
                }
                resp
            }
            Self::UpstreamRpc(detail) => {
                tracing::warn!(error = %detail, "upstream Stellar service error");
                error_response(
                    StatusCode::BAD_GATEWAY,
                    "UPSTREAM_STELLAR_ERROR",
                    "Unable to reach the Stellar network right now. Please try again in a moment."
                        .to_owned(),
                    Some(detail),
                )
            }
            Self::Internal(detail) => {
                tracing::error!(error = %detail, "internal server error");
                error_response(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "INTERNAL_ERROR",
                    "Something went wrong on the server. Please try again.".to_owned(),
                    None,
                )
            }
        }
    }
}

impl From<sqlx::Error> for AppError {
    fn from(err: sqlx::Error) -> Self {
        Self::Internal(format!("database operation failed: {err}"))
    }
}

impl From<turq_types::TypesError> for AppError {
    fn from(err: turq_types::TypesError) -> Self {
        Self::invalid_input(err.to_string())
    }
}

#[cfg(test)]
mod tests {
    use axum::body::to_bytes;
    use serde_json::Value;

    use super::*;

    async fn decode_response_json(err: AppError) -> (StatusCode, Value) {
        let resp = err.into_response();
        let status = resp.status();
        let body = to_bytes(resp.into_body(), 16 * 1024)
            .await
            .expect("read response body");
        let json: Value = serde_json::from_slice(&body).expect("valid error JSON");
        (status, json)
    }

    #[tokio::test]
    async fn upstream_rpc_separates_user_summary_from_technical_detail() {
        let raw = "Soroban RPC simulateTransaction failed: HostError: Error(Contract, #7)";
        let (status, json) = decode_response_json(AppError::UpstreamRpc(raw.to_owned())).await;

        assert_eq!(status, StatusCode::BAD_GATEWAY);
        assert_eq!(json["error"]["code"], "UPSTREAM_STELLAR_ERROR");
        let message = json["error"]["message"].as_str().expect("message string");
        assert!(!message.contains("HostError"));
        assert!(!message.contains("Soroban RPC"));
        assert_eq!(json["error"]["technical_detail"], raw);
    }

    #[tokio::test]
    async fn internal_error_never_exposes_technical_detail() {
        let (status, json) = decode_response_json(AppError::Internal(
            "database operation failed: sqlite table locked / secret".to_owned(),
        ))
        .await;

        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(json["error"]["code"], "INTERNAL_ERROR");
        let message = json["error"]["message"].as_str().expect("message string");
        assert!(!message.contains("database"));
        assert!(!message.contains("sqlite"));
        assert!(
            json["error"].get("technical_detail").is_none(),
            "INTERNAL_ERROR must omit technical_detail"
        );
    }

    #[tokio::test]
    async fn error_body_omits_technical_detail_when_absent_and_serializes_when_present() {
        let (_, plain_json) =
            decode_response_json(AppError::not_found("NOT_FOUND", "Item not found")).await;
        assert_eq!(plain_json["error"]["code"], "NOT_FOUND");
        assert_eq!(plain_json["error"]["message"], "Item not found");
        assert!(plain_json["error"].get("technical_detail").is_none());

        let (_, detailed_json) = decode_response_json(AppError::unprocessable_with_detail(
            "SIMULATION_FAILED",
            "This transaction could not be simulated.",
            "HostError: Error(Storage, MissingValue)",
        ))
        .await;
        assert_eq!(detailed_json["error"]["code"], "SIMULATION_FAILED");
        assert_eq!(
            detailed_json["error"]["message"],
            "This transaction could not be simulated."
        );
        assert_eq!(
            detailed_json["error"]["technical_detail"],
            "HostError: Error(Storage, MissingValue)"
        );
    }
}
