import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { shipMaterialMethods } from '../../src/components/starship/ShipMaterials.js';

const images = [
  { bufferView: 0, mimeType: 'image/webp' },
  { bufferView: 1, mimeType: 'image/png' },
  { mimeType: 'image/webp' },
];

function createFixture(textureDef, { existingMap = null, rejectWebp = false } = {}) {
  const bitmap = { width: 2, height: 2 };
  const decode = vi.fn(async (blob) => {
    if (rejectWebp && blob.type === 'image/webp') {
      throw new Error('WebP decode failed');
    }
    return bitmap;
  });
  vi.stubGlobal('createImageBitmap', decode);

  const material = new THREE.MeshStandardMaterial();
  material.name = 'embedded-hull';
  material.map = existingMap;
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
  mesh.name = 'embedded-hull';
  const ship = new THREE.Scene();
  ship.add(mesh);

  const getDependency = vi.fn(async (kind, index) => {
    expect(kind).toBe('bufferView');
    expect([0, 1]).toContain(index);
    return new Uint8Array([index, 1, 2, 3]).buffer;
  });
  const gltf = {
    scene: ship,
    parser: {
      getDependency,
      json: {
        images,
        textures: [{ ...textureDef, sampler: 0 }],
        samplers: [
          {
            wrapS: THREE.ClampToEdgeWrapping,
            wrapT: THREE.MirroredRepeatWrapping,
            magFilter: THREE.NearestFilter,
            minFilter: THREE.LinearFilter,
          },
        ],
        materials: [
          {
            name: material.name,
            pbrMetallicRoughness: { baseColorTexture: { index: 0 } },
          },
        ],
      },
    },
  };

  return {
    bitmap,
    decode,
    getDependency,
    material,
    run: () => shipMaterialMethods._rehydrateGltfTextures.call({ ship }, gltf),
  };
}

function expectBlobTypes(decode, types) {
  expect(decode).toHaveBeenCalledTimes(types.length);
  expect(
    decode.mock.calls.map(([blob]) => {
      expect(blob).toBeInstanceOf(Blob);
      expect(blob.size).toBe(4);
      return blob.type;
    }),
  ).toEqual(types);
}

function expectAttached(fixture, sourceIndex) {
  const { material, bitmap } = fixture;
  expect(material.map).toBeInstanceOf(THREE.Texture);
  expect(material.map.image).toBe(bitmap);
  expect(material.map.colorSpace).toBe(THREE.SRGBColorSpace);
  expect(material.map.flipY).toBe(false);
  expect(material.map.wrapS).toBe(THREE.ClampToEdgeWrapping);
  expect(material.map.wrapT).toBe(THREE.MirroredRepeatWrapping);
  expect(material.map.magFilter).toBe(THREE.NearestFilter);
  expect(material.map.minFilter).toBe(THREE.LinearFilter);
  expect(material.map.userData.sourceIndex).toBe(sourceIndex);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('embedded starship texture rehydration', () => {
  it('attaches extension-only WebP at source index zero', async () => {
    const fixture = createFixture({
      extensions: { EXT_texture_webp: { source: 0 } },
    });

    const result = await fixture.run();

    expectBlobTypes(fixture.decode, ['image/webp']);
    expect(fixture.getDependency).toHaveBeenCalledWith('bufferView', 0);
    expectAttached(fixture, 0);
    expect(result.attached).toBe(1);
  });

  it('preserves core-only PNG decoding and attachment', async () => {
    const fixture = createFixture({ source: 1 });

    await fixture.run();

    expectBlobTypes(fixture.decode, ['image/png']);
    expectAttached(fixture, 1);
  });

  it('prefers valid WebP over the core PNG fallback', async () => {
    const fixture = createFixture({
      source: 1,
      extensions: { EXT_texture_webp: { source: 0 } },
    });

    await fixture.run();

    expectBlobTypes(fixture.decode, ['image/webp']);
    expectAttached(fixture, 0);
  });

  it('does not replace a preexisting material map', async () => {
    const existingMap = new THREE.Texture();
    const fixture = createFixture(
      { extensions: { EXT_texture_webp: { source: 0 } } },
      { existingMap },
    );

    await fixture.run();

    expectBlobTypes(fixture.decode, ['image/webp']);
    expect(fixture.material.map).toBe(existingMap);
  });

  it.each([
    ['missing source', undefined],
    ['null source', null],
    ['negative source', -1],
    ['fractional source', 0.5],
    ['string source', '0'],
    ['out-of-range source', 99],
    ['image without embedded buffer', 2],
  ])('uses core PNG for an invalid extension: %s', async (_label, source) => {
    const fixture = createFixture({
      source: 1,
      extensions: { EXT_texture_webp: { source } },
    });

    await fixture.run();

    expectBlobTypes(fixture.decode, ['image/png']);
    expectAttached(fixture, 1);
  });

  it('falls back to core PNG after WebP decoding fails', async () => {
    const fixture = createFixture(
      {
        source: 1,
        extensions: { EXT_texture_webp: { source: 0 } },
      },
      { rejectWebp: true },
    );

    await fixture.run();

    expectBlobTypes(fixture.decode, ['image/webp', 'image/png']);
    expectAttached(fixture, 1);
  });

  it('leaves the material usable when no embedded source exists', async () => {
    const fixture = createFixture({
      extensions: { EXT_texture_webp: { source: 99 } },
    });

    const result = await fixture.run();

    expectBlobTypes(fixture.decode, []);
    expect(fixture.material.map).toBeNull();
    expect(result.attached).toBe(0);
  });
});
