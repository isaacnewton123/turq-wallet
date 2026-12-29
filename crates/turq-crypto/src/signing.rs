//! Domain-separated ML-DSA-65 signing, verification, and scoped token hashing.

use ml_dsa::{EncodedSignature, EncodedVerifyingKey, MlDsa65, Signature, VerifyingKey};
use sha2::{Digest, Sha256};
use stellar_strkey::Contract;
use subtle::ConstantTimeEq;

use crate::error::CryptoError;
use crate::keys::{TurqKeypair, ML_DSA_65_PK_LEN, ML_DSA_65_SIG_LEN};

/// FIPS 204 context string reserved for Soroban `TurqAccount::__check_auth`.
pub const CONTEXT_ONCHAIN_AUTH: &[u8] = b"turq:soroban-auth:v1";

/// FIPS 204 context string reserved for off-chain personal and dApp messages.
pub const CONTEXT_OFFCHAIN_MSG: &[u8] = b"turq:message:v1";

/// FIPS 204 context string reserved for browser-to-server administrative proofs.
pub const CONTEXT_ADMIN_PROOF: &[u8] = b"turq:admin-proof:v1";

/// Domain label used inside browser-to-server administrative proofs.
pub const ADMIN_PROOF_DOMAIN: &str = "turq-admin:v1";

const ADMIN_PROOF_DOMAIN_PREFIX: &str = "turq-admin:";

/// Maximum allowed clock skew/validity window (in seconds) for admin proofs.
pub const ADMIN_PROOF_MAX_SKEW_SECS: u64 = 60;

const OFFCHAIN_MSG_PREFIX: &[u8] = b"Turq Signed Message:\n";

impl TurqKeypair {
    fn sign_with_context(
        &self,
        message: &[u8],
        context: &[u8],
    ) -> Result<[u8; ML_DSA_65_SIG_LEN], CryptoError> {
        let sk = Self::expand_signing_key(self.seed());
        let sig = sk
            .expanded_key()
            .sign_deterministic(message, context)
            .map_err(|_| CryptoError::SigningFailed)?;
        let encoded = sig.encode();
        let mut out = [0u8; ML_DSA_65_SIG_LEN];
        out.copy_from_slice(encoded.as_slice());
        Ok(out)
    }

    /// Signs a 32-byte Soroban `signature_payload` under `CONTEXT_ONCHAIN_AUTH`.
    pub fn sign_soroban_auth_payload(
        &self,
        signature_payload: &[u8; 32],
    ) -> Result<[u8; ML_DSA_65_SIG_LEN], CryptoError> {
        self.sign_with_context(signature_payload, CONTEXT_ONCHAIN_AUTH)
    }

    /// Signs a domain-bound off-chain message digest under `CONTEXT_OFFCHAIN_MSG`.
    pub fn sign_offchain_message(
        &self,
        domain: &str,
        c_address: &str,
        timestamp_unix_secs: u64,
        payload: &[u8],
    ) -> Result<[u8; ML_DSA_65_SIG_LEN], CryptoError> {
        if is_reserved_admin_domain(domain) {
            return Err(CryptoError::InvalidProof(
                "reserved admin domain cannot be used for off-chain message signing",
            ));
        }
        let digest =
            compute_offchain_message_digest(domain, c_address, timestamp_unix_secs, payload)?;
        self.sign_with_context(&digest, CONTEXT_OFFCHAIN_MSG)
    }
}

fn is_reserved_admin_domain(domain: &str) -> bool {
    let trimmed = domain.trim();
    trimmed.eq_ignore_ascii_case(ADMIN_PROOF_DOMAIN)
        || trimmed
            .get(..ADMIN_PROOF_DOMAIN_PREFIX.len())
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case(ADMIN_PROOF_DOMAIN_PREFIX))
}

fn verify_raw_with_context(
    public_key: &[u8; ML_DSA_65_PK_LEN],
    message: &[u8],
    context: &[u8],
    signature: &[u8; ML_DSA_65_SIG_LEN],
) -> Result<(), CryptoError> {
    let vk_bytes = EncodedVerifyingKey::<MlDsa65>::try_from(public_key.as_slice())
        .map_err(|_| CryptoError::InvalidSignature)?;
    let vk = VerifyingKey::<MlDsa65>::decode(&vk_bytes);

    let sig_bytes = EncodedSignature::<MlDsa65>::try_from(signature.as_slice())
        .map_err(|_| CryptoError::InvalidSignature)?;
    let sig = Signature::<MlDsa65>::decode(&sig_bytes).ok_or(CryptoError::InvalidSignature)?;

    if vk.verify_with_context(message, context, &sig) {
        Ok(())
    } else {
        Err(CryptoError::InvalidSignature)
    }
}

/// Verifies a Soroban `signature_payload` signature under `CONTEXT_ONCHAIN_AUTH`.
pub fn verify_soroban_auth_payload(
    public_key: &[u8; ML_DSA_65_PK_LEN],
    signature_payload: &[u8; 32],
    signature: &[u8; ML_DSA_65_SIG_LEN],
) -> Result<(), CryptoError> {
    verify_raw_with_context(
        public_key,
        signature_payload,
        CONTEXT_ONCHAIN_AUTH,
        signature,
    )
}

/// Computes the canonical 32-byte digest for off-chain messages and admin proofs.
pub fn compute_offchain_message_digest(
    domain: &str,
    c_address: &str,
    timestamp_unix_secs: u64,
    payload: &[u8],
) -> Result<[u8; 32], CryptoError> {
    if domain.is_empty() {
        return Err(CryptoError::InvalidProof("domain must not be empty"));
    }
    let domain_len = u16::try_from(domain.len())
        .map_err(|_| CryptoError::InvalidProof("domain exceeds u16::MAX"))?;
    Contract::from_string(c_address).map_err(|_| CryptoError::InvalidAddress)?;
    let payload_len = u32::try_from(payload.len())
        .map_err(|_| CryptoError::InvalidProof("payload exceeds u32::MAX"))?;

    let mut hasher = Sha256::new();
    hasher.update(OFFCHAIN_MSG_PREFIX);
    hasher.update(domain_len.to_be_bytes());
    hasher.update(domain.as_bytes());
    hasher.update(c_address.as_bytes());
    hasher.update(timestamp_unix_secs.to_be_bytes());
    hasher.update(payload_len.to_be_bytes());
    hasher.update(payload);
    Ok(hasher.finalize().into())
}

/// Verifies an off-chain message signature under `CONTEXT_OFFCHAIN_MSG`.
pub fn verify_offchain_message(
    public_key: &[u8; ML_DSA_65_PK_LEN],
    domain: &str,
    c_address: &str,
    timestamp_unix_secs: u64,
    payload: &[u8],
    signature: &[u8; ML_DSA_65_SIG_LEN],
) -> Result<(), CryptoError> {
    let digest = compute_offchain_message_digest(domain, c_address, timestamp_unix_secs, payload)?;
    verify_raw_with_context(public_key, &digest, CONTEXT_OFFCHAIN_MSG, signature)
}

/// Builds canonical browser-to-server admin proof payload bytes:
/// `UPPERCASE(method) || "\n" || path_and_query || "\n" || sha256_hex(body) || "\n" || nonce`.
pub fn build_admin_proof_payload(
    http_method: &str,
    canonical_path_and_query: &str,
    raw_body: &[u8],
    nonce: &str,
) -> Result<Vec<u8>, CryptoError> {
    let method_trimmed = http_method.trim();
    if method_trimmed.is_empty() || !method_trimmed.bytes().all(|b| b.is_ascii_alphabetic()) {
        return Err(CryptoError::InvalidProof("invalid HTTP method"));
    }
    if !canonical_path_and_query.starts_with('/')
        || canonical_path_and_query.contains('\n')
        || canonical_path_and_query.contains('\r')
    {
        return Err(CryptoError::InvalidProof("invalid request path"));
    }
    if nonce.is_empty() || nonce.contains('\n') || nonce.contains('\r') {
        return Err(CryptoError::InvalidProof("invalid admin proof nonce"));
    }

    let body_hash_hex = hex::encode(Sha256::digest(raw_body));

    let canonical = format!(
        "{}\n{}\n{}\n{}",
        method_trimmed.to_ascii_uppercase(),
        canonical_path_and_query,
        body_hash_hex,
        nonce
    );
    Ok(canonical.into_bytes())
}

/// Signs an HTTP administrative proof under `CONTEXT_ADMIN_PROOF` and `ADMIN_PROOF_DOMAIN`.
pub fn sign_admin_proof(
    keypair: &TurqKeypair,
    c_address: &str,
    timestamp_unix_secs: u64,
    http_method: &str,
    canonical_path_and_query: &str,
    raw_body: &[u8],
    nonce: &str,
) -> Result<[u8; ML_DSA_65_SIG_LEN], CryptoError> {
    let payload =
        build_admin_proof_payload(http_method, canonical_path_and_query, raw_body, nonce)?;
    let digest = compute_offchain_message_digest(
        ADMIN_PROOF_DOMAIN,
        c_address,
        timestamp_unix_secs,
        &payload,
    )?;
    keypair.sign_with_context(&digest, CONTEXT_ADMIN_PROOF)
}

/// Verifies an HTTP administrative proof under `CONTEXT_ADMIN_PROOF` including the `<= 60s` timestamp window.
#[expect(
    clippy::too_many_arguments,
    reason = "admin proof verification binds all HTTP request components explicitly"
)]
pub fn verify_admin_proof(
    public_key: &[u8; ML_DSA_65_PK_LEN],
    c_address: &str,
    timestamp_unix_secs: u64,
    server_now_unix_secs: u64,
    http_method: &str,
    canonical_path_and_query: &str,
    raw_body: &[u8],
    nonce: &str,
    signature: &[u8; ML_DSA_65_SIG_LEN],
) -> Result<(), CryptoError> {
    if server_now_unix_secs.abs_diff(timestamp_unix_secs) > ADMIN_PROOF_MAX_SKEW_SECS {
        return Err(CryptoError::InvalidProof("timestamp outside 60s window"));
    }
    let payload =
        build_admin_proof_payload(http_method, canonical_path_and_query, raw_body, nonce)?;
    let digest = compute_offchain_message_digest(
        ADMIN_PROOF_DOMAIN,
        c_address,
        timestamp_unix_secs,
        &payload,
    )?;
    verify_raw_with_context(public_key, &digest, CONTEXT_ADMIN_PROOF, signature)
}

/// Computes the SHA-256 hash stored for a `turq_tok_...` scoped agent bearer token.
#[must_use]
pub fn hash_scoped_token(raw_token: &str) -> [u8; 32] {
    Sha256::digest(raw_token.as_bytes()).into()
}

/// Compares a raw `turq_tok_...` token against a stored SHA-256 hash in constant time.
#[must_use]
pub fn verify_scoped_token_hash(raw_token: &str, expected_hash: &[u8; 32]) -> bool {
    let computed = hash_scoped_token(raw_token);
    computed.ct_eq(expected_hash).into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::address::derive_smart_account_address;
    use crate::keys::MlDsaSeed;

    #[test]
    fn offchain_context_signature_over_admin_digest_fails_verify_admin_proof() {
        let kp = TurqKeypair::from_seed(&MlDsaSeed::from_bytes([0x11u8; 32]));
        let c_addr = derive_smart_account_address(
            "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
            "Test SDF Network ; September 2015",
            kp.public_key_bytes(),
        )
        .expect("derive address");
        let ts = 1_790_000_100;
        let nonce = "nonce_context_separation_1234";
        let path = format!("/api/v1/tokens/{c_addr}");
        let payload = build_admin_proof_payload("GET", &path, &[], nonce).expect("payload");
        let digest =
            compute_offchain_message_digest(ADMIN_PROOF_DOMAIN, &c_addr, ts, &payload).unwrap();

        let offchain_ctx_sig = kp
            .sign_with_context(&digest, CONTEXT_OFFCHAIN_MSG)
            .expect("sign under CONTEXT_OFFCHAIN_MSG");

        // Valid under CONTEXT_OFFCHAIN_MSG, but MUST fail verify_admin_proof (CONTEXT_ADMIN_PROOF).
        assert!(verify_offchain_message(
            kp.public_key_bytes(),
            ADMIN_PROOF_DOMAIN,
            &c_addr,
            ts,
            &payload,
            &offchain_ctx_sig
        )
        .is_ok());
        assert_eq!(
            verify_admin_proof(
                kp.public_key_bytes(),
                &c_addr,
                ts,
                ts + 5,
                "GET",
                &path,
                &[],
                nonce,
                &offchain_ctx_sig,
            ),
            Err(CryptoError::InvalidSignature)
        );
    }
}
