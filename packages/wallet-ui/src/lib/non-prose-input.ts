/**
 * Shared HTML attribute defaults for non-prose inputs (passwords, recovery
 * phrases, Stellar G/C addresses, pairing codes, numeric limits, and search
 * queries) so browsers and mobile keyboards do not spellcheck, autocorrect, or
 * auto-capitalize sensitive or case-sensitive values.
 */
export const NON_PROSE_INPUT_PROPS = {
  spellCheck: false,
  autoCapitalize: "none",
  autoCorrect: "off",
} as const;

export type NonProseInputProps = typeof NON_PROSE_INPUT_PROPS;
