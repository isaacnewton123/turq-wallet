//! Security, XDR hardening, Soroban host CAP-0087 cross-check, and replay-protected
//! ML-DSA-65 administrative proof test suite.

mod common;

use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};
use soroban_sdk::testutils::{EnvTestConfig, Ledger as _};
use soroban_sdk::IntoVal;
use stellar_xdr::{
    AccountId, Asset, ContractDataDurability, ContractId, ExtendFootprintTtlOp, ExtensionPoint,
    Hash, HostFunction, InvokeContractArgs, InvokeHostFunctionOp, LedgerFootprint, LedgerKey,
    LedgerKeyContractData, Limits, Memo, MuxedAccount, Operation, OperationBody, PaymentOp,
    Preconditions, PublicKey, RestoreFootprintOp, ScAddress, ScSymbol, ScVal, SequenceNumber,
    SorobanAddressCredentials, SorobanAddressCredentialsWithDelegates, SorobanAuthorizationEntry,
    SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials,
    SorobanDelegateSignature, SorobanResources, SorobanTransactionData, SorobanTransactionDataExt,
    Transaction, TransactionEnvelope, TransactionExt, TransactionV1Envelope, Uint256, WriteXdr,
};
use turq_crypto::{
    build_admin_proof_payload, compute_offchain_message_digest, sign_admin_proof,
    verify_soroban_auth_payload, CryptoError, ADMIN_PROOF_DOMAIN, ML_DSA_65_SIG_LEN,
};
use turq_server::{
    tx_builder::{
        build_invoke_contract_envelope_b64, derive_sac_address, i128_to_scval,
        sign_soroban_auth_entries, strkey_to_sc_address,
    },
    xdr_guard::{compute_soroban_auth_payload, sha256_bytes},
};
use turq_types::{NATIVE_XLM_SAC_TESTNET, STELLAR_TESTNET_PASSPHRASE};

use common::{
    apply_headers, generate_test_keypair, sign_admin_headers, sign_admin_headers_with_params,
    spawn_test_server,
};

#[test]
fn derives_exact_testnet_native_xlm_sac_address() {
    let xlm_sac =
        derive_sac_address(STELLAR_TESTNET_PASSPHRASE, &Asset::Native).expect("derive XLM SAC");
    assert_eq!(xlm_sac, NATIVE_XLM_SAC_TESTNET);
}

#[test]
fn cap0087_host_contract_verifies_tx_builder_signed_soroban_auth() {
    // Cross-check our host Soroban contract WASM (`turq_factory` + `turq_account`) directly in `soroban_sdk::Env`
    // using an ML-DSA-65 signature generated through `turq_server::xdr_guard::compute_soroban_auth_payload`
    // & `TurqKeypair::sign_soroban_auth_payload`.
    let env = soroban_sdk::Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    env.ledger()
        .set_network_id(sha256_bytes(STELLAR_TESTNET_PASSPHRASE.as_bytes()));
    let account_wasm_path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../target/wasm32v1-none/release/turq_account.wasm");
    let factory_wasm_path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../target/wasm32v1-none/release/turq_factory.wasm");

    let account_wasm = std::fs::read(&account_wasm_path).expect("read turq_account.wasm");
    let factory_wasm = std::fs::read(&factory_wasm_path).expect("read turq_factory.wasm");

    let acct_wasm_hash = env.deployer().upload_contract_wasm(account_wasm.as_slice());
    let factory_id = env.register(factory_wasm.as_slice(), (acct_wasm_hash,));

    let kp = generate_test_keypair();
    let pk_bytes = *kp.public_key_bytes();
    let pk_soroban = soroban_sdk::BytesN::<1952>::from_array(&env, &pk_bytes);

    let factory_sym = soroban_sdk::Symbol::new(&env, "deploy_account");
    let c_addr_soroban: soroban_sdk::Address = env.invoke_contract(
        &factory_id,
        &factory_sym,
        soroban_sdk::vec![&env, pk_soroban.into()],
    );
    let c_address = c_addr_soroban.to_string().to_string();

    // Verify counterfactual derivation matches on-chain factory deployment!
    let factory_c_id = factory_id.to_string().to_string();
    let expected_c = turq_crypto::derive_smart_account_address(
        &factory_c_id,
        STELLAR_TESTNET_PASSPHRASE,
        &pk_bytes,
    )
    .expect("derive_smart_account_address");
    assert_eq!(c_address, expected_c);

    // Build an XDR auth entry & sign via `sign_soroban_auth_entries`, then verify host signature verification.
    let g_source = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
    let unsigned_base = build_invoke_contract_envelope_b64(
        g_source,
        10,
        NATIVE_XLM_SAC_TESTNET,
        "transfer",
        vec![
            ScVal::Address(strkey_to_sc_address(&c_address).expect("c addr")),
            ScVal::Address(strkey_to_sc_address(g_source).expect("g addr")),
            i128_to_scval(10_000_000),
        ],
        vec![SorobanAuthorizationEntry {
            credentials: SorobanCredentials::AddressV2(SorobanAddressCredentials {
                address: strkey_to_sc_address(&c_address).expect("c sc"),
                nonce: 42,
                signature_expiration_ledger: 999,
                signature: ScVal::Void,
            }),
            root_invocation: SorobanAuthorizedInvocation {
                function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
                    contract_address: strkey_to_sc_address(NATIVE_XLM_SAC_TESTNET).expect("sac"),
                    function_name: ScSymbol("transfer".try_into().expect("sym")),
                    args: vec![
                        ScVal::Address(strkey_to_sc_address(&c_address).expect("c addr")),
                        ScVal::Address(strkey_to_sc_address(g_source).expect("g addr")),
                        i128_to_scval(10_000_000),
                    ]
                    .try_into()
                    .expect("args"),
                }),
                sub_invocations: Default::default(),
            },
        }],
        100,
    )
    .expect("build envelope");

    let signed_b64 = sign_soroban_auth_entries(
        &unsigned_base,
        STELLAR_TESTNET_PASSPHRASE,
        &c_address,
        &kp,
        1200,
    )
    .expect("sign_soroban_auth_entries");

    let signed_env = turq_server::xdr_guard::parse_v1_envelope(&signed_b64).expect("parse signed");
    let OperationBody::InvokeHostFunction(ref ihf) = signed_env.tx.operations[0].body else {
        panic!("expected ihf");
    };
    let entry = &ihf.auth[0];
    let payload_32 =
        compute_soroban_auth_payload(entry, sha256_bytes(STELLAR_TESTNET_PASSPHRASE.as_bytes()))
            .expect("payload")
            .expect("some payload");
    let SorobanCredentials::AddressV2(ref creds) = entry.credentials else {
        panic!("expected AddressV2");
    };
    let ScVal::Bytes(ref sig_bytes) = creds.signature else {
        panic!("expected signature bytes");
    };
    let sig_arr: [u8; ML_DSA_65_SIG_LEN] = sig_bytes.as_slice().try_into().expect("3309 sig");

    // Verify both in `turq-crypto` AND by invoking real `turq_account.wasm::__check_auth` inside Soroban host!
    verify_soroban_auth_payload(&pk_bytes, &payload_32, &sig_arr).expect("native ML-DSA verify");
    let host_sig = soroban_sdk::BytesN::<3309>::from_array(&env, &sig_arr);
    let mut soroban_payload = [0u8; 32];
    soroban_payload.copy_from_slice(&payload_32);
    let empty_contexts: soroban_sdk::Vec<soroban_sdk::auth::Context> = soroban_sdk::vec![&env];
    let payload_bytes_n = soroban_sdk::BytesN::<32>::from_array(&env, &soroban_payload);
    let res = env.try_invoke_contract_check_auth::<soroban_sdk::Error>(
        &c_addr_soroban,
        &payload_bytes_n,
        host_sig.into_val(&env),
        &empty_contexts,
    );
    assert!(res.is_ok(), "CAP-0087 host __check_auth failed: {res:?}");
}

#[tokio::test]
async fn relayer_xdr_hardening_blocks_all_spoofing_and_ceiling_attacks() {
    let harness = spawn_test_server(|cfg| {
        cfg.max_resource_fee_stroops = 1_000_000;
    })
    .await;

    let relayer_g = harness.state.relayer.g_address().to_owned();
    let relayer_pk = harness.state.relayer.public_key_bytes();
    let relayer_sc = ScAddress::Account(AccountId(PublicKey::PublicKeyTypeEd25519(Uint256(
        relayer_pk,
    ))));
    let dummy_c = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
    let dummy_contract_sc = strkey_to_sc_address(dummy_c).expect("sac");

    let send_sponsor = |xdr: String| {
        let http = harness.http.clone();
        let url = format!("{}/api/v1/tx/sponsor", harness.base_url);
        async move {
            let resp = http
                .post(url)
                .json(&json!({ "signed_tx_xdr": xdr }))
                .send()
                .await
                .expect("post sponsor");
            let status = resp.status();
            let body: Value = resp.json().await.expect("json");
            (status, body)
        }
    };

    // 1. Multi-operation XDR rejected (403)
    let single_op = Operation {
        source_account: None,
        body: OperationBody::InvokeHostFunction(InvokeHostFunctionOp {
            host_function: HostFunction::InvokeContract(InvokeContractArgs {
                contract_address: dummy_contract_sc.clone(),
                function_name: ScSymbol("balance".try_into().expect("sym")),
                args: vec![ScVal::Address(dummy_contract_sc.clone())]
                    .try_into()
                    .expect("args"),
            }),
            auth: Default::default(),
        }),
    };
    let multi_tx = TransactionEnvelope::Tx(TransactionV1Envelope {
        tx: Transaction {
            source_account: MuxedAccount::Ed25519(Uint256(relayer_pk)),
            fee: 100,
            seq_num: SequenceNumber(1),
            cond: Preconditions::None,
            memo: Memo::None,
            operations: vec![single_op.clone(), single_op]
                .try_into()
                .expect("two ops"),
            ext: TransactionExt::V0,
        },
        signatures: Default::default(),
    })
    .to_xdr_base64(Limits::none())
    .expect("xdr");
    let (status, body) = send_sponsor(multi_tx).await;
    assert_eq!(status, 403);
    assert_eq!(body["error"]["code"], "RELAYER_SINGLE_OP_REQUIRED");

    // 2. Classic Payment op rejected (403)
    let classic_op_tx = TransactionEnvelope::Tx(TransactionV1Envelope {
        tx: Transaction {
            source_account: MuxedAccount::Ed25519(Uint256(relayer_pk)),
            fee: 100,
            seq_num: SequenceNumber(1),
            cond: Preconditions::None,
            memo: Memo::None,
            operations: vec![Operation {
                source_account: None,
                body: OperationBody::Payment(PaymentOp {
                    destination: MuxedAccount::Ed25519(Uint256([9u8; 32])),
                    asset: Asset::Native,
                    amount: 10_000_000,
                }),
            }]
            .try_into()
            .expect("op"),
            ext: TransactionExt::V0,
        },
        signatures: Default::default(),
    })
    .to_xdr_base64(Limits::none())
    .expect("xdr");
    let (status, body) = send_sponsor(classic_op_tx).await;
    assert_eq!(status, 403);
    assert_eq!(body["error"]["code"], "RELAYER_OPERATION_FORBIDDEN");

    // 3. Operation-level source_account override rejected (403)
    let op_source_tx = TransactionEnvelope::Tx(TransactionV1Envelope {
        tx: Transaction {
            source_account: MuxedAccount::Ed25519(Uint256([1u8; 32])),
            fee: 100,
            seq_num: SequenceNumber(1),
            cond: Preconditions::None,
            memo: Memo::None,
            operations: vec![Operation {
                source_account: Some(MuxedAccount::Ed25519(Uint256(relayer_pk))),
                body: OperationBody::InvokeHostFunction(InvokeHostFunctionOp {
                    host_function: HostFunction::InvokeContract(InvokeContractArgs {
                        contract_address: dummy_contract_sc.clone(),
                        function_name: ScSymbol("balance".try_into().expect("sym")),
                        args: Default::default(),
                    }),
                    auth: Default::default(),
                }),
            }]
            .try_into()
            .expect("op"),
            ext: TransactionExt::V0,
        },
        signatures: Default::default(),
    })
    .to_xdr_base64(Limits::none())
    .expect("xdr");
    let (status, body) = send_sponsor(op_source_tx).await;
    assert_eq!(status, 403);
    assert_eq!(body["error"]["code"], "RELAYER_OP_SOURCE_FORBIDDEN");

    // 4. UploadContractWasm on external /sponsor rejected (403)
    let upload_tx = TransactionEnvelope::Tx(TransactionV1Envelope {
        tx: Transaction {
            source_account: MuxedAccount::Ed25519(Uint256([1u8; 32])),
            fee: 100,
            seq_num: SequenceNumber(1),
            cond: Preconditions::None,
            memo: Memo::None,
            operations: vec![Operation {
                source_account: None,
                body: OperationBody::InvokeHostFunction(InvokeHostFunctionOp {
                    host_function: HostFunction::UploadContractWasm(
                        vec![0x00, 0x61, 0x73, 0x6d].try_into().expect("bytes"),
                    ),
                    auth: Default::default(),
                }),
            }]
            .try_into()
            .expect("op"),
            ext: TransactionExt::V0,
        },
        signatures: Default::default(),
    })
    .to_xdr_base64(Limits::none())
    .expect("xdr");
    let (status, body) = send_sponsor(upload_tx).await;
    assert_eq!(status, 403);
    assert_eq!(body["error"]["code"], "RELAYER_HOST_FN_FORBIDDEN");

    // 5. SorobanCredentials::SourceAccount rejected (403)
    let spoof_source = build_invoke_contract_envelope_b64(
        &relayer_g,
        1,
        dummy_c,
        "transfer",
        vec![],
        vec![SorobanAuthorizationEntry {
            credentials: SorobanCredentials::SourceAccount,
            root_invocation: dummy_invocation(dummy_contract_sc.clone()),
        }],
        100,
    )
    .expect("xdr");
    let (status, body) = send_sponsor(spoof_source).await;
    assert_eq!(status, 403);
    assert_eq!(body["error"]["code"], "RELAYER_AUTH_FORBIDDEN");

    // 6. Address / AddressV2 / AddressWithDelegates referencing relayer G... (both primary and delegate!) rejected (403)
    for bad_creds in [
        SorobanCredentials::Address(SorobanAddressCredentials {
            address: relayer_sc.clone(),
            nonce: 1,
            signature_expiration_ledger: 99,
            signature: ScVal::Void,
        }),
        SorobanCredentials::AddressV2(SorobanAddressCredentials {
            address: relayer_sc.clone(),
            nonce: 1,
            signature_expiration_ledger: 99,
            signature: ScVal::Void,
        }),
        SorobanCredentials::AddressWithDelegates(SorobanAddressCredentialsWithDelegates {
            address_credentials: SorobanAddressCredentials {
                address: ScAddress::Contract(ContractId(Hash([2u8; 32]))),
                nonce: 1,
                signature_expiration_ledger: 99,
                signature: ScVal::Void,
            },
            delegates: vec![SorobanDelegateSignature {
                address: relayer_sc.clone(),
                signature: ScVal::Void,
                nested_delegates: Default::default(),
            }]
            .try_into()
            .expect("delegates"),
        }),
    ] {
        let spoof_addr = build_invoke_contract_envelope_b64(
            "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
            1,
            dummy_c,
            "transfer",
            vec![],
            vec![SorobanAuthorizationEntry {
                credentials: bad_creds,
                root_invocation: dummy_invocation(dummy_contract_sc.clone()),
            }],
            100,
        )
        .expect("xdr");
        let (status, body) = send_sponsor(spoof_addr).await;
        assert_eq!(status, 403);
        assert_eq!(body["error"]["code"], "RELAYER_AUTH_FORBIDDEN");
    }

    // 7. Excessive resource fee ceiling rejected (403 RELAYER_FEE_CEILING_EXCEEDED)
    let kp = generate_test_keypair();
    let dep: Value = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": hex::encode(kp.public_key_bytes()) }))
        .send()
        .await
        .expect("deploy")
        .json()
        .await
        .expect("json");
    let c_addr = dep["c_address"].as_str().expect("c_address").to_owned();
    harness
        .stellar
        .set_sac_balance(NATIVE_XLM_SAC_TESTNET, &c_addr, 500_000_000)
        .await;
    let (unsigned_fee_xdr, _) = harness
        .state
        .relayer
        .prepare_recording_proposal_xdr(
            NATIVE_XLM_SAC_TESTNET,
            "transfer",
            vec![
                ScVal::Address(strkey_to_sc_address(&c_addr).unwrap()),
                ScVal::Address(
                    strkey_to_sc_address(
                        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
                    )
                    .unwrap(),
                ),
                i128_to_scval(100),
            ],
        )
        .await
        .expect("recording fee tx");
    let valid_shaped = sign_soroban_auth_entries(
        &unsigned_fee_xdr,
        STELLAR_TESTNET_PASSPHRASE,
        &c_addr,
        &kp,
        55_000,
    )
    .expect("sign fee tx");
    harness.stellar.set_min_resource_fee(5_000_000).await;
    let (status, body) = send_sponsor(valid_shaped).await;
    assert_eq!(status, 403);
    assert_eq!(body["error"]["code"], "RELAYER_FEE_CEILING_EXCEEDED");

    // 8. Verify HTTP clickjacking / MIME sniffing security headers on REST responses
    let health_resp = harness
        .http
        .get(format!("{}/api/v1/health", harness.base_url))
        .send()
        .await
        .expect("health");
    assert_eq!(health_resp.status(), 200);
    assert_eq!(
        health_resp.headers().get("x-frame-options").unwrap(),
        "DENY"
    );
    assert_eq!(
        health_resp
            .headers()
            .get("content-security-policy")
            .unwrap(),
        "frame-ancestors 'none'"
    );
    assert_eq!(
        health_resp.headers().get("x-content-type-options").unwrap(),
        "nosniff"
    );
}

#[tokio::test]
async fn admin_proof_replay_tampering_and_cross_wallet_isolation() {
    let harness = spawn_test_server(|_| {}).await;

    let kp_a = generate_test_keypair();
    let kp_b = generate_test_keypair();

    let deploy_a: Value = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": hex::encode(kp_a.public_key_bytes()) }))
        .send()
        .await
        .expect("deploy A")
        .json()
        .await
        .expect("json A");
    let addr_a = deploy_a["c_address"]
        .as_str()
        .expect("c_address A")
        .to_owned();

    let deploy_b: Value = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": hex::encode(kp_b.public_key_bytes()) }))
        .send()
        .await
        .expect("deploy B")
        .json()
        .await
        .expect("json B");
    let addr_b = deploy_b["c_address"]
        .as_str()
        .expect("c_address B")
        .to_owned();

    let req_body = serde_json::to_vec(&json!({
        "c_address": &addr_a,
        "label": "Admin Proof Test",
        "scopes": ["read:balances", "read:policy", "propose:transfer"],
        "per_tx_limit_stroops": "50000000",
        "daily_limit_stroops": "100000000",
        "allowed_recipients": [],
        "allowed_contracts": [],
        "ttl_seconds": 3600
    }))
    .expect("body");

    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock")
        .as_secs();
    let fixed_nonce = "nonce_single_use_replay_check_1234";
    let headers = sign_admin_headers_with_params(
        &kp_a,
        &addr_a,
        now,
        fixed_nonce,
        "POST",
        "/api/v1/tokens",
        &req_body,
    );

    // 1. Valid ML-DSA admin proof succeeds (200)
    let ok_resp = apply_headers(
        harness
            .http
            .post(format!("{}/api/v1/tokens", harness.base_url))
            .header("content-type", "application/json")
            .body(req_body.clone()),
        headers.clone(),
    )
    .send()
    .await
    .expect("create token");
    assert_eq!(ok_resp.status(), 200);
    let ok_json: Value = ok_resp.json().await.expect("token json");
    let token_id_a = ok_json["token"]["token_id"]
        .as_str()
        .expect("token_id")
        .to_owned();

    // 2. Exact replay of same headers + nonce MUST fail with 401 ADMIN_PROOF_REPLAYED
    let replay_resp = apply_headers(
        harness
            .http
            .post(format!("{}/api/v1/tokens", harness.base_url))
            .header("content-type", "application/json")
            .body(req_body.clone()),
        headers,
    )
    .send()
    .await
    .expect("replay");
    assert_eq!(replay_resp.status(), 401);
    let replay_json: Value = replay_resp.json().await.expect("replay json");
    assert_eq!(replay_json["error"]["code"], "ADMIN_PROOF_REPLAYED");

    // 3. Mutated body byte with fresh signature over original body fails (401)
    let fresh_headers = sign_admin_headers(&kp_a, &addr_a, "POST", "/api/v1/tokens", &req_body);
    let mut tampered_body = req_body.clone();
    tampered_body.push(b' ');
    let tampered_resp = apply_headers(
        harness
            .http
            .post(format!("{}/api/v1/tokens", harness.base_url))
            .header("content-type", "application/json")
            .body(tampered_body),
        fresh_headers,
    )
    .send()
    .await
    .expect("tampered body");
    assert_eq!(tampered_resp.status(), 401);

    // 4. Stale timestamp (> 60s old) rejected (401)
    let stale_ts = now.saturating_sub(120);
    let stale_headers = sign_admin_headers_with_params(
        &kp_a,
        &addr_a,
        stale_ts,
        "stale_nonce_12345678",
        "GET",
        &format!("/api/v1/tokens/{addr_a}"),
        &[],
    );
    let stale_resp = apply_headers(
        harness
            .http
            .get(format!("{}/api/v1/tokens/{addr_a}", harness.base_url)),
        stale_headers,
    )
    .send()
    .await
    .expect("stale proof");
    assert_eq!(stale_resp.status(), 401);

    // 5. Cross-wallet isolation: Wallet B cannot list tokens or freeze or revoke Wallet A!
    let cross_list_headers = sign_admin_headers(
        &kp_b,
        &addr_b,
        "GET",
        &format!("/api/v1/tokens/{addr_a}"),
        &[],
    );
    let cross_list = apply_headers(
        harness
            .http
            .get(format!("{}/api/v1/tokens/{addr_a}", harness.base_url)),
        cross_list_headers,
    )
    .send()
    .await
    .expect("cross list");
    assert_eq!(cross_list.status(), 403);

    let cross_del_headers = sign_admin_headers(
        &kp_b,
        &addr_b,
        "DELETE",
        &format!("/api/v1/tokens/{token_id_a}"),
        &[],
    );
    let cross_del = apply_headers(
        harness
            .http
            .delete(format!("{}/api/v1/tokens/{token_id_a}", harness.base_url)),
        cross_del_headers,
    )
    .send()
    .await
    .expect("cross delete");
    assert_eq!(cross_del.status(), 403);

    // 6. Signature signed under `admin` proof targeting wrong HTTP path fails (401)
    let wrong_path_sig = sign_admin_proof(
        &kp_a,
        &addr_a,
        now,
        "DELETE",
        "/api/v1/tokens/tok_other",
        &[],
        "path_mismatch_nonce_1234",
    )
    .expect("sig");
    let bad_path_resp = apply_headers(
        harness
            .http
            .delete(format!("{}/api/v1/tokens/{token_id_a}", harness.base_url)),
        vec![
            ("x-turq-address", addr_a),
            ("x-turq-timestamp", now.to_string()),
            ("x-turq-nonce", "path_mismatch_nonce_1234".to_owned()),
            ("x-turq-signature", hex::encode(wrong_path_sig)),
        ],
    )
    .send()
    .await
    .expect("bad path");
    assert_eq!(bad_path_resp.status(), 401);
}

#[tokio::test]
async fn admin_request_rejects_offchain_context_signatures() {
    let harness = spawn_test_server(|_| {}).await;
    let kp = generate_test_keypair();

    let deploy: Value = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": hex::encode(kp.public_key_bytes()) }))
        .send()
        .await
        .expect("deploy")
        .json()
        .await
        .expect("json");
    let c_address = deploy["c_address"].as_str().expect("c_address").to_owned();

    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock")
        .as_secs();
    let nonce = "offchain_ctx_reject_nonce_1234";
    let path = format!("/api/v1/tokens/{c_address}");
    let canonical_payload = build_admin_proof_payload("GET", &path, &[], nonce).expect("payload");

    // 1. Direct attempt to sign under ADMIN_PROOF_DOMAIN via off-chain message API must fail.
    let reserved_err = kp
        .sign_offchain_message(ADMIN_PROOF_DOMAIN, &c_address, now, &canonical_payload)
        .unwrap_err();
    assert!(matches!(reserved_err, CryptoError::InvalidProof(_)));

    // 2. Signature created under CONTEXT_OFFCHAIN_MSG over the canonical admin payload must receive 401.
    let offchain_sig = kp
        .sign_offchain_message("evil.example", &c_address, now, &canonical_payload)
        .expect("sign offchain");
    let offchain_resp = apply_headers(
        harness.http.get(format!("{}{path}", harness.base_url)),
        vec![
            ("x-turq-address", c_address.clone()),
            ("x-turq-timestamp", now.to_string()),
            ("x-turq-nonce", nonce.to_owned()),
            ("x-turq-signature", hex::encode(offchain_sig)),
        ],
    )
    .send()
    .await
    .expect("offchain sig request");
    assert_eq!(offchain_resp.status(), 401);

    // 3. Signature over the exact ADMIN_PROOF_DOMAIN digest under CONTEXT_ONCHAIN_AUTH must also receive 401.
    let admin_digest =
        compute_offchain_message_digest(ADMIN_PROOF_DOMAIN, &c_address, now, &canonical_payload)
            .expect("admin digest");
    let soroban_sig = kp
        .sign_soroban_auth_payload(&admin_digest)
        .expect("sign soroban");
    let soroban_resp = apply_headers(
        harness.http.get(format!("{}{path}", harness.base_url)),
        vec![
            ("x-turq-address", c_address.clone()),
            ("x-turq-timestamp", now.to_string()),
            ("x-turq-nonce", "soroban_ctx_reject_nonce_1234".to_owned()),
            ("x-turq-signature", hex::encode(soroban_sig)),
        ],
    )
    .send()
    .await
    .expect("soroban sig request");
    assert_eq!(soroban_resp.status(), 401);

    // 4. Genuine admin proof signed under CONTEXT_ADMIN_PROOF succeeds with 200.
    let valid_headers = sign_admin_headers_with_params(
        &kp,
        &c_address,
        now,
        "valid_admin_nonce_1234",
        "GET",
        &path,
        &[],
    );
    let ok_resp = apply_headers(
        harness.http.get(format!("{}{path}", harness.base_url)),
        valid_headers,
    )
    .send()
    .await
    .expect("valid admin request");
    assert_eq!(ok_resp.status(), 200);
}

#[tokio::test]
async fn approval_submit_rejects_tampered_args_and_wrong_context_signature() {
    let harness = spawn_test_server(|_| {}).await;
    let kp = generate_test_keypair();
    let other_kp = generate_test_keypair();

    let deploy: Value = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": hex::encode(kp.public_key_bytes()) }))
        .send()
        .await
        .expect("deploy")
        .json()
        .await
        .expect("json");
    let c_address = deploy["c_address"].as_str().expect("c_address").to_owned();

    // Fund account via faucet
    let fund = harness
        .http
        .post(format!(
            "{}/api/v1/accounts/{c_address}/fund",
            harness.base_url
        ))
        .send()
        .await
        .expect("fund");
    assert_eq!(fund.status(), 200);

    // Issue token
    let tok_body = serde_json::to_vec(&json!({
        "c_address": &c_address,
        "label": "Tamper Check Agent",
        "scopes": ["read:balances", "read:policy", "read:activity", "propose:transfer"],
        "per_tx_limit_stroops": "500000000",
        "daily_limit_stroops": "500000000",
        "allowed_recipients": [],
        "allowed_contracts": [],
        "ttl_seconds": 3600
    }))
    .expect("tok body");
    let tok_resp: Value = apply_headers(
        harness
            .http
            .post(format!("{}/api/v1/tokens", harness.base_url))
            .header("content-type", "application/json")
            .body(tok_body.clone()),
        sign_admin_headers(&kp, &c_address, "POST", "/api/v1/tokens", &tok_body),
    )
    .send()
    .await
    .expect("issue token")
    .json()
    .await
    .expect("json");
    let raw_token = tok_resp["raw_token"]
        .as_str()
        .expect("raw_token")
        .to_owned();
    let tok_row = harness
        .state
        .db
        .authenticate_bearer_token(&raw_token)
        .await
        .expect("auth token");

    let recipient = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF".to_owned();
    let prop = harness
        .state
        .propose_transfer_action(
            &tok_row,
            &turq_types::ProposeTransferInput {
                recipient: recipient.clone(),
                asset_sac: NATIVE_XLM_SAC_TESTNET.to_owned(),
                amount_stroops: turq_types::StroopAmount(25_000_000),
                memo: None,
            },
        )
        .await
        .expect("propose transfer");

    let item_path = format!("/api/v1/approvals/item/{}", prop.approval_id);
    let detail: Value = apply_headers(
        harness
            .http
            .get(format!("{}{}", harness.base_url, item_path)),
        sign_admin_headers(&kp, &c_address, "GET", &item_path, b""),
    )
    .send()
    .await
    .expect("detail")
    .json()
    .await
    .expect("detail json");
    let unsigned_xdr = detail["unsigned_xdr"].as_str().expect("unsigned_xdr");

    // 1. Tamper signed XDR so InvokeContract sends 999_000_000 instead of 25_000_000
    let mut tampered_env =
        turq_server::xdr_guard::parse_v1_envelope(unsigned_xdr).expect("parse unsigned");
    let mut ops = tampered_env.tx.operations.to_vec();
    if let OperationBody::InvokeHostFunction(ref mut ihf) = ops[0].body {
        if let HostFunction::InvokeContract(ref mut args) = ihf.host_function {
            let mut v = args.args.to_vec();
            v[2] = i128_to_scval(999_000_000);
            args.args = v.try_into().expect("args");
        }
    }
    tampered_env.tx.operations = ops.try_into().expect("ops");
    let tampered_b64 = TransactionEnvelope::Tx(tampered_env)
        .to_xdr_base64(Limits::none())
        .expect("tampered b64");
    let tampered_signed = sign_soroban_auth_entries(
        &tampered_b64,
        STELLAR_TESTNET_PASSPHRASE,
        &c_address,
        &kp,
        50_500,
    )
    .expect("sign tampered");

    let tamper_resp = harness
        .http
        .post(format!(
            "{}/api/v1/approvals/{}/submit",
            harness.base_url, prop.approval_id
        ))
        .json(&json!({ "signed_tx_xdr": tampered_signed }))
        .send()
        .await
        .expect("submit tampered");
    assert_eq!(tamper_resp.status(), 403);
    let tamper_json: Value = tamper_resp.json().await.expect("json");
    assert_eq!(tamper_json["error"]["code"], "APPROVAL_XDR_MISMATCH");

    // 2. Wrong ML-DSA signer key rejected (401 INVALID_ML_DSA_SIGNATURE)
    let wrong_key_signed = sign_soroban_auth_entries(
        unsigned_xdr,
        STELLAR_TESTNET_PASSPHRASE,
        &c_address,
        &other_kp,
        50_500,
    )
    .expect("sign wrong key");
    let wrong_resp = harness
        .http
        .post(format!(
            "{}/api/v1/approvals/{}/submit",
            harness.base_url, prop.approval_id
        ))
        .json(&json!({ "signed_tx_xdr": wrong_key_signed }))
        .send()
        .await
        .expect("submit wrong key");
    assert_eq!(wrong_resp.status(), 401);
    let wrong_json: Value = wrong_resp.json().await.expect("json");
    assert_eq!(wrong_json["error"]["code"], "INVALID_ML_DSA_SIGNATURE");

    // 3. Injecting a nested sub-invocation into root_invocation (with valid wallet ML-DSA signature)
    //    must be rejected with 403 APPROVAL_XDR_MISMATCH before relay.
    let mut sub_tampered_env =
        turq_server::xdr_guard::parse_v1_envelope(unsigned_xdr).expect("parse unsigned");
    let mut sub_ops = sub_tampered_env.tx.operations.to_vec();
    if let OperationBody::InvokeHostFunction(ref mut ihf) = sub_ops[0].body {
        let mut auths = ihf.auth.to_vec();
        auths[0].root_invocation.sub_invocations = vec![SorobanAuthorizedInvocation {
            function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
                contract_address: strkey_to_sc_address(&c_address).expect("wallet sc"),
                function_name: ScSymbol("set_frozen".try_into().expect("sym")),
                args: vec![ScVal::Bool(false)].try_into().expect("args"),
            }),
            sub_invocations: Default::default(),
        }]
        .try_into()
        .expect("subs");
        ihf.auth = auths.try_into().expect("auths");
    }
    sub_tampered_env.tx.operations = sub_ops.try_into().expect("ops");
    let sub_tampered_b64 = TransactionEnvelope::Tx(sub_tampered_env)
        .to_xdr_base64(Limits::none())
        .expect("sub tampered b64");
    let sub_tampered_signed = sign_soroban_auth_entries(
        &sub_tampered_b64,
        STELLAR_TESTNET_PASSPHRASE,
        &c_address,
        &kp,
        50_500,
    )
    .expect("sign sub tampered");
    let sub_resp = harness
        .http
        .post(format!(
            "{}/api/v1/approvals/{}/submit",
            harness.base_url, prop.approval_id
        ))
        .json(&json!({ "signed_tx_xdr": sub_tampered_signed }))
        .send()
        .await
        .expect("submit sub tampered");
    assert_eq!(sub_resp.status(), 403);
    let sub_json: Value = sub_resp.json().await.expect("json");
    assert_eq!(sub_json["error"]["code"], "APPROVAL_XDR_MISMATCH");

    // 4. Appending an extra authorization entry (with valid wallet ML-DSA signature) must be rejected.
    let mut extra_auth_env =
        turq_server::xdr_guard::parse_v1_envelope(unsigned_xdr).expect("parse unsigned");
    let mut extra_ops = extra_auth_env.tx.operations.to_vec();
    if let OperationBody::InvokeHostFunction(ref mut ihf) = extra_ops[0].body {
        let mut auths = ihf.auth.to_vec();
        let extra_entry = auths[0].clone();
        auths.push(extra_entry);
        ihf.auth = auths.try_into().expect("auths");
    }
    extra_auth_env.tx.operations = extra_ops.try_into().expect("ops");
    let extra_auth_b64 = TransactionEnvelope::Tx(extra_auth_env)
        .to_xdr_base64(Limits::none())
        .expect("extra auth b64");
    let extra_auth_signed = sign_soroban_auth_entries(
        &extra_auth_b64,
        STELLAR_TESTNET_PASSPHRASE,
        &c_address,
        &kp,
        50_500,
    )
    .expect("sign extra auth");
    let extra_resp = harness
        .http
        .post(format!(
            "{}/api/v1/approvals/{}/submit",
            harness.base_url, prop.approval_id
        ))
        .json(&json!({ "signed_tx_xdr": extra_auth_signed }))
        .send()
        .await
        .expect("submit extra auth");
    assert_eq!(extra_resp.status(), 403);
    let extra_json: Value = extra_resp.json().await.expect("json");
    assert_eq!(extra_json["error"]["code"], "APPROVAL_XDR_MISMATCH");

    // 5. Removing all authorization entries must be rejected with 403 APPROVAL_XDR_MISMATCH.
    let mut empty_auth_env =
        turq_server::xdr_guard::parse_v1_envelope(unsigned_xdr).expect("parse unsigned");
    let mut empty_ops = empty_auth_env.tx.operations.to_vec();
    if let OperationBody::InvokeHostFunction(ref mut ihf) = empty_ops[0].body {
        ihf.auth = Default::default();
    }
    empty_auth_env.tx.operations = empty_ops.try_into().expect("ops");
    let empty_auth_b64 = TransactionEnvelope::Tx(empty_auth_env)
        .to_xdr_base64(Limits::none())
        .expect("empty auth b64");
    let empty_resp = harness
        .http
        .post(format!(
            "{}/api/v1/approvals/{}/submit",
            harness.base_url, prop.approval_id
        ))
        .json(&json!({ "signed_tx_xdr": empty_auth_b64 }))
        .send()
        .await
        .expect("submit empty auth");
    assert_eq!(empty_resp.status(), 403);
    let empty_json: Value = empty_resp.json().await.expect("json");
    assert_eq!(empty_json["error"]["code"], "APPROVAL_XDR_MISMATCH");

    // Verify approval remained PENDING_APPROVAL and was never relayed.
    let still_pending = harness
        .state
        .db
        .get_approval(&prop.approval_id)
        .await
        .expect("get approval")
        .expect("approval exists");
    assert_eq!(
        still_pending.status,
        turq_types::ApprovalStatus::PendingApproval
    );
    assert!(still_pending.tx_hash.is_none());
}

#[tokio::test]
async fn sponsor_endpoint_requires_registered_wallet_valid_ml_dsa_and_blocks_nested_delegates() {
    let harness = spawn_test_server(|_| {}).await;
    let kp = generate_test_keypair();
    let other_kp = generate_test_keypair();
    let relayer_pk = harness.state.relayer.public_key_bytes();
    let relayer_sc = ScAddress::Account(AccountId(PublicKey::PublicKeyTypeEd25519(Uint256(
        relayer_pk,
    ))));

    let deploy: Value = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": hex::encode(kp.public_key_bytes()) }))
        .send()
        .await
        .expect("deploy")
        .json()
        .await
        .expect("json");
    let c_address = deploy["c_address"].as_str().expect("c_address").to_owned();
    harness
        .stellar
        .set_sac_balance(NATIVE_XLM_SAC_TESTNET, &c_address, 500_000_000)
        .await;

    let recipient = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

    // 1. Empty auth: [] view/no-op spam MUST fail with 401 UNAUTHORIZED_SPONSOR_REQUEST.
    let no_auth_xdr = build_invoke_contract_envelope_b64(
        recipient,
        1,
        NATIVE_XLM_SAC_TESTNET,
        "balance",
        vec![ScVal::Address(strkey_to_sc_address(&c_address).unwrap())],
        vec![],
        100,
    )
    .expect("no auth xdr");
    let no_auth_resp = harness
        .http
        .post(format!("{}/api/v1/tx/sponsor", harness.base_url))
        .json(&json!({ "signed_tx_xdr": no_auth_xdr }))
        .send()
        .await
        .expect("sponsor no auth");
    assert_eq!(no_auth_resp.status(), 401);
    let no_auth_json: Value = no_auth_resp.json().await.expect("json");
    assert_eq!(
        no_auth_json["error"]["code"],
        "UNAUTHORIZED_SPONSOR_REQUEST"
    );

    // 2. Unregistered contract C... auth MUST fail with 401 UNAUTHORIZED_SPONSOR_REQUEST.
    let unregistered_c = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
    let unreg_base = build_invoke_contract_envelope_b64(
        recipient,
        1,
        NATIVE_XLM_SAC_TESTNET,
        "transfer",
        vec![
            ScVal::Address(strkey_to_sc_address(unregistered_c).unwrap()),
            ScVal::Address(strkey_to_sc_address(recipient).unwrap()),
            i128_to_scval(1_000),
        ],
        vec![SorobanAuthorizationEntry {
            credentials: SorobanCredentials::AddressV2(SorobanAddressCredentials {
                address: strkey_to_sc_address(unregistered_c).unwrap(),
                nonce: 1,
                signature_expiration_ledger: 50_500,
                signature: ScVal::Void,
            }),
            root_invocation: dummy_invocation(
                strkey_to_sc_address(NATIVE_XLM_SAC_TESTNET).unwrap(),
            ),
        }],
        100,
    )
    .expect("unreg base");
    let unreg_signed = sign_soroban_auth_entries(
        &unreg_base,
        STELLAR_TESTNET_PASSPHRASE,
        unregistered_c,
        &kp,
        50_500,
    )
    .expect("sign unreg");
    let unreg_resp = harness
        .http
        .post(format!("{}/api/v1/tx/sponsor", harness.base_url))
        .json(&json!({ "signed_tx_xdr": unreg_signed }))
        .send()
        .await
        .expect("sponsor unreg");
    assert_eq!(unreg_resp.status(), 401);
    assert_eq!(
        unreg_resp.json::<Value>().await.unwrap()["error"]["code"],
        "UNAUTHORIZED_SPONSOR_REQUEST"
    );

    // 3. Invalid / mismatched ML-DSA signature for registered c_address rejected (401 INVALID_ML_DSA_SIGNATURE).
    let (unsigned_xdr, _) = harness
        .state
        .relayer
        .prepare_recording_proposal_xdr(
            NATIVE_XLM_SAC_TESTNET,
            "transfer",
            vec![
                ScVal::Address(strkey_to_sc_address(&c_address).unwrap()),
                ScVal::Address(strkey_to_sc_address(recipient).unwrap()),
                i128_to_scval(10_000_000),
            ],
        )
        .await
        .expect("prepare");
    let bad_sig_xdr = sign_soroban_auth_entries(
        &unsigned_xdr,
        STELLAR_TESTNET_PASSPHRASE,
        &c_address,
        &other_kp,
        55_000,
    )
    .expect("bad sig");
    let bad_sig_resp = harness
        .http
        .post(format!("{}/api/v1/tx/sponsor", harness.base_url))
        .json(&json!({ "signed_tx_xdr": bad_sig_xdr }))
        .send()
        .await
        .expect("sponsor bad sig");
    assert_eq!(bad_sig_resp.status(), 401);
    assert_eq!(
        bad_sig_resp.json::<Value>().await.unwrap()["error"]["code"],
        "INVALID_ML_DSA_SIGNATURE"
    );

    // 4. Nested SorobanDelegateSignature referencing relayer G... MUST fail with 403 RELAYER_AUTH_FORBIDDEN.
    let nested_delegate_xdr = build_invoke_contract_envelope_b64(
        recipient,
        1,
        NATIVE_XLM_SAC_TESTNET,
        "transfer",
        vec![],
        vec![SorobanAuthorizationEntry {
            credentials: SorobanCredentials::AddressWithDelegates(
                SorobanAddressCredentialsWithDelegates {
                    address_credentials: SorobanAddressCredentials {
                        address: strkey_to_sc_address(&c_address).unwrap(),
                        nonce: 7,
                        signature_expiration_ledger: 55_000,
                        signature: ScVal::Void,
                    },
                    delegates: vec![SorobanDelegateSignature {
                        address: strkey_to_sc_address(recipient).unwrap(),
                        signature: ScVal::Void,
                        nested_delegates: vec![SorobanDelegateSignature {
                            address: relayer_sc,
                            signature: ScVal::Void,
                            nested_delegates: Default::default(),
                        }]
                        .try_into()
                        .unwrap(),
                    }]
                    .try_into()
                    .unwrap(),
                },
            ),
            root_invocation: dummy_invocation(
                strkey_to_sc_address(NATIVE_XLM_SAC_TESTNET).unwrap(),
            ),
        }],
        100,
    )
    .expect("nested delegate xdr");
    let nested_resp = harness
        .http
        .post(format!("{}/api/v1/tx/sponsor", harness.base_url))
        .json(&json!({ "signed_tx_xdr": nested_delegate_xdr }))
        .send()
        .await
        .expect("sponsor nested delegate");
    assert_eq!(nested_resp.status(), 403);
    assert_eq!(
        nested_resp.json::<Value>().await.unwrap()["error"]["code"],
        "RELAYER_AUTH_FORBIDDEN"
    );

    // 5. Frozen wallet cannot sponsor non-recovery SAC transfer (403 WALLET_FROZEN).
    harness
        .state
        .db
        .set_wallet_frozen(&c_address, true, None)
        .await
        .expect("freeze db");
    let valid_sig_xdr = sign_soroban_auth_entries(
        &unsigned_xdr,
        STELLAR_TESTNET_PASSPHRASE,
        &c_address,
        &kp,
        55_000,
    )
    .expect("sign valid");
    let frozen_resp = harness
        .http
        .post(format!("{}/api/v1/tx/sponsor", harness.base_url))
        .json(&json!({ "signed_tx_xdr": valid_sig_xdr }))
        .send()
        .await
        .expect("sponsor while frozen");
    assert_eq!(frozen_resp.status(), 403);
    assert_eq!(
        frozen_resp.json::<Value>().await.unwrap()["error"]["code"],
        "WALLET_FROZEN"
    );

    // 6. Unregistered non-Turq deployed contract cannot drain Testnet faucet (404 ACCOUNT_NOT_DEPLOYED).
    harness
        .stellar
        .ledger
        .lock()
        .await
        .deployed_contracts
        .insert(unregistered_c.to_owned());
    let fund_resp = harness
        .http
        .post(format!(
            "{}/api/v1/accounts/{unregistered_c}/fund",
            harness.base_url
        ))
        .send()
        .await
        .expect("fund unreg");
    assert_eq!(fund_resp.status(), 404);
}

#[tokio::test]
async fn approval_read_endpoints_require_owner_admin_proof_and_ownership() {
    use futures::StreamExt;
    use std::time::Duration;

    let harness = spawn_test_server(|_| {}).await;
    let owner_kp = generate_test_keypair();
    let other_kp = generate_test_keypair();

    let deploy_owner: Value = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": owner_kp.public_key_hex() }))
        .send()
        .await
        .expect("deploy owner")
        .json()
        .await
        .expect("deploy owner json");
    let owner_c = deploy_owner["c_address"].as_str().unwrap().to_owned();

    let deploy_other: Value = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": other_kp.public_key_hex() }))
        .send()
        .await
        .expect("deploy other")
        .json()
        .await
        .expect("deploy other json");
    let other_c = deploy_other["c_address"].as_str().unwrap().to_owned();

    harness
        .stellar
        .set_sac_balance(NATIVE_XLM_SAC_TESTNET, &owner_c, 1_000_000_000)
        .await;

    let tok_body = serde_json::to_vec(&json!({
        "c_address": owner_c,
        "label": "Approval Read Auth Agent",
        "scopes": ["read:balances", "propose:transfer", "read:activity"],
        "per_tx_limit_stroops": "500000000",
        "daily_limit_stroops": "1000000000",
        "allowed_recipients": [],
        "allowed_contracts": [],
        "ttl_seconds": 3600
    }))
    .unwrap();
    let tok_resp: Value = apply_headers(
        harness
            .http
            .post(format!("{}/api/v1/tokens", harness.base_url))
            .header("content-type", "application/json")
            .body(tok_body.clone()),
        sign_admin_headers(&owner_kp, &owner_c, "POST", "/api/v1/tokens", &tok_body),
    )
    .send()
    .await
    .expect("create token")
    .json()
    .await
    .expect("token json");
    let raw_token = tok_resp["raw_token"].as_str().unwrap().to_owned();
    let tok_row = harness
        .state
        .db
        .authenticate_bearer_token(&raw_token)
        .await
        .expect("auth token");

    let prop = harness
        .state
        .propose_transfer_action(
            &tok_row,
            &turq_types::ProposeTransferInput {
                recipient: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF".to_owned(),
                asset_sac: NATIVE_XLM_SAC_TESTNET.to_owned(),
                amount_stroops: turq_types::StroopAmount(15_000_000),
                memo: Some("Private agent proposal".to_owned()),
            },
        )
        .await
        .expect("propose transfer");

    let list_path = format!("/api/v1/approvals/{owner_c}");
    let list_query_path = format!("/api/v1/approvals/{owner_c}?status=PENDING_APPROVAL");
    let stream_path = format!("/api/v1/approvals/{owner_c}/stream");
    let item_path = format!("/api/v1/approvals/item/{}", prop.approval_id);

    // 1. Unauthenticated requests to all three endpoints must return 401 UNAUTHORIZED.
    for path in [&list_path, &stream_path, &item_path] {
        let resp = harness
            .http
            .get(format!("{}{}", harness.base_url, path))
            .send()
            .await
            .expect("unauth request");
        assert_eq!(
            resp.status(),
            401,
            "expected 401 for unauthenticated {path}"
        );
        let body: Value = resp.json().await.expect("unauth json");
        assert_eq!(body["error"]["code"], "UNAUTHORIZED");
    }

    // 2. Cross-wallet authenticated requests must be rejected (403 for list/stream, 404 for item).
    let cross_list = apply_headers(
        harness
            .http
            .get(format!("{}{}", harness.base_url, list_path)),
        sign_admin_headers(&other_kp, &other_c, "GET", &list_path, b""),
    )
    .send()
    .await
    .expect("cross list");
    assert_eq!(cross_list.status(), 403);

    let cross_stream = apply_headers(
        harness
            .http
            .get(format!("{}{}", harness.base_url, stream_path)),
        sign_admin_headers(&other_kp, &other_c, "GET", &stream_path, b""),
    )
    .send()
    .await
    .expect("cross stream");
    assert_eq!(cross_stream.status(), 403);

    let cross_item = apply_headers(
        harness
            .http
            .get(format!("{}{}", harness.base_url, item_path)),
        sign_admin_headers(&other_kp, &other_c, "GET", &item_path, b""),
    )
    .send()
    .await
    .expect("cross item");
    assert_eq!(cross_item.status(), 404);
    assert_eq!(
        cross_item.json::<Value>().await.unwrap()["error"]["code"],
        "NOT_FOUND"
    );

    // 3. Valid owner requests succeed (200) and replayed nonces are rejected (401).
    let owner_list_headers = sign_admin_headers(&owner_kp, &owner_c, "GET", &list_query_path, b"");
    let owner_list = apply_headers(
        harness
            .http
            .get(format!("{}{}", harness.base_url, list_query_path)),
        owner_list_headers.clone(),
    )
    .send()
    .await
    .expect("owner list");
    assert_eq!(owner_list.status(), 200);
    let list_json: Value = owner_list.json().await.expect("list json");
    let approvals = list_json["approvals"].as_array().expect("approvals array");
    assert_eq!(approvals.len(), 1);
    assert_eq!(approvals[0]["approval_id"], prop.approval_id);
    assert!(
        approvals[0].get("unsigned_xdr").is_none(),
        "list endpoint must omit unsigned_xdr"
    );
    assert!(
        approvals[0].get("args_json").is_none(),
        "list endpoint must omit args_json"
    );
    assert!(
        approvals[0]["risk_flags"].is_array(),
        "list endpoint must preserve risk_flags"
    );
    assert_eq!(approvals[0]["c_address"], owner_c);
    assert_eq!(approvals[0]["status"], "PENDING_APPROVAL");
    assert_eq!(
        approvals[0]["recipient"],
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF"
    );
    assert!(approvals[0]["updated_at"].as_str().is_some());

    let replay_list = apply_headers(
        harness
            .http
            .get(format!("{}{}", harness.base_url, list_query_path)),
        owner_list_headers,
    )
    .send()
    .await
    .expect("replay list");
    assert_eq!(replay_list.status(), 401);
    assert_eq!(
        replay_list.json::<Value>().await.unwrap()["error"]["code"],
        "ADMIN_PROOF_REPLAYED"
    );

    let owner_item = apply_headers(
        harness
            .http
            .get(format!("{}{}", harness.base_url, item_path)),
        sign_admin_headers(&owner_kp, &owner_c, "GET", &item_path, b""),
    )
    .send()
    .await
    .expect("owner item");
    assert_eq!(owner_item.status(), 200);
    let item_json: Value = owner_item.json().await.expect("item json");
    assert_eq!(item_json["approval_id"], prop.approval_id);
    assert!(item_json["unsigned_xdr"].as_str().is_some());
    assert!(
        item_json.get("args_json").is_some(),
        "item endpoint must include args_json"
    );

    let owner_stream = apply_headers(
        harness
            .http
            .get(format!("{}{}", harness.base_url, stream_path)),
        sign_admin_headers(&owner_kp, &owner_c, "GET", &stream_path, b""),
    )
    .send()
    .await
    .expect("owner stream");
    assert_eq!(owner_stream.status(), 200);
    let mut sse_stream = owner_stream.bytes_stream();
    let first_chunk = tokio::time::timeout(Duration::from_secs(3), sse_stream.next())
        .await
        .expect("sse chunk timeout")
        .expect("sse stream open")
        .expect("sse chunk ok");
    let sse_text = String::from_utf8_lossy(&first_chunk);
    assert!(
        sse_text.contains("event: connected") && sse_text.contains(&owner_c),
        "unexpected initial SSE payload: {sse_text}"
    );
}

#[tokio::test]
async fn prepare_tx_enforces_per_ip_and_global_rate_limits_before_rpc() {
    let harness = spawn_test_server(|cfg| {
        cfg.trust_proxy_headers = true;
        cfg.trusted_proxies = vec!["127.0.0.1".parse().expect("localhost proxy")];
        cfg.prepare_ip_hourly_limit = 2;
        cfg.prepare_global_hourly_limit = 3;
    })
    .await;

    let holder = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
    let payload = json!({
        "contract_id": NATIVE_XLM_SAC_TESTNET,
        "method": "balance",
        "args": [{ "type": "address", "value": holder }],
    });

    let sim_before = harness.stellar.simulate_tx_calls().await;

    // First 2 requests from IP 1 succeed (200) and hit simulateTransaction.
    for _ in 0..2 {
        let resp = harness
            .http
            .post(format!("{}/api/v1/tx/prepare", harness.base_url))
            .header("x-forwarded-for", "203.0.113.10")
            .json(&payload)
            .send()
            .await
            .expect("post prepare");
        assert_eq!(resp.status(), 200);
    }
    assert_eq!(harness.stellar.simulate_tx_calls().await, sim_before + 2);

    // 3rd request from IP 1 hits per-IP limit (429) without calling Soroban RPC.
    let ip_limited = harness
        .http
        .post(format!("{}/api/v1/tx/prepare", harness.base_url))
        .header("x-forwarded-for", "203.0.113.10")
        .json(&payload)
        .send()
        .await
        .expect("post prepare ip limited");
    assert_eq!(ip_limited.status(), 429);
    assert!(ip_limited.headers().contains_key("retry-after"));
    assert_eq!(harness.stellar.simulate_tx_calls().await, sim_before + 2);

    // 1st request from IP 2 succeeds (reaches global cap = 3).
    let ip2_ok = harness
        .http
        .post(format!("{}/api/v1/tx/prepare", harness.base_url))
        .header("x-forwarded-for", "203.0.113.11")
        .json(&payload)
        .send()
        .await
        .expect("post prepare ip2");
    assert_eq!(ip2_ok.status(), 200);
    assert_eq!(harness.stellar.simulate_tx_calls().await, sim_before + 3);

    // Request from fresh IP 3 hits global cap (429) with zero additional RPC calls.
    let global_limited = harness
        .http
        .post(format!("{}/api/v1/tx/prepare", harness.base_url))
        .header("x-forwarded-for", "203.0.113.12")
        .json(&payload)
        .send()
        .await
        .expect("post prepare global limited");
    assert_eq!(global_limited.status(), 429);
    assert!(global_limited.headers().contains_key("retry-after"));
    assert_eq!(harness.stellar.simulate_tx_calls().await, sim_before + 3);
}

#[tokio::test]
async fn prepare_tx_rejects_oversized_and_multi_vec_scval_payloads_before_rpc() {
    let harness = spawn_test_server(|cfg| {
        cfg.prepare_ip_hourly_limit = 20;
        cfg.prepare_global_hourly_limit = 20;
    })
    .await;

    let sim_before = harness.stellar.simulate_tx_calls().await;

    // 1. Single request with 4000 void elements in a vec (~116 KiB < 256 KiB body limit) -> HTTP 400.
    let large_vec_payload = json!({
        "contract_id": NATIVE_XLM_SAC_TESTNET,
        "method": "balance",
        "args": [{
            "type": "vec",
            "value": vec![json!({ "type": "void", "value": null }); 4000],
        }],
    });
    let resp = harness
        .http
        .post(format!("{}/api/v1/tx/prepare", harness.base_url))
        .json(&large_vec_payload)
        .send()
        .await
        .expect("post large vec");
    assert_eq!(resp.status(), 400);
    assert_eq!(harness.stellar.simulate_tx_calls().await, sim_before);

    // 2. Multiple top-level vectors each <= 128 elements but exceeding 256 total nodes -> HTTP 400.
    let vec_100 = json!({
        "type": "vec",
        "value": vec![json!({ "type": "void", "value": null }); 100],
    });
    let multi_vec_payload = json!({
        "contract_id": NATIVE_XLM_SAC_TESTNET,
        "method": "balance",
        "args": [vec_100.clone(), vec_100.clone(), vec_100],
    });
    let resp_multi = harness
        .http
        .post(format!("{}/api/v1/tx/prepare", harness.base_url))
        .json(&multi_vec_payload)
        .send()
        .await
        .expect("post multi vec");
    assert_eq!(resp_multi.status(), 400);
    assert_eq!(harness.stellar.simulate_tx_calls().await, sim_before);
}

fn dummy_invocation(contract_address: ScAddress) -> SorobanAuthorizedInvocation {
    SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
            contract_address,
            function_name: ScSymbol("transfer".try_into().expect("sym")),
            args: Default::default(),
        }),
        sub_invocations: Default::default(),
    }
}

#[test]
fn extract_owner_pk_matches_real_turq_account_wasm_ledger_storage() {
    use soroban_sdk::xdr::WriteXdr as _;
    use stellar_xdr::{LedgerEntryData, ReadXdr as _};

    let env = soroban_sdk::Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    env.mock_all_auths();

    let account_wasm_path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../target/wasm32v1-none/release/turq_account.wasm");
    let factory_wasm_path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../target/wasm32v1-none/release/turq_factory.wasm");

    let account_wasm = std::fs::read(&account_wasm_path).expect("read turq_account.wasm");
    let factory_wasm = std::fs::read(&factory_wasm_path).expect("read turq_factory.wasm");

    let acct_wasm_hash = env.deployer().upload_contract_wasm(account_wasm.as_slice());
    let factory_id = env.register(factory_wasm.as_slice(), (acct_wasm_hash,));

    let kp_old = generate_test_keypair();
    let pk_old = *kp_old.public_key_bytes();
    let pk_old_soroban = soroban_sdk::BytesN::<1952>::from_array(&env, &pk_old);

    let c_addr_soroban: soroban_sdk::Address = env.invoke_contract(
        &factory_id,
        &soroban_sdk::Symbol::new(&env, "deploy_account"),
        soroban_sdk::vec![&env, pk_old_soroban.into()],
    );

    let find_owner_pk = |env: &soroban_sdk::Env| -> [u8; 1952] {
        let snapshot = env.to_snapshot();
        for (key, (entry, _)) in &snapshot.ledger.ledger_entries {
            if matches!(
                key.as_ref(),
                soroban_sdk::xdr::LedgerKey::ContractData(cd)
                    if cd.key == soroban_sdk::xdr::ScVal::LedgerKeyContractInstance
            ) {
                let xdr_b64 = entry
                    .data
                    .to_xdr_base64(soroban_sdk::xdr::Limits::none())
                    .expect("encode snapshot entry");
                let decoded = LedgerEntryData::from_xdr_base64(&xdr_b64, Limits::none())
                    .expect("decode stellar_xdr entry");
                if let Ok(pk) =
                    turq_server::stellar_rpc::extract_owner_pk_from_ledger_entry(&decoded)
                {
                    return pk;
                }
            }
        }
        panic!("OwnerPk not found in real TurqAccount WASM ledger snapshot");
    };

    assert_eq!(find_owner_pk(&env), pk_old);

    let kp_new = generate_test_keypair();
    let pk_new = *kp_new.public_key_bytes();
    let pk_new_soroban = soroban_sdk::BytesN::<1952>::from_array(&env, &pk_new);
    let _: () = env.invoke_contract(
        &c_addr_soroban,
        &soroban_sdk::Symbol::new(&env, "rotate_signer"),
        soroban_sdk::vec![&env, pk_new_soroban.into()],
    );

    assert_eq!(find_owner_pk(&env), pk_new);
}

#[tokio::test]
async fn sponsored_rotate_signer_immediately_revokes_old_key_and_authorizes_new_key() {
    let harness = spawn_test_server(|_| {}).await;
    let kp_old = generate_test_keypair();
    let kp_new = generate_test_keypair();
    let pk_old_hex = hex::encode(kp_old.public_key_bytes());
    let pk_new_hex = hex::encode(kp_new.public_key_bytes());

    // 1. Deploy wallet with pk_old and fund it.
    let deploy_resp = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk_old_hex }))
        .send()
        .await
        .expect("deploy");
    assert_eq!(deploy_resp.status(), 200);
    let c_address = deploy_resp.json::<Value>().await.unwrap()["c_address"]
        .as_str()
        .unwrap()
        .to_owned();

    let fund_resp = harness
        .http
        .post(format!(
            "{}/api/v1/accounts/{c_address}/fund",
            harness.base_url
        ))
        .send()
        .await
        .expect("fund");
    assert_eq!(fund_resp.status(), 200);

    // Issue a scoped token with pk_old and queue a pending approval to test submit_approval after rotation.
    let token_body = serde_json::to_vec(&json!({
        "c_address": c_address,
        "label": "Rotation Test Agent",
        "scopes": ["propose:transfer", "read:balances"],
        "per_tx_limit_stroops": "50000000",
        "daily_limit_stroops": "200000000",
        "ttl_seconds": 3600
    }))
    .unwrap();
    let tok_resp = apply_headers(
        harness
            .http
            .post(format!("{}/api/v1/tokens", harness.base_url))
            .header("content-type", "application/json")
            .body(token_body.clone()),
        sign_admin_headers(&kp_old, &c_address, "POST", "/api/v1/tokens", &token_body),
    )
    .send()
    .await
    .expect("create token");
    assert_eq!(tok_resp.status(), 200);
    let raw_token = tok_resp.json::<Value>().await.unwrap()["raw_token"]
        .as_str()
        .unwrap()
        .to_owned();
    let auth_token = harness
        .state
        .db
        .authenticate_bearer_token(&raw_token)
        .await
        .expect("auth token");
    let recipient = common::dummy_g_address(44);
    let proposal = harness
        .state
        .propose_transfer_action(
            &auth_token,
            &turq_types::ProposeTransferInput {
                asset_sac: NATIVE_XLM_SAC_TESTNET.to_owned(),
                recipient: recipient.clone(),
                amount_stroops: turq_types::StroopAmount(10_000_000),
                memo: None,
            },
        )
        .await
        .expect("propose transfer");
    let approval_rec = harness
        .state
        .db
        .get_approval(&proposal.approval_id)
        .await
        .unwrap()
        .unwrap();

    // 2. Prepare, sign with pk_old, and settle rotate_signer(pk_new) via POST /api/v1/tx/sponsor.
    let prep_rotate: Value = harness
        .http
        .post(format!("{}/api/v1/tx/prepare", harness.base_url))
        .json(&json!({
            "contract_id": c_address,
            "method": "rotate_signer",
            "args": [{ "type": "bytes", "value": pk_new_hex }]
        }))
        .send()
        .await
        .expect("prepare rotate_signer")
        .json()
        .await
        .unwrap();
    let rotate_unsigned = prep_rotate["unsigned_tx_xdr"].as_str().unwrap();
    let rotate_signed = sign_soroban_auth_entries(
        rotate_unsigned,
        STELLAR_TESTNET_PASSPHRASE,
        &c_address,
        &kp_old,
        55_000,
    )
    .expect("sign rotate_signer with pk_old");

    let rotate_resp = harness
        .http
        .post(format!("{}/api/v1/tx/sponsor", harness.base_url))
        .json(&json!({ "signed_tx_xdr": rotate_signed }))
        .send()
        .await
        .expect("sponsor rotate_signer");
    assert_eq!(rotate_resp.status(), 200);

    // SQLite and GET /api/v1/accounts/{c_address} must immediately reflect pk_new.
    let db_wallet = harness
        .state
        .db
        .get_wallet(&c_address)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(db_wallet.ml_dsa_pk_hex, pk_new_hex);

    let acct_info: Value = harness
        .http
        .get(format!("{}/api/v1/accounts/{c_address}", harness.base_url))
        .send()
        .await
        .expect("get account")
        .json()
        .await
        .unwrap();
    assert_eq!(acct_info["ml_dsa_public_key_hex"], pk_new_hex);

    // 3. Admin endpoint (POST /api/v1/tokens): pk_old -> 401 UNAUTHORIZED, pk_new -> 200.
    let old_tok_resp = apply_headers(
        harness
            .http
            .post(format!("{}/api/v1/tokens", harness.base_url))
            .header("content-type", "application/json")
            .body(token_body.clone()),
        sign_admin_headers(&kp_old, &c_address, "POST", "/api/v1/tokens", &token_body),
    )
    .send()
    .await
    .expect("old key admin");
    assert_eq!(old_tok_resp.status(), 401);
    assert_eq!(
        old_tok_resp.json::<Value>().await.unwrap()["error"]["code"],
        "UNAUTHORIZED"
    );

    let new_tok_resp = apply_headers(
        harness
            .http
            .post(format!("{}/api/v1/tokens", harness.base_url))
            .header("content-type", "application/json")
            .body(token_body.clone()),
        sign_admin_headers(&kp_new, &c_address, "POST", "/api/v1/tokens", &token_body),
    )
    .send()
    .await
    .expect("new key admin");
    assert_eq!(new_tok_resp.status(), 200);

    // 4. Sponsored tx (POST /api/v1/tx/sponsor): pk_old -> 401 INVALID_ML_DSA_SIGNATURE, pk_new -> 200.
    let prep_transfer: Value = harness
        .http
        .post(format!("{}/api/v1/tx/prepare", harness.base_url))
        .json(&json!({
            "contract_id": NATIVE_XLM_SAC_TESTNET,
            "method": "transfer",
            "args": [
                { "type": "address", "value": c_address },
                { "type": "address", "value": recipient },
                { "type": "i128", "value": "5000000" }
            ]
        }))
        .send()
        .await
        .expect("prepare transfer")
        .json()
        .await
        .unwrap();
    let transfer_unsigned = prep_transfer["unsigned_tx_xdr"].as_str().unwrap();

    let transfer_signed_old = sign_soroban_auth_entries(
        transfer_unsigned,
        STELLAR_TESTNET_PASSPHRASE,
        &c_address,
        &kp_old,
        55_000,
    )
    .expect("sign transfer with pk_old");
    let sponsor_old_resp = harness
        .http
        .post(format!("{}/api/v1/tx/sponsor", harness.base_url))
        .json(&json!({ "signed_tx_xdr": transfer_signed_old }))
        .send()
        .await
        .expect("sponsor old");
    assert_eq!(sponsor_old_resp.status(), 401);
    assert_eq!(
        sponsor_old_resp.json::<Value>().await.unwrap()["error"]["code"],
        "INVALID_ML_DSA_SIGNATURE"
    );

    let transfer_signed_new = sign_soroban_auth_entries(
        transfer_unsigned,
        STELLAR_TESTNET_PASSPHRASE,
        &c_address,
        &kp_new,
        55_000,
    )
    .expect("sign transfer with pk_new");
    let sponsor_new_resp = harness
        .http
        .post(format!("{}/api/v1/tx/sponsor", harness.base_url))
        .json(&json!({ "signed_tx_xdr": transfer_signed_new }))
        .send()
        .await
        .expect("sponsor new");
    assert_eq!(sponsor_new_resp.status(), 200);

    // 5. Approval submission: pk_old -> 401 INVALID_ML_DSA_SIGNATURE, pk_new -> 200.
    let approval_signed_old = sign_soroban_auth_entries(
        &approval_rec.unsigned_xdr,
        STELLAR_TESTNET_PASSPHRASE,
        &c_address,
        &kp_old,
        55_000,
    )
    .expect("sign approval with pk_old");
    let submit_old_resp = harness
        .http
        .post(format!(
            "{}/api/v1/approvals/{}/submit",
            harness.base_url, proposal.approval_id
        ))
        .json(&json!({ "signed_tx_xdr": approval_signed_old }))
        .send()
        .await
        .expect("submit approval old");
    assert_eq!(submit_old_resp.status(), 401);
    assert_eq!(
        submit_old_resp.json::<Value>().await.unwrap()["error"]["code"],
        "INVALID_ML_DSA_SIGNATURE"
    );

    let approval_signed_new = sign_soroban_auth_entries(
        &approval_rec.unsigned_xdr,
        STELLAR_TESTNET_PASSPHRASE,
        &c_address,
        &kp_new,
        55_000,
    )
    .expect("sign approval with pk_new");
    let submit_new_resp = harness
        .http
        .post(format!(
            "{}/api/v1/approvals/{}/submit",
            harness.base_url, proposal.approval_id
        ))
        .json(&json!({ "signed_tx_xdr": approval_signed_new }))
        .send()
        .await
        .expect("submit approval new");
    assert_eq!(submit_new_resp.status(), 200);
}

#[tokio::test]
async fn direct_onchain_rotation_outside_relayer_syncs_cleanly_and_deploy_never_overwrites() {
    let harness = spawn_test_server(|_| {}).await;
    let kp_old = generate_test_keypair();
    let kp_new = generate_test_keypair();
    let pk_old_hex = hex::encode(kp_old.public_key_bytes());
    let pk_new_hex = hex::encode(kp_new.public_key_bytes());

    let deploy_resp = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk_old_hex }))
        .send()
        .await
        .expect("deploy");
    assert_eq!(deploy_resp.status(), 200);
    let c_address = deploy_resp.json::<Value>().await.unwrap()["c_address"]
        .as_str()
        .unwrap()
        .to_owned();

    // Rotate OwnerPk directly on-chain without going through turq-server relayer.
    harness
        .stellar
        .rotate_smart_account_owner_onchain(&c_address, *kp_new.public_key_bytes())
        .await;

    // SQLite still holds pk_old prior to next request; admin proof signed by pk_old must fail (401)
    // and sync SQLite to pk_new.
    let token_body = serde_json::to_vec(&json!({
        "c_address": c_address,
        "label": "Direct Rotation Agent",
        "scopes": ["read:balances"],
        "per_tx_limit_stroops": "10000000",
        "daily_limit_stroops": "50000000",
        "ttl_seconds": 3600
    }))
    .unwrap();
    let old_admin = apply_headers(
        harness
            .http
            .post(format!("{}/api/v1/tokens", harness.base_url))
            .header("content-type", "application/json")
            .body(token_body.clone()),
        sign_admin_headers(&kp_old, &c_address, "POST", "/api/v1/tokens", &token_body),
    )
    .send()
    .await
    .expect("old admin");
    assert_eq!(old_admin.status(), 401);

    let db_wallet = harness
        .state
        .db
        .get_wallet(&c_address)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(db_wallet.ml_dsa_pk_hex, pk_new_hex);

    // Rotated pk_new succeeds immediately.
    let new_admin = apply_headers(
        harness
            .http
            .post(format!("{}/api/v1/tokens", harness.base_url))
            .header("content-type", "application/json")
            .body(token_body.clone()),
        sign_admin_headers(&kp_new, &c_address, "POST", "/api/v1/tokens", &token_body),
    )
    .send()
    .await
    .expect("new admin");
    assert_eq!(new_admin.status(), 200);

    // Re-calling POST /api/v1/accounts/deploy with caller-supplied pk_old must NOT overwrite SQLite
    // with pk_old or fail with 409; it must sync strictly from on-chain OwnerPk (pk_new).
    let redeploy_resp = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk_old_hex }))
        .send()
        .await
        .expect("redeploy");
    assert_eq!(redeploy_resp.status(), 200);
    let db_wallet_after = harness
        .state
        .db
        .get_wallet(&c_address)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(db_wallet_after.ml_dsa_pk_hex, pk_new_hex);
}

#[tokio::test]
async fn owner_pk_sync_fails_closed_on_rpc_error_and_prevents_rpc_amplification() {
    let harness = spawn_test_server(|_| {}).await;
    let kp = generate_test_keypair();
    let pk_hex = hex::encode(kp.public_key_bytes());

    let deploy_resp = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": pk_hex }))
        .send()
        .await
        .expect("deploy");
    assert_eq!(deploy_resp.status(), 200);
    let c_address = deploy_resp.json::<Value>().await.unwrap()["c_address"]
        .as_str()
        .unwrap()
        .to_owned();

    let token_body = serde_json::to_vec(&json!({
        "c_address": c_address,
        "label": "Guardrail Agent",
        "scopes": ["read:balances"],
        "per_tx_limit_stroops": "10000000",
        "daily_limit_stroops": "50000000",
        "ttl_seconds": 3600
    }))
    .unwrap();

    // 1. Expired timestamp (> 60s skew) must be rejected BEFORE any RPC getLedgerEntries call.
    let calls_before = harness.stellar.ledger_entries_calls().await;
    let stale_ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
        .saturating_sub(300);
    let stale_resp = apply_headers(
        harness
            .http
            .post(format!("{}/api/v1/tokens", harness.base_url))
            .header("content-type", "application/json")
            .body(token_body.clone()),
        sign_admin_headers_with_params(
            &kp,
            &c_address,
            stale_ts,
            "nonce-stale-1234",
            "POST",
            "/api/v1/tokens",
            &token_body,
        ),
    )
    .send()
    .await
    .expect("stale admin");
    assert_eq!(stale_resp.status(), 401);
    assert_eq!(harness.stellar.ledger_entries_calls().await, calls_before);

    // 2. Malformed admin signature must be rejected BEFORE any RPC getLedgerEntries call.
    let now_ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let bad_sig_resp = harness
        .http
        .post(format!("{}/api/v1/tokens", harness.base_url))
        .header("content-type", "application/json")
        .header("x-turq-address", &c_address)
        .header("x-turq-timestamp", now_ts.to_string())
        .header("x-turq-nonce", "nonce-bad-sig-1234")
        .header("x-turq-signature", "not-a-valid-3309-byte-sig")
        .body(token_body.clone())
        .send()
        .await
        .expect("bad sig admin");
    assert_eq!(bad_sig_resp.status(), 401);
    assert_eq!(harness.stellar.ledger_entries_calls().await, calls_before);

    // 3. Malformed sponsor signature (wrong byte length) must be rejected BEFORE any RPC lookup.
    let relayer_g = harness.state.relayer.g_address().to_owned();
    let bad_sponsor_xdr = build_invoke_contract_envelope_b64(
        &relayer_g,
        1,
        NATIVE_XLM_SAC_TESTNET,
        "transfer",
        vec![
            ScVal::Address(strkey_to_sc_address(&c_address).unwrap()),
            ScVal::Address(strkey_to_sc_address(&relayer_g).unwrap()),
            i128_to_scval(100),
        ],
        vec![SorobanAuthorizationEntry {
            credentials: SorobanCredentials::AddressV2(SorobanAddressCredentials {
                address: strkey_to_sc_address(&c_address).unwrap(),
                nonce: 1,
                signature_expiration_ledger: 55_000,
                signature: ScVal::Bytes(stellar_xdr::ScBytes(vec![0xAA; 64].try_into().unwrap())),
            }),
            root_invocation: dummy_invocation(
                strkey_to_sc_address(NATIVE_XLM_SAC_TESTNET).unwrap(),
            ),
        }],
        100,
    )
    .unwrap();
    let bad_sponsor_resp = harness
        .http
        .post(format!("{}/api/v1/tx/sponsor", harness.base_url))
        .json(&json!({ "signed_tx_xdr": bad_sponsor_xdr }))
        .send()
        .await
        .expect("bad sponsor sig");
    assert_eq!(bad_sponsor_resp.status(), 401);
    assert_eq!(harness.stellar.ledger_entries_calls().await, calls_before);

    // 4. RPC failure during getLedgerEntries MUST fail closed (502), never falling back to SQLite.
    harness.stellar.set_fail_ledger_entries(true).await;
    let rpc_fail_resp = apply_headers(
        harness
            .http
            .post(format!("{}/api/v1/tokens", harness.base_url))
            .header("content-type", "application/json")
            .body(token_body.clone()),
        sign_admin_headers(&kp, &c_address, "POST", "/api/v1/tokens", &token_body),
    )
    .send()
    .await
    .expect("rpc fail admin");
    assert_eq!(rpc_fail_resp.status(), 502);
    assert_eq!(
        rpc_fail_resp.json::<Value>().await.unwrap()["error"]["code"],
        "UPSTREAM_STELLAR_ERROR"
    );
    harness.stellar.set_fail_ledger_entries(false).await;
}

fn build_footprint_envelope_b64(
    target_c_address: &str,
    op_body: OperationBody,
    read_write: bool,
) -> String {
    let key = LedgerKey::ContractData(LedgerKeyContractData {
        contract: strkey_to_sc_address(target_c_address).expect("target c address"),
        key: ScVal::LedgerKeyContractInstance,
        durability: ContractDataDurability::Persistent,
    });
    let footprint = if read_write {
        LedgerFootprint {
            read_only: Default::default(),
            read_write: vec![key].try_into().expect("rw footprint"),
        }
    } else {
        LedgerFootprint {
            read_only: vec![key].try_into().expect("ro footprint"),
            read_write: Default::default(),
        }
    };
    let soroban_data = SorobanTransactionData {
        ext: SorobanTransactionDataExt::V0,
        resources: SorobanResources {
            footprint,
            instructions: 0,
            disk_read_bytes: 0,
            write_bytes: 0,
        },
        resource_fee: 0,
    };
    TransactionEnvelope::Tx(TransactionV1Envelope {
        tx: Transaction {
            source_account: MuxedAccount::Ed25519(Uint256([0u8; 32])),
            fee: 100,
            seq_num: SequenceNumber(1),
            cond: Preconditions::None,
            memo: Memo::None,
            operations: vec![Operation {
                source_account: None,
                body: op_body,
            }]
            .try_into()
            .expect("single op"),
            ext: TransactionExt::V1(soroban_data),
        },
        signatures: Default::default(),
    })
    .to_xdr_base64(Limits::none())
    .expect("encode footprint tx")
}

#[tokio::test]
async fn footprint_sponsorship_requires_ml_dsa_admin_proof_and_protects_wallet_quota() {
    let harness = spawn_test_server(|cfg| {
        cfg.sponsor_wallet_hourly_limit = 2;
    })
    .await;
    let victim_kp = generate_test_keypair();
    let attacker_kp = generate_test_keypair();

    let victim_deploy: Value = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": hex::encode(victim_kp.public_key_bytes()) }))
        .send()
        .await
        .expect("deploy victim")
        .json()
        .await
        .expect("victim json");
    let victim_c = victim_deploy["c_address"]
        .as_str()
        .expect("victim c_address")
        .to_owned();

    let attacker_deploy: Value = harness
        .http
        .post(format!("{}/api/v1/accounts/deploy", harness.base_url))
        .json(&json!({ "ml_dsa_public_key_hex": hex::encode(attacker_kp.public_key_bytes()) }))
        .send()
        .await
        .expect("deploy attacker")
        .json()
        .await
        .expect("attacker json");
    let attacker_c = attacker_deploy["c_address"]
        .as_str()
        .expect("attacker c_address")
        .to_owned();

    let extend_xdr = build_footprint_envelope_b64(
        &victim_c,
        OperationBody::ExtendFootprintTtl(ExtendFootprintTtlOp {
            ext: ExtensionPoint::V0,
            extend_to: 100,
        }),
        false,
    );
    let restore_xdr = build_footprint_envelope_b64(
        &victim_c,
        OperationBody::RestoreFootprint(RestoreFootprintOp {
            ext: ExtensionPoint::V0,
        }),
        true,
    );

    let extend_body = serde_json::to_vec(&json!({ "signed_tx_xdr": extend_xdr })).expect("body");
    let restore_body = serde_json::to_vec(&json!({ "signed_tx_xdr": restore_xdr })).expect("body");

    // 1. Unsigned ExtendFootprintTtl and RestoreFootprint without X-Turq-* headers MUST fail with
    //    401 UNAUTHORIZED and MUST NOT consume victim_c's hourly quota (limit = 2).
    for _ in 0..4 {
        let resp = harness
            .http
            .post(format!("{}/api/v1/tx/sponsor", harness.base_url))
            .header("content-type", "application/json")
            .body(extend_body.clone())
            .send()
            .await
            .expect("unauth extend");
        assert_eq!(resp.status(), 401);
        let json: Value = resp.json().await.expect("json");
        assert_eq!(json["error"]["code"], "UNAUTHORIZED");

        let resp = harness
            .http
            .post(format!("{}/api/v1/tx/sponsor", harness.base_url))
            .header("content-type", "application/json")
            .body(restore_body.clone())
            .send()
            .await
            .expect("unauth restore");
        assert_eq!(resp.status(), 401);
        let json: Value = resp.json().await.expect("json");
        assert_eq!(json["error"]["code"], "UNAUTHORIZED");
    }

    // 2. Valid admin headers signed by a DIFFERENT registered wallet MUST fail with 403 FORBIDDEN
    //    and MUST NOT consume victim_c's quota.
    let cross_headers = sign_admin_headers(
        &attacker_kp,
        &attacker_c,
        "POST",
        "/api/v1/tx/sponsor",
        &extend_body,
    );
    let cross_resp = apply_headers(
        harness
            .http
            .post(format!("{}/api/v1/tx/sponsor", harness.base_url))
            .header("content-type", "application/json")
            .body(extend_body.clone()),
        cross_headers,
    )
    .send()
    .await
    .expect("cross-wallet extend");
    assert_eq!(cross_resp.status(), 403);
    assert_eq!(
        cross_resp.json::<Value>().await.expect("json")["error"]["code"],
        "FORBIDDEN"
    );

    // 3. Valid admin headers signed by victim_c succeed for both ExtendFootprintTtl and
    //    RestoreFootprint, confirming quota was not consumed by the unauthenticated/cross-wallet attempts.
    let extend_headers = sign_admin_headers(
        &victim_kp,
        &victim_c,
        "POST",
        "/api/v1/tx/sponsor",
        &extend_body,
    );
    let ok_extend = apply_headers(
        harness
            .http
            .post(format!("{}/api/v1/tx/sponsor", harness.base_url))
            .header("content-type", "application/json")
            .body(extend_body.clone()),
        extend_headers.clone(),
    )
    .send()
    .await
    .expect("auth extend");
    assert_eq!(ok_extend.status(), 200);
    assert_eq!(
        ok_extend.json::<Value>().await.expect("json")["status"],
        "SUCCESS"
    );

    // Replaying the same admin proof nonce MUST be rejected.
    let replay_extend = apply_headers(
        harness
            .http
            .post(format!("{}/api/v1/tx/sponsor", harness.base_url))
            .header("content-type", "application/json")
            .body(extend_body.clone()),
        extend_headers,
    )
    .send()
    .await
    .expect("replay extend");
    assert_eq!(replay_extend.status(), 401);

    let restore_headers = sign_admin_headers(
        &victim_kp,
        &victim_c,
        "POST",
        "/api/v1/tx/sponsor",
        &restore_body,
    );
    let ok_restore = apply_headers(
        harness
            .http
            .post(format!("{}/api/v1/tx/sponsor", harness.base_url))
            .header("content-type", "application/json")
            .body(restore_body.clone()),
        restore_headers,
    )
    .send()
    .await
    .expect("auth restore");
    assert_eq!(ok_restore.status(), 200);
    assert_eq!(
        ok_restore.json::<Value>().await.expect("json")["status"],
        "SUCCESS"
    );

    // 4. Frozen wallet rejects authenticated footprint sponsorship with 403 WALLET_FROZEN
    //    (and still returns 401 UNAUTHORIZED when unauthenticated).
    let frozen_harness = spawn_test_server(|_| {}).await;
    let frozen_deploy: Value = frozen_harness
        .http
        .post(format!(
            "{}/api/v1/accounts/deploy",
            frozen_harness.base_url
        ))
        .json(&json!({ "ml_dsa_public_key_hex": hex::encode(victim_kp.public_key_bytes()) }))
        .send()
        .await
        .expect("deploy frozen")
        .json()
        .await
        .expect("json");
    let frozen_c = frozen_deploy["c_address"]
        .as_str()
        .expect("frozen c_address")
        .to_owned();
    frozen_harness
        .state
        .db
        .set_wallet_frozen(&frozen_c, true, None)
        .await
        .expect("freeze wallet");

    let frozen_xdr = build_footprint_envelope_b64(
        &frozen_c,
        OperationBody::ExtendFootprintTtl(ExtendFootprintTtlOp {
            ext: ExtensionPoint::V0,
            extend_to: 100,
        }),
        false,
    );
    let frozen_body = serde_json::to_vec(&json!({ "signed_tx_xdr": frozen_xdr })).expect("body");

    let unauth_frozen = frozen_harness
        .http
        .post(format!("{}/api/v1/tx/sponsor", frozen_harness.base_url))
        .header("content-type", "application/json")
        .body(frozen_body.clone())
        .send()
        .await
        .expect("unauth frozen");
    assert_eq!(unauth_frozen.status(), 401);

    let frozen_headers = sign_admin_headers(
        &victim_kp,
        &frozen_c,
        "POST",
        "/api/v1/tx/sponsor",
        &frozen_body,
    );
    let auth_frozen = apply_headers(
        frozen_harness
            .http
            .post(format!("{}/api/v1/tx/sponsor", frozen_harness.base_url))
            .header("content-type", "application/json")
            .body(frozen_body),
        frozen_headers,
    )
    .send()
    .await
    .expect("auth frozen");
    assert_eq!(auth_frozen.status(), 403);
    assert_eq!(
        auth_frozen.json::<Value>().await.expect("json")["error"]["code"],
        "WALLET_FROZEN"
    );
}

#[tokio::test]
async fn sponsor_endpoint_rejects_deeply_nested_xdr_with_400_invalid_input() {
    let harness = spawn_test_server(|_| {}).await;

    let mut nested = ScVal::Void;
    for _ in 0..128 {
        nested = ScVal::Vec(Some(stellar_xdr::ScVec(
            vec![nested].try_into().expect("scvec"),
        )));
    }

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
                        contract_address: strkey_to_sc_address(NATIVE_XLM_SAC_TESTNET)
                            .expect("xlm sac"),
                        function_name: ScSymbol("noop".try_into().expect("sym")),
                        args: vec![nested].try_into().expect("args"),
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
    let nested_xdr = env
        .to_xdr_base64(Limits::none())
        .expect("encode depth-128 envelope");

    let res = harness
        .http
        .post(format!("{}/api/v1/tx/sponsor", harness.base_url))
        .json(&json!({ "signed_tx_xdr": nested_xdr }))
        .send()
        .await
        .expect("sponsor deep xdr");

    assert_eq!(res.status(), 400);
    let body: Value = res.json().await.expect("json");
    assert_eq!(body["error"]["code"], "INVALID_INPUT");
    let msg = body["error"]["message"].as_str().unwrap_or_default();
    assert!(
        msg.to_lowercase().contains("depth"),
        "expected depth limit error message, got: {msg}"
    );
}
