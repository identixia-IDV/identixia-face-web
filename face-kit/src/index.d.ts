export type JSON = Record<string, any>;
export type Variant = "simd-mt" | "simd" | "mt" | "scalar";

export interface FaceEngineOptions {
  modelsUrl?: string;
  modelFiles?: string[];
  grant?: string | JSON;
  grantUrl?: string;
  license?: string;
  licenseUrl?: string;
  wasmUrl?: string;
  variant?: Variant | "auto";
  threads?: number;
  cacheName?: string | null;
  operations?: string[];
  /** The encrypted IndexedDB gallery for gallery operations; `false` turns it off. */
  gallery?: boolean | JSON;
  onProgress?: (progress: { loaded: number; total: number; file: string }) => void;
}

export declare class FaceError extends Error {
  code: string | null;
  response: JSON | null;
}

export declare class FaceEngine {
  static create(options?: FaceEngineOptions): Promise<FaceEngine>;
  static forgetLicense(): void;
  readonly variant: Variant;
  readonly ready: Promise<FaceEngine>;
  info: { abi: number; pipelines: string[]; activated: number | null; files: number };
  has(operation: string): boolean;
  raw(request: JSON): Promise<JSON>;
  call(operation: string, body?: JSON): Promise<JSON>;
  machineCode(): Promise<string>;
  licenseStatus(): Promise<JSON>;
  activate(license: string): Promise<JSON>;
  terminate(): void;
}

export interface Frame { blob: Blob; bytes: Uint8Array; width: number; height: number }
export interface FaceBox { x: number; y: number; width: number; height: number }

export declare class FaceTracker {
  constructor(engine: FaceEngine, options?: { attributes?: string[]; maxMissedFrames?: number });
  start(): Promise<void>;
  submit(frame: Frame): Promise<{ trackId: string; box: FaceBox; bestShot: number | null; face: JSON }[]>;
  finish(): Promise<void>;
}

export declare class BestShotCapture {
  constructor(engine: FaceEngine, options?: { quality?: number; seconds?: number; maxAngle?: number; minFaceFraction?: number });
  hint: string;
  progress: number;
  best: { frame: Frame; box: FaceBox; score: number } | null;
  start(): Promise<void>;
  submit(frame: Frame): Promise<boolean>;
  cancel(): Promise<void>;
}

/** `simd` where WebAssembly SIMD runs, else `scalar`; the threaded builds are opt-in. */
export declare function detectVariant(): Variant;
/** True when the page is cross-origin isolated, so the threaded builds can run. */
export declare function canUseThreads(): boolean;
export declare function failed(response: JSON): boolean;
export declare function facesOf(response: JSON): JSON[];
export declare function scoreOf(value: unknown): number | null;
export declare function imageOf(source: Blob | ArrayBuffer | ArrayBufferView | CanvasImageSource, quality?: number): Promise<{ bytes: Uint8Array }>;
export declare function encodeFrame(source: CanvasImageSource, box?: FaceBox | null, margin?: number, maxSide?: number, quality?: number): Promise<Frame>;
