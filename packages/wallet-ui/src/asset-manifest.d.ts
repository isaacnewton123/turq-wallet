export interface WalletUiAssetEntry {
  readonly path: string;
  readonly contentType: string;
}

export interface BrandLogoPrimaryAssetEntry extends WalletUiAssetEntry {
  readonly theme: "dark" | "light";
}

export interface SharedAppIconAssetEntry extends WalletUiAssetEntry {
  readonly publicPath: string;
}

export declare const WALLET_UI_ASSETS_DIR: string;

export declare function resolveWalletUiAssetPath(relativePath: string): string;

export declare const BRAND_LOGO_PRIMARY_ASSETS: readonly BrandLogoPrimaryAssetEntry[];

export declare const BRAND_LOGO_ASSETS: readonly WalletUiAssetEntry[];

export declare const FONT_ASSETS: readonly WalletUiAssetEntry[];

export declare const SHARED_APP_ICONS: Readonly<{
  icon: SharedAppIconAssetEntry;
  appleIcon: SharedAppIconAssetEntry;
}>;

export declare const APP_ICON_ASSETS: readonly SharedAppIconAssetEntry[];
