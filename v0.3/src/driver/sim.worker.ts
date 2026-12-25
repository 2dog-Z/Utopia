import { SimulationEngine } from '../sim/SimulationEngine';
import type {
  DistrictOverlapInfo,
  InspectorData,
  PlayerCommand,
  RenderSnapshot,
  SaveFileV1,
  SimSpeed,
} from '../types/world';

export type WorkerInMessage =
  | { type: 'INIT'; seed?: number; save?: SaveFileV1 }
  | { type: 'COMMAND'; command: PlayerCommand }
  | { type: 'INSPECT'; reqId: number; kind: InspectorData['kind']; id: string }
  | { type: 'CHECK_OVERLAP'; reqId: number; cells: number[] }
  | { type: 'EXPORT_SAVE'; reqId: number };

export type WorkerOutMessage =
  | { type: 'SNAPSHOT'; snapshot: RenderSnapshot }
  | { type: 'INSPECT_RESULT'; reqId: number; data: InspectorData | null }
  | { type: 'OVERLAP_RESULT'; reqId: number; info: DistrictOverlapInfo }
  | { type: 'SAVE_RESULT'; reqId: number; save: SaveFileV1 }
  | { type: 'AUTOSAVE'; save: SaveFileV1 };

let engine: SimulationEngine | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let currentSpeed: SimSpeed = 1;

function post(msg: WorkerOutMessage): void {
  self.postMessage(msg);
}

function restartTimer(): void {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
  if (currentSpeed === 0) return;
  const intervalMs = Math.max(220, Math.round(950 / currentSpeed));
  timer = setInterval(() => {
    if (!engine) return;
    engine.step();
    const snap = engine.getSnapshot();
    post({ type: 'SNAPSHOT', snapshot: snap });
    if (snap.tick > 0 && snap.tick % 12 === 0) {
      post({ type: 'AUTOSAVE', save: engine.exportSave() });
    }
  }, intervalMs);
}

self.onmessage = (e: MessageEvent<WorkerInMessage>) => {
  const msg = e.data;
  if (msg.type === 'INIT') {
    engine = new SimulationEngine(msg.seed ?? 20260401);
    if (msg.save) {
      engine.loadSave(msg.save, true);
    }
    post({ type: 'SNAPSHOT', snapshot: engine.getSnapshot() });
    restartTimer();
    return;
  }

  if (!engine) return;

  if (msg.type === 'COMMAND') {
    if (msg.command.type === 'SET_SPEED') {
      currentSpeed = msg.command.speed;
      engine.dispatch(msg.command);
      restartTimer();
      post({ type: 'SNAPSHOT', snapshot: engine.getSnapshot() });
      return;
    }
    engine.dispatch(msg.command);
    post({ type: 'SNAPSHOT', snapshot: engine.getSnapshot() });
    return;
  }

  if (msg.type === 'INSPECT') {
    const data = engine.getInspectorData(msg.kind, msg.id);
    post({ type: 'INSPECT_RESULT', reqId: msg.reqId, data });
    return;
  }

  if (msg.type === 'CHECK_OVERLAP') {
    const info = engine.checkDistrictOverlap(msg.cells);
    post({ type: 'OVERLAP_RESULT', reqId: msg.reqId, info });
    return;
  }

  if (msg.type === 'EXPORT_SAVE') {
    post({ type: 'SAVE_RESULT', reqId: msg.reqId, save: engine.exportSave() });
  }
};
