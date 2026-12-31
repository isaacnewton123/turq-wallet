export type ThemePreference = "system" | "light" | "dark";

export interface ViewportThemeColor {
  readonly media: string;
  readonly color: string;
}

export interface ThemeBootstrapScriptOptions {
  storageKey?: string;
  changeEvent?: string;
  createMissingColorSchemeMeta?: boolean;
  includeExtensionStorage?: boolean;
}

export declare const THEME_STORAGE_KEY: "turq_theme";
export declare const THEME_CHANGE_EVENT: "turq-theme-change";
export declare const THEME_COLOR_SCHEME_DEFAULT: "light dark";
export declare const LIGHT_MEDIA_QUERY: "(prefers-color-scheme: light)";
export declare const DARK_MEDIA_QUERY: "(prefers-color-scheme: dark)";
export declare const LIGHT_THEME_COLOR: "#f5f7fa";
export declare const DARK_THEME_COLOR: "#000000";

export declare const THEME_COLOR_META_PAIRS: readonly (readonly [string, string])[];
export declare const VIEWPORT_THEME_COLORS: readonly ViewportThemeColor[];

export declare function syncColorSchemeMeta(pref: ThemePreference, doc?: Document): void;
export declare function syncThemeColorMeta(pref: ThemePreference, doc?: Document): void;
export declare function buildThemeInitScript(options?: ThemeBootstrapScriptOptions): string;
