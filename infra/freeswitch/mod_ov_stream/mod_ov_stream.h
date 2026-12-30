/*
 * mod_ov_stream
 * Copyright (C) 2026 AMSOFTSWITCH LTD
 *
 * Licensed under the GNU Affero General Public License v3.0 only.
 * See LICENSE and LICENSE_EXCEPTION for licensing terms.
 */

#ifndef MOD_AUDIO_STREAM_H
#define MOD_AUDIO_STREAM_H

#include <switch.h>
#include <speex/speex_resampler.h>

#define MY_BUG_NAME "ov_stream"
#define MY_STREAM_CONTEXT "ov_stream_context"
#define MAX_SESSION_ID (256)
#define MAX_WS_URI (4096)
#define MAX_METADATA_LEN (8192)

#define EVENT_CONNECT           "mod_ov_stream::connect"
#define EVENT_DISCONNECT        "mod_ov_stream::disconnect"
#define EVENT_ERROR             "mod_ov_stream::error"
#define EVENT_JSON              "mod_ov_stream::json"
#define EVENT_PLAY              "mod_ov_stream::play"

typedef void (*responseHandler_t)(switch_core_session_t* session, const char* eventName, const char* json);

struct private_data {
    switch_mutex_t *mutex;
    char sessionId[MAX_SESSION_ID];
    SpeexResamplerState *resampler;
    responseHandler_t responseHandler;
    void *pAudioStreamer;
    char ws_uri[MAX_WS_URI];
    int sampling;
    int channels;
    int audio_paused:1;
    int close_requested;
    int cleanup_started:1;
    switch_buffer_t *sbuffer;
    int rtp_packets;
};

typedef struct private_data private_t;

typedef enum {
    STREAM_STATE_IDLE = 0,
    STREAM_STATE_STARTING,
    STREAM_STATE_ACTIVE,
    STREAM_STATE_PAUSED,
    STREAM_STATE_STOPPING
} stream_state_t;

typedef struct stream_context {
    switch_mutex_t *mutex;
    stream_state_t state;
    switch_media_bug_t *bug;
    int startup_failed;
} stream_context_t;

enum notifyEvent_t {
    CONNECT_SUCCESS,
    CONNECT_ERROR,
    CONNECTION_DROPPED,
    MESSAGE
};

#endif //MOD_AUDIO_STREAM_H
