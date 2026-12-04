// core/ui 共享常量：图标直径（设计上限/按视口收敛）、面板宽度、图标位置存储键、欢迎页「不再显示」标记键。
// 唯一切分缝之上层——被 panel-css / icon-pos / welcome / index 复用，本身只依赖通道常量。
import { STORAGE_ROOT } from '../constants.js';

/** @type {number} 浮动图标直径上限（px，桌面设计尺寸） */
export const ICON_SIZE = 44;
/** @type {number} 图标直径下限（px，仍高于 WCAG 2.5.8 的 24px 最小命中区） */
const ICON_MIN = 26;

/**
 * 按视口短边比例算浮动图标直径：手机（360~430px）约 29~34px，避免 44px 的小屏上盖住游戏 HUD、误触频发；
 * 视口短边 ≥550px（平板/桌面）封顶回设计尺寸 44px，桌面行为不变。旋转/分屏后短边变化，需重算。
 * @returns {number} 图标直径（px，整数）
 */
export function iconSize() {
  const short = Math.min(window.innerWidth, window.innerHeight);
  return Math.max(ICON_MIN, Math.min(ICON_SIZE, Math.round(short * 0.08)));
}
/** @type {number} 面板宽度（px，定位时用于算左右边界）；左 TAB 栏固定 96px，余量给右侧内容列。
 * 窄视口仍由 CSS max-width:calc(100vw-16px) 收窄到贴边（手机约 100vw-16）。 */
export const PANEL_W = 520;
/** @type {string} 图标位置存储键（属 UID 命名空间） */
export const POS_KEY = 'pocketcc.ui.iconPos';
/** @type {string} 欢迎页「不再显示」标记键：走 raw 通道（不随 UID 隔离）——告知面向使用者本人，换号不该重弹 */
export const WELCOME_KEY = `${STORAGE_ROOT}.ui.welcomeHidden`;
