/**
 * Sky, lighting, fog, stars and rain. Weather is both a visual and a physical
 * preset: the same WeatherProfile supplies adhesion to the simulation and
 * visibility to the renderer.
 */

import * as THREE from 'three';
import type { TimeOfDay, WeatherProfile } from '../sim/types';
import { clamp } from '../sim/mathx';

export type Quality = 'low' | 'medium' | 'high';

interface Palette {
  skyTop: number;
  skyHorizon: number;
  sunColour: number;
  sunIntensity: number;
  ambientColour: number;
  ambientIntensity: number;
  fogColour: number;
  fogDensity: number;
  sunDir: THREE.Vector3;
  stars: boolean;
}

const PALETTES: Record<string, Palette> = {
  'clear-day': {
    skyTop: 0x4e7f9e,
    skyHorizon: 0xc8d4cf,
    sunColour: 0xfff1d6,
    sunIntensity: 1.15,
    ambientColour: 0xbcd0d6,
    ambientIntensity: 0.62,
    fogColour: 0xb9c7c3,
    fogDensity: 0.00016,
    sunDir: new THREE.Vector3(0.38, 0.62, 0.68).normalize(),
    stars: false,
  },
  'overcast-day': {
    skyTop: 0x4b5962,
    skyHorizon: 0x939d9c,
    sunColour: 0xdde6e4,
    sunIntensity: 0.42,
    ambientColour: 0x9fb0b2,
    ambientIntensity: 0.72,
    fogColour: 0x8e9a98,
    fogDensity: 0.00032,
    sunDir: new THREE.Vector3(0.3, 0.7, 0.5).normalize(),
    stars: false,
  },
  'dusk': {
    skyTop: 0x243348,
    skyHorizon: 0xd39a63,
    sunColour: 0xffbe83,
    sunIntensity: 0.6,
    ambientColour: 0x6e7c8a,
    ambientIntensity: 0.42,
    fogColour: 0x8d8578,
    fogDensity: 0.00028,
    sunDir: new THREE.Vector3(-0.7, 0.16, 0.4).normalize(),
    stars: false,
  },
  'night': {
    skyTop: 0x050a12,
    skyHorizon: 0x0f1a22,
    sunColour: 0x8fa9c6,
    sunIntensity: 0.09,
    ambientColour: 0x26333f,
    ambientIntensity: 0.14,
    fogColour: 0x0a1116,
    fogDensity: 0.00042,
    sunDir: new THREE.Vector3(-0.4, 0.5, 0.7).normalize(),
    stars: true,
  },
};

const SKY_VERT = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_FRAG = /* glsl */ `
  uniform vec3 topColor;
  uniform vec3 horizonColor;
  uniform vec3 sunDirection;
  uniform vec3 sunColor;
  uniform float sunIntensity;
  varying vec3 vDir;
  void main() {
    float h = clamp(vDir.y * 0.5 + 0.5, 0.0, 1.0);
    float mixAmt = pow(clamp(vDir.y, 0.0, 1.0), 0.55);
    vec3 col = mix(horizonColor, topColor, mixAmt);
    // Low sun glow.
    float sun = max(dot(normalize(vDir), sunDirection), 0.0);
    col += sunColor * pow(sun, 220.0) * 1.6 * sunIntensity;
    col += sunColor * pow(sun, 8.0) * 0.09 * sunIntensity;
    // Slight desaturation at the horizon.
    col = mix(col, horizonColor, smoothstep(0.12, -0.12, vDir.y) * 0.55);
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
  }
`;

export class Environment {
  readonly scene: THREE.Scene;
  private readonly sky: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  private readonly sun: THREE.DirectionalLight;
  private readonly ambient: THREE.HemisphereLight;
  private readonly stars: THREE.Points;
  private readonly rain: THREE.LineSegments;
  private readonly rainPositions: Float32Array;
  private readonly rainSpeeds: Float32Array;
  private rainVisible = false;
  private quality: Quality = 'medium';
  private timeOfDay: TimeOfDay = 'day';
  private weatherId = 'clear';

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    scene.background = new THREE.Color(0x101715);

    this.sky = new THREE.Mesh(
      new THREE.SphereGeometry(14_000, 32, 16),
      new THREE.ShaderMaterial({
        uniforms: {
          topColor: { value: new THREE.Color(0x4e7f9e) },
          horizonColor: { value: new THREE.Color(0xc8d4cf) },
          sunDirection: { value: new THREE.Vector3(0.4, 0.6, 0.6) },
          sunColor: { value: new THREE.Color(0xfff1d6) },
          sunIntensity: { value: 1 },
        },
        vertexShader: SKY_VERT,
        fragmentShader: SKY_FRAG,
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
      }),
    );
    this.sky.frustumCulled = false;
    scene.add(this.sky);

    this.sun = new THREE.DirectionalLight(0xfff1d6, 1.1);
    this.sun.position.set(120, 220, 180);
    scene.add(this.sun);
    this.sun.target.position.set(0, 0, 0);
    scene.add(this.sun.target);

    this.ambient = new THREE.HemisphereLight(0xbcd0d6, 0x3a3a2e, 0.62);
    scene.add(this.ambient);

    const starCount = 1400;
    const starPos = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(1 - Math.random() * 0.9);
      const r = 11_000;
      starPos[i * 3] = Math.sin(phi) * Math.cos(theta) * r;
      starPos[i * 3 + 1] = Math.cos(phi) * r;
      starPos[i * 3 + 2] = Math.sin(phi) * Math.sin(theta) * r;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    this.stars = new THREE.Points(
      starGeo,
      new THREE.PointsMaterial({ color: 0xdce8f2, size: 1.7, sizeAttenuation: false, transparent: true, opacity: 0.9, fog: false }),
    );
    this.stars.frustumCulled = false;
    this.stars.visible = false;
    scene.add(this.stars);

    const drops = 900;
    this.rainPositions = new Float32Array(drops * 6);
    this.rainSpeeds = new Float32Array(drops);
    for (let i = 0; i < drops; i++) {
      this.resetDrop(i, true);
    }
    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute('position', new THREE.BufferAttribute(this.rainPositions, 3));
    this.rain = new THREE.LineSegments(
      rainGeo,
      new THREE.LineBasicMaterial({ color: 0xa9c3cf, transparent: true, opacity: 0.34 }),
    );
    this.rain.frustumCulled = false;
    this.rain.visible = false;
    scene.add(this.rain);
  }

  initialise(weather: WeatherProfile, timeOfDay: TimeOfDay, quality: Quality): void {
    this.quality = quality;
    this.timeOfDay = timeOfDay;
    this.weatherId = weather.id;
    const night = timeOfDay === 'night';
    let key = 'clear-day';
    if (weather.id === 'rain' || weather.id === 'fog') key = 'overcast-day';
    if (weather.id === 'night') key = 'night';
    if (night) key = 'night';
    else if (timeOfDay === 'dusk') key = 'dusk';
    const palette = PALETTES[key];
    this.apply(palette, weather);
    this.rainVisible = weather.rainIntensity > 0 && this.quality !== 'low';
    this.rain.visible = this.rainVisible;
    this.stars.visible = palette.stars && this.quality !== 'low';
    if (this.quality === 'low') {
      (this.rain.geometry.getAttribute('position') as THREE.BufferAttribute).setUsage(THREE.StaticDrawUsage);
    }
  }

  private apply(palette: Palette, weather: WeatherProfile): void {
    const uniforms = this.sky.material.uniforms;
    uniforms.topColor.value.setHex(palette.skyTop);
    uniforms.horizonColor.value.setHex(palette.skyHorizon);
    uniforms.sunDirection.value.copy(palette.sunDir);
    uniforms.sunColor.value.setHex(palette.sunColour);
    uniforms.sunIntensity.value = palette.sunIntensity;
    this.sun.color.setHex(palette.sunColour);
    this.sun.intensity = palette.sunIntensity;
    this.sun.position.copy(palette.sunDir).multiplyScalar(400);
    this.ambient.color.setHex(palette.ambientColour);
    this.ambient.groundColor.setHex(0x3a3a2e);
    this.ambient.intensity = palette.ambientIntensity;
    const visibilityM = clamp(weather.visibilityM, 120, 6000);
    const density = palette.fogDensity + 2.6 / visibilityM;
    this.scene.fog = new THREE.FogExp2(palette.fogColour, density);
    this.scene.background = new THREE.Color(palette.fogColour);
    if (this.rain.visible) {
      const mat = this.rain.material as THREE.LineBasicMaterial;
      mat.opacity = 0.34 * Math.max(0.2, weather.rainIntensity);
    }
  }

  private resetDrop(index: number, randomY: boolean): void {
    const i = index * 6;
    const x = (Math.random() - 0.5) * 70;
    const y = randomY ? Math.random() * 40 : 38 + Math.random() * 6;
    const z = (Math.random() - 0.5) * 70;
    const length = 0.55 + Math.random() * 0.5;
    this.rainPositions[i] = x;
    this.rainPositions[i + 1] = y;
    this.rainPositions[i + 2] = z;
    this.rainPositions[i + 3] = x + 0.16;
    this.rainPositions[i + 4] = y + length;
    this.rainPositions[i + 5] = z;
    this.rainSpeeds[index] = 17 + Math.random() * 9;
  }

  update(camera: THREE.Camera, dtS: number, inTunnel: boolean): void {
    this.sky.position.copy(camera.position);
    this.stars.position.copy(camera.position);
    if (!this.rainVisible) return;
    this.rain.visible = !inTunnel;
    if (inTunnel) return;
    this.rain.position.set(
      Math.round(camera.position.x / 20) * 20,
      0,
      Math.round(camera.position.z / 20) * 20,
    );
    const positions = this.rainPositions;
    for (let i = 0; i < this.rainSpeeds.length; i++) {
      const speed = this.rainSpeeds[i];
      const j = i * 6;
      let y = positions[j + 1] - speed * dtS;
      if (y < -2) {
        this.resetDrop(i, false);
        continue;
      }
      const len = positions[j + 4] - positions[j + 1];
      positions[j + 1] = y;
      positions[j + 4] = y + len;
    }
    (this.rain.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }

  setQuality(quality: Quality, weather: WeatherProfile): void {
    if (this.quality === quality) return;
    this.initialise(weather, this.timeOfDay, quality);
  }

  get isNight(): boolean {
    return this.timeOfDay === 'night';
  }

  get isWet(): boolean {
    return this.weatherId === 'rain';
  }
}
