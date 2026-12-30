export function getToggleGroupProps(label: string) {
  return {
    role: "group" as const,
    "aria-label": label,
  };
}

export function getToggleButtonProps(pressed: boolean) {
  return {
    "aria-pressed": pressed,
  };
}
