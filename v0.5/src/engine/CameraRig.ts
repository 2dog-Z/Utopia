import * as THREE from 'three';
import { BALANCE } from '../config/balance';
import type { ViewMode } from '../types/world';

/**
 * 单一小 FOV（24°）长焦移轴相机控制器
 * - 2D 俯视近乎零透视畸变
 * - 2.5D 倾斜呈现建筑沙盘微缩质感
 * - 支持键鼠拖拽、滚轮/触控板捏合缩放、右键/Alt旋转、WASD/QE 及飞行定位
 */
export class CameraRig {
  public readonly camera: THREE.PerspectiveCamera;
  private domElement: HTMLElement;

  private target = new THREE.Vector3(0, 0, 0);
  private desiredTarget = new THREE.Vector3(0, 0, 0);

  private distance: number = BALANCE.camera.defaultDistance;
  private desiredDistance: number = BALANCE.camera.defaultDistance;

  private pitch: number = BALANCE.camera.pitch3D;
  private desiredPitch: number = BALANCE.camera.pitch3D;

  private azimuth = -0.35;
  private desiredAzimuth = -0.35;

  private extrudeFactor = 1.0;
  private desiredExtrude = 1.0;
  private currentMapSize = 64;
  private panLimit = 26;
  private maxDistance: number = BALANCE.camera.maxDistance;

  private isPanning = false;
  private isRotating = false;
  private leftDragLocked = false;
  private lastPointer = { x: 0, y: 0 };
  private pointerDownPos = { x: 0, y: 0 };
  private keys = new Set<string>();

  private onClickCallback?: (ndcX: number, ndcY: number) => void;
  private onAzimuthChange?: (deg: number) => void;

  constructor(domElement: HTMLElement, aspect: number) {
    this.domElement = domElement;
    this.camera = new THREE.PerspectiveCamera(BALANCE.camera.fov, aspect, 1, 500);
    this.updateCameraTransform();
    this.bindEvents();
  }

  public setLeftDragLocked(locked: boolean): void {
    this.leftDragLocked = locked;
    if (locked) this.isPanning = false;
  }

  public setOnClick(cb: (ndcX: number, ndcY: number) => void): void {
    this.onClickCallback = cb;
  }

  public setOnAzimuthChange(cb: (deg: number) => void): void {
    this.onAzimuthChange = cb;
  }

  public setViewMode(mode: ViewMode): void {
    if (mode === '2d') {
      this.desiredPitch = BALANCE.camera.pitch2D;
      this.desiredExtrude = 0.04;
      this.desiredAzimuth = 0;
    } else {
      this.desiredPitch = BALANCE.camera.pitch3D;
      this.desiredExtrude = 1.0;
      if (Math.abs(this.desiredAzimuth) < 0.01) {
        this.desiredAzimuth = -0.35; // 优雅微斜角，更有建筑沙盘层次感
      }
    }
  }

  public resetNorth(): void {
    this.desiredAzimuth = 0;
  }

  public zoomIn(): void {
    this.desiredDistance = Math.max(
      BALANCE.camera.minDistance,
      this.desiredDistance * 0.72,
    );
  }

  public zoomOut(): void {
    this.desiredDistance = Math.min(
      this.maxDistance,
      this.desiredDistance * 1.38,
    );
  }

  public setMapSize(mapSize: number): void {
    if (mapSize === this.currentMapSize) return;
    const expanded = mapSize > this.currentMapSize;
    this.currentMapSize = mapSize;
    this.panLimit = Math.max(26, mapSize * 0.45);
    this.maxDistance = Math.max(BALANCE.camera.maxDistance, mapSize * 1.95);
    this.camera.far = Math.max(500, mapSize * 5.2);
    this.camera.updateProjectionMatrix();
    if (expanded) {
      // 扩图时平滑拉远镜头一档，让玩家一眼俯瞰新展开的平原与西海离岸岛屿
      this.desiredDistance = Math.min(this.maxDistance, Math.max(this.desiredDistance, mapSize * 1.12));
    }
  }

  public flyTo(x: number, z: number, distance = 46): void {
    this.desiredTarget.set(x, 0, z);
    this.desiredDistance = Math.max(BALANCE.camera.minDistance, Math.min(this.maxDistance, distance));
  }

  public getExtrudeFactor(): number {
    return this.extrudeFactor;
  }

  public resize(width: number, height: number): void {
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
  }

  public update(dt: number): void {
    const smooth = 1 - Math.exp(-7.5 * dt);

    // 键盘平移/旋转
    const panSpeed = this.distance * 0.45 * dt;
    const forwardX = -Math.sin(this.azimuth);
    const forwardZ = -Math.cos(this.azimuth);
    const rightX = Math.cos(this.azimuth);
    const rightZ = -Math.sin(this.azimuth);

    if (this.keys.has('w') || this.keys.has('arrowup')) {
      this.desiredTarget.x += forwardX * panSpeed;
      this.desiredTarget.z += forwardZ * panSpeed;
    }
    if (this.keys.has('s') || this.keys.has('arrowdown')) {
      this.desiredTarget.x -= forwardX * panSpeed;
      this.desiredTarget.z -= forwardZ * panSpeed;
    }
    if (this.keys.has('a') || this.keys.has('arrowleft')) {
      this.desiredTarget.x -= rightX * panSpeed;
      this.desiredTarget.z -= rightZ * panSpeed;
    }
    if (this.keys.has('d') || this.keys.has('arrowright')) {
      this.desiredTarget.x += rightX * panSpeed;
      this.desiredTarget.z += rightZ * panSpeed;
    }
    if (this.keys.has('q')) this.desiredAzimuth -= 1.4 * dt;
    if (this.keys.has('e')) this.desiredAzimuth += 1.4 * dt;

    // 限制地图平移边界（随四级扩图动态放大）
    this.desiredTarget.x = Math.max(-this.panLimit, Math.min(this.panLimit, this.desiredTarget.x));
    this.desiredTarget.z = Math.max(-this.panLimit, Math.min(this.panLimit, this.desiredTarget.z));

    this.target.lerp(this.desiredTarget, smooth);
    this.distance += (this.desiredDistance - this.distance) * smooth;
    this.pitch += (this.desiredPitch - this.pitch) * smooth;
    this.azimuth += (this.desiredAzimuth - this.azimuth) * smooth;
    this.extrudeFactor += (this.desiredExtrude - this.extrudeFactor) * smooth;

    this.updateCameraTransform();
    if (this.onAzimuthChange) {
      this.onAzimuthChange((this.azimuth * 180) / Math.PI);
    }
  }

  private updateCameraTransform(): void {
    const horizDist = this.distance * Math.sin(this.pitch);
    const y = this.distance * Math.cos(this.pitch);
    const x = this.target.x + horizDist * Math.sin(this.azimuth);
    const z = this.target.z + horizDist * Math.cos(this.azimuth);

    this.camera.position.set(x, y, z);
    this.camera.lookAt(this.target);
  }

  private onPointerDown = (e: PointerEvent) => {
    this.lastPointer = { x: e.clientX, y: e.clientY };
    this.pointerDownPos = { x: e.clientX, y: e.clientY };
    if (e.button === 2 || (e.button === 0 && e.altKey)) {
      this.isRotating = true;
      this.domElement.setPointerCapture(e.pointerId);
    } else if (e.button === 1 || (e.button === 0 && !this.leftDragLocked)) {
      this.isPanning = true;
      this.domElement.setPointerCapture(e.pointerId);
    }
  };

  private onPointerMove = (e: PointerEvent) => {
    const dx = e.clientX - this.lastPointer.x;
    const dy = e.clientY - this.lastPointer.y;
    this.lastPointer = { x: e.clientX, y: e.clientY };

    if (this.isPanning) {
      const scale = this.distance * 0.00095;
      const cosA = Math.cos(this.azimuth);
      const sinA = Math.sin(this.azimuth);
      this.desiredTarget.x -= (dx * cosA + dy * sinA) * scale;
      this.desiredTarget.z -= (-dx * sinA + dy * cosA) * scale;
    } else if (this.isRotating) {
      this.desiredAzimuth -= dx * 0.006;
      if (this.desiredExtrude > 0.5) {
        this.desiredPitch = Math.max(0.28, Math.min(1.08, this.desiredPitch - dy * 0.004));
      }
    }
  };

  private onPointerUp = (e: PointerEvent) => {
    const dist = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);
    if (this.isPanning && dist < 5 && this.onClickCallback) {
      const rect = this.domElement.getBoundingClientRect();
      const ndcX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      const ndcY = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      this.onClickCallback(ndcX, ndcY);
    }
    this.isPanning = false;
    this.isRotating = false;
    if (this.domElement.hasPointerCapture(e.pointerId)) {
      this.domElement.releasePointerCapture(e.pointerId);
    }
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    // 按当前视距等比缩放（大幅提升 128/160 大地图缩放手感，拉近拉远同样轻快跟手）
    const clampedDelta = Math.max(-180, Math.min(180, e.deltaY));
    const sensitivity = e.ctrlKey ? 0.0055 : 0.0026;
    const mul = Math.exp(clampedDelta * sensitivity);
    this.desiredDistance = Math.max(
      BALANCE.camera.minDistance,
      Math.min(this.maxDistance, this.desiredDistance * mul),
    );
  };

  private onContextMenu = (e: MouseEvent) => e.preventDefault();
  private onKeyDown = (e: KeyboardEvent) => this.keys.add(e.key.toLowerCase());
  private onKeyUp = (e: KeyboardEvent) => this.keys.delete(e.key.toLowerCase());

  private bindEvents(): void {
    this.domElement.addEventListener('pointerdown', this.onPointerDown);
    this.domElement.addEventListener('pointermove', this.onPointerMove);
    this.domElement.addEventListener('pointerup', this.onPointerUp);
    this.domElement.addEventListener('wheel', this.onWheel, { passive: false });
    this.domElement.addEventListener('contextmenu', this.onContextMenu);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
  }

  public dispose(): void {
    this.domElement.removeEventListener('pointerdown', this.onPointerDown);
    this.domElement.removeEventListener('pointermove', this.onPointerMove);
    this.domElement.removeEventListener('pointerup', this.onPointerUp);
    this.domElement.removeEventListener('wheel', this.onWheel);
    this.domElement.removeEventListener('contextmenu', this.onContextMenu);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
  }
}
