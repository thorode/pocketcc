// 运行环境判据：远程体同一个 bundle 跑在两种宿主里，要能说清「壳」是哪一种。
// 安卓 App 由 MainActivity 注入 __pccNative（wv.addJavascriptInterface），壳随 APK 打包冻结，
// 换壳 = 换 APK；浏览器扩展没有这个注入对象，壳可单独替换（shell.json / 内置提醒负责）。
// 不拿 UA 当判据：安卓上的 Kiwi 浏览器同样能跑扩展，UA 不可靠；__pccShell__ 两边都有，分不出来。
// 用途：① 面板「运行环境」读数与壳版本标注；② 1.0.0 壳的内置提醒只对扩展宿主生效（安卓走 APK 更新）。
/**
 * @returns {'android'|'ext'} 当前宿主：安卓 App / 浏览器扩展
 */
export function hostKind() {
  return typeof window !== 'undefined' && window.__pccNative ? 'android' : 'ext';
}
