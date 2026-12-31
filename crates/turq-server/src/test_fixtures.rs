//! Shared Soroban authorization XDR fixture builders for unit and integration tests.
//!
//! Enabled automatically for in-crate unit tests (`#[cfg(test)]`) and for integration
//! tests via the optional `test-utils` Cargo feature.

use stellar_xdr::{
    InvokeContractArgs, ScAddress, ScSymbol, ScVal, SorobanAddressCredentials,
    SorobanAddressCredentialsWithDelegates, SorobanAuthorizationEntry, SorobanAuthorizedFunction,
    SorobanAuthorizedInvocation, SorobanCredentials, SorobanDelegateSignature,
};

use crate::tx_builder::strkey_to_sc_address;

/// Default nonce used by [`AuthEntryBuilder`] when not overridden.
pub const DEFAULT_AUTH_NONCE: i64 = 1;

/// Default signature expiration ledger used by [`AuthEntryBuilder`] when not overridden.
pub const DEFAULT_SIGNATURE_EXPIRATION_LEDGER: u32 = 1_000;

/// Converts a Stellar StrKey (`C...` or `G...`) into an [`ScVal::Address`].
///
/// # Panics
///
/// Panics if `strkey` is not a valid Stellar `C...` or `G...` StrKey.
pub fn sc_addr(strkey: &str) -> ScVal {
    ScVal::Address(strkey_to_sc_address(strkey).expect("valid strkey"))
}

/// Converts a string slice into an [`ScVal::Symbol`].
///
/// # Panics
///
/// Panics if `name` is not a valid Soroban [`ScSymbol`].
pub fn sc_sym(name: &str) -> ScVal {
    ScVal::Symbol(ScSymbol(name.try_into().expect("valid ScSymbol")))
}

/// Builds a [`SorobanAuthorizedInvocation`] for a contract function call from a
/// contract StrKey, method name, argument list, and nested sub-invocations.
///
/// # Panics
///
/// Panics if `contract_id` is not a valid Stellar StrKey, or if `method`, `args`,
/// or `sub_invocations` exceed XDR vector limits.
pub fn contract_invocation(
    contract_id: &str,
    method: &str,
    args: Vec<ScVal>,
    sub_invocations: Vec<SorobanAuthorizedInvocation>,
) -> SorobanAuthorizedInvocation {
    let invoke = InvokeContractArgs {
        contract_address: strkey_to_sc_address(contract_id).expect("valid contract strkey"),
        function_name: ScSymbol(method.try_into().expect("valid ScSymbol")),
        args: args.try_into().expect("valid ScVal args"),
    };
    invocation_from_args(invoke, sub_invocations)
}

/// Builds a [`SorobanAuthorizedInvocation`] from an existing [`InvokeContractArgs`]
/// and nested sub-invocations.
///
/// # Panics
///
/// Panics if `sub_invocations` exceeds XDR vector limits.
pub fn invocation_from_args(
    invoke: InvokeContractArgs,
    sub_invocations: Vec<SorobanAuthorizedInvocation>,
) -> SorobanAuthorizedInvocation {
    SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(invoke),
        sub_invocations: sub_invocations.try_into().expect("valid sub_invocations"),
    }
}

/// Builds a [`SorobanDelegateSignature`] for a Stellar StrKey signer with
/// `ScVal::Void` signature and optional nested delegates.
///
/// # Panics
///
/// Panics if `signer` is not a valid Stellar StrKey or if `nested_delegates`
/// exceeds XDR vector limits.
pub fn delegate_signature(
    signer: &str,
    nested_delegates: Vec<SorobanDelegateSignature>,
) -> SorobanDelegateSignature {
    delegate_signature_sc(
        strkey_to_sc_address(signer).expect("valid delegate strkey"),
        nested_delegates,
    )
}

/// Builds a [`SorobanDelegateSignature`] from an [`ScAddress`] with `ScVal::Void`
/// signature and optional nested delegates.
///
/// # Panics
///
/// Panics if `nested_delegates` exceeds XDR vector limits.
pub fn delegate_signature_sc(
    address: ScAddress,
    nested_delegates: Vec<SorobanDelegateSignature>,
) -> SorobanDelegateSignature {
    SorobanDelegateSignature {
        address,
        signature: ScVal::Void,
        nested_delegates: nested_delegates.try_into().expect("valid nested_delegates"),
    }
}

/// Builds a [`SorobanAuthorizationEntry`] using [`SorobanCredentials::SourceAccount`].
pub fn source_account_auth_entry(
    root_invocation: SorobanAuthorizedInvocation,
) -> SorobanAuthorizationEntry {
    SorobanAuthorizationEntry {
        credentials: SorobanCredentials::SourceAccount,
        root_invocation,
    }
}

/// Builds a [`SorobanAuthorizationEntry`] using [`SorobanCredentials::Address`]
/// with default nonce (`1`), expiration ledger (`1000`), and `ScVal::Void` signature.
///
/// # Panics
///
/// Panics if `signer` is not a valid Stellar StrKey.
pub fn address_auth_entry(
    signer: &str,
    root_invocation: SorobanAuthorizedInvocation,
) -> SorobanAuthorizationEntry {
    AuthEntryBuilder::address(signer, root_invocation).build()
}

/// Builds a [`SorobanAuthorizationEntry`] using [`SorobanCredentials::AddressV2`]
/// with default nonce (`1`), expiration ledger (`1000`), and `ScVal::Void` signature.
///
/// # Panics
///
/// Panics if `signer` is not a valid Stellar StrKey.
pub fn address_v2_auth_entry(
    signer: &str,
    root_invocation: SorobanAuthorizedInvocation,
) -> SorobanAuthorizationEntry {
    AuthEntryBuilder::address_v2(signer, root_invocation).build()
}

enum CredentialKind {
    Address,
    AddressV2,
    AddressWithDelegates(Vec<SorobanDelegateSignature>),
}

/// Fluent builder for address-based [`SorobanAuthorizationEntry`] test fixtures.
///
/// Defaults to `nonce = 1`, `signature_expiration_ledger = 1000`, and
/// `signature = ScVal::Void`.
pub struct AuthEntryBuilder {
    kind: CredentialKind,
    address: ScAddress,
    nonce: i64,
    signature_expiration_ledger: u32,
    signature: ScVal,
    root_invocation: SorobanAuthorizedInvocation,
}

impl AuthEntryBuilder {
    /// Starts building a [`SorobanCredentials::Address`] entry for a Stellar StrKey signer.
    ///
    /// # Panics
    ///
    /// Panics if `signer` is not a valid Stellar StrKey.
    pub fn address(signer: &str, root_invocation: SorobanAuthorizedInvocation) -> Self {
        Self::address_sc(
            strkey_to_sc_address(signer).expect("valid signer strkey"),
            root_invocation,
        )
    }

    /// Starts building a [`SorobanCredentials::Address`] entry from an [`ScAddress`].
    pub fn address_sc(address: ScAddress, root_invocation: SorobanAuthorizedInvocation) -> Self {
        Self {
            kind: CredentialKind::Address,
            address,
            nonce: DEFAULT_AUTH_NONCE,
            signature_expiration_ledger: DEFAULT_SIGNATURE_EXPIRATION_LEDGER,
            signature: ScVal::Void,
            root_invocation,
        }
    }

    /// Starts building a [`SorobanCredentials::AddressV2`] entry for a Stellar StrKey signer.
    ///
    /// # Panics
    ///
    /// Panics if `signer` is not a valid Stellar StrKey.
    pub fn address_v2(signer: &str, root_invocation: SorobanAuthorizedInvocation) -> Self {
        Self::address_v2_sc(
            strkey_to_sc_address(signer).expect("valid signer strkey"),
            root_invocation,
        )
    }

    /// Starts building a [`SorobanCredentials::AddressV2`] entry from an [`ScAddress`].
    pub fn address_v2_sc(address: ScAddress, root_invocation: SorobanAuthorizedInvocation) -> Self {
        Self {
            kind: CredentialKind::AddressV2,
            address,
            nonce: DEFAULT_AUTH_NONCE,
            signature_expiration_ledger: DEFAULT_SIGNATURE_EXPIRATION_LEDGER,
            signature: ScVal::Void,
            root_invocation,
        }
    }

    /// Starts building a [`SorobanCredentials::AddressWithDelegates`] entry for a Stellar
    /// StrKey signer and delegate list.
    ///
    /// # Panics
    ///
    /// Panics if `signer` is not a valid Stellar StrKey.
    pub fn address_with_delegates(
        signer: &str,
        delegates: Vec<SorobanDelegateSignature>,
        root_invocation: SorobanAuthorizedInvocation,
    ) -> Self {
        Self::address_with_delegates_sc(
            strkey_to_sc_address(signer).expect("valid signer strkey"),
            delegates,
            root_invocation,
        )
    }

    /// Starts building a [`SorobanCredentials::AddressWithDelegates`] entry from an
    /// [`ScAddress`] and delegate list.
    pub fn address_with_delegates_sc(
        address: ScAddress,
        delegates: Vec<SorobanDelegateSignature>,
        root_invocation: SorobanAuthorizedInvocation,
    ) -> Self {
        Self {
            kind: CredentialKind::AddressWithDelegates(delegates),
            address,
            nonce: DEFAULT_AUTH_NONCE,
            signature_expiration_ledger: DEFAULT_SIGNATURE_EXPIRATION_LEDGER,
            signature: ScVal::Void,
            root_invocation,
        }
    }

    /// Overrides the credential `nonce`.
    pub fn with_nonce(mut self, nonce: i64) -> Self {
        self.nonce = nonce;
        self
    }

    /// Overrides the credential `signature_expiration_ledger`.
    pub fn with_expiration_ledger(mut self, ledger: u32) -> Self {
        self.signature_expiration_ledger = ledger;
        self
    }

    /// Overrides the credential `signature`.
    pub fn with_signature(mut self, signature: ScVal) -> Self {
        self.signature = signature;
        self
    }

    /// Converts the entry into [`SorobanCredentials::AddressWithDelegates`] with the
    /// provided delegates.
    pub fn with_delegates(mut self, delegates: Vec<SorobanDelegateSignature>) -> Self {
        self.kind = CredentialKind::AddressWithDelegates(delegates);
        self
    }

    /// Finalizes and returns the [`SorobanAuthorizationEntry`].
    ///
    /// # Panics
    ///
    /// Panics if a delegate list exceeds XDR vector limits.
    pub fn build(self) -> SorobanAuthorizationEntry {
        let address_credentials = SorobanAddressCredentials {
            address: self.address,
            nonce: self.nonce,
            signature_expiration_ledger: self.signature_expiration_ledger,
            signature: self.signature,
        };
        let credentials = match self.kind {
            CredentialKind::Address => SorobanCredentials::Address(address_credentials),
            CredentialKind::AddressV2 => SorobanCredentials::AddressV2(address_credentials),
            CredentialKind::AddressWithDelegates(delegates) => {
                SorobanCredentials::AddressWithDelegates(SorobanAddressCredentialsWithDelegates {
                    address_credentials,
                    delegates: delegates.try_into().expect("valid delegates"),
                })
            }
        };
        SorobanAuthorizationEntry {
            credentials,
            root_invocation: self.root_invocation,
        }
    }
}
