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
}

/// Application error type mapped deterministically to HTTP status codes without leaking internals.
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    /// Structural validation error or malformed payload (`400 Bad Request`).
    #[error("bad request ({code}): {message}")]
    BadRequest {
        /// Stable machine-readable error code.
        code: &'static str,
        /// Caller-safe explanation.
        message: String,
    },

    /// Missing or invalid authentication proof (`401 Unauthorized`).
    #[error("unauthorized ({code}): {message}")]
    Unauthorized {
        /// Stable machine-readable error code.
        code: &'static str,
        /// Caller-safe explanation.
        message: String,
    },

    /// Forbidden operation, freeze block, or relayer security rejection (`403 Forbidden`).
    #[error("forbidden ({code}): {message}")]
    Forbidden {
        /// Stable machine-readable error code.
        code: &'static str,
        /// Caller-safe explanation.
        message: String,
    },

    /// Target resource does not exist (`404 Not Found`).
    #[error("not found ({code}): {message}")]
    NotFound {
        /// Stable machine-readable error code.
        code: &'static str,
        /// Caller-safe explanation.
        message: String,
    },

    /// Invalid state transition, already-settled approval, or duplicate submission (`409 Conflict`).
    #[error("conflict ({code}): {message}")]
    Conflict {
        /// Stable machine-readable error code.
        code: &'static str,
        /// Caller-safe explanation.
        message: String,
    },

    /// Simulation or on-chain validation failure (`422 Unprocessable Entity`).
    #[error("unprocessable ({code}): {message}")]
    Unprocessable {
        /// Stable machine-readable error code.
        code: &'static str,
        /// Caller-safe explanation.
        message: String,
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
        }
    }

    /// Constructs a `401 Unauthorized` error.
    #[must_use]
    pub fn unauthorized(code: &'static str, message: impl Into<String>) -> Self {
        Self::Unauthorized {
            code,
            message: message.into(),
        }
    }

    /// Constructs a `403 Forbidden` error.
    #[must_use]
    pub fn forbidden(code: &'static str, message: impl Into<String>) -> Self {
        Self::Forbidden {
            code,
            message: message.into(),
        }
    }

    /// Constructs a `404 Not Found` error.
    #[must_use]
    pub fn not_found(code: &'static str, message: impl Into<String>) -> Self {
        Self::NotFound {
            code,
            message: message.into(),
        }
    }

    /// Constructs a `409 Conflict` error.
    #[must_use]
    pub fn conflict(code: &'static str, message: impl Into<String>) -> Self {
        Self::Conflict {
            code,
            message: message.into(),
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
            McpErrorCode::SimulationFailed => Self::Unprocessable {
                code: "SIMULATION_FAILED",
                message: msg,
            },
            McpErrorCode::NotFound => Self::not_found("NOT_FOUND", msg),
            McpErrorCode::InvalidInput => Self::invalid_input(msg),
        }
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        match self {
            Self::BadRequest { code, message } => (
                StatusCode::BAD_REQUEST,
                Json(ErrorEnvelope {
                    error: ErrorBody { code, message },
                }),
            )
                .into_response(),
            Self::Unauthorized { code, message } => (
                StatusCode::UNAUTHORIZED,
                Json(ErrorEnvelope {
                    error: ErrorBody { code, message },
                }),
            )
                .into_response(),
            Self::Forbidden { code, message } => (
                StatusCode::FORBIDDEN,
                Json(ErrorEnvelope {
                    error: ErrorBody { code, message },
                }),
            )
                .into_response(),
            Self::NotFound { code, message } => (
                StatusCode::NOT_FOUND,
                Json(ErrorEnvelope {
                    error: ErrorBody { code, message },
                }),
            )
                .into_response(),
            Self::Conflict { code, message } => (
                StatusCode::CONFLICT,
                Json(ErrorEnvelope {
                    error: ErrorBody { code, message },
                }),
            )
                .into_response(),
            Self::Unprocessable { code, message } => (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(ErrorEnvelope {
                    error: ErrorBody { code, message },
                }),
            )
                .into_response(),
            Self::RateLimited {
                retry_after_secs,
                message,
            } => {
                let mut resp = (
                    StatusCode::TOO_MANY_REQUESTS,
                    Json(ErrorEnvelope {
                        error: ErrorBody {
                            code: "RATE_LIMITED",
                            message,
                        },
                    }),
                )
                    .into_response();
                if let Ok(val) = HeaderValue::from_str(&retry_after_secs.max(1).to_string()) {
                    resp.headers_mut().insert(header::RETRY_AFTER, val);
                }
                resp
            }
            Self::UpstreamRpc(detail) => {
                tracing::warn!(error = %detail, "upstream Stellar service error");
                (
                    StatusCode::BAD_GATEWAY,
                    Json(ErrorEnvelope {
                        error: ErrorBody {
                            code: "UPSTREAM_STELLAR_ERROR",
                            message: detail,
                        },
                    }),
                )
                    .into_response()
            }
            Self::Internal(detail) => {
                tracing::error!(error = %detail, "internal server error");
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(ErrorEnvelope {
                        error: ErrorBody {
                            code: "INTERNAL_ERROR",
                            message: "an internal server error occurred".to_owned(),
                        },
                    }),
                )
                    .into_response()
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
