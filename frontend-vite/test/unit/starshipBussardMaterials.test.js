import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { applyShipMaterials } from '../../src/components/starship/ShipMaterials.js';

describe('Bussard material roles', () => {
  it('blackens only paired housings and keeps textured rotating domes red', () => {
    const ship = new THREE.Group();
    const geometry = new THREE.BoxGeometry();
    const armorSource = new THREE.MeshStandardMaterial({
      color: 0x345678,
      emissive: 0x102030,
      emissiveIntensity: 0.4,
      metalness: 0.25,
      roughness: 0.6,
      envMapIntensity: 0.7,
    });
    armorSource.name = 'armored_hull';
    const baseMap = new THREE.Texture();
    const emissiveMap = new THREE.Texture();
    const domeSource = new THREE.MeshStandardMaterial({
      color: 0xabcdef,
      emissive: 0x123456,
      emissiveIntensity: 5.6,
      map: baseMap,
      emissiveMap,
    });
    domeSource.name = 'Bussard_Dome_Mk_2';
    const rotors = ['left', 'right'].map((side, index) => {
      const parent = new THREE.Group();
      parent.name = `bussard_${side}`;
      parent.quaternion.setFromEuler(new THREE.Euler(0.2, 0.4, index + 0.3));
      const housing = new THREE.Mesh(geometry, armorSource);
      housing.name = `bussard_${side}_armored_hull_0`;
      const source = domeSource.clone();
      source.emissiveIntensity = index === 0 ? 5.6 : 1.2;
      const dome = new THREE.Mesh(geometry, source);
      dome.name = `bussard_${side}_Bussard_Dome_Mk_2_0`;
      dome.quaternion.setFromEuler(new THREE.Euler(0.3, index + 0.1, 0.5));
      parent.add(housing, dome);
      ship.add(parent);
      return {
        parent,
        housing,
        dome,
        source,
        parentQuaternion: parent.quaternion.clone(),
        domeQuaternion: dome.quaternion.clone(),
      };
    });
    const unrelatedArmor = new THREE.Mesh(geometry, armorSource);
    unrelatedArmor.name = 'secondary_hull_armored_hull_0';
    const impulseSource = new THREE.MeshStandardMaterial({
      color: 0x112233,
      emissive: 0x223344,
      emissiveIntensity: 6,
    });
    impulseSource.name = 'impulse_engines';
    const impulse = new THREE.Mesh(geometry, impulseSource);
    impulse.name = 'impulse_engines_0';
    ship.add(unrelatedArmor, impulse);

    applyShipMaterials({ ship });

    for (const rotor of rotors) {
      const housingMaterial = rotor.housing.material;
      expect(housingMaterial).not.toBe(armorSource);
      expect(housingMaterial.color.getHex()).toBe(0x000000);
      expect(housingMaterial.emissive.getHex()).toBe(0x000000);
      expect(housingMaterial.emissiveIntensity).toBe(0);
      expect(housingMaterial.roughness).toBe(0.9);
      expect(housingMaterial.metalness).toBe(0);
      expect(housingMaterial.envMapIntensity).toBe(0);
      expect(housingMaterial.userData.clonedFrom).toBe('armored_hull');
      const domeMaterial = rotor.dome.material;
      expect(domeMaterial).not.toBe(rotor.source);
      expect(domeMaterial.color.getHex()).toBe(0xff2639);
      expect(domeMaterial.emissive.getHex()).toBe(0xff1426);
      expect(domeMaterial.emissiveIntensity).toBe(Math.max(rotor.source.emissiveIntensity, 4.8));
      expect(domeMaterial.metalness).toBe(0.18);
      expect(domeMaterial.roughness).toBe(0.26);
      expect(domeMaterial.envMapIntensity).toBe(0.45);
      expect(domeMaterial.toneMapped).toBe(false);
      expect(domeMaterial.map).toBe(baseMap);
      expect(domeMaterial.emissiveMap).toBe(emissiveMap);
      expect(domeMaterial.userData.clonedFrom).toBe('Bussard_Dome_Mk_2');
      expect(rotor.dome.parent).toBe(rotor.parent);
      expect(rotor.housing.parent).toBe(rotor.parent);
      expect(rotor.parent.parent).toBe(ship);
      expect(rotor.parent.quaternion.equals(rotor.parentQuaternion)).toBe(true);
      expect(rotor.dome.quaternion.equals(rotor.domeQuaternion)).toBe(true);
      expect(rotor.source.color.getHex()).toBe(0xabcdef);
      expect(rotor.source.emissive.getHex()).toBe(0x123456);
      expect(rotor.source.map).toBe(baseMap);
      expect(rotor.source.emissiveMap).toBe(emissiveMap);
    }
    expect(rotors[0].housing.material).not.toBe(rotors[1].housing.material);
    expect(unrelatedArmor.material).not.toBe(armorSource);
    expect(unrelatedArmor.material.color.getHex()).toBe(0x345678);
    expect(unrelatedArmor.material.emissive.getHex()).toBe(0x102030);
    expect(unrelatedArmor.material.emissiveIntensity).toBe(0.4);
    expect(unrelatedArmor.material.metalness).toBe(0.88);
    expect(unrelatedArmor.material.roughness).toBe(0.32);
    expect(unrelatedArmor.material.envMapIntensity).toBe(1.3);
    expect(armorSource.color.getHex()).toBe(0x345678);
    expect(armorSource.emissive.getHex()).toBe(0x102030);
    expect(armorSource.emissiveIntensity).toBe(0.4);
    expect(armorSource.metalness).toBe(0.25);
    expect(armorSource.roughness).toBe(0.6);
    expect(armorSource.envMapIntensity).toBe(0.7);
    expect(impulse.material).not.toBe(impulseSource);
    expect(impulse.material.color.getHex()).toBe(0xff7628);
    expect(impulse.material.emissive.getHex()).toBe(0xff4b12);
    expect(impulse.material.emissiveIntensity).toBe(6);
    expect(impulse.material.metalness).toBe(0.18);
    expect(impulse.material.roughness).toBe(0.26);
    expect(impulse.material.envMapIntensity).toBe(0.45);
    expect(impulse.material.toneMapped).toBe(false);
    expect(impulseSource.color.getHex()).toBe(0x112233);
    expect(impulseSource.emissive.getHex()).toBe(0x223344);
  });
});
