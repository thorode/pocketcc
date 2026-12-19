/**
 * feats/activity/cs-hunt/codebox.js —— 「密码大爆炸」(codeBox, eventSpecId 1003xx/4003xx) 求解纯函数。
 *
 * 数据模型（报文实证四趟夺宝实录，§9.4/§4.1 关闭）：
 *   `eventCodeBoxInfo.codeNum[5]`：本端直读，每位是 `0..9` 明文或 `-1`（掩码）。
 *   四趟 6 个样本**均为 2 人队、恒「4 明文 + 1 掩码」**（[2,1,7,1,-1] / [-1,1,2,1,9] / …）——
 *   源码 CSHuntEventCodeBox 坐实：`codeNum` 每位 `-1` 渲染成 `?`，客户端只见自己那一层视图，填满 5 位才发 7537，
 *   **游戏内无跨玩家聚合**（填满靠玩家口头在频道 17 互报）。故满编 5 人队各只见 1 位、余下 4 位为掩码（10^4 组合），
 *   穷举不可行——**必须以聊天汇总为主路**（本端视图发频道 17、收队友视图 merge），穷举仅作未知位≤2 的兜底。
 *
 * 提交契约：`7537 {treasureId, round, codeNum[5]}` 全量提交（已知位保持原值，未知位填汇总/猜测数字）。
 *   猜错可继续提交（服务端不锁，靠 play/show 阶段计时），命中即 `uidWinMap[我的uid]=true`。
 *
 * 视图编解码（聊天汇总用，纯函数无网络）：`viewToStr([2,1,-1,-1,-1])`→5 位定长串 `"21---"`（我方广播用 `-`）；
 *   `strToView(s)`→视图数组：**数字位=已知、任意标点/符号或 x/o 字母=未知占位（-1）**——不枚举掩码符，凡「非数字、
 *   非分隔符」皆视作未知位（真机队友手输的未知位符号五花八门：`?`/`*`/`-`/`×`/`□`/`x`/`o`…，穷举白名单必漏）；
 *   含真实单词字母（x/o 之外）即判噪声丢弃，避免把英文词误读成视图；
 *   `parseCodeSegments(text)`→以「空白/非数字汉字/emoji/成对句读标点」切段，产出三类片段：
 *   1) 完整视图：**前 {@link CODE_LEN} 位承载数字、超出部分须全为未知掩码**（真机队友常在 5 位密码后
 *      多打一个 `?`/`？` 占位，如 `0?????`=首位 0＋五个未知，须收下而非整条丢弃）；
 *   2) 位值对：`1-3`/`1*3`/`1=3`/`1x3`（`位 + 任意非数字字符 + 值`，整段锚定）与紧凑 `13`
 *      （两位皆数字），表示「第 1 位是 3」。位号 1..5（1 起始），值 0..9；全角/中文数字同归一。
 *      **完整视图优先**：`1-3-5` 仍按视图解析；位号非法（`0-3`/`63`）回退旧数字串逻辑；
 *      **仅 5 人队（本端 1 位明文 + 4 掩码）在合并时生效**，小队（本端明文 >1 位）回落旧局部数字串逻辑；
 *   3) 局部数字串（1~4 位）：2 人队本端只见 4 明文 + 1 掩码，**队友往往只报他自己那一位**（截图实证只发一个 `1`），
 *      称为「局部数字串」，交 {@link alignPartial} 按本端未知位（或该队友此前报过的已知位）对位后使用。
 *      数字可被符号/掩码包裹（`-1`/`=1`/`1?`/`???8`），也可直接手打中文数字（`一`/`九`/`四三五零一`）。
 *   `alignPartial(digits, own)`→局部数字串按顺序填本端未知位（个数不符即弃，宁缺勿猜）；
 *   `mergePeerMsgs(entries, own)`→**跨发送者按消息时间全局合并**：同位置后说覆盖先说，单人报错修正与多人各自修正同一规则；
 *   位值对直接按位落点并记为该发送者最近报过的已知位（后续裸数字修正落到该位）；
 *   裸数字优先对位到该队友上一份完整视图/位值对的已知位（5 人队每人只认自己那一位），无已知位时退回本端未知位（2 人队）。
 *   `merge([[2,-1,..],[-1,1,..]])`→逐位取已知（本端已知位恒优先）。内部统一用 `-1` 表示未知。
 *   ASCII/全角/中文数字、前后空白、句读标点与符号包裹均由 {@link digitValue}/{@link CODE_SEP_RE} 归一，用户随手输入无需额外约定。
 */

/** @type {number} 单轮最多生成的候选数（未知位 >3 时截断，防 10^n 组合打爆事件窗口） */
const MAX_CANDIDATES = 1000;
/** @type {number} 密码视图位数（codeNum 定长，与真机 5 位对齐） */
const CODE_LEN = 5;
/**
 * @type {RegExp} 码体**分隔符**（u 标志）：空白、汉字（`\p{Script=Han}`，中文数字除外）、emoji（`\p{Extended_Pictographic}`），
 *   以及几乎不会被队友当作「单格未知掩码」的成对/句读标点（半角与全角的括号、书名号、引号、逗号、分号、冒号、
 *   斜杠、竖线等）。**刻意不含** `? ？ * ＊ - _ ＿ ~ × 〇 ·` 等常作未知位占位的符号——它们留在码体内按「非数字即未知」解析；
 *   中文数字 `〇零一二三四五六七八九` 也刻意不切（见 {@link CN_DIGITS}），允许队友直接手打「四三五零一」。
 *   思路是「枚举分隔符（小而稳定）而非枚举掩码符（无穷无尽）」：任何未预见的手输符号都自动归为未知位，不再丢视图。
 */
const CODE_SEP_RE =
  /[\s\p{Extended_Pictographic}，。、；：（）〔〕《》〈〉【】［］｛｝“”‘’()[\]{}<>,;:|"\\/]|(?![〇零一二三四五六七八九])\p{Script=Han}/u;
/**
 * @type {string} 中文数字（`〇` 与 `零` 同值）。**只收 0..9 单字数字**：`十/百/千/两` 不是单格数字，混入索引反而误读。
 *   由 {@link digitValue} 归一、由 {@link CODE_SEP_RE} 的汉字分支排除，保证「一」不被当分隔符切掉。
 */
const CN_DIGITS = '〇零一二三四五六七八九';
/** @type {RegExp} 可作未知占位的字母（x/o 两族，人类填「空格」的通用写法）；其余文字字母视为噪声。 */
const MASK_LETTER_RE = /[xXoO]/;
/** @type {RegExp} 任意标点或符号（`\p{P}`/`\p{S}`）——一律视作未知掩码位，无需枚举具体符号。 */
const SYMBOL_RE = /[\p{P}\p{S}]/u;

/**
 * 单字符数字值：ASCII `0-9`、全角 `０-９`、中文 `〇零一二三四五六七八九` 归一为 0..9，其余回 -1（非可识别数字）。
 *   不用 `Number(ch)` 也不用 `\p{Nd}`——前者不认全角与中文数字、后者含阿拉伯-印度数字等本场景不会出现的字符且无法直接取值。
 * @param {string} ch 单个字符
 * @returns {number} 0..9 或 -1
 */
function digitValue(ch) {
  var c = ch.charCodeAt(0);
  if (c >= 48 && c <= 57) return c - 48; // ASCII 0-9
  if (c >= 0xff10 && c <= 0xff19) return c - 0xff10; // 全角 ０-９
  var ci = CN_DIGITS.indexOf(ch);
  if (ci >= 0) return ci > 0 ? ci - 1 : 0; // '〇'=0，'零'..'九'=0..9
  return -1;
}

/**
 * codeNum 是否已全明文（无 -1）。全明文的密码无需穷举，直接提交唯一候选。
 * @param {Array<number>} codeNum 5 位数组（0..9 或 -1）
 * @returns {boolean}
 */
export function isFullyKnown(codeNum) {
  if (!Array.isArray(codeNum)) return false;
  for (var i = 0; i < codeNum.length; i++) if (Number(codeNum[i]) < 0) return false;
  return true;
}

/**
 * 由 codeNum 生成待提交候选列表（按未知位先后、数字 0..9 升序做笛卡尔积）。
 * 已知位固定为原值，未知位逐一代入 0..9。候选数超过 {@link MAX_CANDIDATES} 即截断。
 * @param {Array<number>} codeNum 5 位数组（0..9 或 -1）
 * @returns {Array<Array<number>>} 候选全量数组列表（每个长度同 codeNum）；非法输入返回 []
 */
export function solveCandidates(codeNum) {
  if (!Array.isArray(codeNum) || !codeNum.length) return [];
  var base = codeNum.map(function (d) {
    return Number(d);
  });
  var unknown = [];
  for (var i = 0; i < base.length; i++) if (base[i] < 0) unknown.push(i);
  var out = [];
  if (!unknown.length) return [base]; // 全明文：唯一候选即原样提交
  var total = Math.pow(10, unknown.length);
  for (var n = 0; n < total && out.length < MAX_CANDIDATES; n++) {
    var cand = base.slice();
    var rem = n;
    for (var u = unknown.length - 1; u >= 0; u--) {
      cand[unknown[u]] = rem % 10;
      rem = (rem / 10) | 0;
    }
    out.push(cand);
  }
  return out;
}

/**
 * 从候选列表里取第一个「本轮尚未试过」的候选（用于逐次提交、命中即止）。
 * @param {Array<Array<number>>} candidates {@link solveCandidates} 产物
 * @param {Set<string>} triedKeySet 本轮已提交过的候选键集合（`join('')` 形态）
 * @returns {{cand:Array<number>|null, key:string}} 下一个候选及其键；无新候选时 cand=null
 */
export function nextUntried(candidates, triedKeySet) {
  for (var i = 0; i < candidates.length; i++) {
    var key = candidates[i].join('');
    if (!triedKeySet.has(key)) return { cand: candidates[i], key: key };
  }
  return { cand: null, key: '' };
}

/**
 * 本端视图 → 聊天串（每位 `0..9` 明文、`-1`（未知）→ `'-'`）。如 `[2,1,-1,1,-1]`→`"21-1-"`。
 * @param {Array<number>} codeNum 5 位数组（0..9 或 -1）
 * @returns {string} 定长串；非数组回 ''
 */
export function viewToStr(codeNum) {
  if (!Array.isArray(codeNum)) return '';
  var s = '';
  for (var i = 0; i < codeNum.length; i++) {
    var d = Number(codeNum[i]);
    s += d < 0 ? '-' : String(d);
  }
  return s;
}

/**
 * 聊天串 → 视图数组（**数字位=已知 0..9、任意标点/符号或 x/o 字母=未知 -1**）。
 *   不枚举掩码符：凡「非数字」的字符，只要属于标点/符号（{@link SYMBOL_RE}）或 x/o 占位字母（{@link MASK_LETTER_RE}）
 *   即视作未知位；出现其它文字字母（英文单词、其它语系）即判整串为噪声回 null，避免把 "c00lk" 之类误读成视图。
 *   要求至少含 1 个已知数字位（队友至少知道自己那一位），否则回 null。调用方 parseCodeSegments 已先切出定长段。
 * @param {string} s 待解析串
 * @returns {Array<number>|null} 视图数组或 null（非法）
 */
export function strToView(s) {
  s = String(s == null ? '' : s);
  if (!s.length) return null;
  var out = [];
  var hasDigit = false;
  for (var i = 0; i < s.length; i++) {
    var ch = s.charAt(i);
    var dv = digitValue(ch);
    if (dv >= 0) {
      out.push(dv); // 数字=已知（ASCII/全角均经 digitValue 归一为 0..9）
      hasDigit = true;
    } else if (MASK_LETTER_RE.test(ch) || SYMBOL_RE.test(ch)) {
      out.push(-1); // 标点/符号掩码 或 x/o 字母占位 = 未知
    } else {
      return null; // 其它文字字母=噪声，整串判非法
    }
  }
  return hasDigit ? out : null; // 纯掩码（无任何已知位）不是有效视图
}

/**
 * 位值对解析（整段锚定）：首尾为业务数字、中间要么为空（紧凑 `13`）要么全为非数字字符（`1-3`/`1*3`/`1--3`），
 *   且位号在 1..{@link CODE_LEN}（1 起始）内才成立；位号/值非法回 null（调用方回落旧局部数字串逻辑）。
 * @param {string} seg 非空单段
 * @returns {{pos:number, val:number}|null} 位号（1 起始）与值
 */
function parseAssign(seg) {
  var n = seg.length;
  if (n < 2) return null;
  var pos = digitValue(seg.charAt(0));
  var val = digitValue(seg.charAt(n - 1));
  if (pos < 1 || pos > CODE_LEN || val < 0) return null;
  if (n === 2) return { pos: pos, val: val };
  for (var i = 1; i < n - 1; i++) if (digitValue(seg.charAt(i)) >= 0) return null;
  return { pos: pos, val: val };
}

/**
 * 把一条聊天文本切成有序片段列表：`{view}`=完整视图、`{assign}`=位值对、`{digits}`=局部数字串。
 *   以 {@link CODE_SEP_RE}（空白/非数字汉字/emoji/成对句读标点）切分，段长按「≥ {@link CODE_LEN} 且前 CODE_LEN 位之外的多余位
 *   全为未知（-1）」收取完整视图（tail 截齐到 5，见下）；不满足视图时按 {@link parseAssign} 收位值对（完整视图优先，
 *   `1-3-5` 仍按视图解析）；其余不足 5 位但**含数字**的段收为局部数字串（数字可被标点/掩码符号包裹，
 *   如 `-1`/`=1`/`1?`/`???8`）；其余（含真实单词字母、纯掩码段、超长数字串）一律丢弃。
 *   **为何完整视图要求前 5 位对齐、尾部只容掩码**：每个数字的「位置」只有在完整的 5 格框架里才可对齐——不足 5 位的段无法
 *   定位，只能作为位值对或局部数字串交 mergePeerMsgs 按位/按序使用；真机队友手输常在 5 位后再补一个未知占位
 *   （`0?????`＝首位 0＋五个 `?`），若仍要求恰为 5 会把这条唯一已知位也丢掉致汇总缺口退化穷举，故放宽为「多出的尾格必须全是掩码」。
 *   此约束同时防污染：纯数字长串（如 `123456`）尾部非掩码，依旧被拒。`95185`/`9----`/`xxxx5`/`???8?`/`□□□□5`/`0?????` 等价可切；
 *   含真实单词的段自然丢弃；数字 `1`/全角 `１`/中文 `一`/带标点 `9。`/带符号 `-1`/带空白 ` 9 ` 均切出局部数字串；
 *   `1-3`/`1*3`/`13`/`１３`/`一-三` 切出位值对（`pos`=1, `val`=3）。
 * @param {string} text 聊天原文
 * @returns {Array<{view?:Array<number>, assign?:{pos:number, val:number}, digits?:number[]}>} 有序片段列表（可能为空）
 */
export function parseCodeSegments(text) {
  var s = String(text == null ? '' : text);
  var out = [];
  var segs = s.split(CODE_SEP_RE); // split 会按正则所有匹配处切开（无需 /g），且不留 lastIndex 残留
  for (var i = 0; i < segs.length; i++) {
    var seg = segs[i];
    if (!seg.length) continue;
    var v = strToView(seg);
    if (v && v.length >= CODE_LEN) {
      // 前 CODE_LEN 位之外的多余位必须全是未知掩码（容忍队友多打的尾部占位），否则判为噪声段丢弃
      var tailAllUnknown = true;
      for (var j = CODE_LEN; j < v.length; j++) if (v[j] >= 0) tailAllUnknown = false;
      // 截齐到定长 5：尾部多出的掩码不携带信息，不截会使 merge 变 6 位、7537 codeNum 违反定长 5 契约
      if (tailAllUnknown) {
        out.push({ view: v.slice(0, CODE_LEN) });
        continue;
      }
    }
    var assign = parseAssign(seg);
    if (assign) {
      out.push({ assign: assign });
      continue;
    }
    var digits = extractDigits(seg);
    if (digits && digits.length < CODE_LEN) out.push({ digits: digits });
  }
  return out;
}

/**
 * 段内数字提取（ASCII/全角/中文），任一位既非数字、又非标点/符号或 x/o 占位即回 null（噪声）。
 *   相比「纯数字串」放宽了符号包裹：`-1`（横线打头）、`=1`、`1?`、`???8` 均能取到裸数字。
 *   提取出的位数若 ≥ {@link CODE_LEN} 由调用方按噪声丢弃（防 `1-2-3-4-5-6` 之类长混排误读）。
 * @param {string} seg 非空单段
 * @returns {number[]|null} 数字序列或 null（无数位/含噪声字母）
 */
function extractDigits(seg) {
  var out = [];
  for (var i = 0; i < seg.length; i++) {
    var ch = seg.charAt(i);
    var dv = digitValue(ch);
    if (dv >= 0) {
      out.push(dv);
      continue;
    }
    if (MASK_LETTER_RE.test(ch) || SYMBOL_RE.test(ch)) continue;
    return null;
  }
  return out.length ? out : null;
}

/**
 * 局部数字串对位：把队友只报的 k 个数字按顺序填进本端视图的 k 个未知位。
 *   仅当「数字个数 === 本端未知位数」才成立——**2 人队本端恰 1 掩码时，队友一个数字即可补全**（截图实证）；
 *   5 人队本端 4 掩码而队友只报 1 位时对不齐，必须等其完整视图，宁弃勿猜（错位填数会直接提交错码）。
 * @param {number[]} digits 纯数字串（每位 0..9）
 * @param {Array<number>} own 本端视图（-1=未知）
 * @returns {Array<number>|null} 填好后的视图（未命中的位置仍 -1）；对不齐回 null
 */
export function alignPartial(digits, own) {
  if (!Array.isArray(digits) || !digits.length || !Array.isArray(own)) return null;
  var unknown = [];
  for (var i = 0; i < own.length; i++) if (Number(own[i]) < 0) unknown.push(i);
  if (unknown.length !== digits.length) return null;
  var out = own.slice();
  for (var k = 0; k < unknown.length; k++) {
    var d = Number(digits[k]);
    if (!(d >= 0)) return null;
    out[unknown[k]] = d;
  }
  return out;
}

/**
 * 是否 5 人队本端视图（仅 1 位明文 + 4 掩码）。只有 5 人队每人只见自己那 1 位明文，
 *   位值对简写才有意义；小队本端明文 >1 位时回落旧局部数字串逻辑。
 * @param {Array<number>} own 本端视图
 * @returns {boolean}
 */
function isFiveTeamView(own) {
  if (!Array.isArray(own) || own.length !== CODE_LEN) return false;
  var known = 0;
  for (var i = 0; i < own.length; i++) if (Number(own[i]) >= 0) known++;
  return known === 1;
}

/**
 * 队友聊天条目（**跨发送者、按消息时间升序**）→ 一份汇总视图：同位置「后说覆盖先说」。
 *   单人报错后二次修正与多人各自修正同一规则：后到的已知数字覆盖先到的；跨发送者对同一位置冲突时同样以后说为准。
 *   完整视图：按位取已知数字，并记住**该发送者本次的已知位顺序**（knownPos）；
 *   位值对（`1-3`/`13` 等）：**仅 5 人队**直接按位落点并记为该发送者最近报过的已知位，后续裸数字修正落到该位；
 *   非 5 人队回落旧局部数字串逻辑（`[pos, val]`）；
 *   局部数字串：优先对位到该发送者上一份完整视图/位值对的已知位——5 人队每人只认自己那一位，裸数字修正才能落到正确位置；
 *   该发送者尚无已知位（或位序个数不符）时，退回按本端未知位对位（2 人队队友只报一位的截图场景）。
 *   本端已知位不受队友数字影响（merged 时本端恒优先，这里也不写入）。
 * @param {Array<{uid?:string, segs:Array<{view?:Array<number>, assign?:{pos:number, val:number}, digits?:number[]}>}>} entries 按时间升序的聊天条目
 * @param {Array<number>} own 本端视图
 * @returns {Array<number>|null} 汇总视图；无可对齐信息回 null
 */
export function mergePeerMsgs(entries, own) {
  if (!Array.isArray(entries) || !entries.length || !Array.isArray(own)) return null;
  var len = own.length > CODE_LEN ? own.length : CODE_LEN;
  var out = [];
  for (var p = 0; p < len; p++) out.push(-1);
  var knownPos = new Map();
  var hasKnown = false;
  var allowAssign = isFiveTeamView(own);
  for (var e = 0; e < entries.length; e++) {
    var entry = entries[e];
    if (!entry || !Array.isArray(entry.segs)) continue;
    var uid = entry.uid == null ? '' : String(entry.uid);
    for (var s = 0; s < entry.segs.length; s++) {
      var seg = entry.segs[s];
      if (!seg) continue;
      var digits = seg.digits;
      if (seg.assign) {
        var ap = Number(seg.assign.pos) - 1;
        var av = Number(seg.assign.val);
        if (allowAssign) {
          if (!(ap >= 0 && ap < len) || !(av >= 0 && av <= 9)) continue;
          knownPos.set(uid, [ap]);
          if (Number(own[ap]) < 0) {
            out[ap] = av;
            hasKnown = true;
          }
          continue;
        }
        digits = [ap + 1, av];
      }
      if (Array.isArray(seg.view)) {
        var pos = [];
        for (var k = 0; k < seg.view.length && k < len; k++) {
          var d = Number(seg.view[k]);
          if (d < 0) continue;
          pos.push(k);
          if (Number(own[k]) < 0) {
            out[k] = d;
            hasKnown = true;
          }
        }
        knownPos.set(uid, pos);
        continue;
      }
      if (!Array.isArray(digits)) continue;
      var targets = knownPos.get(uid);
      if (targets && targets.length && targets.length === digits.length) {
        // 该队友此前报过完整视图：裸数字按他自己报过的已知位顺序对位（5 人队每人只认自己那一位）
        for (var t = 0; t < targets.length; t++) {
          var tv = Number(digits[t]);
          if (tv < 0 || targets[t] >= len || Number(own[targets[t]]) >= 0) continue;
          out[targets[t]] = tv; // 本端已知位恒优先，不写入
          hasKnown = true;
        }
        continue;
      }
      // 无完整视图可参照：退回按本端未知位对位（2 人队队友只报一位的场景）；个数不符即弃
      var filled = alignPartial(digits, own);
      if (!filled) continue;
      for (var u = 0; u < filled.length && u < len; u++) {
        var fv = Number(filled[u]);
        if (fv < 0 || Number(own[u]) >= 0) continue;
        out[u] = fv;
        hasKnown = true;
      }
    }
  }
  return hasKnown ? out : null;
}

/**
 * 多份视图逐位合并：每位取「任一份已知」的数字（冲突取先见的已知位，队友各见互斥位、实践中不冲突）。
 * 长度取各份最大值与 5 的较大者，缺位以 -1 补齐。用于把本端视图 + 频道 17 收到的队友视图汇成本回合完整视图。
 * @param {Array<Array<number>>} views 视图数组的数组
 * @returns {Array<number>} 合并后的视图（-1=仍未知）
 */
export function merge(views) {
  var arr = Array.isArray(views) ? views : [];
  var len = CODE_LEN;
  for (var i = 0; i < arr.length; i++) {
    if (Array.isArray(arr[i]) && arr[i].length > len) len = arr[i].length;
  }
  var out = [];
  for (var p = 0; p < len; p++) out.push(-1);
  for (var v = 0; v < arr.length; v++) {
    var view = arr[v];
    if (!Array.isArray(view)) continue;
    for (var k = 0; k < view.length; k++) {
      var d = Number(view[k]);
      if (out[k] < 0 && d >= 0) out[k] = d;
    }
  }
  return out;
}
