//! Stellar XDR validation, fee-payer spoofing defense, and ML-DSA-65 auth verification.

use sha2::{Digest, Sha256};
use stellar_xdr::{
    AccountId, ContractId, Hash, HashIdPreimage, HashIdPreimageSorobanAuthorization,
    HashIdPreimageSorobanAuthorizationWithAddress, HostFunction, LedgerKey, Limits, OperationBody,
    PublicKey, ReadXdr, ScAddress, ScVal, SorobanAddressCredentials, SorobanAuthorizationEntry,
    SorobanCredentials, SorobanDelegateSignature, Transaction, TransactionEnvelope, TransactionExt,
    TransactionV1Envelope, Uint256, WriteXdr,
};
use turq_crypto::{verify_soroban_auth_payload, ML_DSA_65_PK_LEN, ML_DSA_65_SIG_LEN};

use crate::{
    auth::resolve_active_wallet_pk,
    db::TurqDb,
    error::AppError,
    stellar_rpc::StellarRpcClient,
    tx_builder::{contract_strkey, sc_address_to_strkey},
};

pub(crate) const MAX_DELEGATE_DEPTH: usize = 8;

/// Location where a target `ScAddress` was matched within [`SorobanCredentials`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CredentialAddressMatch {
    /// Matched `SorobanCredentials::Address` or `SorobanCredentials::AddressV2`.
    PrimaryAddress,
    /// Matched `SorobanCredentials::AddressWithDelegates::address_credentials.address`.
    DelegatedPrimaryAddress,
    /// Matched a `SorobanDelegateSignature::address` at the given 0-based nesting `depth`.
    Delegate { depth: usize },
}

/// Error returned when `SorobanDelegateSignature::nested_delegates` reaches [`MAX_DELEGATE_DEPTH`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct DelegateDepthExceeded {
    pub(crate) depth: usize,
}

/// Checks whether `creds` or any nested delegate references `target`, enforcing [`MAX_DELEGATE_DEPTH`].
pub(crate) fn find_address_in_credentials(
    creds: &SorobanCredentials,
    target: &ScAddress,
) -> Result<Option<CredentialAddressMatch>, DelegateDepthExceeded> {
    match creds {
        SorobanCredentials::SourceAccount => Ok(None),
        SorobanCredentials::Address(c) | SorobanCredentials::AddressV2(c) => {
            Ok((&c.address == target).then_some(CredentialAddressMatch::PrimaryAddress))
        }
        SorobanCredentials::AddressWithDelegates(delegated) => {
            if &delegated.address_credentials.address == target {
                return Ok(Some(CredentialAddressMatch::DelegatedPrimaryAddress));
            }
            for delegate in delegated.delegates.iter() {
                if let Some(depth) = find_address_in_delegate(delegate, target, 0)? {
                    return Ok(Some(CredentialAddressMatch::Delegate { depth }));
                }
            }
            Ok(None)
        }
    }
}

fn find_address_in_delegate(
    delegate: &SorobanDelegateSignature,
    target: &ScAddress,
    depth: usize,
) -> Result<Option<usize>, DelegateDepthExceeded> {
    if depth >= MAX_DELEGATE_DEPTH {
        return Err(DelegateDepthExceeded { depth });
    }
    if &delegate.address == target {
        return Ok(Some(depth));
    }
    for nested in delegate.nested_delegates.iter() {
        if let Some(matched_depth) = find_address_in_delegate(nested, target, depth + 1)? {
            return Ok(Some(matched_depth));
        }
    }
    Ok(None)
}

/// Bounded XDR decoding limits for client-supplied payloads (matches the 256 KiB HTTP body cap).
pub const CLIENT_XDR_LIMITS: Limits = Limits {
    depth: 64,
    len: 256 * 1024,
};

/// Bounded XDR decoding limits for upstream Soroban RPC and explorer payloads
/// (allows larger `TransactionMeta` and `LedgerEntryData` responses while capping recursion depth).
pub const RPC_XDR_LIMITS: Limits = Limits {
    depth: 64,
    len: 4 * 1024 * 1024,
};

/// Extracts the inner `Transaction` from a client-supplied `TransactionV1Envelope`.
pub fn parse_v1_envelope(xdr_b64: &str) -> Result<TransactionV1Envelope, AppError> {
    let env = TransactionEnvelope::from_xdr_base64(xdr_b64.trim(), CLIENT_XDR_LIMITS)
        .map_err(|e| AppError::invalid_input(format!("invalid transaction envelope XDR: {e}")))?;

    match env {
        TransactionEnvelope::Tx(tx_env) => Ok(tx_env),
        TransactionEnvelope::TxV0(_) | TransactionEnvelope::TxFeeBump(_) => {
            let detail = "only TransactionV1Envelope payloads are accepted for fee sponsorship";
            tracing::warn!(code = "UNSUPPORTED_ENVELOPE_TYPE", "{detail}");
            Err(AppError::forbidden_with_detail(
                "UNSUPPORTED_ENVELOPE_TYPE",
                "This transaction format is not supported for sponsored submission.",
                detail,
            ))
        }
    }
}

/// Validates an external client-submitted transaction prior to Testnet fee sponsorship.
///
/// Enforces `AGENTS.md` Relayer XDR Hardening Invariant 5:
/// 1. Exactly one operation, with `op.source_account == None`.
/// 2. Operation body must be `InvokeHostFunction(InvokeContract)`, `ExtendFootprintTtl`, or `RestoreFootprint`.
/// 3. Zero `SorobanCredentials::SourceAccount` entries (prevents authorizing actions as the relayer `G...`).
/// 4. Zero `Address`, `AddressV2`, or `AddressWithDelegates` credentials (or delegates) matching `relayer_pk`.
pub fn validate_sponsored_xdr(
    xdr_b64: &str,
    relayer_pk: &[u8; 32],
) -> Result<Transaction, AppError> {
    let env = parse_v1_envelope(xdr_b64)?;
    let tx = env.tx;

    if tx.operations.len() != 1 {
        let detail = format!(
            "sponsored transactions must contain exactly one Soroban operation (got {})",
            tx.operations.len()
        );
        tracing::warn!(code = "RELAYER_SINGLE_OP_REQUIRED", "{detail}");
        return Err(AppError::forbidden_with_detail(
            "RELAYER_SINGLE_OP_REQUIRED",
            "Only single-action transactions are supported for sponsored submission.",
            detail,
        ));
    }

    let op = &tx.operations[0];
    if op.source_account.is_some() {
        let detail =
            "operation-level source_account overrides are prohibited on sponsored transactions";
        tracing::warn!(code = "RELAYER_OP_SOURCE_FORBIDDEN", "{detail}");
        return Err(AppError::forbidden_with_detail(
            "RELAYER_OP_SOURCE_FORBIDDEN",
            "This transaction cannot be sponsored because of its account settings.",
            detail,
        ));
    }

    let relayer_sc_address = ScAddress::Account(AccountId(PublicKey::PublicKeyTypeEd25519(
        Uint256(*relayer_pk),
    )));

    match &op.body {
        OperationBody::InvokeHostFunction(ihf) => {
            if !matches!(ihf.host_function, HostFunction::InvokeContract(_)) {
                let detail =
                    "only HostFunction::InvokeContract may be sponsored via external endpoints";
                tracing::warn!(code = "RELAYER_HOST_FN_FORBIDDEN", "{detail}");
                return Err(AppError::forbidden_with_detail(
                    "RELAYER_HOST_FN_FORBIDDEN",
                    "This type of contract action is not supported for sponsored submission.",
                    detail,
                ));
            }
            for entry in ihf.auth.iter() {
                check_auth_entry_no_relayer(entry, &relayer_sc_address)?;
            }
        }
        OperationBody::ExtendFootprintTtl(_) | OperationBody::RestoreFootprint(_) => {}
        _ => {
            let detail = "only Soroban InvokeContract, ExtendFootprintTtl, and RestoreFootprint operations may be sponsored";
            tracing::warn!(code = "RELAYER_OPERATION_FORBIDDEN", "{detail}");
            return Err(AppError::forbidden_with_detail(
                "RELAYER_OPERATION_FORBIDDEN",
                "This type of transaction is not supported for sponsored submission.",
                detail,
            ));
        }
    }

    Ok(tx)
}

fn relayer_auth_forbidden(detail: &'static str, depth: Option<usize>) -> AppError {
    if let Some(depth) = depth {
        tracing::warn!(code = "RELAYER_AUTH_FORBIDDEN", depth, "{detail}");
    } else {
        tracing::warn!(code = "RELAYER_AUTH_FORBIDDEN", "{detail}");
    }
    AppError::forbidden_with_detail(
        "RELAYER_AUTH_FORBIDDEN",
        "This transaction uses an unsupported authorization setup.",
        detail,
    )
}

fn check_auth_entry_no_relayer(
    entry: &SorobanAuthorizationEntry,
    relayer_sc_address: &ScAddress,
) -> Result<(), AppError> {
    if matches!(entry.credentials, SorobanCredentials::SourceAccount) {
        return Err(relayer_auth_forbidden(
            "SorobanCredentials::SourceAccount is prohibited on externally sponsored transactions",
            None,
        ));
    }

    match find_address_in_credentials(&entry.credentials, relayer_sc_address) {
        Ok(None) => Ok(()),
        Ok(Some(CredentialAddressMatch::PrimaryAddress)) => Err(relayer_auth_forbidden(
            "authorization credentials must not reference the relayer account",
            None,
        )),
        Ok(Some(CredentialAddressMatch::DelegatedPrimaryAddress)) => Err(relayer_auth_forbidden(
            "delegated authorization credentials must not reference the relayer account",
            None,
        )),
        Ok(Some(CredentialAddressMatch::Delegate { depth })) => Err(relayer_auth_forbidden(
            "authorization delegates must not reference the relayer account",
            Some(depth),
        )),
        Err(DelegateDepthExceeded { depth }) => Err(relayer_auth_forbidden(
            "authorization delegate nesting exceeds maximum allowed depth",
            Some(depth),
        )),
    }
}

/// Computes the 32-byte SHA-256 `signature_payload` for a Soroban address credential entry.
pub fn compute_soroban_auth_payload(
    entry: &SorobanAuthorizationEntry,
    network_id: [u8; 32],
) -> Result<Option<[u8; 32]>, AppError> {
    let preimage = match &entry.credentials {
        SorobanCredentials::SourceAccount => return Ok(None),
        SorobanCredentials::Address(creds) => {
            HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
                network_id: Hash(network_id),
                nonce: creds.nonce,
                signature_expiration_ledger: creds.signature_expiration_ledger,
                invocation: entry.root_invocation.clone(),
            })
        }
        SorobanCredentials::AddressV2(creds) => HashIdPreimage::SorobanAuthorizationWithAddress(
            HashIdPreimageSorobanAuthorizationWithAddress {
                network_id: Hash(network_id),
                nonce: creds.nonce,
                signature_expiration_ledger: creds.signature_expiration_ledger,
                address: creds.address.clone(),
                invocation: entry.root_invocation.clone(),
            },
        ),
        SorobanCredentials::AddressWithDelegates(delegated) => {
            HashIdPreimage::SorobanAuthorizationWithAddress(
                HashIdPreimageSorobanAuthorizationWithAddress {
                    network_id: Hash(network_id),
                    nonce: delegated.address_credentials.nonce,
                    signature_expiration_ledger: delegated
                        .address_credentials
                        .signature_expiration_ledger,
                    address: delegated.address_credentials.address.clone(),
                    invocation: entry.root_invocation.clone(),
                },
            )
        }
    };

    let bytes = preimage
        .to_xdr(Limits::none())
        .map_err(|e| AppError::Internal(format!("failed to encode HashIdPreimage XDR: {e}")))?;
    Ok(Some(sha256_bytes(&bytes)))
}

/// Validates a signed submission against its queued unsigned approval proposal:
/// - Passes `validate_sponsored_xdr` (no relayer auth spoofing or classic ops)
/// - `HostFunction::InvokeContract` (`contract_address`, `function_name`, `args`) matches `unsigned_xdr`
/// - Contains a valid 3,309-byte ML-DSA-65 signature (`turq:soroban-auth:v1`) for `expected_c_address`.
pub fn verify_approval_submission_xdr(
    unsigned_xdr_b64: &str,
    signed_xdr_b64: &str,
    expected_c_address: &str,
    owner_ml_dsa_pk: &[u8; ML_DSA_65_PK_LEN],
    network_passphrase: &str,
    relayer_pk: &[u8; 32],
) -> Result<(), AppError> {
    let signed_tx = validate_sponsored_xdr(signed_xdr_b64, relayer_pk)?;
    let unsigned_env = parse_v1_envelope(unsigned_xdr_b64)?;
    if unsigned_env.tx.operations.len() != 1 {
        return Err(AppError::Internal(
            "stored unsigned approval XDR does not contain a single operation".to_owned(),
        ));
    }

    let (u_ihf, s_ihf) = match (
        &unsigned_env.tx.operations[0].body,
        &signed_tx.operations[0].body,
    ) {
        (OperationBody::InvokeHostFunction(u), OperationBody::InvokeHostFunction(s)) => (u, s),
        _ => {
            return Err(AppError::forbidden(
                "APPROVAL_XDR_MISMATCH",
                "submitted transaction operation does not match queued approval",
            ));
        }
    };

    if u_ihf.host_function != s_ihf.host_function {
        return Err(AppError::forbidden(
            "APPROVAL_XDR_MISMATCH",
            "submitted contract invocation arguments differ from the queued approval request",
        ));
    }

    verify_auth_entries_match_proposal(u_ihf.auth.as_slice(), s_ihf.auth.as_slice())?;

    let contract = stellar_strkey::Contract::from_string(expected_c_address)
        .map_err(|_| AppError::Internal("invalid wallet c_address".to_owned()))?;
    let expected_sc_addr = ScAddress::Contract(ContractId(Hash(contract.0)));
    let network_id = sha256_bytes(network_passphrase.as_bytes());

    let mut verified_wallet_sig = false;
    for entry in s_ihf.auth.iter() {
        let Some(creds) = primary_address_credentials(&entry.credentials) else {
            continue;
        };
        if creds.address != expected_sc_addr {
            continue;
        }
        verify_entry_ml_dsa_sig(entry, owner_ml_dsa_pk, network_id)?;
        verified_wallet_sig = true;
    }

    if !verified_wallet_sig {
        return Err(AppError::unauthorized(
            "MISSING_WALLET_SIGNATURE",
            "submitted transaction does not contain a valid ML-DSA-65 authorization for this smart account",
        ));
    }

    Ok(())
}

fn verify_auth_entries_match_proposal(
    unsigned_auth: &[SorobanAuthorizationEntry],
    signed_auth: &[SorobanAuthorizationEntry],
) -> Result<(), AppError> {
    if unsigned_auth.len() != signed_auth.len() {
        return Err(AppError::forbidden(
            "APPROVAL_XDR_MISMATCH",
            "submitted authorization entries differ from the queued approval request",
        ));
    }

    for (u_entry, s_entry) in unsigned_auth.iter().zip(signed_auth.iter()) {
        if u_entry.root_invocation != s_entry.root_invocation {
            return Err(AppError::forbidden(
                "APPROVAL_XDR_MISMATCH",
                "submitted authorization invocation tree differs from the queued approval request",
            ));
        }

        if !credentials_match_unsigned_template(&u_entry.credentials, &s_entry.credentials) {
            return Err(AppError::forbidden(
                "APPROVAL_XDR_MISMATCH",
                "submitted authorization credentials differ from the queued approval request",
            ));
        }
    }

    Ok(())
}

fn credentials_match_unsigned_template(
    unsigned: &SorobanCredentials,
    signed: &SorobanCredentials,
) -> bool {
    match (unsigned, signed) {
        (SorobanCredentials::SourceAccount, SorobanCredentials::SourceAccount) => true,
        (SorobanCredentials::Address(u), SorobanCredentials::Address(s))
        | (SorobanCredentials::AddressV2(u), SorobanCredentials::AddressV2(s)) => {
            u.address == s.address && u.nonce == s.nonce
        }
        (
            SorobanCredentials::AddressWithDelegates(u),
            SorobanCredentials::AddressWithDelegates(s),
        ) => {
            u.address_credentials.address == s.address_credentials.address
                && u.address_credentials.nonce == s.address_credentials.nonce
                && delegates_match_template(u.delegates.as_slice(), s.delegates.as_slice(), 0)
        }
        _ => false,
    }
}

fn delegates_match_template(
    unsigned: &[SorobanDelegateSignature],
    signed: &[SorobanDelegateSignature],
    depth: usize,
) -> bool {
    if depth >= MAX_DELEGATE_DEPTH || unsigned.len() != signed.len() {
        return false;
    }
    unsigned.iter().zip(signed.iter()).all(|(u, s)| {
        u.address == s.address
            && delegates_match_template(
                u.nested_delegates.as_slice(),
                s.nested_delegates.as_slice(),
                depth + 1,
            )
    })
}

/// Result of validating an externally submitted sponsored transaction (`POST /api/v1/tx/sponsor`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedSponsoredTx {
    /// Registered Turq Smart Account `C...` StrKey to charge against per-wallet quotas.
    pub c_address: String,
    /// `true` for footprint-only operations (`ExtendFootprintTtl` / `RestoreFootprint`) that carry
    /// no Soroban authorization entry and therefore require HTTP-level ML-DSA-65 admin proof.
    pub requires_admin_proof: bool,
    /// Whether Emergency Freeze is currently active on `c_address` in SQLite.
    pub is_frozen: bool,
}

/// Validates and authenticates an externally submitted sponsored transaction (`POST /api/v1/tx/sponsor`).
///
/// Prevents unauthenticated fee-drain abuse by requiring:
/// 1. Full `validate_sponsored_xdr` checks (single op, no relayer spoofing).
/// 2. For `InvokeContract`: at least one `SorobanAuthorizationEntry` belonging to a registered Turq
///    Smart Account in `db` with a valid 3,309-byte ML-DSA-65 signature (`turq:soroban-auth:v1`).
///    When `wallet.is_frozen`, only direct self-calls (`set_frozen` / `rotate_signer` on `c_address`)
///    are permitted.
/// 3. For `ExtendFootprintTtl` / `RestoreFootprint`: non-empty footprint touching exclusively
///    `LedgerKey::ContractData` belonging to a single registered Turq Smart Account; sets
///    `requires_admin_proof = true` so the route handler enforces `verify_admin_request` bound to
///    `c_address` before rate-limiting or sponsoring.
///
/// Returns `VerifiedSponsoredTx` with the target `C...` Smart Account StrKey, whether HTTP-level
/// ML-DSA-65 admin proof is required, and the wallet's freeze state.
pub async fn verify_sponsored_wallet_transaction(
    db: &TurqDb,
    rpc: &StellarRpcClient,
    xdr_b64: &str,
    network_passphrase: &str,
    relayer_pk: &[u8; 32],
) -> Result<VerifiedSponsoredTx, AppError> {
    let tx = validate_sponsored_xdr(xdr_b64, relayer_pk)?;

    match &tx.operations[0].body {
        OperationBody::InvokeHostFunction(ihf) => {
            let HostFunction::InvokeContract(ref invoke_args) = ihf.host_function else {
                let detail =
                    "only HostFunction::InvokeContract may be sponsored via external endpoints";
                tracing::warn!(code = "RELAYER_HOST_FN_FORBIDDEN", "{detail}");
                return Err(AppError::forbidden_with_detail(
                    "RELAYER_HOST_FN_FORBIDDEN",
                    "This type of contract action is not supported for sponsored submission.",
                    detail,
                ));
            };

            let network_id = sha256_bytes(network_passphrase.as_bytes());
            let mut authenticated_wallet: Option<(String, bool)> = None;

            for entry in ihf.auth.iter() {
                let Some(creds) = primary_address_credentials(&entry.credentials) else {
                    continue;
                };
                let signer_addr = &creds.address;
                let ScAddress::Contract(ContractId(Hash(bytes))) = signer_addr else {
                    continue;
                };
                let cand_c = contract_strkey(*bytes);
                let Some(wallet) = db.get_wallet(&cand_c).await? else {
                    continue;
                };

                // Decode signature and compute payload before triggering any Soroban RPC lookup.
                let (sig_arr, payload) = extract_entry_sig_and_payload(entry, network_id)?;
                let pk_arr = resolve_active_wallet_pk(db, rpc, &cand_c)
                    .await?
                    .ok_or_else(|| {
                        AppError::unauthorized(
                            "UNAUTHORIZED_SPONSOR_REQUEST",
                            "smart account is not deployed on-chain",
                        )
                    })?;

                verify_soroban_auth_payload(&pk_arr, &payload, &sig_arr).map_err(|_| {
                    AppError::unauthorized(
                        "INVALID_ML_DSA_SIGNATURE",
                        "ML-DSA-65 Soroban authorization signature verification failed",
                    )
                })?;

                if wallet.is_frozen {
                    let is_self_target = &invoke_args.contract_address == signer_addr;
                    let is_recovery_fn = matches!(
                        invoke_args.function_name.0.as_slice(),
                        b"set_frozen" | b"rotate_signer"
                    );
                    if !(is_self_target && is_recovery_fn) {
                        return Err(AppError::forbidden(
                            "WALLET_FROZEN",
                            "cannot sponsor non-recovery transaction while Emergency Freeze is active",
                        ));
                    }
                }

                authenticated_wallet.get_or_insert((cand_c, wallet.is_frozen));
            }

            let (c_address, is_frozen) = authenticated_wallet.ok_or_else(|| {
                AppError::unauthorized(
                    "UNAUTHORIZED_SPONSOR_REQUEST",
                    "sponsored transactions must carry a valid ML-DSA-65 authorization from a registered Turq Smart Account",
                )
            })?;

            Ok(VerifiedSponsoredTx {
                c_address,
                requires_admin_proof: false,
                is_frozen,
            })
        }
        OperationBody::ExtendFootprintTtl(_) | OperationBody::RestoreFootprint(_) => {
            let TransactionExt::V1(ref soroban_data) = tx.ext else {
                return Err(AppError::invalid_input(
                    "ExtendFootprintTtl and RestoreFootprint require SorobanTransactionData",
                ));
            };

            let mut target_wallet: Option<(String, bool)> = None;
            for ledger_key in soroban_data
                .resources
                .footprint
                .read_only
                .iter()
                .chain(soroban_data.resources.footprint.read_write.iter())
            {
                let LedgerKey::ContractData(cd) = ledger_key else {
                    return Err(AppError::forbidden(
                        "UNAUTHORIZED_FOOTPRINT_TARGET",
                        "footprint sponsorship is restricted to registered Turq Smart Account contract data",
                    ));
                };
                let ScAddress::Contract(ContractId(Hash(bytes))) = &cd.contract else {
                    return Err(AppError::forbidden(
                        "UNAUTHORIZED_FOOTPRINT_TARGET",
                        "footprint sponsorship requires a C... Smart Account contract key",
                    ));
                };
                let cand_c = contract_strkey(*bytes);
                if let Some((ref existing, _)) = target_wallet {
                    if existing != &cand_c {
                        return Err(AppError::forbidden(
                            "UNAUTHORIZED_FOOTPRINT_TARGET",
                            "footprint sponsorship must target a single registered Turq Smart Account",
                        ));
                    }
                } else {
                    let Some(wallet) = db.get_wallet(&cand_c).await? else {
                        return Err(AppError::forbidden(
                            "UNAUTHORIZED_FOOTPRINT_TARGET",
                            "footprint sponsorship targets an unregistered contract",
                        ));
                    };
                    target_wallet = Some((cand_c, wallet.is_frozen));
                }
            }

            let (c_address, is_frozen) = target_wallet.ok_or_else(|| {
                AppError::forbidden(
                    "UNAUTHORIZED_FOOTPRINT_TARGET",
                    "footprint sponsorship requires at least one registered Smart Account ContractData key",
                )
            })?;

            Ok(VerifiedSponsoredTx {
                c_address,
                requires_admin_proof: true,
                is_frozen,
            })
        }
        _ => {
            let detail = "only Soroban InvokeContract, ExtendFootprintTtl, and RestoreFootprint operations may be sponsored";
            tracing::warn!(code = "RELAYER_OPERATION_FORBIDDEN", "{detail}");
            Err(AppError::forbidden_with_detail(
                "RELAYER_OPERATION_FORBIDDEN",
                "This type of transaction is not supported for sponsored submission.",
                detail,
            ))
        }
    }
}

fn primary_address_credentials(creds: &SorobanCredentials) -> Option<&SorobanAddressCredentials> {
    match creds {
        SorobanCredentials::Address(c) | SorobanCredentials::AddressV2(c) => Some(c),
        SorobanCredentials::AddressWithDelegates(d) => Some(&d.address_credentials),
        SorobanCredentials::SourceAccount => None,
    }
}

fn extract_entry_sig_and_payload(
    entry: &SorobanAuthorizationEntry,
    network_id: [u8; 32],
) -> Result<([u8; ML_DSA_65_SIG_LEN], [u8; 32]), AppError> {
    let sig_val = &primary_address_credentials(&entry.credentials)
        .ok_or_else(|| {
            AppError::unauthorized(
                "INVALID_ML_DSA_SIGNATURE",
                "SourceAccount credentials are not supported for ML-DSA verification",
            )
        })?
        .signature;

    let ScVal::Bytes(sig_bytes) = sig_val else {
        return Err(AppError::unauthorized(
            "INVALID_ML_DSA_SIGNATURE",
            "wallet authorization signature must be XDR ScVal::Bytes",
        ));
    };
    let sig_arr: [u8; ML_DSA_65_SIG_LEN] = sig_bytes.as_slice().try_into().map_err(|_| {
        AppError::unauthorized(
            "INVALID_ML_DSA_SIGNATURE",
            "wallet authorization signature must be 3,309 bytes (ML-DSA-65)",
        )
    })?;

    let payload = compute_soroban_auth_payload(entry, network_id)?.ok_or_else(|| {
        AppError::unauthorized(
            "INVALID_ML_DSA_SIGNATURE",
            "unable to compute Soroban auth preimage",
        )
    })?;
    Ok((sig_arr, payload))
}

fn verify_entry_ml_dsa_sig(
    entry: &SorobanAuthorizationEntry,
    owner_ml_dsa_pk: &[u8; ML_DSA_65_PK_LEN],
    network_id: [u8; 32],
) -> Result<(), AppError> {
    let (sig_arr, payload) = extract_entry_sig_and_payload(entry, network_id)?;
    verify_soroban_auth_payload(owner_ml_dsa_pk, &payload, &sig_arr).map_err(|_| {
        AppError::unauthorized(
            "INVALID_ML_DSA_SIGNATURE",
            "ML-DSA-65 Soroban authorization signature verification failed",
        )
    })
}

/// If `xdr_b64` is a single-operation self-call to `c_address.rotate_signer(new_pk)`,
/// returns the validated 1,952-byte non-zero `new_pk`.
#[must_use]
pub fn extract_self_rotate_signer_pk(
    xdr_b64: &str,
    c_address: &str,
) -> Option<[u8; ML_DSA_65_PK_LEN]> {
    let env = parse_v1_envelope(xdr_b64).ok()?;
    if env.tx.operations.len() != 1 {
        return None;
    }
    let OperationBody::InvokeHostFunction(ref ihf) = env.tx.operations[0].body else {
        return None;
    };
    let HostFunction::InvokeContract(ref invoke_args) = ihf.host_function else {
        return None;
    };
    if sc_address_to_strkey(&invoke_args.contract_address).as_deref() != Some(c_address) {
        return None;
    }
    if invoke_args.function_name.0.as_slice() != b"rotate_signer" {
        return None;
    }
    let ScVal::Bytes(pk_bytes) = invoke_args.args.first()? else {
        return None;
    };
    let pk_arr: [u8; ML_DSA_65_PK_LEN] = pk_bytes.as_slice().try_into().ok()?;
    if pk_arr.iter().all(|&b| b == 0) {
        return None;
    }
    Some(pk_arr)
}

/// Computes SHA-256 of arbitrary bytes.
#[must_use]
pub fn sha256_bytes(input: &[u8]) -> [u8; 32] {
    Sha256::digest(input).into()
}

#[cfg(test)]
mod tests {
    use stellar_xdr::{
        InvokeContractArgs, InvokeHostFunctionOp, Memo, MuxedAccount, Operation, Preconditions,
        ScBytes, ScSymbol, ScVec, SequenceNumber,
    };
    use turq_types::NATIVE_XLM_SAC_TESTNET;

    use super::*;
    use crate::tx_builder::{build_invoke_contract_envelope_b64, strkey_to_sc_address};

    const TEST_SOURCE_G: &str = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

    fn build_envelope_with_arg(arg: ScVal) -> String {
        let contract_address =
            strkey_to_sc_address(NATIVE_XLM_SAC_TESTNET).expect("valid contract address");
        let env = TransactionEnvelope::Tx(TransactionV1Envelope {
            tx: Transaction {
                source_account: MuxedAccount::Ed25519(Uint256([0u8; 32])),
                fee: 100,
                seq_num: SequenceNumber(1),
                cond: Preconditions::None,
                memo: Memo::None,
                operations: vec![Operation {
                    source_account: None,
                    body: OperationBody::InvokeHostFunction(InvokeHostFunctionOp {
                        host_function: HostFunction::InvokeContract(InvokeContractArgs {
                            contract_address,
                            function_name: ScSymbol("noop".try_into().expect("symbol")),
                            args: vec![arg].try_into().expect("args"),
                        }),
                        auth: vec![].try_into().expect("auth"),
                    }),
                }]
                .try_into()
                .expect("ops"),
                ext: TransactionExt::V0,
            },
            signatures: vec![].try_into().expect("sigs"),
        });
        env.to_xdr_base64(Limits::none())
            .expect("encode test envelope")
    }

    #[test]
    fn parse_v1_envelope_accepts_normal_invoke_contract() {
        let b64 = build_invoke_contract_envelope_b64(
            TEST_SOURCE_G,
            1,
            NATIVE_XLM_SAC_TESTNET,
            "balance",
            vec![ScVal::Void],
            vec![],
            100,
        )
        .expect("build invoke contract envelope");

        let parsed = parse_v1_envelope(&b64).expect("normal envelope should parse");
        assert_eq!(parsed.tx.operations.len(), 1);
    }

    #[test]
    fn parse_v1_envelope_rejects_deeply_nested_scval_vec() {
        let mut val = ScVal::Void;
        for _ in 0..128 {
            val = ScVal::Vec(Some(ScVec(vec![val].try_into().expect("vec"))));
        }
        let b64 = build_envelope_with_arg(val);

        let err = parse_v1_envelope(&b64).expect_err("depth-128 ScVal::Vec must be rejected");
        match err {
            AppError::BadRequest { code, message, .. } => {
                assert_eq!(code, "INVALID_INPUT");
                assert!(
                    message.to_lowercase().contains("depth"),
                    "expected depth limit error message, got: {message}"
                );
            }
            other => panic!("expected AppError::BadRequest(INVALID_INPUT), got: {other:?}"),
        }
    }

    #[test]
    fn parse_v1_envelope_rejects_oversized_xdr() {
        let oversized = ScVal::Bytes(ScBytes(
            vec![0u8; CLIENT_XDR_LIMITS.len + 1024]
                .try_into()
                .expect("scbytes"),
        ));
        let b64 = build_envelope_with_arg(oversized);

        let err = parse_v1_envelope(&b64).expect_err("oversized envelope must be rejected");
        assert!(
            matches!(
                err,
                AppError::BadRequest {
                    code: "INVALID_INPUT",
                    ..
                }
            ),
            "expected AppError::BadRequest(INVALID_INPUT), got: {err:?}"
        );
    }

    #[test]
    fn xdr_guard_rejections_separate_user_messages_from_technical_details() {
        let relayer_pk = [7u8; 32];
        let v0_env = TransactionEnvelope::TxV0(stellar_xdr::TransactionV0Envelope {
            tx: stellar_xdr::TransactionV0 {
                source_account_ed25519: Uint256([0u8; 32]),
                fee: 100,
                seq_num: SequenceNumber(1),
                time_bounds: None,
                memo: Memo::None,
                operations: vec![].try_into().expect("ops"),
                ext: stellar_xdr::TransactionV0Ext::V0,
            },
            signatures: vec![].try_into().expect("sigs"),
        })
        .to_xdr_base64(Limits::none())
        .expect("encode v0");

        let err = parse_v1_envelope(&v0_env).expect_err("TxV0 must be rejected");
        match err {
            AppError::Forbidden {
                code,
                message,
                technical_detail,
            } => {
                assert_eq!(code, "UNSUPPORTED_ENVELOPE_TYPE");
                assert!(!message.contains("TransactionV1Envelope"));
                assert!(technical_detail
                    .as_deref()
                    .unwrap_or("")
                    .contains("TransactionV1Envelope"));
            }
            other => panic!("expected Forbidden, got: {other:?}"),
        }

        let source_auth_b64 = build_invoke_contract_envelope_b64(
            TEST_SOURCE_G,
            1,
            NATIVE_XLM_SAC_TESTNET,
            "transfer",
            vec![],
            vec![SorobanAuthorizationEntry {
                credentials: SorobanCredentials::SourceAccount,
                root_invocation: stellar_xdr::SorobanAuthorizedInvocation {
                    function: stellar_xdr::SorobanAuthorizedFunction::ContractFn(
                        InvokeContractArgs {
                            contract_address: strkey_to_sc_address(NATIVE_XLM_SAC_TESTNET)
                                .expect("sac"),
                            function_name: ScSymbol("transfer".try_into().expect("sym")),
                            args: vec![].try_into().expect("args"),
                        },
                    ),
                    sub_invocations: vec![].try_into().expect("subs"),
                },
            }],
            100,
        )
        .expect("build source auth envelope");

        let auth_err =
            validate_sponsored_xdr(&source_auth_b64, &relayer_pk).expect_err("SourceAccount auth");
        match auth_err {
            AppError::Forbidden {
                code,
                message,
                technical_detail,
            } => {
                assert_eq!(code, "RELAYER_AUTH_FORBIDDEN");
                assert!(!message.contains("SorobanCredentials"));
                assert!(!message.contains("SourceAccount"));
                assert!(technical_detail
                    .as_deref()
                    .unwrap_or("")
                    .contains("SorobanCredentials::SourceAccount"));
            }
            other => panic!("expected Forbidden, got: {other:?}"),
        }
    }

    fn build_nested_delegate_chain(
        levels: usize,
        leaf_address: ScAddress,
        intermediate_address: &ScAddress,
    ) -> SorobanDelegateSignature {
        assert!(levels >= 1, "delegate chain must have at least one level");
        let mut node = crate::test_fixtures::delegate_signature_sc(leaf_address, vec![]);
        for _ in 1..levels {
            node = crate::test_fixtures::delegate_signature_sc(
                intermediate_address.clone(),
                vec![node],
            );
        }
        node
    }

    #[test]
    fn validate_sponsored_xdr_enforces_max_delegate_depth_and_relayer_details() {
        let relayer_pk = [7u8; 32];
        let relayer_sc = ScAddress::Account(AccountId(PublicKey::PublicKeyTypeEd25519(Uint256(
            relayer_pk,
        ))));
        let safe_contract = strkey_to_sc_address(NATIVE_XLM_SAC_TESTNET).expect("sac");
        let invocation = crate::test_fixtures::contract_invocation(
            NATIVE_XLM_SAC_TESTNET,
            "transfer",
            vec![],
            vec![],
        );

        // Exactly MAX_DELEGATE_DEPTH levels (depths 0..=7) with non-relayer addresses is accepted.
        let allowed_delegate =
            build_nested_delegate_chain(MAX_DELEGATE_DEPTH, safe_contract.clone(), &safe_contract);
        let allowed_entry = crate::test_fixtures::AuthEntryBuilder::address_with_delegates_sc(
            safe_contract.clone(),
            vec![allowed_delegate],
            invocation.clone(),
        )
        .build();
        let allowed_b64 = build_invoke_contract_envelope_b64(
            TEST_SOURCE_G,
            1,
            NATIVE_XLM_SAC_TESTNET,
            "transfer",
            vec![],
            vec![allowed_entry],
            100,
        )
        .expect("build allowed delegate envelope");
        validate_sponsored_xdr(&allowed_b64, &relayer_pk)
            .expect("delegate chain within MAX_DELEGATE_DEPTH should be accepted");

        // MAX_DELEGATE_DEPTH + 1 levels (reaches depth 8) is rejected with RELAYER_AUTH_FORBIDDEN.
        let too_deep_delegate = build_nested_delegate_chain(
            MAX_DELEGATE_DEPTH + 1,
            safe_contract.clone(),
            &safe_contract,
        );
        let too_deep_entry = crate::test_fixtures::AuthEntryBuilder::address_with_delegates_sc(
            safe_contract.clone(),
            vec![too_deep_delegate],
            invocation.clone(),
        )
        .build();
        let too_deep_b64 = build_invoke_contract_envelope_b64(
            TEST_SOURCE_G,
            1,
            NATIVE_XLM_SAC_TESTNET,
            "transfer",
            vec![],
            vec![too_deep_entry],
            100,
        )
        .expect("build deep delegate envelope");
        match validate_sponsored_xdr(&too_deep_b64, &relayer_pk)
            .expect_err("depth-8 delegate chain must be rejected")
        {
            AppError::Forbidden {
                code,
                message,
                technical_detail,
            } => {
                assert_eq!(code, "RELAYER_AUTH_FORBIDDEN");
                assert_eq!(
                    message,
                    "This transaction uses an unsupported authorization setup."
                );
                assert_eq!(
                    technical_detail.as_deref(),
                    Some("authorization delegate nesting exceeds maximum allowed depth")
                );
            }
            other => panic!("expected Forbidden, got: {other:?}"),
        }

        // Relayer referenced at primary AddressV2, delegated primary address, and nested delegate
        // each preserve their distinct technical_detail messages.
        let relayer_cases = [
            (
                crate::test_fixtures::AuthEntryBuilder::address_v2_sc(
                    relayer_sc.clone(),
                    invocation.clone(),
                )
                .build(),
                "authorization credentials must not reference the relayer account",
            ),
            (
                crate::test_fixtures::AuthEntryBuilder::address_with_delegates_sc(
                    relayer_sc.clone(),
                    vec![],
                    invocation.clone(),
                )
                .build(),
                "delegated authorization credentials must not reference the relayer account",
            ),
            (
                crate::test_fixtures::AuthEntryBuilder::address_with_delegates_sc(
                    safe_contract.clone(),
                    vec![build_nested_delegate_chain(
                        MAX_DELEGATE_DEPTH,
                        relayer_sc.clone(),
                        &safe_contract,
                    )],
                    invocation,
                )
                .build(),
                "authorization delegates must not reference the relayer account",
            ),
        ];

        for (entry, expected_detail) in relayer_cases {
            let b64 = build_invoke_contract_envelope_b64(
                TEST_SOURCE_G,
                1,
                NATIVE_XLM_SAC_TESTNET,
                "transfer",
                vec![],
                vec![entry],
                100,
            )
            .expect("build relayer auth envelope");
            match validate_sponsored_xdr(&b64, &relayer_pk)
                .expect_err("relayer reference must be rejected")
            {
                AppError::Forbidden {
                    code,
                    message,
                    technical_detail,
                } => {
                    assert_eq!(code, "RELAYER_AUTH_FORBIDDEN");
                    assert_eq!(
                        message,
                        "This transaction uses an unsupported authorization setup."
                    );
                    assert_eq!(technical_detail.as_deref(), Some(expected_detail));
                }
                other => panic!("expected Forbidden, got: {other:?}"),
            }
        }
    }
}
