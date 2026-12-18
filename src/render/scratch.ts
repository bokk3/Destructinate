import * as THREE from 'three';

/**
 * Pre-allocated Three.js scratchpads to guarantee zero per-frame heap allocations
 * inside the hot simulation-sync and render loop.
 */
export const TMP_VEC3_A = new THREE.Vector3();
export const TMP_VEC3_B = new THREE.Vector3();
export const TMP_VEC3_C = new THREE.Vector3();
export const TMP_MAT4 = new THREE.Matrix4();
export const TMP_QUAT = new THREE.Quaternion();
export const TMP_EULER = new THREE.Euler();
export const TMP_COLOR = new THREE.Color();
