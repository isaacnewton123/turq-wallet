//! Shared Soroban `NATIVE_XLM_SAC_TESTNET` transfer XDR builders for
//! `turq-server` integration test suites.

#![allow(dead_code)]

use stellar_xdr::{ScBytes, ScVal};
use turq_crypto::{TurqKeypair, ML_DSA_65_SIG_LEN};
use turq_server::{
    test_fixtures::{contract_invocation, sc_addr, AuthEntryBuilder},
    tx_builder::{
        build_invoke_contract_envelope_b64, i128_to_scval, sign_soroban_auth_entries,
        strkey_to_sc_address,
    },
};
use turq_types::{NATIVE_XLM_SAC_TESTNET, STELLAR_TESTNET_PASSPHRASE};

use super::TestHarness;

/// Signature mode for direct `NATIVE_XLM_SAC_TESTNET` transfer envelopes.
#[derive(Clone, Copy)]
pub enum TransferAuthSignature<'a> {
    /// Attach a zero-filled `ML_DSA_65_SIG_LEN` dummy signature without signing.
    DummyZeroFilled,
    /// Sign the Soroban authorization entries with the given ML-DSA-65 keypair.
    Signed(&'a TurqKeypair),
}

/// Explicit parameters for building a direct `NATIVE_XLM_SAC_TESTNET` transfer envelope.
#[derive(Debug, Clone, Copy)]
pub struct DirectTransferXdrParams<'a> {
    pub relayer_g: &'a str,
    pub c_address: &'a str,
    pub recipient_g: &'a str,
    pub amount_stroops: i128,
    pub nonce: i64,
    pub expiration_ledger: u32,
}

/// Builds a `NATIVE_XLM_SAC_TESTNET` `transfer` transaction envelope with either a
/// zero-filled dummy signature or a real ML-DSA-65 signature via `sign_soroban_auth_entries`.
pub fn build_direct_transfer_xdr(
    params: &DirectTransferXdrParams<'_>,
    signature: TransferAuthSignature<'_>,
) -> String {
    let mut auth_builder = AuthEntryBuilder::address_v2(
        params.c_address,
        contract_invocation(
            NATIVE_XLM_SAC_TESTNET,
            "transfer",
            vec![
                sc_addr(params.c_address),
                sc_addr(params.recipient_g),
                i128_to_scval(params.amount_stroops),
            ],
            vec![],
        ),
    )
    .with_nonce(params.nonce)
    .with_expiration_ledger(params.expiration_ledger);

    if matches!(signature, TransferAuthSignature::DummyZeroFilled) {
        let dummy_sig = vec![0u8; ML_DSA_65_SIG_LEN];
        auth_builder = auth_builder.with_signature(ScVal::Bytes(ScBytes(
            dummy_sig.try_into().expect("dummy sig bytes"),
        )));
    }

    let envelope_xdr = build_invoke_contract_envelope_b64(
        params.relayer_g,
        10,
        NATIVE_XLM_SAC_TESTNET,
        "transfer",
        vec![
            ScVal::Address(strkey_to_sc_address(params.c_address).expect("c_address")),
            ScVal::Address(strkey_to_sc_address(params.recipient_g).expect("recipient_g")),
            i128_to_scval(params.amount_stroops),
        ],
        vec![auth_builder.build()],
        100,
    )
    .expect("build direct transfer xdr");

    match signature {
        TransferAuthSignature::DummyZeroFilled => envelope_xdr,
        TransferAuthSignature::Signed(kp) => sign_soroban_auth_entries(
            &envelope_xdr,
            STELLAR_TESTNET_PASSPHRASE,
            params.c_address,
            kp,
            params.expiration_ledger,
        )
        .expect("sign soroban auth entries"),
    }
}

/// Runs Recording Mode simulation for a `NATIVE_XLM_SAC_TESTNET` `transfer` via the
/// harness relayer and signs the resulting Soroban authorization entries with `kp`.
pub async fn prepare_signed_transfer_xdr(
    harness: &TestHarness,
    kp: &TurqKeypair,
    c_address: &str,
    recipient: &str,
    amount_stroops: i128,
    expiration_ledger: u32,
) -> String {
    let (unsigned_xdr, _) = harness
        .state
        .relayer
        .prepare_recording_proposal_xdr(
            NATIVE_XLM_SAC_TESTNET,
            "transfer",
            vec![
                ScVal::Address(strkey_to_sc_address(c_address).expect("c_address")),
                ScVal::Address(strkey_to_sc_address(recipient).expect("recipient")),
                i128_to_scval(amount_stroops),
            ],
        )
        .await
        .expect("recording");

    sign_soroban_auth_entries(
        &unsigned_xdr,
        STELLAR_TESTNET_PASSPHRASE,
        c_address,
        kp,
        expiration_ledger,
    )
    .expect("sign")
}
