// bridge 存储白名单：MAIN 只能碰本扩展自己的键，凭证库/自启账号表/升级缓存必须拒绝。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const P = await import('../../extension/src/core/storage-policy.js');

test('storage-policy：UID 命名空间与已登记的全局键放行', () => {
  assert.equal(P.isAllowedStorageKey('pocketcc.u123.pocketcc.config'), true);
  assert.equal(P.isAllowedStorageKey('pocketcc.u123.pocketcc.data'), true);
  assert.equal(P.isAllowedStorageKey('pocketcc.u123.some.slot'), true);
  assert.equal(P.isAllowedStorageKey('pocketcc.ui.iconPos'), true);
  assert.equal(P.isAllowedStorageKey('pocketcc.ui.welcomeHidden'), true);
  assert.equal(P.isAllowedStorageKey('pocketcc.netRecord.config'), true);
  assert.equal(P.isAllowedStorageKey('pocketcc.feat.allianceRally'), true);
});

test('storage-policy：凭证库、自启账号表、升级缓存与未知全局键拒绝', () => {
  assert.equal(P.isAllowedStorageKey('pocketcc.credentials'), false);
  assert.equal(P.isAllowedStorageKey('pocketcc.startup'), false);
  assert.equal(P.isAllowedStorageKey('pccupd:bundle'), false);
  assert.equal(P.isAllowedStorageKey('pccupd.dev:bundle'), false);
  assert.equal(P.isAllowedStorageKey('pocketcc.unknown'), false);
  assert.equal(P.isAllowedStorageKey('pocketcc.u123.'), false);
  assert.equal(P.isAllowedStorageKey(''), false);
  assert.equal(P.isAllowedStorageKey(null), false);
});
