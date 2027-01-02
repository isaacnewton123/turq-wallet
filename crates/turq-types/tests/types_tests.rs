use proptest::prelude::*;
use turq_types::{
    classify_exposure_tier, compute_xlm_reserve_stroops, is_sep41_value_moving_method,
    sep41_amount_arg_index, sep41_recipient_arg_index, validate_c_address,
    validate_contract_call_policy, validate_g_address, validate_recipient_address,
    validate_transfer_policy, ApprovalStatus, ContractCallEvaluationInput, ExposureTier,
    McpErrorCode, PolicyGuardrails, RiskFlag, StroopAmount, ThresholdsSummary, TokenScope,
    TransferEvaluationInput, NATIVE_XLM_SAC_TESTNET, USDC_ISSUER_TESTNET,
};

fn base_policy(scopes: Vec<TokenScope>) -> PolicyGuardrails {
    PolicyGuardrails {
        is_frozen: false,
        is_revoked: false,
        is_expired: false,
        scopes,
        per_tx_limit_stroops: StroopAmount(500_000_000), // 50 XLM
        daily_limit_stroops: StroopAmount(2_000_000_000), // 200 XLM
        daily_spent_or_pending_stroops: StroopAmount::ZERO,
        allowed_recipients: vec![],
        allowed_contracts: vec![],
    }
}

#[test]
fn strkey_validation_accepts_valid_and_rejects_invalid() {
    assert!(validate_c_address(NATIVE_XLM_SAC_TESTNET).is_ok());
    assert!(validate_c_address(USDC_ISSUER_TESTNET).is_err());
    assert!(validate_g_address(USDC_ISSUER_TESTNET).is_ok());
    assert!(validate_g_address(NATIVE_XLM_SAC_TESTNET).is_err());
    assert!(validate_recipient_address(NATIVE_XLM_SAC_TESTNET).is_ok());
    assert!(validate_recipient_address(USDC_ISSUER_TESTNET).is_ok());
    assert!(validate_recipient_address("NOT_A_STRKEY").is_err());
}

#[test]
fn stroop_formatting_and_parsing_uses_exact_integer_math() {
    assert_eq!(StroopAmount(25_000_000).format_units_7(), "2.5000000");
    assert_eq!(StroopAmount(1).format_units_7(), "0.0000001");
    assert_eq!(StroopAmount(-10_000_005).format_units_7(), "-1.0000005");
    assert_eq!(
        StroopAmount::parse_units_7("2.5").unwrap(),
        StroopAmount(25_000_000)
    );
    assert_eq!(
        StroopAmount::parse_units_7("100").unwrap(),
        StroopAmount(1_000_000_000)
    );
    assert_eq!(
        StroopAmount::parse_units_7("0.0000001").unwrap(),
        StroopAmount(1)
    );
    assert!(StroopAmount::parse_units_7("0.00000001").is_err());
    assert!(StroopAmount::parse_units_7("1.2.3").is_err());
    assert!(StroopAmount::parse_units_7("").is_err());

    let json = serde_json::to_string(&StroopAmount(42_000_000)).unwrap();
    assert_eq!(json, "\"42000000\"");
    let decoded: StroopAmount = serde_json::from_str(&json).unwrap();
    assert_eq!(decoded, StroopAmount(42_000_000));
    assert!(serde_json::from_str::<StroopAmount>("42000000").is_err());
}

#[test]
fn transfer_policy_enforces_kill_switches_limits_and_allowlists() {
    let mut policy = base_policy(vec![TokenScope::ProposeTransfer]);
    let input = TransferEvaluationInput {
        recipient: USDC_ISSUER_TESTNET.to_owned(),
        amount_stroops: StroopAmount(100_000_000),
        is_known_recipient: true,
        is_regulated_asset: false,
    };
    assert_eq!(
        validate_transfer_policy(&policy, &input).unwrap(),
        Vec::<RiskFlag>::new()
    );

    policy.is_frozen = true;
    assert_eq!(
        validate_transfer_policy(&policy, &input),
        Err(McpErrorCode::WalletFrozen)
    );
    policy.is_frozen = false;

    policy.is_revoked = true;
    assert_eq!(
        validate_transfer_policy(&policy, &input),
        Err(McpErrorCode::TokenRevoked)
    );
    policy.is_revoked = false;

    policy.is_expired = true;
    assert_eq!(
        validate_transfer_policy(&policy, &input),
        Err(McpErrorCode::TokenExpired)
    );
    policy.is_expired = false;

    policy.scopes = vec![TokenScope::ReadBalances];
    assert_eq!(
        validate_transfer_policy(&policy, &input),
        Err(McpErrorCode::InsufficientScope)
    );
    policy.scopes = vec![TokenScope::ProposeTransfer];

    let over_per_tx = TransferEvaluationInput {
        amount_stroops: StroopAmount(500_000_001),
        ..input.clone()
    };
    assert_eq!(
        validate_transfer_policy(&policy, &over_per_tx),
        Err(McpErrorCode::PolicyLimitExceeded)
    );

    // Pending usage counts toward daily cap so parallel proposals cannot split-bypass daily limit
    policy.daily_spent_or_pending_stroops = StroopAmount(1_950_000_000);
    assert_eq!(
        validate_transfer_policy(&policy, &input),
        Err(McpErrorCode::PolicyLimitExceeded)
    );
    policy.daily_spent_or_pending_stroops = StroopAmount::ZERO;

    policy.allowed_recipients = vec![NATIVE_XLM_SAC_TESTNET.to_owned()];
    assert_eq!(
        validate_transfer_policy(&policy, &input),
        Err(McpErrorCode::RecipientNotAllowlisted)
    );
}

#[test]
fn risk_flags_trigger_at_exact_integer_boundaries() {
    let mut policy = base_policy(vec![
        TokenScope::ProposeTransfer,
        TokenScope::ProposeContractCall,
    ]);
    // per_tx = 500_000_000 -> 50% = 250_000_000
    // daily = 2_000_000_000 -> 80% = 1_600_000_000
    policy.daily_spent_or_pending_stroops = StroopAmount(1_350_000_001);

    let input = TransferEvaluationInput {
        recipient: USDC_ISSUER_TESTNET.to_owned(),
        amount_stroops: StroopAmount(250_000_000), // exactly 50% of per_tx; total daily = 1_600_000_001 (> 80%)
        is_known_recipient: false,
        is_regulated_asset: true,
    };
    let flags = validate_transfer_policy(&policy, &input).unwrap();
    assert_eq!(
        flags,
        vec![
            RiskFlag::NewRecipient,
            RiskFlag::LargeAmount,
            RiskFlag::HighDailyUtilization,
            RiskFlag::RegulatedAssetFlag,
        ]
    );

    // Exactly 80% must NOT trigger HighDailyUtilization (strictly > 80%)
    policy.daily_spent_or_pending_stroops = StroopAmount(1_350_000_000);
    let at_80_flags = validate_transfer_policy(&policy, &input).unwrap();
    assert!(!at_80_flags.contains(&RiskFlag::HighDailyUtilization));

    // Contract call flags unverified contract and enforces contract allowlist
    let call_input = ContractCallEvaluationInput {
        contract_id: NATIVE_XLM_SAC_TESTNET.to_owned(),
        estimated_value_stroops: StroopAmount::ZERO,
        is_verified_dapp: false,
        recipients: Vec::new(),
        has_unknown_recipient: false,
        is_regulated_asset: false,
    };
    assert_eq!(
        validate_contract_call_policy(&policy, &call_input).unwrap(),
        vec![RiskFlag::UnverifiedContract]
    );

    // SEP-41 contract call enforces allowed_recipients and emits NewRecipient / RegulatedAssetFlag
    let sep41_call_input = ContractCallEvaluationInput {
        contract_id: NATIVE_XLM_SAC_TESTNET.to_owned(),
        estimated_value_stroops: StroopAmount::ZERO,
        is_verified_dapp: true,
        recipients: vec![USDC_ISSUER_TESTNET.to_owned()],
        has_unknown_recipient: true,
        is_regulated_asset: true,
    };
    assert_eq!(
        validate_contract_call_policy(&policy, &sep41_call_input).unwrap(),
        vec![RiskFlag::NewRecipient, RiskFlag::RegulatedAssetFlag]
    );

    policy.allowed_recipients = vec![NATIVE_XLM_SAC_TESTNET.to_owned()];
    assert_eq!(
        validate_contract_call_policy(&policy, &sep41_call_input),
        Err(McpErrorCode::RecipientNotAllowlisted)
    );
    // Non-SEP-41 contract call (no recipients) remains allowed even when allowed_recipients is non-empty
    assert_eq!(
        validate_contract_call_policy(&policy, &call_input).unwrap(),
        vec![RiskFlag::UnverifiedContract]
    );
    policy.allowed_recipients.clear();

    policy.allowed_contracts =
        vec!["CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM".to_owned()];
    assert_eq!(
        validate_contract_call_policy(&policy, &call_input),
        Err(McpErrorCode::ContractNotAllowlisted)
    );
}

#[test]
fn approval_state_machine_enforces_valid_transitions() {
    use ApprovalStatus::*;
    assert!(!PendingApproval.is_terminal());
    assert!(!Submitting.is_terminal());
    assert_eq!(Submitting.as_str(), "SUBMITTING");

    assert!(PendingApproval.can_transition_to(Submitting));
    assert!(PendingApproval.can_transition_to(ApprovedSettled));
    assert!(PendingApproval.can_transition_to(Rejected));
    assert!(PendingApproval.can_transition_to(Expired));
    assert!(PendingApproval.can_transition_to(FailedOnchain));
    assert!(PendingApproval.can_transition_to(CancelledByFreeze));
    assert!(!PendingApproval.can_transition_to(PendingApproval));

    assert!(Submitting.can_transition_to(ApprovedSettled));
    assert!(Submitting.can_transition_to(FailedOnchain));
    assert!(Submitting.can_transition_to(PendingApproval));
    assert!(!Submitting.can_transition_to(Submitting));
    assert!(!Submitting.can_transition_to(Rejected));
    assert!(!Submitting.can_transition_to(Expired));
    assert!(!Submitting.can_transition_to(CancelledByFreeze));

    for terminal in [
        ApprovedSettled,
        Rejected,
        Expired,
        FailedOnchain,
        CancelledByFreeze,
    ] {
        assert!(terminal.is_terminal());
        assert!(!terminal.can_transition_to(PendingApproval));
        assert!(!terminal.can_transition_to(Submitting));
        assert!(!terminal.can_transition_to(ApprovedSettled));
    }
}

#[test]
fn classic_audit_classification_and_reserve_math() {
    let t = ThresholdsSummary {
        low: 1,
        med: 1,
        high: 1,
    };
    assert_eq!(
        classify_exposure_tier(false, 0, 0, 0, t, 0),
        ExposureTier::Unfunded
    );
    assert_eq!(
        classify_exposure_tier(true, 1, 1, 1, t, 3),
        ExposureTier::ExposedActiveEd25519
    );
    assert_eq!(
        classify_exposure_tier(true, 1, 1, 1, t, 0),
        ExposureTier::DormantStrkeyPublic
    );
    assert_eq!(
        classify_exposure_tier(
            true,
            1,
            2,
            2,
            ThresholdsSummary {
                low: 2,
                med: 2,
                high: 2
            },
            0
        ),
        ExposureTier::ExposedMultisigEd25519
    );
    assert_eq!(
        classify_exposure_tier(
            true,
            0,
            0,
            0,
            ThresholdsSummary {
                low: 1,
                med: 1,
                high: 1
            },
            5
        ),
        ExposureTier::LockedIssuerOrContractManaged
    );

    // 2 base + 1 trustline + 0 sponsoring - 0 sponsored = 3 * 0.5 XLM = 15_000_000 stroops
    assert_eq!(
        compute_xlm_reserve_stroops(1, 0, 0),
        StroopAmount(15_000_000)
    );
    assert_eq!(compute_xlm_reserve_stroops(0, 0, 5), StroopAmount::ZERO);
}

#[test]
fn sep41_method_classification_and_arg_indices_match_spec() {
    for method in [
        "transfer",
        "transfer_muxed",
        "transfer_from",
        "approve",
        "burn",
        "burn_from",
    ] {
        assert!(is_sep41_value_moving_method(method), "{method}");
    }
    assert!(!is_sep41_value_moving_method("deposit"));
    assert!(!is_sep41_value_moving_method("balance"));

    assert_eq!(sep41_amount_arg_index("transfer"), Some(2));
    assert_eq!(sep41_amount_arg_index("transfer_muxed"), Some(2));
    assert_eq!(sep41_amount_arg_index("approve"), Some(2));
    assert_eq!(sep41_amount_arg_index("deposit"), Some(2));
    assert_eq!(sep41_amount_arg_index("burn_from"), Some(2));
    assert_eq!(sep41_amount_arg_index("transfer_from"), Some(3));
    assert_eq!(sep41_amount_arg_index("burn"), Some(1));
    assert_eq!(sep41_amount_arg_index("balance"), None);

    assert_eq!(sep41_recipient_arg_index("transfer"), Some(1));
    assert_eq!(sep41_recipient_arg_index("transfer_muxed"), Some(1));
    assert_eq!(sep41_recipient_arg_index("approve"), Some(1));
    assert_eq!(sep41_recipient_arg_index("transfer_from"), Some(2));
    assert_eq!(sep41_recipient_arg_index("burn"), None);
    assert_eq!(sep41_recipient_arg_index("deposit"), None);
}

proptest! {
    #[test]
    fn stroop_format_and_parse_roundtrip(v in -1_000_000_000_000_000i128..=1_000_000_000_000_000i128) {
        let amt = StroopAmount(v);
        let formatted = amt.format_units_7();
        let reparsed = StroopAmount::parse_units_7(&formatted).unwrap();
        prop_assert_eq!(reparsed, amt);
    }
}
