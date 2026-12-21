import { promises as fs } from "fs";
import { tmpdir } from "os";
import { join } from "path";

export async function executeTransferCall({
  destination = "",
  mode = "cold",
  context_summary = "",
  fsUuid = null,
  eslApi = null,
  synthesizeFn = null,
  testMode = true,
} = {}) {
  if (!destination || String(destination).trim() === "") {
    return { ok: false, error: "Destination is required" };
  }
  const transferMode = mode === "warm" ? "warm" : "cold";
  const dest = String(destination);

  if (testMode || !fsUuid || !eslApi) {
    const simulatedEsl =
      transferMode === "warm"
        ? [
            `uuid_broadcast ${fsUuid || "<uuid>"} tone_stream://%(2000,4000,440,480) aleg`,
            `originate {origination_caller_id_number=otovoice}sofia/gateway/telnyx/${dest} &park()`,
            `uuid_broadcast <rep-uuid> /tmp/otovoice-whisper-<ts>.mp3 aleg`,
            `uuid_bridge ${fsUuid || "<uuid>"} <rep-uuid>`,
          ]
        : [`uuid_transfer ${fsUuid || "<uuid>"} ${dest} XML otovoice`];

    return {
      ok: true,
      mode: "mock",
      transferMode,
      destination: dest,
      context_summary,
      simulatedEsl,
      message: `Simulated ${transferMode} transfer to ${dest}`,
    };
  }

  if (transferMode === "cold") {
    await eslApi(`uuid_transfer ${fsUuid} ${dest} XML otovoice`);
    return { ok: true, mode: "live", transferMode: "cold", destination: dest };
  }

  await eslApi(
    `uuid_broadcast ${fsUuid} tone_stream://%(2000,4000,440,480) aleg`
  );

  let whisperPath = null;
  if (synthesizeFn) {
    const ttsRes = await synthesizeFn(context_summary, "en-US-AriaNeural");
    const audioBase64 = typeof ttsRes === "string" ? ttsRes : ttsRes?.audioBase64;
    if (audioBase64) {
      const ts = Date.now();
      whisperPath = join(tmpdir(), `otovoice-whisper-${ts}.mp3`);
      await fs.writeFile(whisperPath, Buffer.from(audioBase64, "base64"));
    }
  }

  const originateResp = await eslApi(
    `originate {origination_caller_id_number=otovoice}sofia/gateway/telnyx/${dest} &park()`
  );
  const repUuidMatch = String(originateResp || "").match(/\+OK\s+([^\s]+)/);
  const repUuid = repUuidMatch ? repUuidMatch[1] : null;

  if (whisperPath && repUuid) {
    await eslApi(`uuid_broadcast ${repUuid} ${whisperPath} aleg`);
  }
  if (repUuid) {
    await eslApi(`uuid_bridge ${fsUuid} ${repUuid}`);
  }

  return {
    ok: true,
    mode: "live",
    transferMode: "warm",
    destination: dest,
    repUuid,
  };
}

export async function executeSendDtmf({
  digits = "",
  fsUuid = null,
  eslApi = null,
  testMode = true,
} = {}) {
  if (!/^[0-9*#wW]+$/.test(digits)) {
    return { ok: false, error: "Invalid DTMF digits" };
  }

  if (testMode || !fsUuid || !eslApi) {
    return {
      ok: true,
      mode: "mock",
      digits,
      simulatedEsl: `uuid_send_dtmf ${fsUuid || "<uuid>"} ${digits}`,
    };
  }

  await eslApi(`uuid_send_dtmf ${fsUuid} ${digits}`);
  return { ok: true, mode: "live", digits };
}

export async function executeVoicemailAction({
  action = "hangup",
  message = "",
  audioUrl = "",
  voice = "en-US-AriaNeural",
  fsUuid = null,
  eslApi = null,
  synthesizeFn = null,
  testMode = true,
} = {}) {
  if (testMode || !fsUuid || !eslApi) {
    return {
      ok: true,
      mode: "mock",
      action,
      fsUuid,
      message: `Simulated voicemail action: ${action}`,
    };
  }

  if (action === "leave_audio") {
    await eslApi(`uuid_broadcast ${fsUuid} ${audioUrl} aleg`);
    await eslApi(`uuid_kill ${fsUuid}`);
    return { ok: true, mode: "live", action: "leave_audio" };
  }

  if (action === "leave_tts") {
    let whisperPath = null;
    if (synthesizeFn) {
      const ttsRes = await synthesizeFn(message, voice);
      const audioBase64 = typeof ttsRes === "string" ? ttsRes : ttsRes?.audioBase64;
      if (audioBase64) {
        const ts = Date.now();
        whisperPath = join(tmpdir(), `otovoice-vm-${ts}.mp3`);
        await fs.writeFile(whisperPath, Buffer.from(audioBase64, "base64"));
      }
    }
    if (whisperPath) {
      await eslApi(`uuid_broadcast ${fsUuid} ${whisperPath} aleg`);
    }
    await eslApi(`uuid_kill ${fsUuid}`);
    return { ok: true, mode: "live", action: "leave_tts" };
  }

  await eslApi(`uuid_kill ${fsUuid}`);
  return { ok: true, mode: "live", action: "hangup" };
}
