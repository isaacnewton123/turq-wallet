extern crate std;

use crate::{FactoryError, TurqFactory, TurqFactoryClient};
use soroban_sdk::testutils::{EnvTestConfig, Ledger as _};
use soroban_sdk::{Address, Bytes, BytesN, Env};
use std::string::ToString;
use turq_crypto::{derive_smart_account_address, MlDsaSeed, TurqKeypair};

const ACCOUNT_WASM: &[u8] =
    include_bytes!("../../../target/wasm32v1-none/release/turq_account.wasm");
const TESTNET_PASSPHRASE: &str = "Test SDF Network ; September 2015";

mod account_contract {
    soroban_sdk::contractimport!(file = "../../target/wasm32v1-none/release/turq_account.wasm");
}

fn test_env() -> Env {
    let env = Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    let net_id: [u8; 32] = env
        .crypto()
        .sha256(&Bytes::from_slice(&env, TESTNET_PASSPHRASE.as_bytes()))
        .to_array();
    env.ledger().set_network_id(net_id);
    env
}

fn addr_to_strkey(addr: &Address) -> std::string::String {
    // soroban_sdk::Address::to_string returns soroban_sdk::String, which Display-converts to std::string::String.
    addr.to_string().to_string()
}

#[test]
fn counterfactual_address_matches_turq_crypto_and_deploys_idempotently() {
    assert_eq!(
        crate::ACCOUNT_SALT_DOMAIN,
        turq_crypto::address::ACCOUNT_SALT_DOMAIN
    );
    let env = test_env();
    env.mock_all_auths();

    let wasm_hash = env.deployer().upload_contract_wasm(ACCOUNT_WASM);
    let factory_addr = env.register(TurqFactory, (&wasm_hash,));
    let factory = TurqFactoryClient::new(&env, &factory_addr);

    assert_eq!(factory.get_account_wasm_hash(), wasm_hash);

    let kp = TurqKeypair::from_seed(&MlDsaSeed::from_bytes([0x42_u8; 32]));
    let pk = BytesN::from_array(&env, kp.public_key_bytes());

    let predicted = factory.get_account_address(&pk);
    let crypto_predicted = derive_smart_account_address(
        &addr_to_strkey(&factory_addr),
        TESTNET_PASSPHRASE,
        kp.public_key_bytes(),
    )
    .expect("valid counterfactual StrKey");
    assert_eq!(addr_to_strkey(&predicted), crypto_predicted);

    let deployed = factory.deploy_account(&pk);
    assert_eq!(deployed, predicted);

    // Mutate state on the deployed account, then deploy_account a second time -> must stay intact.
    let acct_client = account_contract::Client::new(&env, &deployed);
    assert_eq!(acct_client.get_owner(), pk);
    acct_client.set_frozen(&true);
    assert!(acct_client.is_frozen());

    let redeployed = factory.deploy_account(&pk);
    assert_eq!(redeployed, deployed);
    assert!(acct_client.is_frozen());
}

#[test]
fn deploy_account_rejects_all_zero_public_key() {
    let env = test_env();
    let wasm_hash = env.deployer().upload_contract_wasm(ACCOUNT_WASM);
    let factory_addr = env.register(TurqFactory, (&wasm_hash,));
    let factory = TurqFactoryClient::new(&env, &factory_addr);

    let zero_pk = BytesN::from_array(&env, &[0u8; 1952]);
    let res = factory.try_deploy_account(&zero_pk);
    assert_eq!(res, Err(Ok(FactoryError::InvalidPublicKey)));
}
