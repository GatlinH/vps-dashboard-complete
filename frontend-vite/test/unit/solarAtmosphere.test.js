import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { SolarSystem } from '../../src/components/SolarSystem.js';

describe('planet atmospheres', () => {
  it('builds distinct, tracked Earth and Venus shaders using the live sun position', () => {
    const host = {
      isMobile: false,
      sunLight: { position: new THREE.Vector3(1, 2, 3) },
      _track: vi.fn(),
    };
    for (const type of ['Earth', 'Venus']) {
      const planet = new THREE.Mesh(new THREE.SphereGeometry(1));
      SolarSystem.prototype._buildAtmosphere.call(host, planet, type);
      expect(planet.children).toHaveLength(1);
      const shell = planet.children[0];
      expect(shell.material.isShaderMaterial).toBe(true);
      expect(shell.name).toBe(`PlanetAtmosphere${type}`);
      expect(shell.material.uniforms.uSunWorld.value).toBe(host.sunLight.position);
      const tint = shell.material.uniforms.uTint.value;
      expect(tint).toBeInstanceOf(THREE.Color);
      expect(type === 'Earth' ? tint.b > tint.r : tint.r > tint.b).toBe(true);
      expect(shell.material.side).toBe(THREE.BackSide);
      expect(shell.material.depthWrite).toBe(false);
      expect(shell.parent).toBe(planet);
      expect(host._track).toHaveBeenCalledWith(shell.geometry, shell.material);
    }
  });

  it('keeps mobile atmospheres Earth-only', () => {
    const host = {
      isMobile: true,
      sunLight: { position: new THREE.Vector3(1, 2, 3) },
      _track: vi.fn(),
    };
    for (const type of ['Earth', 'Venus']) {
      const planet = new THREE.Mesh(new THREE.SphereGeometry(1));
      SolarSystem.prototype._buildAtmosphere.call(host, planet, type);
      expect(planet.children).toHaveLength(type === 'Earth' ? 1 : 0);
    }
  });
});
