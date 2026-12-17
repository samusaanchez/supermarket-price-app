const assert = require('node:assert/strict');
const { test } = require('node:test');
const { matchesImageType } = require('../src/services/receiptImageType');

function sampleIsoContainer(major, compatibility) {
  const data = Buffer.concat([Buffer.alloc(4), Buffer.from(`ftyp${major}`), Buffer.alloc(4), Buffer.from(compatibility)]);
  data.writeUInt32BE(data.length);
  return data;
}

test('image header validation accepts matching formats and distinguishes HEIF from AVIF', () => {
  const samples = {
    'image/jpeg': Buffer.from([0xff, 0xd8, 0xff]),
    'image/png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    'image/webp': Buffer.from('RIFFabcdWEBP'),
    'image/gif': Buffer.from('GIF89a'),
    'image/bmp': Buffer.from('BM123456789012'),
    'image/tiff': Buffer.from([0x49, 0x49, 0x2a, 0x00]),
    'image/heic': sampleIsoContainer('mif1', 'heic'),
    'image/heif': sampleIsoContainer('mif1', 'heic'),
    'image/avif': sampleIsoContainer('avif', 'mif1'),
  };
  for (const [mime, bytes] of Object.entries(samples)) {
    assert.equal(matchesImageType(bytes, mime), true, mime);
    assert.equal(matchesImageType(Buffer.from('text'), mime), false, mime);
  }
  assert.equal(matchesImageType(samples['image/avif'], 'image/heif'), false);
  assert.equal(matchesImageType(samples['image/png'], 'image/jpeg'), false);
  assert.equal(matchesImageType(Buffer.from('svg'), 'image/svg+xml'), false);
});
