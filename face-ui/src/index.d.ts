import type { FaceEngine, FaceBox, Frame } from "@identixia/face-kit";

export interface CaptureDetail { blob: Blob; face: Blob; frame: Frame; box: FaceBox; score: number }

export declare class IdentixiaFaceCapture extends HTMLElement {
  engine: FaceEngine | null;
  start(): Promise<void>;
  stop(): void;
}

declare global {
  interface HTMLElementTagNameMap { "identixia-face-capture": IdentixiaFaceCapture }
}
