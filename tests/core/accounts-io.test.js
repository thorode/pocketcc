// 「多账号凭证库」判据层单测：token 自描述解析（两枚真机样本）、记录归一（uid 以 token 为准）、
// 三种导入格式识别、合并的覆盖/保留名规则、单账号旧脚本序列化与文件名。
// 本文件只锁纯函数；chrome.storage 读写与 DOM 在 popup.js。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  accountFileName,
  dbFileName,
  defaultName,
  formatLastLogin,
  listAccounts,
  mergeRecords,
  normalizeDoc,
  normalizeRecord,
  parseImport,
  parseToken,
  sanitizeName,
  serializeAccount,
  updateTokenInDoc,
} from '../../extension/src/core/accounts-io.js';

/** @type {string} 真机 token（角色 A，serverId 4402，UID 14179309129759） */
const TOKEN_A =
  'NDQwMix3ZWJnYW1lLG9ybDVXdzAxZTl3bi1BU3BQS3V4czRHMkhrRk0sd3NzOi8vc2VydmVyLWtuaWdodC1zMjcwNy5yaXZlcmdhbWUubmV0L3M0NDAyLDE3OTYzMDk2MTg1MDEsYjRlYTliOWJjMzU3NDNmM2RhMjEwMTMwOWEyYmQ2NzQsLG8yeUxFMU52MTZYNDNXUERHVzhGLTZ4aVUzcVUsLCwxNDE3OTMwOTEyOTc1OSwsLDAsMiwsLCws';

/** @type {string} 真机 token（角色 B，serverId 4073，UID 13886462332905，与 A 同账号） */
const TOKEN_B =
  'NDA3Myx3ZWJnYW1lLG9ybDVXdzAxZTl3bi1BU3BQS3V4czRHMkhrRk0sd3NzOi8vc2VydmVyLWtuaWdodC1zMjcwNi5yaXZlcmdhbWUubmV0L3M0MDczLDE3OTYzMTU5NzIxNjUsNTY4NjYwNGYxOTQzNjUxMmRlNjdjNTIwZGYxOGI5MzEsLG8yeUxFMU52MTZYNDNXUERHVzhGLTZ4aVUzcVUsLCwxMzg4NjQ2MjMzMjkwNSwsLDAsMiwsLCws';

test('parseToken：真机样本解出 uid / serverId / platform / 账号标识', () => {
  const a = parseToken(TOKEN_A);
  assert.equal(a.ok, true);
  assert.equal(a.uid, '14179309129759');
  assert.equal(a.serverId, 4402);
  assert.equal(a.platform, 'webgame');
  assert.equal(a.accountKey, 'orl5Ww01e9wn-ASpPKuxs4G2HkFM');
  assert.equal(a.issuedAt, 1796309618501);

  const b = parseToken(TOKEN_B);
  assert.equal(b.uid, '13886462332905');
  assert.equal(b.serverId, 4073);
  // 同账号两个角色：账号级标识相同，token 不同
  assert.equal(b.accountKey, a.accountKey);
  assert.notEqual(b.uid, a.uid);
});

test('parseToken：包壳/垃圾串判失败，不抛异常', () => {
  assert.equal(parseToken(`"${TOKEN_A}"`).ok, false);
  assert.equal(parseToken('not-a-token').ok, false);
  assert.equal(parseToken('').ok, false);
});

test('备注名：兜底取后 6 位；清洗去空白、截 20、空值回退', () => {
  assert.equal(defaultName('14179309129759'), '账号 129759');
  assert.equal(defaultName(''), '未命名账号');
  assert.equal(sanitizeName('  主号  ', '1'), '主号');
  assert.equal(sanitizeName('x'.repeat(30), '1').length, 20);
  assert.equal(sanitizeName('   ', '42'), '账号 42');
});

test('normalizeRecord：v2 记录原样归一（毫秒时间、token 字段）', () => {
  const rec = normalizeRecord({
    uid: '14179309129759',
    name: '主号',
    serverId: 4402,
    serverInfoToken: TOKEN_A,
    platform: 'webgame',
    savedAt: 1796316000000,
    lastLoginTime: 1796316000000,
  });
  assert.equal(rec.uid, '14179309129759');
  assert.equal(rec.name, '主号');
  assert.equal(rec.serverId, 4402);
  assert.equal(rec.lastLoginTime, 1796316000000);
});

test('normalizeRecord：旧脚本记录（Uid 数字、秒级 lastLoginTime、username）', () => {
  const rec = normalizeRecord({
    token: TOKEN_B,
    serverInfoToken: TOKEN_B,
    serverId: 0,
    platform: 'webgame',
    username: '老船长',
    Uid: 13886462332905,
    lastLoginTime: 1796315972,
    updateTime: 1796316000000,
  });
  assert.equal(rec.uid, '13886462332905');
  assert.equal(rec.name, '老船长');
  // 以 token 自述为准（旧文件 serverId 为 0 也纠正为 4073）
  assert.equal(rec.serverId, 4073);
  // 秒 → 毫秒
  assert.equal(rec.lastLoginTime, 1796315972000);
});

test('normalizeRecord：记录 uid 与 token uid 不一致时以 token 为准', () => {
  const rec = normalizeRecord({ uid: '111', serverInfoToken: TOKEN_A });
  assert.equal(rec.uid, '14179309129759');
});

test('normalizeRecord：无 token / 无 uid 判非法，token 自述优先于传入 uid', () => {
  assert.equal(normalizeRecord({ uid: '1' }), null);
  assert.equal(normalizeRecord(null), null);
  assert.equal(normalizeRecord({ serverInfoToken: TOKEN_A, uid: 'abc' }).uid, '14179309129759');
});

test('parseImport：v2 聚合（entries 键兜底 uid）', () => {
  const text = JSON.stringify({
    v: 2,
    entries: { 14179309129759: { name: '主号', serverInfoToken: TOKEN_A } },
  });
  const r = parseImport(text);
  assert.equal(r.kind, 'v2');
  assert.equal(r.records.length, 1);
  assert.equal(r.records[0].uid, '14179309129759');
  assert.equal(r.records[0].name, '主号');
  assert.equal(r.bad, 0);
});

test('parseImport：旧脚本单对象 / 数组 / accounts 信封等价', () => {
  const one = { token: TOKEN_A, Uid: 14179309129759, username: 'A', lastLoginTime: 1796309618 };
  assert.equal(parseImport(JSON.stringify(one)).records[0].uid, '14179309129759');
  assert.equal(parseImport(JSON.stringify([one])).records.length, 1);
  assert.equal(parseImport(JSON.stringify({ accounts: [one] })).records.length, 1);
});

test('parseImport：扁平 token JSON 能解出 uid 时直接转记录（不再写回游戏页刷新）', () => {
  const r = parseImport(JSON.stringify({ topwar_web_serverToken: TOKEN_B }));
  assert.equal(r.kind, 'records');
  assert.equal(r.records.length, 1);
  assert.equal(r.records[0].uid, '13886462332905');
  assert.equal(r.records[0].serverId, 4073);
  assert.equal(r.bad, 0);
});

test('parseImport：扁平 token JSON 多键同 uid 去重、解不出 uid 的坏值计入 bad', () => {
  const r = parseImport(
    JSON.stringify({
      topwar_web_serverToken: TOKEN_B,
      topwar_app_serverToken: TOKEN_B,
      topwar_knight_serverToken: 'not-a-token',
    }),
  );
  assert.equal(r.kind, 'records');
  assert.equal(r.records.length, 1);
  assert.equal(r.bad, 1);
});

test('parseImport：扁平 JSON 全部解不出 uid 时保留 flat 交给调用方提示', () => {
  const r = parseImport(JSON.stringify({ topwar_web_serverToken: 'not-a-token' }));
  assert.equal(r.kind, 'flat');
  assert.equal(r.records.length, 0);
  assert.deepEqual(Object.keys(r.flat), ['topwar_web_serverToken']);
});

test('parseImport：uid 被 token 修正时给出提示', () => {
  const r = parseImport(JSON.stringify({ v: 2, entries: { 999: { serverInfoToken: TOKEN_A } } }));
  assert.deepEqual(r.corrected, ['999→14179309129759']);
  assert.equal(r.records[0].uid, '14179309129759');
});

test('parseImport：非法 JSON / 无法识别格式均抛人话', () => {
  assert.throws(() => parseImport('{oops'), /不是合法 JSON/);
  assert.throws(() => parseImport('{"foo":123}'), /无法识别格式/);
  assert.throws(() => parseImport('   '), /内容为空/);
});

test('parseImport：坏记录计入 bad，不整份报废', () => {
  const r = parseImport(
    JSON.stringify([{ Uid: 1 }, { serverInfoToken: TOKEN_A, Uid: 14179309129759 }]),
  );
  assert.equal(r.bad, 1);
  assert.equal(r.records.length, 1);
});

test('normalizeDoc：容错旧结构（直接 entries 映射）并剔除坏记录', () => {
  const doc = normalizeDoc({ 14179309129759: { serverInfoToken: TOKEN_A }, bad: { uid: '1' } });
  assert.equal(doc.v, 2);
  assert.deepEqual(Object.keys(doc.entries), ['14179309129759']);
});

test('mergeRecords：同 uid 覆盖凭证，保留旧自定义名', () => {
  const base = normalizeDoc({
    v: 2,
    entries: {
      14179309129759: {
        name: '主号',
        serverInfoToken: TOKEN_A,
        lastLoginTime: 1,
      },
    },
  });
  const incoming = normalizeRecord({ serverInfoToken: TOKEN_A, lastLoginTime: 2 });
  const r = mergeRecords(base, [incoming], 1000);
  assert.equal(r.updated, 1);
  assert.equal(r.added, 0);
  assert.equal(r.doc.entries['14179309129759'].name, '主号');
  assert.equal(r.doc.entries['14179309129759'].lastLoginTime, 2000);
});

test('mergeRecords：新增记录无自定义名时用兜底名', () => {
  const base = normalizeDoc({ v: 2, entries: {} });
  const r = mergeRecords(base, [normalizeRecord({ serverInfoToken: TOKEN_B })], 1000);
  assert.equal(r.added, 1);
  assert.equal(r.doc.entries['13886462332905'].name, '账号 332905');
});

test('listAccounts：按上次登录时间倒序', () => {
  const doc = normalizeDoc({
    v: 2,
    entries: {
      a: { serverInfoToken: TOKEN_A, lastLoginTime: 1000 },
      b: { serverInfoToken: TOKEN_B, lastLoginTime: 2000 },
    },
  });
  // normalizeDoc 以 token uid 为键，a/b 键被重排为真实 uid
  assert.deepEqual(
    listAccounts(doc).map((x) => x.uid),
    ['13886462332905', '14179309129759'],
  );
});

test('serializeAccount：旧脚本字段（Uid 数字、lastLoginTime 秒、不含冗余 token 别名）', () => {
  const rec = normalizeRecord({
    name: '主号',
    serverInfoToken: TOKEN_A,
    lastLoginTime: 1796316000000,
  });
  const out = serializeAccount(rec, 1796400000000);
  assert.equal(out.Uid, 14179309129759);
  assert.equal(out.lastLoginTime, Math.floor(1796316000000 / 1000));
  assert.equal(out.updateTime, 1796400000000);
  assert.equal(out.serverInfoToken, TOKEN_A);
  assert.equal('token' in out, false);
  assert.equal(out.username, '主号');
  assert.equal(out.serverId, 4402);
});

test('文件名：单账号 {名}_{日期}.txt，非法字符净化、超长截断', () => {
  const at = new Date(2026, 11, 4, 9, 5, 3);
  assert.equal(accountFileName('主号', at), '主号_2026-12-04.txt');
  assert.ok(!accountFileName('a/b:c*?"<>|', at).includes('/'));
  assert.equal(accountFileName('', at), 'account_2026-12-04.txt');
  assert.equal(accountFileName('x'.repeat(60), at).length <= 40 + 1 + 10 + 4, true);
  assert.equal(dbFileName(at), 'pocketcc-accounts-2026-12-04.json');
});

test('formatLastLogin：MM-DD HH:mm，无效值返回空串', () => {
  const ms = new Date(2026, 11, 4, 8, 57).getTime();
  assert.equal(formatLastLogin(ms), '12-04 08:57');
  assert.equal(formatLastLogin(0), '');
});

/**
 * 按角色级 token 的 CSV 字段口径拼一枚合法样本（0=serverId 1=platform 4=issuedAt 10=uid）
 * @param {{serverId:number, uid:string, issuedAt?:number}} o
 * @returns {string}
 */
function makeToken(o) {
  const f = new Array(12).fill('');
  f[0] = String(o.serverId);
  f[1] = 'webgame';
  f[4] = String(o.issuedAt || 1797200000000);
  f[10] = o.uid;
  return Buffer.from(f.join(','), 'utf8').toString('base64');
}

test('updateTokenInDoc：登录回写只刷新已存在账号，名/登录时间/兄弟记录不动', () => {
  const fresh = makeToken({ serverId: 4402, uid: '14179309129759', issuedAt: 1797200000000 });
  const raw = {
    v: 2,
    extra: 'keep-me',
    entries: {
      14179309129759: {
        uid: '14179309129759',
        name: '主号',
        serverId: 4402,
        serverInfoToken: TOKEN_A,
        platform: 'webgame',
        savedAt: 1,
        lastLoginTime: 1796316000000,
        custom: 7,
      },
      13886462332905: { uid: '13886462332905', name: '小号', serverInfoToken: TOKEN_B },
    },
  };
  const r = updateTokenInDoc(raw, fresh, 1797300000000);
  assert.equal(r.changed, true);
  assert.equal(r.uid, '14179309129759');
  assert.equal(r.serverId, 4402);
  const rec = r.doc.entries['14179309129759'];
  assert.equal(rec.serverInfoToken, fresh);
  assert.equal(rec.name, '主号');
  assert.equal(rec.lastLoginTime, 1796316000000);
  assert.equal(rec.savedAt, 1797300000000);
  assert.equal(rec.custom, 7);
  assert.equal(r.doc.extra, 'keep-me');
  assert.equal(r.doc.entries['13886462332905'].serverInfoToken, TOKEN_B);
});

test('updateTokenInDoc：旧扁平映射同样就地更新；token 别名跟随刷新', () => {
  const fresh = makeToken({ serverId: 4402, uid: '14179309129759' });
  const raw = { 14179309129759: { token: TOKEN_A, name: '主号' } };
  const r = updateTokenInDoc(raw, fresh, 1000);
  assert.equal(r.changed, true);
  assert.equal(r.doc['14179309129759'].serverInfoToken, fresh);
  assert.equal(r.doc['14179309129759'].token, fresh);
  assert.equal(r.doc['14179309129759'].name, '主号');
});

test('updateTokenInDoc：未入库账号/同一 token/坏 token 均不写', () => {
  const same = updateTokenInDoc(
    { v: 2, entries: { 14179309129759: { serverInfoToken: TOKEN_A } } },
    TOKEN_A,
  );
  assert.equal(same.changed, false);
  assert.equal(same.doc, null);

  const missing = updateTokenInDoc(
    { v: 2, entries: {} },
    makeToken({ serverId: 4402, uid: '14179309129759' }),
  );
  assert.equal(missing.changed, false);
  assert.equal(missing.uid, '14179309129759');

  assert.equal(updateTokenInDoc({ v: 2, entries: {} }, 'not-a-token').changed, false);
  assert.equal(updateTokenInDoc(null, TOKEN_A).changed, false);
});
