# mod_ov_stream (Otodial build of mod_audio_stream)

Source of the FreeSWITCH module used by OTO Voice AI phone calls (`backend/src/services/otovoice/phone/fsPhone.js`).
It is the public mod_audio_stream (https://github.com/amigniter/mod_audio_stream, AGPL-3.0 + FreeSWITCH linking
exception, see LICENSE / LICENSE_EXCEPTION), renamed so it can't collide with a stock mod_audio_stream, plus return audio:

- WebSocket text `{"type":"ovAudio","data":"<base64 PCM16 LE mono at the stream rate>"}` queues agent audio; it replaces the
  channel's outgoing frames (SMBF_WRITE_REPLACE) with a ~100 ms jitter prebuffer (linear resample if rates differ, 30 s cap).
- `{"type":"ovClear"}` flushes queued audio (barge-in).
- API: `uuid_ov_stream <uuid> start <ws-url> mono 8000` / `uuid_ov_stream <uuid> stop`; events `mod_ov_stream::*`.
- The channel must be writing frames (the dialplan plays `silence_stream://-1`).

## Build (same toolchain as the running FreeSWITCH 1.11 image)

Built in the `mas-builder` container on the VPS (debian:trixie, FreeSWITCH headers in /usr/local/freeswitch, PIC libevent in
/opt/evpic). cmake + make, then relink so libevent is static and symbols stay private:

    c++ -fPIC -O3 -DNDEBUG -s -Wl,-Bsymbolic -Wl,--exclude-libs,ALL -shared -Wl,-soname,mod_ov_stream.so -o mod_ov_stream.so \
      CMakeFiles/mod_ov_stream.dir/mod_ov_stream.c.o CMakeFiles/mod_ov_stream.dir/audio_streamer_glue.cpp.o \
      CMakeFiles/mod_ov_stream.dir/base64.cpp.o -lpthread libs/libwsc/libwsc.a /usr/local/freeswitch/lib/libfreeswitch.so \
      /opt/evpic/lib/libevent.a /opt/evpic/lib/libevent_pthreads.a /usr/lib/x86_64-linux-gnu/libz.so

Deployed binary: /opt/freeswitch-lab/data/otovoice/mod/mod_ov_stream.so (FreeSWITCH path /var/lib/freeswitch/otovoice/mod/),
loaded at runtime by the backend with `load <path>` (no FreeSWITCH restart). sha256 2d737697b7dd78c6b5aa3d1a9f1f6ccb8ab324187bc2e47eb2a74003ae63186d.
