export type Platform = "android" | "ios" | "desktop";

export function detectPlatform(): Platform {
  const ua = navigator.userAgent;
  if (/android/i.test(ua)) return "android";
  if (/iphone|ipad|ipod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) return "ios";
  return "desktop";
}

// True when the page already runs inside the installed app (Android app or home-screen app on iPhone).
export function isInstalledApp() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    document.referrer.startsWith("android-app://")
  );
}

// iPhone / iPad in the browser: the app is not installed yet (and push notifications need it).
export const isIosBrowser = () => detectPlatform() === "ios" && !isInstalledApp();
