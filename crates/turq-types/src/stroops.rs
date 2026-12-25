//! Integer stroop accounting (`1 XLM = 10,000,000 stroops`).

use std::fmt;
use std::str::FromStr;

use schemars::{json_schema, JsonSchema, Schema, SchemaGenerator};
use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::constants::STROOPS_PER_UNIT;
use crate::error::TypesError;

/// Exact integer amount denominated in stroops (`10^-7` asset units).
///
/// Always serialized as a base-10 integer string to avoid IEEE-754 precision loss.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub struct StroopAmount(pub i128);

impl StroopAmount {
    /// Zero stroops.
    pub const ZERO: Self = Self(0);

    /// Returns the underlying `i128` stroop count.
    #[must_use]
    pub const fn as_i128(self) -> i128 {
        self.0
    }

    /// Formats stroops as a 7-decimal Stellar display string without floating-point math.
    #[must_use]
    pub fn format_units_7(self) -> String {
        let sign = if self.0 < 0 { "-" } else { "" };
        let abs = self.0.unsigned_abs();
        let unit = STROOPS_PER_UNIT as u128;
        let whole = abs / unit;
        let frac = abs % unit;
        format!("{sign}{whole}.{frac:07}")
    }

    /// Parses a decimal Stellar unit string (up to 7 fractional digits) into stroops.
    pub fn parse_units_7(input: &str) -> Result<Self, TypesError> {
        let trimmed = input.trim();
        if trimmed.is_empty() {
            return Err(TypesError::InvalidStroopAmount(input.to_owned()));
        }

        let (negative, rest) = if let Some(s) = trimmed.strip_prefix('-') {
            (true, s)
        } else if let Some(s) = trimmed.strip_prefix('+') {
            (false, s)
        } else {
            (false, trimmed)
        };

        if rest.is_empty() {
            return Err(TypesError::InvalidStroopAmount(input.to_owned()));
        }

        let (whole_str, frac_str) = match rest.split_once('.') {
            Some((w, f)) => {
                if f.contains('.') || f.is_empty() || f.len() > 7 {
                    return Err(TypesError::InvalidStroopAmount(input.to_owned()));
                }
                (w, f)
            }
            None => (rest, ""),
        };

        if whole_str.is_empty()
            || !whole_str.bytes().all(|b| b.is_ascii_digit())
            || !frac_str.bytes().all(|b| b.is_ascii_digit())
        {
            return Err(TypesError::InvalidStroopAmount(input.to_owned()));
        }

        let whole: u128 = whole_str
            .parse()
            .map_err(|_| TypesError::InvalidStroopAmount(input.to_owned()))?;
        let frac: u128 = if frac_str.is_empty() {
            0
        } else {
            let raw: u128 = frac_str
                .parse()
                .map_err(|_| TypesError::InvalidStroopAmount(input.to_owned()))?;
            raw * 10_u128.pow(7 - frac_str.len() as u32)
        };

        let total_u128 = whole
            .checked_mul(STROOPS_PER_UNIT as u128)
            .and_then(|v| v.checked_add(frac))
            .ok_or(TypesError::ArithmeticOverflow)?;

        if negative {
            if total_u128 == (i128::MAX as u128) + 1 {
                Ok(Self(i128::MIN))
            } else {
                let signed =
                    i128::try_from(total_u128).map_err(|_| TypesError::ArithmeticOverflow)?;
                signed
                    .checked_neg()
                    .map(Self)
                    .ok_or(TypesError::ArithmeticOverflow)
            }
        } else {
            let signed = i128::try_from(total_u128).map_err(|_| TypesError::ArithmeticOverflow)?;
            Ok(Self(signed))
        }
    }

    /// Ensures the amount is strictly greater than zero.
    pub const fn ensure_positive(self) -> Result<Self, TypesError> {
        if self.0 > 0 {
            Ok(self)
        } else {
            Err(TypesError::NonPositiveAmount)
        }
    }

    /// Ensures the amount is zero or greater.
    pub const fn ensure_non_negative(self) -> Result<Self, TypesError> {
        if self.0 >= 0 {
            Ok(self)
        } else {
            Err(TypesError::NegativeAmount)
        }
    }

    /// Checked addition returning `TypesError::ArithmeticOverflow` on overflow.
    pub const fn checked_add(self, rhs: Self) -> Result<Self, TypesError> {
        match self.0.checked_add(rhs.0) {
            Some(v) => Ok(Self(v)),
            None => Err(TypesError::ArithmeticOverflow),
        }
    }

    /// Checked subtraction returning `TypesError::ArithmeticOverflow` on underflow.
    pub const fn checked_sub(self, rhs: Self) -> Result<Self, TypesError> {
        match self.0.checked_sub(rhs.0) {
            Some(v) => Ok(Self(v)),
            None => Err(TypesError::ArithmeticOverflow),
        }
    }
}

impl fmt::Display for StroopAmount {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.0)
    }
}

impl FromStr for StroopAmount {
    type Err = TypesError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        let trimmed = s.trim();
        if trimmed.is_empty() {
            return Err(TypesError::InvalidStroopAmount(s.to_owned()));
        }
        let val = trimmed
            .parse::<i128>()
            .map_err(|_| TypesError::InvalidStroopAmount(s.to_owned()))?;
        Ok(Self(val))
    }
}

impl Serialize for StroopAmount {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(&self.0)
    }
}

impl<'de> Deserialize<'de> for StroopAmount {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let s = std::borrow::Cow::<'de, str>::deserialize(deserializer)?;
        s.parse::<Self>().map_err(serde::de::Error::custom)
    }
}

impl JsonSchema for StroopAmount {
    fn schema_name() -> std::borrow::Cow<'static, str> {
        "StroopAmount".into()
    }

    fn json_schema(_gen: &mut SchemaGenerator) -> Schema {
        json_schema!({
            "type": "string",
            "pattern": "^-?[0-9]+$",
            "description": "Integer amount in stroops (1 XLM = 10,000,000 stroops) encoded as a base-10 string."
        })
    }
}
