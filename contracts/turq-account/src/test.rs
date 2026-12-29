extern crate std;

use crate::{
    AccountError, TurqAccount, TurqAccountClient, CONTEXT_ONCHAIN_AUTH, PUBLIC_KEY_LEN,
    SIGNATURE_LEN,
};
use proptest::prelude::*;
use soroban_sdk::auth::{Context, ContractContext};
use soroban_sdk::testutils::{Address as _, EnvTestConfig};
use soroban_sdk::{symbol_short, vec, Address, BytesN, Env, IntoVal, Symbol, Val, Vec};
use turq_crypto::{
    compute_offchain_message_digest, MlDsaSeed, SecretMnemonic, TurqKeypair, CONTEXT_OFFCHAIN_MSG,
};

const TEST_MNEMONIC_24: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art";
const TEST_OFFCHAIN_ADDR: &str = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";

fn test_env() -> Env {
    Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    })
}

fn kp_from_seed_byte(b: u8) -> TurqKeypair {
    TurqKeypair::from_seed(&MlDsaSeed::from_bytes([b; 32]))
}

fn pk_bytes(env: &Env, kp: &TurqKeypair) -> BytesN<PUBLIC_KEY_LEN> {
    BytesN::from_array(env, kp.public_key_bytes())
}

fn sign_payload(env: &Env, kp: &TurqKeypair, payload: &[u8; 32]) -> BytesN<SIGNATURE_LEN> {
    let sig = kp
        .sign_soroban_auth_payload(payload)
        .expect("valid ML-DSA-65 signing");
    BytesN::from_array(env, &sig)
}

fn token_transfer_ctx(
    env: &Env,
    token: &Address,
    from: &Address,
    to: &Address,
    amount: i128,
) -> Context {
    let args: Vec<Val> = vec![
        env,
        from.into_val(env),
        to.into_val(env),
        amount.into_val(env),
    ];
    Context::Contract(ContractContext {
        contract: token.clone(),
        fn_name: symbol_short!("transfer"),
        args,
    })
}

fn token_approve_ctx(
    env: &Env,
    token: &Address,
    from: &Address,
    spender: &Address,
    amount: i128,
    live_until_ledger: u32,
) -> Context {
    let args: Vec<Val> = vec![
        env,
        from.into_val(env),
        spender.into_val(env),
        amount.into_val(env),
        live_until_ledger.into_val(env),
    ];
    Context::Contract(ContractContext {
        contract: token.clone(),
        fn_name: symbol_short!("approve"),
        args,
    })
}

fn token_burn_ctx(env: &Env, token: &Address, from: &Address, amount: i128) -> Context {
    let args: Vec<Val> = vec![env, from.into_val(env), amount.into_val(env)];
    Context::Contract(ContractContext {
        contract: token.clone(),
        fn_name: Symbol::new(env, "burn"),
        args,
    })
}

fn token_burn_from_ctx(
    env: &Env,
    token: &Address,
    spender: &Address,
    from: &Address,
    amount: i128,
) -> Context {
    let args: Vec<Val> = vec![
        env,
        spender.into_val(env),
        from.into_val(env),
        amount.into_val(env),
    ];
    Context::Contract(ContractContext {
        contract: token.clone(),
        fn_name: Symbol::new(env, "burn_from"),
        args,
    })
}

fn token_transfer_from_ctx(
    env: &Env,
    token: &Address,
    spender: &Address,
    from: &Address,
    to: &Address,
    amount: i128,
) -> Context {
    let args: Vec<Val> = vec![
        env,
        spender.into_val(env),
        from.into_val(env),
        to.into_val(env),
        amount.into_val(env),
    ];
    Context::Contract(ContractContext {
        contract: token.clone(),
        fn_name: Symbol::new(env, "transfer_from"),
        args,
    })
}

fn token_transfer_muxed_ctx(
    env: &Env,
    token: &Address,
    from: &Address,
    to: &Address,
    amount: i128,
) -> Context {
    let args: Vec<Val> = vec![
        env,
        from.into_val(env),
        to.into_val(env),
        amount.into_val(env),
    ];
    Context::Contract(ContractContext {
        contract: token.clone(),
        fn_name: Symbol::new(env, "transfer_muxed"),
        args,
    })
}

fn self_ctx(account: &Address, fn_name: Symbol, args: Vec<Val>) -> Context {
    Context::Contract(ContractContext {
        contract: account.clone(),
        fn_name,
        args,
    })
}

#[test]
fn constructor_and_views_work() {
    let env = test_env();
    let kp = TurqKeypair::from_mnemonic(
        &SecretMnemonic::parse_24_words(TEST_MNEMONIC_24).expect("valid mnemonic"),
    )
    .expect("valid kp");
    let pk = pk_bytes(&env, &kp);

    let addr = env.register(TurqAccount, (pk.clone(),));
    let client = TurqAccountClient::new(&env, &addr);

    assert_eq!(client.get_owner(), pk);
    assert!(!client.is_frozen());
    assert_eq!(client.get_max_per_tx(), None);
}

#[test]
#[should_panic(expected = "Error(Contract, #5)")]
fn constructor_rejects_all_zero_public_key() {
    let env = test_env();
    let zero_pk = BytesN::from_array(&env, &[0u8; PUBLIC_KEY_LEN]);
    let _ = env.register(TurqAccount, (zero_pk,));
}

#[test]
fn check_auth_accepts_valid_mldsa65_and_rejects_corrupted_or_cross_context_sig() {
    let env = test_env();
    let kp = kp_from_seed_byte(0x11);
    let wrong_kp = kp_from_seed_byte(0x22);
    let pk = pk_bytes(&env, &kp);
    let addr = env.register(TurqAccount, (pk,));

    let payload_arr = [0xA5_u8; 32];
    let payload = BytesN::from_array(&env, &payload_arr);
    let token = Address::generate(&env);
    let recipient = Address::generate(&env);
    let contexts = vec![
        &env,
        token_transfer_ctx(&env, &token, &addr, &recipient, 10_000_000),
    ];

    let valid_sig = sign_payload(&env, &kp, &payload_arr);
    let ok = env.try_invoke_contract_check_auth::<AccountError>(
        &addr,
        &payload,
        valid_sig.clone().into_val(&env),
        &contexts,
    );
    assert!(ok.is_ok());

    let mut bad_bytes = valid_sig.to_array();
    bad_bytes[0] ^= 0x01;
    let bad_sig = BytesN::from_array(&env, &bad_bytes);
    let bad_res = env.try_invoke_contract_check_auth::<AccountError>(
        &addr,
        &payload,
        bad_sig.into_val(&env),
        &contexts,
    );
    assert!(bad_res.is_err());

    let wrong_sig = sign_payload(&env, &wrong_kp, &payload_arr);
    let wrong_res = env.try_invoke_contract_check_auth::<AccountError>(
        &addr,
        &payload,
        wrong_sig.into_val(&env),
        &contexts,
    );
    assert!(wrong_res.is_err());

    // Off-chain context (`turq:message:v1`) cannot pass on-chain `__check_auth`.
    assert_ne!(CONTEXT_OFFCHAIN_MSG, CONTEXT_ONCHAIN_AUTH);
    let digest = compute_offchain_message_digest(
        "pulse.turq.local",
        TEST_OFFCHAIN_ADDR,
        1_700_000_000,
        b"msg",
    )
    .expect("digest");
    let offchain_sig = kp
        .sign_offchain_message(
            "pulse.turq.local",
            TEST_OFFCHAIN_ADDR,
            1_700_000_000,
            b"msg",
        )
        .expect("offchain sign");
    let cross_res = env.try_invoke_contract_check_auth::<AccountError>(
        &addr,
        &BytesN::from_array(&env, &digest),
        BytesN::from_array(&env, &offchain_sig).into_val(&env),
        &contexts,
    );
    assert!(cross_res.is_err());
}

#[test]
fn freeze_blocks_external_calls_but_allows_unfreeze_and_rotate_signer() {
    let env = test_env();
    env.mock_all_auths();

    let kp = kp_from_seed_byte(0x33);
    let new_kp = kp_from_seed_byte(0x44);
    let addr = env.register(TurqAccount, (pk_bytes(&env, &kp),));
    let client = TurqAccountClient::new(&env, &addr);

    client.set_frozen(&true);
    assert!(client.is_frozen());

    let payload_arr = [0x5A_u8; 32];
    let payload = BytesN::from_array(&env, &payload_arr);
    let sig = sign_payload(&env, &kp, &payload_arr);

    let token = Address::generate(&env);
    let recipient = Address::generate(&env);
    let transfer_ctxs = vec![
        &env,
        token_transfer_ctx(&env, &token, &addr, &recipient, 1_000_000),
    ];
    let frozen_res = env.try_invoke_contract_check_auth::<AccountError>(
        &addr,
        &payload,
        sig.clone().into_val(&env),
        &transfer_ctxs,
    );
    assert_eq!(frozen_res, Err(Ok(AccountError::AccountFrozen)));

    // Self-call `set_frozen(false)` is permitted even while frozen.
    let unfreeze_exact = vec![
        &env,
        self_ctx(
            &addr,
            Symbol::new(&env, "set_frozen"),
            vec![&env, false.into_val(&env)],
        ),
    ];
    assert!(env
        .try_invoke_contract_check_auth::<AccountError>(
            &addr,
            &payload,
            sig.clone().into_val(&env),
            &unfreeze_exact,
        )
        .is_ok());

    // Self-call `rotate_signer` is also permitted while frozen.
    let rotate_exact = vec![
        &env,
        self_ctx(
            &addr,
            Symbol::new(&env, "rotate_signer"),
            vec![&env, pk_bytes(&env, &new_kp).into_val(&env)],
        ),
    ];
    assert!(env
        .try_invoke_contract_check_auth::<AccountError>(
            &addr,
            &payload,
            sig.clone().into_val(&env),
            &rotate_exact,
        )
        .is_ok());

    // Empty auth_contexts is rejected while frozen.
    assert_eq!(
        env.try_invoke_contract_check_auth::<AccountError>(
            &addr,
            &payload,
            sig.clone().into_val(&env),
            &vec![&env],
        ),
        Err(Ok(AccountError::AccountFrozen))
    );

    client.set_frozen(&false);
    assert!(env
        .try_invoke_contract_check_auth::<AccountError>(
            &addr,
            &payload,
            sig.into_val(&env),
            &transfer_ctxs,
        )
        .is_ok());

    assert_eq!(
        client.try_rotate_signer(&BytesN::from_array(&env, &[0u8; PUBLIC_KEY_LEN])),
        Err(Ok(AccountError::InvalidPublicKey))
    );
    client.rotate_signer(&pk_bytes(&env, &new_kp));
    assert_eq!(client.get_owner(), pk_bytes(&env, &new_kp));

    let old_sig = sign_payload(&env, &kp, &payload_arr);
    assert!(env
        .try_invoke_contract_check_auth::<AccountError>(
            &addr,
            &payload,
            old_sig.into_val(&env),
            &transfer_ctxs,
        )
        .is_err());

    let new_sig = sign_payload(&env, &new_kp, &payload_arr);
    assert!(env
        .try_invoke_contract_check_auth::<AccountError>(
            &addr,
            &payload,
            new_sig.into_val(&env),
            &transfer_ctxs,
        )
        .is_ok());
}

#[test]
fn max_per_tx_enforces_cap_on_transfer_and_approve_and_updates() {
    let env = test_env();
    env.mock_all_auths();

    let kp = kp_from_seed_byte(0x77);
    let addr = env.register(TurqAccount, (pk_bytes(&env, &kp),));
    let client = TurqAccountClient::new(&env, &addr);

    assert_eq!(
        client.try_set_max_per_tx(&Some(-5_i128)),
        Err(Ok(AccountError::InvalidAmount))
    );
    client.set_max_per_tx(&Some(100_000_000_i128));
    assert_eq!(client.get_max_per_tx(), Some(100_000_000_i128));

    let payload_arr = [0x99_u8; 32];
    let payload = BytesN::from_array(&env, &payload_arr);
    let sig = sign_payload(&env, &kp, &payload_arr);
    let token = Address::generate(&env);
    let other = Address::generate(&env);

    assert!(env
        .try_invoke_contract_check_auth::<AccountError>(
            &addr,
            &payload,
            sig.clone().into_val(&env),
            &vec![
                &env,
                token_transfer_ctx(&env, &token, &addr, &other, 100_000_000)
            ],
        )
        .is_ok());
    assert!(env
        .try_invoke_contract_check_auth::<AccountError>(
            &addr,
            &payload,
            sig.clone().into_val(&env),
            &vec![
                &env,
                token_approve_ctx(&env, &token, &addr, &other, 100_000_000, 1_000),
            ],
        )
        .is_ok());

    assert_eq!(
        env.try_invoke_contract_check_auth::<AccountError>(
            &addr,
            &payload,
            sig.clone().into_val(&env),
            &vec![
                &env,
                token_transfer_ctx(&env, &token, &addr, &other, 100_000_001)
            ],
        ),
        Err(Ok(AccountError::ExceedsMaxPerTx))
    );
    assert_eq!(
        env.try_invoke_contract_check_auth::<AccountError>(
            &addr,
            &payload,
            sig.clone().into_val(&env),
            &vec![
                &env,
                token_approve_ctx(&env, &token, &addr, &other, 100_000_001, 1_000),
            ],
        ),
        Err(Ok(AccountError::ExceedsMaxPerTx))
    );

    assert_eq!(
        env.try_invoke_contract_check_auth::<AccountError>(
            &addr,
            &payload,
            sig.clone().into_val(&env),
            &vec![&env, token_transfer_ctx(&env, &token, &addr, &other, -1)],
        ),
        Err(Ok(AccountError::InvalidAmount))
    );
    let malformed = Context::Contract(ContractContext {
        contract: token.clone(),
        fn_name: symbol_short!("transfer"),
        args: vec![&env, addr.into_val(&env), other.into_val(&env)],
    });
    assert_eq!(
        env.try_invoke_contract_check_auth::<AccountError>(
            &addr,
            &payload,
            sig.clone().into_val(&env),
            &vec![&env, malformed],
        ),
        Err(Ok(AccountError::InvalidContextShape))
    );

    client.set_max_per_tx(&None);
    assert_eq!(client.get_max_per_tx(), None);
    assert!(env
        .try_invoke_contract_check_auth::<AccountError>(
            &addr,
            &payload,
            sig.into_val(&env),
            &vec![
                &env,
                token_transfer_ctx(&env, &token, &addr, &other, 999_999_999)
            ],
        )
        .is_ok());
}

#[test]
fn max_per_tx_accumulates_across_batched_transfers_and_approvals() {
    let env = test_env();
    env.mock_all_auths();

    let kp = kp_from_seed_byte(0x88);
    let addr = env.register(TurqAccount, (pk_bytes(&env, &kp),));
    let client = TurqAccountClient::new(&env, &addr);
    client.set_max_per_tx(&Some(100_000_000_i128));

    let payload_arr = [0xAB_u8; 32];
    let payload = BytesN::from_array(&env, &payload_arr);
    let sig = sign_payload(&env, &kp, &payload_arr);
    let token_a = Address::generate(&env);
    let token_b = Address::generate(&env);
    let recipient_a = Address::generate(&env);
    let recipient_b = Address::generate(&env);

    // Sum equals cap (60M + 40M = 100M) -> allowed.
    let ok_batch = vec![
        &env,
        token_transfer_ctx(&env, &token_a, &addr, &recipient_a, 60_000_000),
        token_transfer_ctx(&env, &token_b, &addr, &recipient_b, 40_000_000),
    ];
    assert!(env
        .try_invoke_contract_check_auth::<AccountError>(
            &addr,
            &payload,
            sig.clone().into_val(&env),
            &ok_batch,
        )
        .is_ok());

    // Split bypass across two transfers (60M + 40M + 1 > 100M) -> rejected.
    let split_transfer_batch = vec![
        &env,
        token_transfer_ctx(&env, &token_a, &addr, &recipient_a, 60_000_000),
        token_transfer_ctx(&env, &token_b, &addr, &recipient_b, 40_000_001),
    ];
    assert_eq!(
        env.try_invoke_contract_check_auth::<AccountError>(
            &addr,
            &payload,
            sig.clone().into_val(&env),
            &split_transfer_batch,
        ),
        Err(Ok(AccountError::ExceedsMaxPerTx))
    );

    // Mixed transfer + approve bypass across distinct tokens (50M + 50M + 1 > 100M) -> rejected.
    let mixed_batch = vec![
        &env,
        token_transfer_ctx(&env, &token_a, &addr, &recipient_a, 50_000_000),
        token_approve_ctx(&env, &token_b, &addr, &recipient_b, 50_000_001, 1_000),
    ];
    assert_eq!(
        env.try_invoke_contract_check_auth::<AccountError>(
            &addr,
            &payload,
            sig.clone().into_val(&env),
            &mixed_batch,
        ),
        Err(Ok(AccountError::ExceedsMaxPerTx))
    );

    // Negative follow-up amount cannot offset earlier transfer (100M + (-50M)) -> rejected.
    let neg_offset_batch = vec![
        &env,
        token_transfer_ctx(&env, &token_a, &addr, &recipient_a, 100_000_000),
        token_transfer_ctx(&env, &token_a, &addr, &recipient_b, -50_000_000),
    ];
    assert_eq!(
        env.try_invoke_contract_check_auth::<AccountError>(
            &addr,
            &payload,
            sig.clone().into_val(&env),
            &neg_offset_batch,
        ),
        Err(Ok(AccountError::InvalidAmount))
    );

    // checked_add overflow guard rejects i128::MAX + 1 cleanly.
    client.set_max_per_tx(&Some(i128::MAX));
    let overflow_batch = vec![
        &env,
        token_transfer_ctx(&env, &token_a, &addr, &recipient_a, i128::MAX),
        token_approve_ctx(&env, &token_b, &addr, &recipient_b, 1, 1_000),
    ];
    assert_eq!(
        env.try_invoke_contract_check_auth::<AccountError>(
            &addr,
            &payload,
            sig.into_val(&env),
            &overflow_batch,
        ),
        Err(Ok(AccountError::ExceedsMaxPerTx))
    );
}

#[test]
fn max_per_tx_enforces_cap_on_all_sep41_spending_methods() {
    let env = test_env();
    env.mock_all_auths();

    let kp = kp_from_seed_byte(0x91);
    let addr = env.register(TurqAccount, (pk_bytes(&env, &kp),));
    let client = TurqAccountClient::new(&env, &addr);

    let cap = 100_000_000_i128;
    let oversized = 1_000_000_000_i128;
    client.set_max_per_tx(&Some(cap));

    let payload_arr = [0xCD_u8; 32];
    let payload = BytesN::from_array(&env, &payload_arr);
    let sig = sign_payload(&env, &kp, &payload_arr);
    let token = Address::generate(&env);
    let other = Address::generate(&env);

    // At-cap calls succeed for burn, burn_from, transfer_from, and transfer_muxed.
    for ctx in [
        token_burn_ctx(&env, &token, &addr, cap),
        token_burn_from_ctx(&env, &token, &addr, &other, cap),
        token_transfer_from_ctx(&env, &token, &addr, &addr, &other, cap),
        token_transfer_muxed_ctx(&env, &token, &addr, &other, cap),
    ] {
        assert!(env
            .try_invoke_contract_check_auth::<AccountError>(
                &addr,
                &payload,
                sig.clone().into_val(&env),
                &vec![&env, ctx],
            )
            .is_ok());
    }

    // Over-cap (cap + 1 and 1_000_000_000) calls are rejected with ExceedsMaxPerTx.
    for amount in [cap + 1, oversized] {
        for ctx in [
            token_burn_ctx(&env, &token, &addr, amount),
            token_burn_from_ctx(&env, &token, &addr, &other, amount),
            token_transfer_from_ctx(&env, &token, &addr, &addr, &other, amount),
            token_transfer_muxed_ctx(&env, &token, &addr, &other, amount),
        ] {
            assert_eq!(
                env.try_invoke_contract_check_auth::<AccountError>(
                    &addr,
                    &payload,
                    sig.clone().into_val(&env),
                    &vec![&env, ctx],
                ),
                Err(Ok(AccountError::ExceedsMaxPerTx))
            );
        }
    }

    // Negative amounts are rejected with InvalidAmount across all new methods.
    for ctx in [
        token_burn_ctx(&env, &token, &addr, -1),
        token_burn_from_ctx(&env, &token, &addr, &other, -1),
        token_transfer_from_ctx(&env, &token, &addr, &addr, &other, -1),
        token_transfer_muxed_ctx(&env, &token, &addr, &other, -1),
    ] {
        assert_eq!(
            env.try_invoke_contract_check_auth::<AccountError>(
                &addr,
                &payload,
                sig.clone().into_val(&env),
                &vec![&env, ctx],
            ),
            Err(Ok(AccountError::InvalidAmount))
        );
    }

    // Malformed argument shapes (missing amount index or wrong type) fail with InvalidContextShape.
    let malformed_contexts = [
        Context::Contract(ContractContext {
            contract: token.clone(),
            fn_name: Symbol::new(&env, "burn"),
            args: vec![&env, addr.into_val(&env)],
        }),
        Context::Contract(ContractContext {
            contract: token.clone(),
            fn_name: Symbol::new(&env, "burn"),
            args: vec![&env, addr.into_val(&env), true.into_val(&env)],
        }),
        Context::Contract(ContractContext {
            contract: token.clone(),
            fn_name: Symbol::new(&env, "burn_from"),
            args: vec![&env, addr.into_val(&env), other.into_val(&env)],
        }),
        Context::Contract(ContractContext {
            contract: token.clone(),
            fn_name: Symbol::new(&env, "burn_from"),
            args: vec![
                &env,
                addr.into_val(&env),
                other.into_val(&env),
                false.into_val(&env),
            ],
        }),
        Context::Contract(ContractContext {
            contract: token.clone(),
            fn_name: Symbol::new(&env, "transfer_from"),
            args: vec![
                &env,
                addr.into_val(&env),
                addr.into_val(&env),
                other.into_val(&env),
            ],
        }),
        Context::Contract(ContractContext {
            contract: token.clone(),
            fn_name: Symbol::new(&env, "transfer_from"),
            args: vec![
                &env,
                addr.into_val(&env),
                addr.into_val(&env),
                other.into_val(&env),
                true.into_val(&env),
            ],
        }),
        Context::Contract(ContractContext {
            contract: token.clone(),
            fn_name: Symbol::new(&env, "transfer_muxed"),
            args: vec![&env, addr.into_val(&env), other.into_val(&env)],
        }),
        Context::Contract(ContractContext {
            contract: token.clone(),
            fn_name: Symbol::new(&env, "transfer_muxed"),
            args: vec![
                &env,
                addr.into_val(&env),
                other.into_val(&env),
                other.into_val(&env),
            ],
        }),
    ];
    for malformed in malformed_contexts {
        assert_eq!(
            env.try_invoke_contract_check_auth::<AccountError>(
                &addr,
                &payload,
                sig.clone().into_val(&env),
                &vec![&env, malformed],
            ),
            Err(Ok(AccountError::InvalidContextShape))
        );
    }

    // Non-token contract calls remain unaffected when MaxPerTx is active.
    let non_token_ctx = Context::Contract(ContractContext {
        contract: token.clone(),
        fn_name: symbol_short!("attest"),
        args: vec![&env, addr.into_val(&env)],
    });
    assert!(env
        .try_invoke_contract_check_auth::<AccountError>(
            &addr,
            &payload,
            sig.clone().into_val(&env),
            &vec![&env, non_token_ctx],
        )
        .is_ok());

    // Clearing MaxPerTx allows oversized calls across all methods.
    client.set_max_per_tx(&None);
    for ctx in [
        token_burn_ctx(&env, &token, &addr, oversized),
        token_burn_from_ctx(&env, &token, &addr, &other, oversized),
        token_transfer_from_ctx(&env, &token, &addr, &addr, &other, oversized),
        token_transfer_muxed_ctx(&env, &token, &addr, &other, oversized),
    ] {
        assert!(env
            .try_invoke_contract_check_auth::<AccountError>(
                &addr,
                &payload,
                sig.clone().into_val(&env),
                &vec![&env, ctx],
            )
            .is_ok());
    }
}

#[test]
fn max_per_tx_accumulates_across_mixed_sep41_methods() {
    let env = test_env();
    env.mock_all_auths();

    let kp = kp_from_seed_byte(0x92);
    let addr = env.register(TurqAccount, (pk_bytes(&env, &kp),));
    let client = TurqAccountClient::new(&env, &addr);
    client.set_max_per_tx(&Some(100_000_000_i128));

    let payload_arr = [0xEF_u8; 32];
    let payload = BytesN::from_array(&env, &payload_arr);
    let sig = sign_payload(&env, &kp, &payload_arr);
    let token_a = Address::generate(&env);
    let token_b = Address::generate(&env);
    let other = Address::generate(&env);

    // Mixed batch summing to exact cap (25M * 4 = 100M) -> allowed.
    let ok_mixed = vec![
        &env,
        token_transfer_ctx(&env, &token_a, &addr, &other, 25_000_000),
        token_burn_ctx(&env, &token_a, &addr, 25_000_000),
        token_burn_from_ctx(&env, &token_b, &addr, &other, 25_000_000),
        token_transfer_from_ctx(&env, &token_b, &addr, &addr, &other, 25_000_000),
    ];
    assert!(env
        .try_invoke_contract_check_auth::<AccountError>(
            &addr,
            &payload,
            sig.clone().into_val(&env),
            &ok_mixed,
        )
        .is_ok());

    // Mixed transfer + burn exceeding cap -> rejected.
    let transfer_plus_burn = vec![
        &env,
        token_transfer_ctx(&env, &token_a, &addr, &other, 60_000_000),
        token_burn_ctx(&env, &token_b, &addr, 40_000_001),
    ];
    assert_eq!(
        env.try_invoke_contract_check_auth::<AccountError>(
            &addr,
            &payload,
            sig.clone().into_val(&env),
            &transfer_plus_burn,
        ),
        Err(Ok(AccountError::ExceedsMaxPerTx))
    );

    // Mixed transfer + transfer_from exceeding cap -> rejected.
    let transfer_plus_transfer_from = vec![
        &env,
        token_transfer_ctx(&env, &token_a, &addr, &other, 50_000_000),
        token_transfer_from_ctx(&env, &token_b, &addr, &addr, &other, 50_000_001),
    ];
    assert_eq!(
        env.try_invoke_contract_check_auth::<AccountError>(
            &addr,
            &payload,
            sig.clone().into_val(&env),
            &transfer_plus_transfer_from,
        ),
        Err(Ok(AccountError::ExceedsMaxPerTx))
    );

    // Mixed burn_from + transfer_muxed exceeding cap -> rejected.
    let burn_from_plus_muxed = vec![
        &env,
        token_burn_from_ctx(&env, &token_a, &addr, &other, 50_000_000),
        token_transfer_muxed_ctx(&env, &token_b, &addr, &other, 50_000_001),
    ];
    assert_eq!(
        env.try_invoke_contract_check_auth::<AccountError>(
            &addr,
            &payload,
            sig.clone().into_val(&env),
            &burn_from_plus_muxed,
        ),
        Err(Ok(AccountError::ExceedsMaxPerTx))
    );

    // Negative burn cannot offset earlier positive transfer -> InvalidAmount.
    let neg_offset = vec![
        &env,
        token_transfer_ctx(&env, &token_a, &addr, &other, 100_000_000),
        token_burn_ctx(&env, &token_a, &addr, -50_000_000),
    ];
    assert_eq!(
        env.try_invoke_contract_check_auth::<AccountError>(
            &addr,
            &payload,
            sig.clone().into_val(&env),
            &neg_offset,
        ),
        Err(Ok(AccountError::InvalidAmount))
    );

    // checked_add overflow guard across burn + transfer_from.
    client.set_max_per_tx(&Some(i128::MAX));
    let overflow_mixed = vec![
        &env,
        token_burn_ctx(&env, &token_a, &addr, i128::MAX),
        token_transfer_from_ctx(&env, &token_b, &addr, &addr, &other, 1),
    ];
    assert_eq!(
        env.try_invoke_contract_check_auth::<AccountError>(
            &addr,
            &payload,
            sig.into_val(&env),
            &overflow_mixed,
        ),
        Err(Ok(AccountError::ExceedsMaxPerTx))
    );
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(12))]

    #[test]
    fn proptest_max_per_tx_boundary(cap in 0_i128..1_000_000_000_000_i128, delta in -1000_i128..1000_i128) {
        let env = test_env();
        env.mock_all_auths();
        let kp = kp_from_seed_byte(0x55);
        let addr = env.register(TurqAccount, (pk_bytes(&env, &kp),));
        let client = TurqAccountClient::new(&env, &addr);
        client.set_max_per_tx(&Some(cap));

        let payload_arr = [0x12_u8; 32];
        let payload = BytesN::from_array(&env, &payload_arr);
        let sig = sign_payload(&env, &kp, &payload_arr);
        let token = Address::generate(&env);
        let other = Address::generate(&env);
        let amount = cap.saturating_add(delta);

        let transfer_ok = env
            .try_invoke_contract_check_auth::<AccountError>(
                &addr,
                &payload,
                sig.clone().into_val(&env),
                &vec![&env, token_transfer_ctx(&env, &token, &addr, &other, amount)],
            )
            .is_ok();
        let approve_ok = env
            .try_invoke_contract_check_auth::<AccountError>(
                &addr,
                &payload,
                sig.into_val(&env),
                &vec![&env, token_approve_ctx(&env, &token, &addr, &other, amount, 100)],
            )
            .is_ok();

        let expected = (0..=cap).contains(&amount);
        prop_assert_eq!(transfer_ok, expected);
        prop_assert_eq!(approve_ok, expected);
    }
}
