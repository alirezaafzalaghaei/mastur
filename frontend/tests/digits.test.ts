import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDigits } from '../src/core/utils.ts';

describe('digit normalization', () => {
  it('converts Persian and Arabic-Indic digits to ASCII', () => {
    assert.equal(normalizeDigits('۰۱۲۳۴۵۶۷۸۹'), '0123456789');
    assert.equal(normalizeDigits('٠١٢٣٤٥٦٧٨٩'), '0123456789');
  });

  it('converts other Unicode decimal digits and drops non-digits', () => {
    assert.equal(normalizeDigits('१२३'), '123');
    assert.equal(normalizeDigits('１２３'), '123');
    assert.equal(normalizeDigits('abc۱۲3!'), '123');
  });

  it('leaves ASCII digits unchanged', () => {
    assert.equal(normalizeDigits('0123456789'), '0123456789');
  });
});
