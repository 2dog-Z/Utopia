import { loadAutoCity, saveAutoCity } from '../sim/storage';
import type {
  DistrictOverlapInfo,
  InspectorData,
  PlayerCommand,
  RenderSnapshot,
  SaveFileV1,
} from '../types/world';
import type { SimulationDriver } from './SimulationDriver';
import type { WorkerInMessage, WorkerOutMessage } from './sim.worker';

export class WorkerDriver implements SimulationDriver {
  private worker: Worker | null = null;
  private listeners = new Set<(snapshot: RenderSnapshot) => void>();
  private snapshot: RenderSnapshot | null = null;
  private cachedElevation: Float32Array | null = null;
  private cachedWater: Uint8Array | null = null;
  private reqCounter = 1;
  private pendingInspect = new Map<number, (d: InspectorData | null) => void>();
  private pendingOverlap = new Map<number, (info: DistrictOverlapInfo) => void>();
  private pendingSave = new Map<number, (save: SaveFileV1) => void>();

  start(): void {
    if (this.worker) return;
    this.worker = new Worker(new URL('./sim.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e: MessageEvent<WorkerOutMessage>) => {
      const msg = e.data;
      if (msg.type === 'SNAPSHOT') {
        let snap = msg.snapshot;
        if (snap.terrainStaticOmitted && this.cachedElevation && this.cachedWater) {
          snap = {
            ...snap,
            terrainStaticOmitted: false,
            terrain: {
              ...snap.terrain,
              elevation: this.cachedElevation,
              water: this.cachedWater,
            },
          };
        } else if (snap.terrain.elevation.length > 0 && snap.terrain.water.length > 0) {
          this.cachedElevation = snap.terrain.elevation;
          this.cachedWater = snap.terrain.water;
        }
        this.snapshot = snap;
        for (const fn of this.listeners) fn(snap);
      } else if (msg.type === 'INSPECT_RESULT') {
        this.pendingInspect.get(msg.reqId)?.(msg.data);
        this.pendingInspect.delete(msg.reqId);
      } else if (msg.type === 'OVERLAP_RESULT') {
        this.pendingOverlap.get(msg.reqId)?.(msg.info);
        this.pendingOverlap.delete(msg.reqId);
      } else if (msg.type === 'SAVE_RESULT') {
        this.pendingSave.get(msg.reqId)?.(msg.save);
        this.pendingSave.delete(msg.reqId);
      } else if (msg.type === 'AUTOSAVE') {
        void saveAutoCity(msg.save);
      }
    };

    // 尝试恢复本地 IndexedDB 静默存档；若无则以默认种子开局
    void loadAutoCity().then((saved) => {
      this.post({ type: 'INIT', seed: 20260401, save: saved ?? undefined });
    });
  }

  private post(msg: WorkerInMessage): void {
    this.worker?.postMessage(msg);
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.listeners.clear();
  }

  getSnapshot(): RenderSnapshot | null {
    return this.snapshot;
  }

  subscribe(listener: (snapshot: RenderSnapshot) => void): () => void {
    this.listeners.add(listener);
    if (this.snapshot) listener(this.snapshot);
    return () => this.listeners.delete(listener);
  }

  dispatch(command: PlayerCommand): void {
    this.post({ type: 'COMMAND', command });
  }

  requestInspector(kind: InspectorData['kind'], id: string): Promise<InspectorData | null> {
    return new Promise((resolve) => {
      const reqId = this.reqCounter++;
      this.pendingInspect.set(reqId, resolve);
      this.post({ type: 'INSPECT', reqId, kind, id });
    });
  }

  checkDistrictOverlap(cells: number[]): Promise<DistrictOverlapInfo> {
    return new Promise((resolve) => {
      const reqId = this.reqCounter++;
      this.pendingOverlap.set(reqId, resolve);
      this.post({ type: 'CHECK_OVERLAP', reqId, cells });
    });
  }

  requestExportSave(): Promise<SaveFileV1> {
    return new Promise((resolve) => {
      const reqId = this.reqCounter++;
      this.pendingSave.set(reqId, resolve);
      this.post({ type: 'EXPORT_SAVE', reqId });
    });
  }
}
