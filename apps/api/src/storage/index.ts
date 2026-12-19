import type { Env } from "../env";
import { CountingStore } from "./counting";
import { LocalStore } from "./local";
import type { AudioStore } from "./store";

export function storeFor(env: Env): AudioStore {
  if (env.STORE === "local" && env.LOCAL_AUDIO) {
    return new CountingStore(new LocalStore(env.LOCAL_AUDIO), env.DB);
  }
  // The Oracle adapter arrives with the cloud milestone (M4).
  throw new Error(`no audio store configured for STORE=${env.STORE}`);
}
