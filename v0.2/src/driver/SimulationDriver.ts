import type {
  DistrictOverlapInfo,
  InspectorData,
  PlayerCommand,
  RenderSnapshot,
  SaveFileV1,
} from '../types/world';

export interface SimulationDriver {
  start(): void;
  dispose(): void;
  getSnapshot(): RenderSnapshot | null;
  subscribe(listener: (snapshot: RenderSnapshot) => void): () => void;
  dispatch(command: PlayerCommand): void;
  requestInspector(kind: InspectorData['kind'], id: string): Promise<InspectorData | null>;
  checkDistrictOverlap(cells: number[]): Promise<DistrictOverlapInfo>;
  requestExportSave(): Promise<SaveFileV1>;
}
