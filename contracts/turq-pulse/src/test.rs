extern crate std;

use crate::{PulseError, TurqPulse, TurqPulseClient};
use proptest::prelude::*;
use soroban_sdk::testutils::{Address as _, EnvTestConfig, Ledger as _};
use soroban_sdk::xdr::{
    ContractId, Hash, HashIdPreimage, HashIdPreimageSorobanAuthorization, InvokeContractArgs,
    Limits, ScAddress, ScBytes, ScSymbol, ScVal, SorobanAddressCredentials,
    SorobanAuthorizationEntry, SorobanAuthorizedFunction, SorobanAuthorizedInvocation,
    SorobanCredentials, WriteXdr as _,
};
use soroban_sdk::{token, Address, Bytes, BytesN, Env, FromVal, IntoVal, String};
use std::string::ToString;
use std::vec;
use stellar_strkey::Contract;
use turq_crypto::{SecretMnemonic, TurqKeypair};

const ACCOUNT_WASM: &[u8] =
    include_bytes!("../../../target/wasm32v1-none/release/turq_account.wasm");
const FACTORY_WASM: &[u8] =
    include_bytes!("../../../target/wasm32v1-none/release/turq_factory.wasm");
const TEST_MNEMONIC_24: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art";

mod account_wasm {
    soroban_sdk::contractimport!(file = "../../target/wasm32v1-none/release/turq_account.wasm");
}

mod factory_wasm {
    soroban_sdk::contractimport!(file = "../../target/wasm32v1-none/release/turq_factory.wasm");
}

fn test_env() -> Env {
    let env = Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    env.ledger().set_sequence_number(100);
    env.ledger().set_timestamp(1_790_000_000);
    env
}

fn sc_contract_address(addr: &Address) -> ScAddress {
    let raw = Contract::from_string(&addr.to_string().to_string())
        .expect("contract StrKey")
        .0;
    ScAddress::Contract(ContractId(Hash(raw)))
}

fn invoke_node(
    env: &Env,
    contract: &Address,
    fn_name: &str,
    args: std::vec::Vec<soroban_sdk::Val>,
    sub_invocations: std::vec::Vec<SorobanAuthorizedInvocation>,
) -> SorobanAuthorizedInvocation {
    let xdr_args: std::vec::Vec<ScVal> = args.iter().map(|v| ScVal::from_val(env, v)).collect();
    SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
            contract_address: sc_contract_address(contract),
            function_name: ScSymbol(fn_name.try_into().expect("valid fn symbol")),
            args: xdr_args.try_into().expect("args VecM"),
        }),
        sub_invocations: sub_invocations.try_into().expect("sub_invocations VecM"),
    }
}

fn sign_soroban_auth_entry(
    env: &Env,
    account: &Address,
    kp: &TurqKeypair,
    nonce: i64,
    expiration_ledger: u32,
    root_invocation: SorobanAuthorizedInvocation,
) -> SorobanAuthorizationEntry {
    let network_id = Hash(env.ledger().network_id().to_array());
    let preimage = HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
        network_id,
        nonce,
        signature_expiration_ledger: expiration_ledger,
        invocation: root_invocation.clone(),
    });
    let preimage_xdr = preimage.to_xdr(Limits::none()).expect("serialize preimage");
    let payload_hash = env
        .crypto()
        .sha256(&Bytes::from_slice(env, &preimage_xdr))
        .to_array();
    let sig = kp
        .sign_soroban_auth_payload(&payload_hash)
        .expect("ML-DSA-65 sign");

    SorobanAuthorizationEntry {
        credentials: SorobanCredentials::Address(SorobanAddressCredentials {
            address: sc_contract_address(account),
            nonce,
            signature_expiration_ledger: expiration_ledger,
            signature: ScVal::Bytes(ScBytes(sig.to_vec().try_into().expect("sig bytes"))),
        }),
        root_invocation,
    }
}

#[test]
fn end_to_end_unmocked_mldsa65_account_deposits_withdraws_attests_and_enforces_policies() {
    let env = test_env();
    env.mock_all_auths();

    let kp = TurqKeypair::from_mnemonic(
        &SecretMnemonic::parse_24_words(TEST_MNEMONIC_24).expect("valid mnemonic"),
    )
    .expect("valid keypair");
    let pk = BytesN::from_array(&env, kp.public_key_bytes());

    let account_wasm_hash = env.deployer().upload_contract_wasm(ACCOUNT_WASM);
    let factory_addr = env.register(FACTORY_WASM, (&account_wasm_hash,));
    let factory = factory_wasm::Client::new(&env, &factory_addr);
    let account_addr = factory.deploy_account(&pk);

    let token_admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(token_admin);
    let token_addr = sac.address();
    let token_admin_client = token::StellarAssetClient::new(&env, &token_addr);
    let token_client = token::Client::new(&env, &token_addr);
    token_admin_client.mint(&account_addr, &1_000_000_000);

    let pulse_addr = env.register(TurqPulse, ());
    let pulse = TurqPulseClient::new(&env, &pulse_addr);

    // Disable mocked auths and prove unauthenticated calls fail.
    env.set_auths(&[]);
    assert!(pulse
        .try_deposit(&account_addr, &token_addr, &100_000_000)
        .is_err());
    let digest = BytesN::from_array(&env, &[0xAB_u8; 32]);
    let note = String::from_str(&env, "Post-quantum Soroban checkpoint");
    assert!(pulse.try_attest(&account_addr, &digest, &note).is_err());

    // 1. Real unmocked ML-DSA-65 deposit through TurqAccount::__check_auth + SAC transfer.
    let exp_ledger = env.ledger().sequence() + 60;
    let deposit_amount: i128 = 250_000_000;
    let transfer_sub = invoke_node(
        &env,
        &token_addr,
        "transfer",
        vec![
            account_addr.into_val(&env),
            pulse_addr.into_val(&env),
            deposit_amount.into_val(&env),
        ],
        vec![],
    );
    let deposit_root = invoke_node(
        &env,
        &pulse_addr,
        "deposit",
        vec![
            account_addr.into_val(&env),
            token_addr.into_val(&env),
            deposit_amount.into_val(&env),
        ],
        vec![transfer_sub],
    );
    let deposit_auth =
        sign_soroban_auth_entry(&env, &account_addr, &kp, 1, exp_ledger, deposit_root);
    env.set_auths(&[deposit_auth]);
    let new_bal = pulse.deposit(&account_addr, &token_addr, &deposit_amount);
    assert_eq!(new_bal, 250_000_000);
    assert_eq!(pulse.balance_of(&account_addr, &token_addr), 250_000_000);
    assert_eq!(token_client.balance(&account_addr), 750_000_000);
    assert_eq!(token_client.balance(&pulse_addr), 250_000_000);

    let cpu = env.cost_estimate().resources().instructions;
    assert!(
        cpu < 20_000_000,
        "expected unmocked ML-DSA-65 deposit < 20M instructions, got {cpu}"
    );

    // 2. Real unmocked ML-DSA-65 attestation.
    let attest_root = invoke_node(
        &env,
        &pulse_addr,
        "attest",
        vec![
            account_addr.into_val(&env),
            digest.into_val(&env),
            note.into_val(&env),
        ],
        vec![],
    );
    let attest_auth = sign_soroban_auth_entry(&env, &account_addr, &kp, 2, exp_ledger, attest_root);
    env.set_auths(&[attest_auth]);
    let stored = pulse.attest(&account_addr, &digest, &note);
    assert_eq!(stored.digest, digest);
    assert_eq!(stored.note, note);
    assert_eq!(stored.timestamp, 1_790_000_000);
    assert_eq!(pulse.get_attestation(&account_addr), Some(stored));

    // 3. Real unmocked ML-DSA-65 withdrawal.
    let withdraw_amount: i128 = 100_000_000;
    let withdraw_root = invoke_node(
        &env,
        &pulse_addr,
        "withdraw",
        vec![
            account_addr.into_val(&env),
            token_addr.into_val(&env),
            withdraw_amount.into_val(&env),
        ],
        vec![],
    );
    let withdraw_auth =
        sign_soroban_auth_entry(&env, &account_addr, &kp, 3, exp_ledger, withdraw_root);
    env.set_auths(&[withdraw_auth]);
    let remaining = pulse.withdraw(&account_addr, &token_addr, &withdraw_amount);
    assert_eq!(remaining, 150_000_000);
    assert_eq!(token_client.balance(&account_addr), 850_000_000);
    assert_eq!(token_client.balance(&pulse_addr), 150_000_000);

    // 4. On-chain MaxPerTx blocks oversized deposit even with valid ML-DSA-65 signature.
    let acct_client = account_wasm::Client::new(&env, &account_addr);
    let set_cap_root = invoke_node(
        &env,
        &account_addr,
        "set_max_per_tx",
        vec![Some(100_000_000_i128).into_val(&env)],
        vec![],
    );
    env.set_auths(&[sign_soroban_auth_entry(
        &env,
        &account_addr,
        &kp,
        4,
        exp_ledger,
        set_cap_root,
    )]);
    acct_client.set_max_per_tx(&Some(100_000_000_i128));

    let blocked_amount: i128 = 200_000_000;
    let blocked_sub = invoke_node(
        &env,
        &token_addr,
        "transfer",
        vec![
            account_addr.into_val(&env),
            pulse_addr.into_val(&env),
            blocked_amount.into_val(&env),
        ],
        vec![],
    );
    let blocked_root = invoke_node(
        &env,
        &pulse_addr,
        "deposit",
        vec![
            account_addr.into_val(&env),
            token_addr.into_val(&env),
            blocked_amount.into_val(&env),
        ],
        vec![blocked_sub],
    );
    env.set_auths(&[sign_soroban_auth_entry(
        &env,
        &account_addr,
        &kp,
        5,
        exp_ledger,
        blocked_root,
    )]);
    assert!(pulse
        .try_deposit(&account_addr, &token_addr, &blocked_amount)
        .is_err());

    // 5. On-chain Frozen blocks valid signed deposits too.
    let freeze_root = invoke_node(
        &env,
        &account_addr,
        "set_frozen",
        vec![true.into_val(&env)],
        vec![],
    );
    env.set_auths(&[sign_soroban_auth_entry(
        &env,
        &account_addr,
        &kp,
        6,
        exp_ledger,
        freeze_root,
    )]);
    acct_client.set_frozen(&true);

    let small_amount: i128 = 10_000_000;
    let small_sub = invoke_node(
        &env,
        &token_addr,
        "transfer",
        vec![
            account_addr.into_val(&env),
            pulse_addr.into_val(&env),
            small_amount.into_val(&env),
        ],
        vec![],
    );
    let small_root = invoke_node(
        &env,
        &pulse_addr,
        "deposit",
        vec![
            account_addr.into_val(&env),
            token_addr.into_val(&env),
            small_amount.into_val(&env),
        ],
        vec![small_sub],
    );
    env.set_auths(&[sign_soroban_auth_entry(
        &env,
        &account_addr,
        &kp,
        7,
        exp_ledger,
        small_root,
    )]);
    assert!(pulse
        .try_deposit(&account_addr, &token_addr, &small_amount)
        .is_err());
}

#[test]
fn pulse_rejects_invalid_amounts_overdraw_and_oversized_notes() {
    let env = test_env();
    env.mock_all_auths();

    let user = Address::generate(&env);
    let admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(admin);
    let token_addr = sac.address();
    token::StellarAssetClient::new(&env, &token_addr).mint(&user, &500);

    let pulse_addr = env.register(TurqPulse, ());
    let pulse = TurqPulseClient::new(&env, &pulse_addr);

    assert_eq!(
        pulse.try_deposit(&user, &token_addr, &0),
        Err(Ok(PulseError::InvalidAmount))
    );
    assert_eq!(
        pulse.try_deposit(&user, &token_addr, &-10),
        Err(Ok(PulseError::InvalidAmount))
    );
    assert_eq!(
        pulse.try_withdraw(&user, &token_addr, &0),
        Err(Ok(PulseError::InvalidAmount))
    );

    pulse.deposit(&user, &token_addr, &100);
    assert_eq!(
        pulse.try_withdraw(&user, &token_addr, &101),
        Err(Ok(PulseError::InsufficientBalance))
    );

    let ok_note = String::from_str(&env, &"a".repeat(128));
    let too_long = String::from_str(&env, &"a".repeat(129));
    let digest = BytesN::from_array(&env, &[1u8; 32]);
    assert!(pulse.try_attest(&user, &digest, &ok_note).is_ok());
    assert_eq!(
        pulse.try_attest(&user, &digest, &too_long),
        Err(Ok(PulseError::NoteTooLong))
    );
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(12))]

    #[test]
    fn proptest_pulse_conserves_token_balances(
        dep1 in 1_i128..1_000_000_000_i128,
        dep2 in 1_i128..1_000_000_000_i128,
        withdraw_pct in 0_i128..=100_i128,
    ) {
        let env = test_env();
        env.mock_all_auths();

        let user = Address::generate(&env);
        let admin = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(admin);
        let token_addr = sac.address();
        let initial_mint = dep1 + dep2 + 5_000_000;
        token::StellarAssetClient::new(&env, &token_addr).mint(&user, &initial_mint);
        let token_client = token::Client::new(&env, &token_addr);

        let pulse_addr = env.register(TurqPulse, ());
        let pulse = TurqPulseClient::new(&env, &pulse_addr);

        pulse.deposit(&user, &token_addr, &dep1);
        pulse.deposit(&user, &token_addr, &dep2);
        let total_deposited = dep1 + dep2;
        prop_assert_eq!(pulse.balance_of(&user, &token_addr), total_deposited);

        let w = (total_deposited * withdraw_pct) / 100;
        if w > 0 {
            let rem = pulse.withdraw(&user, &token_addr, &w);
            prop_assert_eq!(rem, total_deposited - w);
        }

        let expected_vault = total_deposited - w;
        prop_assert_eq!(pulse.balance_of(&user, &token_addr), expected_vault);
        prop_assert_eq!(token_client.balance(&pulse_addr), expected_vault);
        prop_assert_eq!(
            token_client.balance(&user) + token_client.balance(&pulse_addr),
            initial_mint
        );
    }
}
