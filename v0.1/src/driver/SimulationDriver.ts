import type { InspectorData, PlayerCommand, RenderSnapshot } from '../types/world';

/**
 * 统一仿真驱动抽象接口
 * v0.1 由 MockDriver 实现；v0.2 替换为 Web Worker 驱动，主线程渲染与 UI 消费方式保持一致。
 */
export interface SimulationDriver {
  start(): void;
  dispose(): void;
  getSnapshot(): RenderSnapshot;
  subscribe(listener: (snapshot: RenderSnapshot) => void): () => void;
  dispatch(command: PlayerCommand): void;
  getInspectorData(kind: InspectorData['kind'], id: string): InspectorData | null;
}
