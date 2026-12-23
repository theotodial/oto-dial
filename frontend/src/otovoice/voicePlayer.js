function isMobileUa() {
  return /iPhone|iPad|iPod|Android/i.test(navigator.userAgent || "");
}

export function createVoicePlayer({ onFirstAudio, onQueueEmpty } = {}) {
  let ctx = null;
  let queue = [];
  let playing = false;
  let stopped = false;
  let chunkIndex = 0;
  let currentSource = null;
  let htmlAudio = null;

  const ensureCtx = async () => {
    if (!ctx || ctx.state === "closed") {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (ctx.state === "suspended") await ctx.resume();
    return ctx;
  };

  const logPlayback = (payload) => {
    console.log(`[Playback] chunkIndex=${payload.chunkIndex} durationMs=${payload.durationMs} ended=${payload.ended}`);
  };

  const finishItem = (item, ended) => {
    const durationMs = Math.max(0, Date.now() - (item.startedAt || Date.now()));
    logPlayback({
      chunkIndex: `${item.index}/${item.total || queue.length + 1}`,
      durationMs,
      ended: ended ? "true" : "aborted",
    });
  };

  const playHtmlFallback = (bytes, mime, item) =>
    new Promise((resolve) => {
      const blob = new Blob([bytes], { type: mime || "audio/mpeg" });
      const audio = new Audio(URL.createObjectURL(blob));
      htmlAudio = audio;
      const done = (ended) => {
        audio.onended = null;
        audio.onerror = null;
        finishItem(item, ended);
        resolve();
      };
      audio.onended = () => done(true);
      audio.onerror = () => done(false);
      audio.play().catch(async () => {
        try {
          await ensureCtx();
          audio.play().catch(() => done(false));
        } catch {
          done(false);
        }
      });
    });

  const playBytes = async (bytes, mime, item) => {
    item.startedAt = Date.now();
    onFirstAudio?.(item.startedAt);
    try {
      const audioCtx = await ensureCtx();
      const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      const decoded = await audioCtx.decodeAudioData(copy);
      if (stopped) {
        finishItem(item, false);
        return;
      }
      await new Promise((resolve) => {
        const source = audioCtx.createBufferSource();
        currentSource = source;
        source.buffer = decoded;
        source.connect(audioCtx.destination);
        source.onended = () => {
          currentSource = null;
          finishItem(item, !stopped);
          resolve();
        };
        source.start();
      });
    } catch {
      await playHtmlFallback(bytes, mime, item);
    }
  };

  const pump = async () => {
    if (playing) return;
    playing = true;
    while (queue.length && !stopped) {
      const item = queue.shift();
      chunkIndex += 1;
      item.index = chunkIndex;
      item.total = chunkIndex + queue.length;
      if (item.kind === "speech") {
        await new Promise((resolve) => {
          if (!window.speechSynthesis || !item.text) {
            resolve();
            return;
          }
          const utt = new window.SpeechSynthesisUtterance(item.text);
          utt.onend = resolve;
          utt.onerror = resolve;
          window.speechSynthesis.speak(utt);
        });
        continue;
      }
      let bytes = item.bytes;
      if (!bytes && item.base64) {
        const binary = atob(item.base64);
        bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      }
      if (item.kind === "stream") {
        if (!item.done) {
          queue.unshift(item);
          playing = false;
          item.waitPump = pump;
          return;
        }
        const total = (item.chunks || []).reduce((n, c) => n + c.length, 0);
        bytes = new Uint8Array(total);
        let offset = 0;
        for (const c of item.chunks || []) {
          bytes.set(c, offset);
          offset += c.length;
        }
      }
      if (bytes?.length) await playBytes(bytes, item.mime, item);
    }
    playing = false;
    if (!stopped && !queue.length) onQueueEmpty?.();
  };

  return {
    unlock: () => ensureCtx().catch(() => {}),
    enqueue(item) {
      if (!item) return;
      stopped = false;
      queue.push(item);
      pump();
    },
    notifyStreamDone(item) {
      if (!item) return;
      item.done = true;
      if (typeof item.waitPump === "function") item.waitPump();
      else pump();
    },
    isPlaying() {
      return playing || queue.length > 0;
    },
    stop(reason = "aborted") {
      stopped = true;
      queue = [];
      try { currentSource?.stop(); } catch {}
      currentSource = null;
      if (htmlAudio) {
        try { htmlAudio.pause(); } catch {}
        htmlAudio = null;
      }
      if (window.speechSynthesis) window.speechSynthesis.cancel();
      playing = false;
      console.log(`[Playback] chunkIndex=${chunkIndex} durationMs=0 ended=${reason === "ended" ? "true" : "aborted"}`);
    },
    mobile: isMobileUa(),
  };
}

export function bargeInProfile(level = "normal") {
  if (level === "low") return { bargeMs: 560, bargeThreshold: 0.058 };
  if (level === "high") return { bargeMs: 320, bargeThreshold: 0.032 };
  return { bargeMs: 420, bargeThreshold: 0.044 };
}

export function defaultBargeLevel() {
  return /iPhone|iPad|iPod|Android/i.test(typeof navigator === "undefined" ? "" : navigator.userAgent || "") ? "low" : "normal";
}
