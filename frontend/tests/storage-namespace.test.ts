import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

class MemoryStorage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  getItem(k: string) {
    return this.map.has(k) ? this.map.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, String(v));
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  key(i: number) {
    return Array.from(this.map.keys())[i] ?? null;
  }
}

const mockStorage = new MemoryStorage();

Object.defineProperty(globalThis, 'localStorage', {
  value: mockStorage,
  configurable: true,
});
Object.defineProperty(globalThis, 'window', {
  value: { MASTUR_CONFIG: { storagePrefix: 'mastur:/app1:' } },
  configurable: true,
});

const storage = await import('../src/core/storage.ts');

describe('path-namespaced storage', () => {
  it('derives instance, local storage prefix, and IndexedDB name from the install path', () => {
    assert.equal(storage.STORAGE_INSTANCE, '/app1');
    assert.equal(storage.STORAGE_PREFIX, 'mastur:/app1:');
    assert.equal(storage.STORAGE_DB_NAME, 'mastur_db:/app1');
  });

  it('writes new values only under the install-path prefix', () => {
    storage.writeString('new_key', 'value');
    assert.equal(mockStorage.getItem('mastur:/app1:new_key'), 'value');
    assert.equal(mockStorage.getItem('new_key'), null);
  });

  it('scopes keys per install path and ignores unprefixed storage', () => {
    mockStorage.setItem('new_key', 'unprefixed');
    assert.equal(storage.readString('new_key'), 'value');
    assert.equal(mockStorage.getItem('mastur:/app1:new_key'), 'value');
  });
});
