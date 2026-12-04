// 内置壳升级提醒（过渡）：只为 1.0.0 壳而设。
// 1.0.0 壳的 SW 不拉 shell.json，清单新字段也进不了快照，提醒只能随远程体下发；
// 1.0.1 起壳自带 shell.json 检测（面板的 shellUpd 分支），本模块对达标版本恒为 null。
// 目标 = 本通道（snapshot）1.0.1 安装包；重发壳须抬号并同步改此常量，再重发正文。
// 这批提醒不设「稍后」：升级前横幅常驻（只提醒不阻断），1.0.0 壳清零后本文件与 remind 分支一起删除。
import { CHANNEL_NAME } from './constants.js';

/**
 * @type {{ver:string, file:string, notes:string}|null}
 *   ver：目标壳版本（低于它才提醒）；file：目标安装包相对路径（由壳内基址拼地址）；notes：可选说明。
 *   null = 本通道不发内置提醒（dev/release 无此需求）。
 */
export const SHELL_REMIND =
  CHANNEL_NAME === 'snapshot'
    ? { ver: '1.0.1', file: 'pocketcc-extension-1.0.1-e61e2d96.zip', notes: '' }
    : null;
