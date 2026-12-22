import fs from "node:fs/promises";
import path from "node:path";
import { pcm16ToWav } from "./vad.js";

const LOOP_SECONDS = 8;

export function clampComfortDb(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return -38;
  return Math.max(-40, Math.min(-35, Math.round(n)));
}

/** Soft band-limited noise, quiet enough to sit under speech without sounding like static. */
export function buildComfortNoiseWav({ sampleRate = 16000, db = -38, seconds = LOOP_SECONDS } = {}) {
  const level = clampComfortDb(db);
  const amplitude = Math.round(32767 * Math.pow(10, level / 20));
  const samples = Math.max(1, Math.round(sampleRate * seconds));
  const pcm = Buffer.alloc(samples * 2);
  let lp = 0;
  let brown = 0;
  for (let i = 0; i < samples; i++) {
    const white = Math.random() * 2 - 1;
    brown = (brown + 0.02 * white) / 1.02;
    lp = lp * 0.86 + white * 0.14;
    const mixed = brown * 0.65 + lp * 0.35;
    const sample = Math.max(-32767, Math.min(32767, Math.round(mixed * amplitude * 3.2)));
    pcm.writeInt16LE(sample, i * 2);
  }
  return pcm16ToWav(pcm, sampleRate, 1);
}

export async function ensureComfortNoiseFile({ hostDir, fsDir, sampleRate = 16000, db = -38 }) {
  const level = clampComfortDb(db);
  const name = `comfort_${sampleRate}_${Math.abs(level)}db.wav`;
  const hostPath = path.join(hostDir, name);
  try {
    await fs.access(hostPath);
  } catch {
    await fs.mkdir(hostDir, { recursive: true });
    await fs.writeFile(hostPath, buildComfortNoiseWav({ sampleRate, db: level }), { mode: 0o644 });
  }
  return { hostPath, fsPath: path.join(fsDir, name), db: level };
}

/**
 * Loop a quiet comfort bed for the life of a FreeSWITCH call.
 * uuid_displace with mux mixes the file under the call audio so pauses are not digital silence.
 */
export function createComfortNoiseController({ fsUuid, eslApi, hostDir, fsDir, sampleRate = 16000, logger = console } = {}) {
  let timer = null;
  let active = false;
  let currentFsPath = null;

  const play = async () => {
    if (!active || !fsUuid || !eslApi || !currentFsPath) return;
    try {
      await eslApi(`uuid_displace ${fsUuid} start ${currentFsPath} 0 mux`);
    } catch (err) {
      logger?.warn?.(`[OtoVoice Comfort] uuid=${fsUuid} displace failed: ${err?.message || err}`);
    }
  };

  return {
    async start({ db = -38 } = {}) {
      if (!fsUuid || !eslApi || active) return;
      const file = await ensureComfortNoiseFile({ hostDir, fsDir, sampleRate, db });
      currentFsPath = file.fsPath;
      active = true;
      await play();
      timer = setInterval(() => { play(); }, (LOOP_SECONDS - 0.4) * 1000);
      if (typeof timer.unref === "function") timer.unref();
    },
    async stop() {
      active = false;
      if (timer) clearInterval(timer);
      timer = null;
      if (fsUuid && eslApi) {
        try { await eslApi(`uuid_displace ${fsUuid} stop`); } catch {}
      }
    },
  };
}
