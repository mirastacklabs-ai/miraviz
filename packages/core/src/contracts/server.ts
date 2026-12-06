// contracts §5.11: live server entry types.
import type { LiveSession } from "./pipeline.js";

export interface LiveServerOptions {
  session: LiveSession;
  port?: number;
  maxResponseBytes?: number;
  log?: (line: string) => void;
}
export interface LiveServer {
  url: string;
  port: number;
  close(): Promise<void>;
}
