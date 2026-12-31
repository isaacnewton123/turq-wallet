//! Stellar XDR transaction, ScVal argument, SAC address, and ML-DSA auth signing builders.

use base64::Engine;
use stellar_xdr::{
    AccountId, AlphaNum12, AlphaNum4, Asset, AssetCode12, AssetCode4, ContractExecutable,
    ContractId, ContractIdPreimage, ContractIdPreimageFromAddress, CreateContractArgs,
    CreateContractArgsV2, Hash, HostFunction, Int128Parts, InvokeContractArgs,
    InvokeHostFunctionOp, LedgerKey, LedgerKeyAccount, LedgerKeyContractData, Limits, Memo,
    MuxedAccount, Operation, OperationBody, Preconditions, PublicKey, ReadXdr, ScAddress, ScBytes,
    ScString, ScSymbol, ScVal, ScVec, SequenceNumber, Transaction, TransactionEnvelope,
    TransactionExt, TransactionV1Envelope, UInt128Parts, Uint256, WriteXdr,
};
#[cfg(any(test, feature = "test-utils"))]
use stellar_xdr::{SorobanAddressCredentials, SorobanAuthorizationEntry, SorobanCredentials};
#[cfg(any(test, feature = "test-utils"))]
use turq_crypto::TurqKeypair;
use turq_types::{ContractCallArg, StroopAmount};

#[cfg(any(test, feature = "test-utils"))]
use crate::xdr_guard::{compute_soroban_auth_payload, parse_v1_envelope};
use crate::{
    error::AppError,
    xdr_guard::{sha256_bytes, RPC_XDR_LIMITS},
};

const MAX_ARG_DEPTH: usize = 8;
/// Maximum number of top-level arguments accepted for a Soroban contract invocation.
pub const MAX_CONTRACT_CALL_ARGS: usize = 16;
const MAX_VEC_ARG_LEN: usize = 128;
const MAX_TOTAL_ARG_NODES: usize = 256;

/// Encodes a 32-byte Ed25519 public key as a classic `G...` StrKey.
#[must_use]
pub(crate) fn ed25519_strkey(bytes: [u8; 32]) -> String {
    stellar_strkey::ed25519::PublicKey(bytes)
        .to_string()
        .as_str()
        .to_owned()
}

/// Encodes a 32-byte contract hash as a Soroban `C...` StrKey.
#[must_use]
pub(crate) fn contract_strkey(bytes: [u8; 32]) -> String {
    stellar_strkey::Contract(bytes)
        .to_string()
        .as_str()
        .to_owned()
}

/// Encodes a classic `G...` or Soroban `C...` StrKey into `ScAddress`.
pub fn strkey_to_sc_address(address: &str) -> Result<ScAddress, AppError> {
    if let Ok(pk) = stellar_strkey::ed25519::PublicKey::from_string(address) {
        return Ok(ScAddress::Account(AccountId(
            PublicKey::PublicKeyTypeEd25519(Uint256(pk.0)),
        )));
    }
    if let Ok(contract) = stellar_strkey::Contract::from_string(address) {
        return Ok(ScAddress::Contract(ContractId(Hash(contract.0))));
    }
    Err(AppError::invalid_input(format!(
        "invalid Stellar G... or C... address: {address}"
    )))
}

/// Converts an `ScAddress` into its StrKey string representation.
#[must_use]
pub fn sc_address_to_strkey(address: &ScAddress) -> Option<String> {
    match address {
        ScAddress::Account(AccountId(PublicKey::PublicKeyTypeEd25519(Uint256(bytes)))) => {
            Some(ed25519_strkey(*bytes))
        }
        ScAddress::Contract(ContractId(Hash(bytes))) => Some(contract_strkey(*bytes)),
        _ => None,
    }
}

/// Extracts a canonical `G...` or `C...` recipient StrKey from a Soroban `ScVal::Address`,
/// normalizing `ScAddress::MuxedAccount` to its underlying `G...` account and
/// `ScAddress::MuxedContract` to its underlying `C...` contract.
#[must_use]
pub fn scval_to_recipient_strkey(val: &ScVal) -> Option<String> {
    let ScVal::Address(address) = val else {
        return None;
    };
    match address {
        ScAddress::Account(AccountId(PublicKey::PublicKeyTypeEd25519(Uint256(bytes)))) => {
            Some(ed25519_strkey(*bytes))
        }
        ScAddress::Contract(ContractId(Hash(bytes))) => Some(contract_strkey(*bytes)),
        ScAddress::MuxedAccount(muxed) => Some(ed25519_strkey(muxed.ed25519.0)),
        ScAddress::MuxedContract(muxed) => Some(contract_strkey(muxed.contract_id.0 .0)),
        _ => None,
    }
}

/// Converts a classic `G...` StrKey into `AccountId`.
pub fn g_address_to_account_id(g_address: &str) -> Result<AccountId, AppError> {
    let pk = stellar_strkey::ed25519::PublicKey::from_string(g_address).map_err(|_| {
        AppError::invalid_input(format!("invalid Stellar G... address: {g_address}"))
    })?;
    Ok(AccountId(PublicKey::PublicKeyTypeEd25519(Uint256(pk.0))))
}

/// Converts a classic `G...` StrKey into `MuxedAccount`.
pub fn g_address_to_muxed(g_address: &str) -> Result<MuxedAccount, AppError> {
    let pk = stellar_strkey::ed25519::PublicKey::from_string(g_address).map_err(|_| {
        AppError::invalid_input(format!("invalid Stellar G... address: {g_address}"))
    })?;
    Ok(MuxedAccount::Ed25519(Uint256(pk.0)))
}

/// Deterministically derives the Stellar Asset Contract (`C...`) address for a classic asset.
pub fn derive_sac_address(network_passphrase: &str, asset: &Asset) -> Result<String, AppError> {
    let network_id = sha256_bytes(network_passphrase.as_bytes());
    let preimage = stellar_xdr::HashIdPreimage::ContractId(stellar_xdr::HashIdPreimageContractId {
        network_id: Hash(network_id),
        contract_id_preimage: ContractIdPreimage::Asset(asset.clone()),
    });
    let bytes = preimage
        .to_xdr(Limits::none())
        .map_err(|e| AppError::Internal(format!("encode SAC HashIdPreimage: {e}")))?;
    let hash = sha256_bytes(&bytes);
    Ok(contract_strkey(hash))
}

/// Parses classic `(asset_type, code, issuer)` metadata into a Stellar XDR `Asset`.
pub fn classic_asset_from_parts(
    asset_type: &str,
    asset_code: Option<&str>,
    asset_issuer: Option<&str>,
) -> Result<Asset, AppError> {
    match asset_type {
        "native" => Ok(Asset::Native),
        "credit_alphanum4" => {
            let code_str = asset_code.ok_or_else(|| {
                AppError::invalid_input("missing asset_code for credit_alphanum4")
            })?;
            let issuer = asset_issuer.ok_or_else(|| {
                AppError::invalid_input("missing asset_issuer for credit_alphanum4")
            })?;
            let mut buf = [0u8; 4];
            let raw = code_str.as_bytes();
            if raw.is_empty() || raw.len() > 4 {
                return Err(AppError::invalid_input("asset_code exceeds 4 bytes"));
            }
            buf[..raw.len()].copy_from_slice(raw);
            Ok(Asset::CreditAlphanum4(AlphaNum4 {
                asset_code: AssetCode4(buf),
                issuer: g_address_to_account_id(issuer)?,
            }))
        }
        "credit_alphanum12" => {
            let code_str = asset_code.ok_or_else(|| {
                AppError::invalid_input("missing asset_code for credit_alphanum12")
            })?;
            let issuer = asset_issuer.ok_or_else(|| {
                AppError::invalid_input("missing asset_issuer for credit_alphanum12")
            })?;
            let mut buf = [0u8; 12];
            let raw = code_str.as_bytes();
            if raw.len() < 5 || raw.len() > 12 {
                return Err(AppError::invalid_input(
                    "asset_code length invalid for credit_alphanum12",
                ));
            }
            buf[..raw.len()].copy_from_slice(raw);
            Ok(Asset::CreditAlphanum12(AlphaNum12 {
                asset_code: AssetCode12(buf),
                issuer: g_address_to_account_id(issuer)?,
            }))
        }
        other => Err(AppError::invalid_input(format!(
            "unsupported asset_type '{other}'"
        ))),
    }
}

/// Converts an `i128` into Soroban XDR `ScVal::I128`.
#[must_use]
#[allow(clippy::cast_sign_loss)]
pub fn i128_to_scval(value: i128) -> ScVal {
    ScVal::I128(Int128Parts {
        hi: (value >> 64) as i64,
        lo: value as u64,
    })
}

/// Extracts an `i128` from `ScVal::I128`.
#[must_use]
pub fn scval_to_i128(val: &ScVal) -> Option<i128> {
    match val {
        ScVal::I128(parts) => Some((i128::from(parts.hi) << 64) | i128::from(parts.lo)),
        _ => None,
    }
}

/// Converts a `u128` into Soroban XDR `ScVal::U128`.
#[must_use]
pub fn u128_to_scval(value: u128) -> ScVal {
    ScVal::U128(UInt128Parts {
        hi: (value >> 64) as u64,
        lo: value as u64,
    })
}

/// Encodes a slice of typed `ContractCallArg` values into Soroban `ScVal`s with a shared
/// total encoded-element budget across all top-level and nested arguments.
pub fn encode_contract_call_args(args: &[ContractCallArg]) -> Result<Vec<ScVal>, AppError> {
    if args.len() > MAX_CONTRACT_CALL_ARGS {
        return Err(AppError::invalid_input(format!(
            "contract call exceeds {MAX_CONTRACT_CALL_ARGS} arguments"
        )));
    }
    let mut node_count = 0usize;
    let mut encoded = Vec::with_capacity(args.len());
    for arg in args {
        encoded.push(encode_contract_call_arg_depth(arg, 0, &mut node_count)?);
    }
    Ok(encoded)
}

fn encode_contract_call_arg_depth(
    arg: &ContractCallArg,
    depth: usize,
    node_count: &mut usize,
) -> Result<ScVal, AppError> {
    if depth > MAX_ARG_DEPTH {
        return Err(AppError::invalid_input(
            "nested vec argument exceeds maximum allowed depth",
        ));
    }
    *node_count = node_count.saturating_add(1);
    if *node_count > MAX_TOTAL_ARG_NODES {
        return Err(AppError::invalid_input(format!(
            "contract call arguments exceed maximum allowed {MAX_TOTAL_ARG_NODES} encoded elements"
        )));
    }
    match arg.arg_type.as_str() {
        "address" => {
            let s = arg
                .value
                .as_str()
                .ok_or_else(|| AppError::invalid_input("address arg requires a string value"))?;
            Ok(ScVal::Address(strkey_to_sc_address(s)?))
        }
        "i128" => {
            let val = parse_i128_json(&arg.value)?;
            Ok(i128_to_scval(val))
        }
        "u128" => {
            let val = parse_u128_json(&arg.value)?;
            Ok(u128_to_scval(val))
        }
        "i64" => {
            let val = i64::try_from(parse_i128_json(&arg.value)?)
                .map_err(|_| AppError::invalid_input("i64 argument out of range"))?;
            Ok(ScVal::I64(val))
        }
        "u64" => {
            let val = u64::try_from(parse_u128_json(&arg.value)?)
                .map_err(|_| AppError::invalid_input("u64 argument out of range"))?;
            Ok(ScVal::U64(val))
        }
        "i32" => {
            let val = i32::try_from(parse_i128_json(&arg.value)?)
                .map_err(|_| AppError::invalid_input("i32 argument out of range"))?;
            Ok(ScVal::I32(val))
        }
        "u32" => {
            let val = u32::try_from(parse_u128_json(&arg.value)?)
                .map_err(|_| AppError::invalid_input("u32 argument out of range"))?;
            Ok(ScVal::U32(val))
        }
        "bool" => {
            let val = arg
                .value
                .as_bool()
                .ok_or_else(|| AppError::invalid_input("bool arg requires a boolean value"))?;
            Ok(ScVal::Bool(val))
        }
        "symbol" => {
            let s = arg
                .value
                .as_str()
                .ok_or_else(|| AppError::invalid_input("symbol arg requires a string value"))?;
            let sym = ScSymbol(
                s.try_into()
                    .map_err(|_| AppError::invalid_input("invalid ScSymbol length or bytes"))?,
            );
            Ok(ScVal::Symbol(sym))
        }
        "string" => {
            let s = arg
                .value
                .as_str()
                .ok_or_else(|| AppError::invalid_input("string arg requires a string value"))?;
            let scs =
                ScString(s.try_into().map_err(|_| {
                    AppError::invalid_input("string argument exceeds ScString limits")
                })?);
            Ok(ScVal::String(scs))
        }
        "bytesN32" | "bytes_n_32" => {
            let bytes = decode_hex_or_b64_arg(&arg.value)?;
            if bytes.len() != 32 {
                return Err(AppError::invalid_input(
                    "bytesN32 argument must decode to exactly 32 bytes",
                ));
            }
            let inner = bytes
                .try_into()
                .map_err(|_| AppError::invalid_input("invalid bytesN32 payload"))?;
            Ok(ScVal::Bytes(ScBytes(inner)))
        }
        "bytes" => {
            let bytes = decode_hex_or_b64_arg(&arg.value)?;
            let inner = bytes
                .try_into()
                .map_err(|_| AppError::invalid_input("bytes argument exceeds ScBytes limits"))?;
            Ok(ScVal::Bytes(ScBytes(inner)))
        }
        "void" => Ok(ScVal::Void),
        "vec" => {
            let arr = arg
                .value
                .as_array()
                .ok_or_else(|| AppError::invalid_input("vec arg requires a JSON array"))?;
            if arr.len() > MAX_VEC_ARG_LEN {
                return Err(AppError::invalid_input(format!(
                    "vec argument exceeds maximum allowed length of {MAX_VEC_ARG_LEN}"
                )));
            }
            if node_count.saturating_add(arr.len()) > MAX_TOTAL_ARG_NODES {
                return Err(AppError::invalid_input(format!(
                    "contract call arguments exceed maximum allowed {MAX_TOTAL_ARG_NODES} encoded elements"
                )));
            }
            let mut items = Vec::with_capacity(arr.len());
            for item in arr {
                let nested: ContractCallArg = serde::Deserialize::deserialize(item)
                    .map_err(|e| AppError::invalid_input(format!("invalid nested vec arg: {e}")))?;
                items.push(encode_contract_call_arg_depth(
                    &nested,
                    depth + 1,
                    node_count,
                )?);
            }
            let vec_m = items
                .try_into()
                .map_err(|_| AppError::invalid_input("vec argument exceeds ScVec limits"))?;
            Ok(ScVal::Vec(Some(ScVec(vec_m))))
        }
        other => Err(AppError::invalid_input(format!(
            "unsupported Soroban argument type '{other}'"
        ))),
    }
}

fn parse_i128_json(val: &serde_json::Value) -> Result<i128, AppError> {
    if let Some(s) = val.as_str() {
        s.parse::<StroopAmount>()
            .map(StroopAmount::as_i128)
            .or_else(|_| s.trim().parse::<i128>())
            .map_err(|_| AppError::invalid_input(format!("invalid i128 string '{s}'")))
    } else if let Some(n) = val.as_i64() {
        Ok(i128::from(n))
    } else if let Some(u) = val.as_u64() {
        Ok(i128::from(u))
    } else {
        Err(AppError::invalid_input(
            "i128 arg requires a base-10 integer string or JSON integer",
        ))
    }
}

fn parse_u128_json(val: &serde_json::Value) -> Result<u128, AppError> {
    if let Some(s) = val.as_str() {
        s.trim()
            .parse::<u128>()
            .map_err(|_| AppError::invalid_input(format!("invalid u128 string '{s}'")))
    } else if let Some(u) = val.as_u64() {
        Ok(u128::from(u))
    } else {
        Err(AppError::invalid_input(
            "u128 arg requires a base-10 integer string or non-negative integer",
        ))
    }
}

fn decode_hex_or_b64_arg(val: &serde_json::Value) -> Result<Vec<u8>, AppError> {
    let raw = val
        .as_str()
        .ok_or_else(|| AppError::invalid_input("bytes argument requires a hex or base64 string"))?
        .trim();
    if let Some(hex_str) = raw.strip_prefix("0x").or_else(|| raw.strip_prefix("0X")) {
        return hex::decode(hex_str)
            .map_err(|e| AppError::invalid_input(format!("invalid hex bytes argument: {e}")));
    }
    if raw.len().is_multiple_of(2) && raw.bytes().all(|b| b.is_ascii_hexdigit()) {
        return hex::decode(raw)
            .map_err(|e| AppError::invalid_input(format!("invalid hex bytes argument: {e}")));
    }
    base64::engine::general_purpose::STANDARD
        .decode(raw)
        .map_err(|e| AppError::invalid_input(format!("invalid base64 bytes argument: {e}")))
}

/// Builds an unsigned base64 `TransactionEnvelope` invoking a Soroban contract method.
pub fn build_invoke_contract_envelope_b64(
    source_g_address: &str,
    seq_num: i64,
    contract_c_address: &str,
    method: &str,
    args: Vec<ScVal>,
    auth: Vec<stellar_xdr::SorobanAuthorizationEntry>,
    fee: u32,
) -> Result<String, AppError> {
    let contract_addr = strkey_to_sc_address(contract_c_address)?;
    if !matches!(contract_addr, ScAddress::Contract(_)) {
        return Err(AppError::invalid_input("target must be a C... contract ID"));
    }
    let fn_sym = ScSymbol(
        method
            .try_into()
            .map_err(|_| AppError::invalid_input("invalid contract method symbol"))?,
    );
    let args_vec = args
        .try_into()
        .map_err(|_| AppError::invalid_input("too many contract call arguments"))?;
    let auth_vec = auth
        .try_into()
        .map_err(|_| AppError::invalid_input("too many authorization entries"))?;

    let op = Operation {
        source_account: None,
        body: OperationBody::InvokeHostFunction(InvokeHostFunctionOp {
            host_function: HostFunction::InvokeContract(InvokeContractArgs {
                contract_address: contract_addr,
                function_name: fn_sym,
                args: args_vec,
            }),
            auth: auth_vec,
        }),
    };

    wrap_single_op_envelope_b64(source_g_address, seq_num, op, fee)
}

/// Builds an unsigned base64 `TransactionEnvelope` uploading contract WASM (`UploadContractWasm`).
pub fn build_upload_wasm_envelope_b64(
    source_g_address: &str,
    seq_num: i64,
    wasm_bytes: Vec<u8>,
    fee: u32,
) -> Result<String, AppError> {
    let code = wasm_bytes
        .try_into()
        .map_err(|_| AppError::invalid_input("WASM binary exceeds XDR byte limit"))?;
    let op = Operation {
        source_account: None,
        body: OperationBody::InvokeHostFunction(InvokeHostFunctionOp {
            host_function: HostFunction::UploadContractWasm(code),
            auth: Vec::new()
                .try_into()
                .map_err(|_| AppError::Internal("vec limit".into()))?,
        }),
    };
    wrap_single_op_envelope_b64(source_g_address, seq_num, op, fee)
}

/// Builds an unsigned base64 `TransactionEnvelope` deploying a constructor-equipped Soroban contract (`CreateContractV2`).
pub fn build_create_contract_v2_envelope_b64(
    source_g_address: &str,
    seq_num: i64,
    deployer_g_address: &str,
    salt: [u8; 32],
    wasm_hash: [u8; 32],
    constructor_args: Vec<ScVal>,
    fee: u32,
) -> Result<String, AppError> {
    let op = Operation {
        source_account: None,
        body: OperationBody::InvokeHostFunction(InvokeHostFunctionOp {
            host_function: HostFunction::CreateContractV2(CreateContractArgsV2 {
                contract_id_preimage: ContractIdPreimage::Address(ContractIdPreimageFromAddress {
                    address: strkey_to_sc_address(deployer_g_address)?,
                    salt: Uint256(salt),
                }),
                executable: ContractExecutable::Wasm(Hash(wasm_hash)),
                constructor_args: constructor_args
                    .try_into()
                    .map_err(|_| AppError::invalid_input("constructor args exceed XDR limit"))?,
            }),
            auth: Vec::new()
                .try_into()
                .map_err(|_| AppError::Internal("vec limit".into()))?,
        }),
    };
    wrap_single_op_envelope_b64(source_g_address, seq_num, op, fee)
}

/// Builds an unsigned base64 `TransactionEnvelope` for `CreateContract` (no constructor args, e.g., `TurqPulse`).
pub fn build_create_contract_envelope_b64(
    source_g_address: &str,
    seq_num: i64,
    deployer_g_address: &str,
    salt: [u8; 32],
    wasm_hash: [u8; 32],
    fee: u32,
) -> Result<String, AppError> {
    let op = Operation {
        source_account: None,
        body: OperationBody::InvokeHostFunction(InvokeHostFunctionOp {
            host_function: HostFunction::CreateContract(CreateContractArgs {
                contract_id_preimage: ContractIdPreimage::Address(ContractIdPreimageFromAddress {
                    address: strkey_to_sc_address(deployer_g_address)?,
                    salt: Uint256(salt),
                }),
                executable: ContractExecutable::Wasm(Hash(wasm_hash)),
            }),
            auth: Vec::new()
                .try_into()
                .map_err(|_| AppError::Internal("vec limit".into()))?,
        }),
    };
    wrap_single_op_envelope_b64(source_g_address, seq_num, op, fee)
}

fn wrap_single_op_envelope_b64(
    source_g_address: &str,
    seq_num: i64,
    op: Operation,
    fee: u32,
) -> Result<String, AppError> {
    let tx = Transaction {
        source_account: g_address_to_muxed(source_g_address)?,
        fee,
        seq_num: SequenceNumber(seq_num),
        cond: Preconditions::None,
        memo: Memo::None,
        operations: vec![op]
            .try_into()
            .map_err(|_| AppError::Internal("failed to build single-op VecM".to_owned()))?,
        ext: TransactionExt::V0,
    };
    let env = TransactionEnvelope::Tx(TransactionV1Envelope {
        tx,
        signatures: Vec::new()
            .try_into()
            .map_err(|_| AppError::Internal("failed to build empty sigs".to_owned()))?,
    });
    env.to_xdr_base64(Limits::none())
        .map_err(|e| AppError::Internal(format!("encode TransactionEnvelope: {e}")))
}

/// Encodes base64 XDR for a `LedgerKey::Account`.
pub fn account_ledger_key_b64(g_address: &str) -> Result<String, AppError> {
    let key = LedgerKey::Account(LedgerKeyAccount {
        account_id: g_address_to_account_id(g_address)?,
    });
    key.to_xdr_base64(Limits::none())
        .map_err(|e| AppError::Internal(format!("encode Account LedgerKey: {e}")))
}

/// Encodes base64 XDR for a contract instance `LedgerKey::ContractData`.
pub fn contract_instance_ledger_key_b64(c_address: &str) -> Result<String, AppError> {
    let contract = strkey_to_sc_address(c_address)?;
    if !matches!(contract, ScAddress::Contract(_)) {
        return Err(AppError::invalid_input("expected C... contract address"));
    }
    let key = LedgerKey::ContractData(LedgerKeyContractData {
        contract,
        key: ScVal::LedgerKeyContractInstance,
        durability: stellar_xdr::ContractDataDurability::Persistent,
    });
    key.to_xdr_base64(Limits::none())
        .map_err(|e| AppError::Internal(format!("encode ContractInstance LedgerKey: {e}")))
}

/// Signs all `SorobanAuthorizationEntry` entries matching `signer_c_address` inside a base64
/// `TransactionEnvelope` using `TurqKeypair` (`ML-DSA-65` with `turq:soroban-auth:v1`).
#[cfg(any(test, feature = "test-utils"))]
pub fn sign_soroban_auth_entries(
    unsigned_tx_xdr_b64: &str,
    network_passphrase: &str,
    signer_c_address: &str,
    keypair: &TurqKeypair,
    signature_expiration_ledger: u32,
) -> Result<String, AppError> {
    let mut env = parse_v1_envelope(unsigned_tx_xdr_b64)?;
    let signer_sc = strkey_to_sc_address(signer_c_address)?;
    let network_id = sha256_bytes(network_passphrase.as_bytes());

    let mut ops = env.tx.operations.to_vec();
    if ops.len() != 1 {
        return Err(AppError::invalid_input(
            "expected single-op transaction envelope",
        ));
    }
    let OperationBody::InvokeHostFunction(ref mut ihf) = ops[0].body else {
        return Err(AppError::invalid_input(
            "expected InvokeHostFunction operation",
        ));
    };

    let mut auths = ihf.auth.to_vec();
    let mut signed_any = false;
    for entry in &mut auths {
        let Some(creds) = address_credentials_mut(entry) else {
            continue;
        };
        if creds.address != signer_sc {
            continue;
        }
        creds.signature_expiration_ledger = signature_expiration_ledger;

        let payload = compute_soroban_auth_payload(entry, network_id)?.ok_or_else(|| {
            AppError::Internal("unable to compute Soroban authorization payload".to_owned())
        })?;
        let sig = keypair
            .sign_soroban_auth_payload(&payload)
            .map_err(|e| AppError::Internal(format!("ML-DSA signing error: {e}")))?;
        let sig_scval =
            ScVal::Bytes(ScBytes(sig.to_vec().try_into().map_err(|_| {
                AppError::Internal("signature exceeds XDR BytesM".to_owned())
            })?));

        if let Some(creds) = address_credentials_mut(entry) {
            creds.signature = sig_scval;
        }
        signed_any = true;
    }

    if !signed_any {
        return Err(AppError::invalid_input(
            "no SorobanAuthorizationEntry matched signer smart account",
        ));
    }

    ihf.auth = auths
        .try_into()
        .map_err(|_| AppError::Internal("auth entries exceed XDR VecM".to_owned()))?;
    env.tx.operations = ops
        .try_into()
        .map_err(|_| AppError::Internal("ops exceed XDR VecM".to_owned()))?;

    TransactionEnvelope::Tx(env)
        .to_xdr_base64(Limits::none())
        .map_err(|e| AppError::Internal(format!("encode signed TransactionEnvelope: {e}")))
}

#[cfg(any(test, feature = "test-utils"))]
fn address_credentials_mut(
    entry: &mut SorobanAuthorizationEntry,
) -> Option<&mut SorobanAddressCredentials> {
    match &mut entry.credentials {
        SorobanCredentials::Address(c) | SorobanCredentials::AddressV2(c) => Some(c),
        SorobanCredentials::AddressWithDelegates(d) => Some(&mut d.address_credentials),
        SorobanCredentials::SourceAccount => None,
    }
}

/// Decodes a base64 `ScVal` string.
pub fn decode_scval_b64(raw: &str) -> Result<ScVal, AppError> {
    ScVal::from_xdr_base64(raw.trim(), RPC_XDR_LIMITS)
        .map_err(|e| AppError::UpstreamRpc(format!("invalid ScVal XDR from RPC: {e}")))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn void_arg() -> ContractCallArg {
        ContractCallArg {
            arg_type: "void".to_owned(),
            value: serde_json::Value::Null,
        }
    }

    fn vec_of_voids(count: usize) -> ContractCallArg {
        ContractCallArg {
            arg_type: "vec".to_owned(),
            value: serde_json::Value::Array(
                (0..count)
                    .map(|_| json!({ "type": "void", "value": null }))
                    .collect(),
            ),
        }
    }

    #[test]
    fn encode_contract_call_args_accepts_reasonable_nested_vec() {
        let args = vec![vec_of_voids(16), void_arg()];
        let encoded = encode_contract_call_args(&args).expect("reasonable args should encode");
        assert_eq!(encoded.len(), 2);
    }

    #[test]
    fn encode_contract_call_args_rejects_oversized_single_vec() {
        let args = vec![vec_of_voids(MAX_VEC_ARG_LEN + 1)];
        let err = encode_contract_call_args(&args).unwrap_err();
        assert!(matches!(
            err,
            AppError::BadRequest {
                code: "INVALID_INPUT",
                ..
            }
        ));
    }

    #[test]
    fn encode_contract_call_args_enforces_shared_total_node_budget_across_top_level_args() {
        // Three top-level vectors of 100 elements each = 303 nodes > MAX_TOTAL_ARG_NODES (256),
        // even though each vector individually is below MAX_VEC_ARG_LEN (128).
        let args = vec![vec_of_voids(100), vec_of_voids(100), vec_of_voids(100)];
        let err = encode_contract_call_args(&args).unwrap_err();
        assert!(matches!(
            err,
            AppError::BadRequest {
                code: "INVALID_INPUT",
                ..
            }
        ));
    }

    #[test]
    fn encode_contract_call_args_rejects_too_many_top_level_args() {
        let args = vec![void_arg(); MAX_CONTRACT_CALL_ARGS + 1];
        let err = encode_contract_call_args(&args).unwrap_err();
        assert!(matches!(
            err,
            AppError::BadRequest {
                code: "INVALID_INPUT",
                ..
            }
        ));
    }

    #[test]
    fn encode_contract_call_arg_rejects_excessive_nesting_depth() {
        let mut current = json!({ "type": "void", "value": null });
        for _ in 0..=MAX_ARG_DEPTH {
            current = json!({ "type": "vec", "value": [current] });
        }
        let arg: ContractCallArg = serde_json::from_value(current).expect("valid json");
        let err = encode_contract_call_args(&[arg]).unwrap_err();
        assert!(matches!(
            err,
            AppError::BadRequest {
                code: "INVALID_INPUT",
                ..
            }
        ));
    }
}
