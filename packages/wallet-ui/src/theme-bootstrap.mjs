export const THEME_STORAGE_KEY = "turq_theme";
export const THEME_CHANGE_EVENT = "turq-theme-change";
export const THEME_COLOR_SCHEME_DEFAULT = "light dark";
export const LIGHT_MEDIA_QUERY = "(prefers-color-scheme: light)";
export const DARK_MEDIA_QUERY = "(prefers-color-scheme: dark)";
export const LIGHT_THEME_COLOR = "#f5f7fa";
export const DARK_THEME_COLOR = "#000000";

export const THEME_COLOR_META_PAIRS = Object.freeze([
  Object.freeze([LIGHT_MEDIA_QUERY, LIGHT_THEME_COLOR]),
  Object.freeze([DARK_MEDIA_QUERY, DARK_THEME_COLOR]),
]);

export const VIEWPORT_THEME_COLORS = Object.freeze([
  Object.freeze({ media: LIGHT_MEDIA_QUERY, color: LIGHT_THEME_COLOR }),
  Object.freeze({ media: DARK_MEDIA_QUERY, color: DARK_THEME_COLOR }),
]);

function resolveDocument(doc) {
  if (doc !== undefined) return doc;
  return typeof globalThis.document === "undefined" ? undefined : globalThis.document;
}

export function syncColorSchemeMeta(pref, doc) {
  const targetDoc = resolveDocument(doc);
  if (!targetDoc) return;

  const content = pref === "system" ? THEME_COLOR_SCHEME_DEFAULT : pref;
  const metas =
    typeof targetDoc.querySelectorAll === "function"
      ? Array.from(targetDoc.querySelectorAll('meta[name="color-scheme"]'))
      : [];
  const [first, ...rest] = metas;
  if (first) {
    first.setAttribute("content", content);
    for (const extra of rest) {
      extra.remove();
    }
    return;
  }

  const existing =
    typeof targetDoc.querySelector === "function"
      ? targetDoc.querySelector('meta[name="color-scheme"]')
      : null;
  if (existing) {
    existing.setAttribute("content", content);
    return;
  }

  if (targetDoc.head && typeof targetDoc.createElement === "function") {
    const meta = targetDoc.createElement("meta");
    meta.setAttribute("name", "color-scheme");
    meta.setAttribute("content", content);
    targetDoc.head.appendChild(meta);
  }
}

export function syncThemeColorMeta(pref, doc) {
  const targetDoc = resolveDocument(doc);
  if (!targetDoc) return;

  const existing =
    typeof targetDoc.querySelectorAll === "function"
      ? Array.from(targetDoc.querySelectorAll('meta[name="theme-color"]'))
      : [];

  if (pref === "light" || pref === "dark") {
    const color = pref === "dark" ? DARK_THEME_COLOR : LIGHT_THEME_COLOR;
    const [first, ...rest] = existing;
    if (first) {
      first.removeAttribute("media");
      first.setAttribute("content", color);
      // Keep secondary tags attached (React/Next.js may own them in <head>)
      // and disable them via `media="not all"` so only the pinned color matches.
      for (const extra of rest) {
        extra.setAttribute("media", "not all");
        extra.setAttribute("content", color);
      }
      return;
    }
    if (targetDoc.head && typeof targetDoc.createElement === "function") {
      const meta = targetDoc.createElement("meta");
      meta.setAttribute("name", "theme-color");
      meta.setAttribute("content", color);
      targetDoc.head.appendChild(meta);
    }
    return;
  }

  for (let i = THEME_COLOR_META_PAIRS.length; i < existing.length; i += 1) {
    existing[i]?.setAttribute("media", "not all");
  }
  THEME_COLOR_META_PAIRS.forEach(([media, color], i) => {
    const tag = existing[i];
    if (tag) {
      tag.setAttribute("media", media);
      tag.setAttribute("content", color);
    } else if (targetDoc.head && typeof targetDoc.createElement === "function") {
      const meta = targetDoc.createElement("meta");
      meta.setAttribute("name", "theme-color");
      meta.setAttribute("media", media);
      meta.setAttribute("content", color);
      targetDoc.head.appendChild(meta);
    }
  });
}

export function buildThemeInitScript(options = {}) {
  const storageKey = options.storageKey ?? THEME_STORAGE_KEY;
  const changeEvent = options.changeEvent ?? THEME_CHANGE_EVENT;
  const createMissingColorSchemeMeta = options.createMissingColorSchemeMeta === true;
  const includeExtensionStorage = options.includeExtensionStorage === true;

  const keyLiteral = JSON.stringify(storageKey);
  const eventLiteral = JSON.stringify(changeEvent);
  const defaultSchemeLiteral = JSON.stringify(THEME_COLOR_SCHEME_DEFAULT);
  const lightColorLiteral = JSON.stringify(LIGHT_THEME_COLOR);
  const darkColorLiteral = JSON.stringify(DARK_THEME_COLOR);
  const pairsLiteral = JSON.stringify(THEME_COLOR_META_PAIRS);

  const colorSchemeUpdate = createMissingColorSchemeMeta
    ? `var m=document.querySelector('meta[name="color-scheme"]');if(!m&&document.head&&typeof document.createElement==="function"){m=document.createElement("meta");m.setAttribute("name","color-scheme");document.head.appendChild(m);}if(m){m.setAttribute("content",sc);}`
    : `var m=document.querySelector('meta[name="color-scheme"]');if(m){m.setAttribute("content",sc);}`;

  const pinThemeColorBlock =
    `var c=val==="dark"?${darkColorLiteral}:${lightColorLiteral};` +
    `if(ts.length>0){` +
    `ts[0].removeAttribute("media");` +
    `ts[0].setAttribute("content",c);` +
    `for(var i=1;i<ts.length;i+=1){ts[i].setAttribute("media","not all");ts[i].setAttribute("content",c);}` +
    `}else if(document.head&&typeof document.createElement==="function"){` +
    `var t=document.createElement("meta");t.setAttribute("name","theme-color");t.setAttribute("content",c);document.head.appendChild(t);` +
    `}`;

  const localStorageRead =
    `try{` +
    `var ls=typeof localStorage!=="undefined"?localStorage:typeof window!=="undefined"?window.localStorage:null;` +
    `var saved=ls?ls.getItem(key):null;` +
    `if(saved==="light"||saved==="dark"){apply(saved);}` +
    `}catch(e){}`;

  if (!includeExtensionStorage) {
    return (
      `(function(){` +
      `var key=${keyLiteral};` +
      `var apply=function(val){` +
      `var sc=val;` +
      colorSchemeUpdate +
      `var ts=typeof document.querySelectorAll==="function"?Array.prototype.slice.call(document.querySelectorAll('meta[name="theme-color"]')):[];` +
      pinThemeColorBlock +
      `};` +
      localStorageRead +
      `})();`
    );
  }

  const restoreSystemThemeColorBlock =
    `var pairs=${pairsLiteral};` +
    `for(var j=pairs.length;j<ts.length;j+=1){ts[j].setAttribute("media","not all");}` +
    `for(var k=0;k<pairs.length;k+=1){` +
    `var pair=pairs[k];` +
    `if(ts[k]){ts[k].setAttribute("media",pair[0]);ts[k].setAttribute("content",pair[1]);}` +
    `else if(document.head&&typeof document.createElement==="function"){` +
    `var mt=document.createElement("meta");mt.setAttribute("name","theme-color");mt.setAttribute("media",pair[0]);mt.setAttribute("content",pair[1]);document.head.appendChild(mt);` +
    `}` +
    `}`;

  const extensionReconciliation =
    `try{` +
    `var storage=(globalThis.browser&&globalThis.browser.storage&&globalThis.browser.storage.local)||(globalThis.chrome&&globalThis.chrome.storage&&globalThis.chrome.storage.local);` +
    `if(storage&&typeof storage.get==="function"){` +
    `var reconcile=function(res){` +
    `var val=res&&res[key];` +
    `if(val==="light"||val==="dark"){` +
    `apply(val);` +
    `try{var s1=typeof localStorage!=="undefined"?localStorage:typeof window!=="undefined"?window.localStorage:null;if(s1){s1.setItem(key,val);}}catch(e){}` +
    `}else{` +
    `apply(null);` +
    `try{var s2=typeof localStorage!=="undefined"?localStorage:typeof window!=="undefined"?window.localStorage:null;if(s2){s2.removeItem(key);}}catch(e){}` +
    `}` +
    `if(typeof window!=="undefined"&&typeof window.dispatchEvent==="function"&&typeof Event==="function"){window.dispatchEvent(new Event(${eventLiteral}));}` +
    `};` +
    `var maybePromise=storage.get(key,function(res){if(!maybePromise||typeof maybePromise.then!=="function"){reconcile(res);}});` +
    `if(maybePromise&&typeof maybePromise.then==="function"){maybePromise.then(reconcile,function(){});}` +
    `}` +
    `}catch(e){}`;

  return (
    `(function(){` +
    `var key=${keyLiteral};` +
    `var apply=function(val){` +
    `var isPinned=val==="light"||val==="dark";` +
    `var sc=isPinned?val:${defaultSchemeLiteral};` +
    colorSchemeUpdate +
    `var ts=typeof document.querySelectorAll==="function"?Array.prototype.slice.call(document.querySelectorAll('meta[name="theme-color"]')):[];` +
    `if(isPinned){${pinThemeColorBlock}return;}` +
    restoreSystemThemeColorBlock +
    `};` +
    localStorageRead +
    extensionReconciliation +
    `})();`
  );
}
