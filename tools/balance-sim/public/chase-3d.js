// Live 3D Mode 7 Chase Camera View for the Balance Simulator.
// Reuses public/src/mode7-webgl.js (with 2D Mode7Renderer fallback) and vehicle sprite sheets.

import { SCREEN_W, SCREEN_H, MODE7 } from '/shared/config.js';
import { WebGLMode7Renderer } from '/shared/mode7-webgl.js';
import { Mode7Renderer } from '/shared/mode7.js';
import { weatherMapCanvas } from './sim-engine.js';
import {
  createBoulderSpriteSheet,
  createTreeSpriteSheet,
  createGrassTuftSpriteSheet,
  applyCustomLivery,
} from '/shared/assets.js';

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load ${url}`));
    img.src = url;
  });
}

function hexToRgb(hex) {
  const clean = String(hex || '#38bdf8').replace('#', '');
  const full = clean.length === 3
    ? clean.split('').map((c) => c + c).join('')
    : clean.padEnd(6, '0');
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export class ChaseView3D {
  constructor(canvas) {
    this.canvas = canvas;
    this.canvas.width = SCREEN_W;
    this.canvas.height = SCREEN_H;

    this.camera = {
      x: 512,
      y: 512,
      z: 30,
      angle: 0,
      pitchY: 0,
      rumbleY: 0,
      focalLength: MODE7.focalLength,
      speedLineTilt: 0,
      playerNum: 1,
    };

    this.assets = {
      trackMap: null,
      trackHeight: null,
      suvSheetImg: null,
      bodyBaseSheets: null,
      suvSheets: new Map(),
      boulderSheet: createBoulderSpriteSheet(),
      treeSheet: createTreeSpriteSheet(),
      grassTuftSheet: createGrassTuftSpriteSheet(),
    };

    this._liveryKeyByVehicle = new Map();
    this.renderer = null;
    this._initRenderer();
    this._loadVehicleSprites();
  }

  _initRenderer() {
    try {
      this.renderer = new WebGLMode7Renderer(this.canvas, this.assets, null);
    } catch {
      this.renderer = new Mode7Renderer(this.canvas, this.assets, null);
    }
  }

  async _loadVehicleSprites() {
    try {
      const [carImg, suvImg, cherokeeImg, truckImg, minivanImg] = await Promise.all([
        loadImage('/game-assets/car-sprites.png'),
        loadImage('/game-assets/suv-sprites.png'),
        loadImage('/game-assets/cherokee-sprites.png'),
        loadImage('/game-assets/truck-sprites.png'),
        loadImage('/game-assets/minivan-sprites.png').catch(() => null),
      ]);
      this.assets.suvSheetImg = suvImg;
      this.assets.bodyBaseSheets = {
        car: carImg,
        suv: suvImg,
        cherokee: cherokeeImg,
        truck: truckImg,
        ...(minivanImg ? { minivan: minivanImg } : {}),
      };
      this._liveryKeyByVehicle.clear();
    } catch (err) {
      console.warn('3D ChaseView failed to load vehicle sprites:', err);
    }
  }

  syncMap(mapBundle, track, weather = 'clear') {
    if (!mapBundle) return;
    const src = weatherMapCanvas(mapBundle, weather);
    const w = src.width;
    const h = src.height;

    // Ensure canvas source for fast WebGL texture upload + pixel fallback for 2D Mode7Renderer
    let canvas = src;
    if (!(src instanceof HTMLCanvasElement)) {
      canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      canvas.getContext('2d').drawImage(src, 0, 0);
    }
    const data = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;

    this.assets.trackMap = { width: w, height: h, data, canvas };
    this.assets.trackHeight = mapBundle.heightObj;

    if (this.renderer && typeof this.renderer.setMapAssets === 'function') {
      this.renderer.setMapAssets(this.assets, track ? track.waterLevelMap : null);
    } else if (this.renderer) {
      this.renderer.assets = this.assets;
    }
  }

  _ensureLiveries(simCars) {
    if (!this.assets.suvSheetImg) return;
    for (const sc of simCars) {
      const vid = sc.racer.vehicleId;
      const body = sc.racer.body || 'suv';
      const color = sc.entry.color || '#38bdf8';
      const key = `${body}:${color}`;
      if (this._liveryKeyByVehicle.get(vid) !== key) {
        applyCustomLivery(this.assets, vid, hexToRgb(color), body);
        this._liveryKeyByVehicle.set(vid, key);
      }
    }
  }

  snapToRacer(racer, track) {
    if (!racer) return;
    this.camera.angle = racer.heading || 0;
    this.camera.focalLength = MODE7.focalLength;
    this.camera.x = racer.x - Math.cos(this.camera.angle) * MODE7.camBackDist;
    this.camera.y = racer.y - Math.sin(this.camera.angle) * MODE7.camBackDist;
    const groundZ = track ? track.getHeightAt(this.camera.x, this.camera.y) : (racer.z || 0);
    this.camera.z = Math.max(groundZ + 8, (racer.z || 0) + MODE7.camHeight);
    this.camera.pitchY = 0;
    this.camera.rumbleY = 0;
    this.camera.speedLineTilt = 0;
  }

  _updateCamera(racer, track, dt) {
    const cam = this.camera;
    let diff = (racer.heading || 0) - cam.angle;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    cam.angle += diff * Math.min(1, 9.5 * dt);

    const targetTilt = Math.max(-0.55, Math.min(0.55, (racer.visualYaw || 0) * 0.65 + diff * 0.85));
    cam.speedLineTilt = (cam.speedLineTilt || 0) + (targetTilt - (cam.speedLineTilt || 0)) * Math.min(1, 10 * dt);

    const isBoosting = racer.boostTimer > 0 || racer.manualBoosting;
    const targetFocal = isBoosting ? MODE7.focalLength * 0.90 : MODE7.focalLength;
    cam.focalLength += (targetFocal - cam.focalLength) * Math.min(1, 7 * dt);

    const backDist = MODE7.camBackDist + (isBoosting ? 2.5 : 0);
    cam.x = racer.x - Math.cos(cam.angle) * backDist;
    cam.y = racer.y - Math.sin(cam.angle) * backDist;

    const camGroundZ = track ? track.getHeightAt(cam.x, cam.y) : (racer.z || 0);
    const targetCamZ = Math.max(camGroundZ + 8, (racer.z || 0) + MODE7.camHeight + (racer.airborne ? 3 : 0));
    cam.z += (targetCamZ - cam.z) * Math.min(1, 10 * dt);

    const targetPitchY = racer.airborne ? Math.max(-14, Math.min(16, -(racer.vz || 0) * 0.25)) : 0;
    cam.pitchY += (targetPitchY - cam.pitchY) * Math.min(1, 6 * dt);

    if ((racer.rumble || 0) <= 0.05) {
      cam.rumbleY = 0;
    } else {
      const isHeavyHit = racer.rumble >= 2.5;
      const shakeAmplitude = isHeavyHit ? 2.4 : 1.05;
      cam.rumbleY = (Math.random() - 0.5) * racer.rumble * shakeAmplitude;
    }
  }

  render(chasedSimCar, allSimCars, track, weather, particles, dt) {
    if (!this.renderer || !this.assets.trackMap || !this.assets.trackHeight || !chasedSimCar) return;
    this._ensureLiveries(allSimCars);
    this._updateCamera(chasedSimCar.racer, track, dt);

    const racers = allSimCars.map((sc) => sc.racer);
    const isRain = weather === 'rain' || weather === 'storm';
    this.renderer.render(this.camera, racers, particles || [], null, {
      weather,
      isRain,
      boulders: chasedSimCar.boulders || [],
      scenery: track ? track.scenery : null,
      waterLevelMap: track ? track.waterLevelMap : null,
    });
  }
}
