/*
 * mod_ov_stream
 * Copyright (C) 2026 AMSOFTSWITCH LTD
 *
 * Licensed under the GNU Affero General Public License v3.0 only.
 * See LICENSE and LICENSE_EXCEPTION for licensing terms.
 */

#ifndef AUDIO_STREAMER_GLUE_H
#define AUDIO_STREAMER_GLUE_H
#include "mod_ov_stream.h"

int ovs_validate_ws_uri(const char* url, char *wsUri);
switch_status_t ovs_is_valid_utf8(const char *str);
switch_status_t ovs_session_send_text(switch_core_session_t *session, char* text);
switch_status_t ovs_session_pauseresume(switch_core_session_t *session, int pause);
switch_status_t ovs_session_init(switch_core_session_t *session, responseHandler_t responseHandler,
    uint32_t samples_per_second, char *wsUri, int sampling, int channels, char* metadata, void **ppUserData);
switch_bool_t ovs_frame(switch_media_bug_t *bug);
switch_status_t ovs_session_cleanup(switch_core_session_t *session, char* text, int channelIsClosing);
void ovs_session_discard(void *userData);
switch_bool_t ovs_write_replace(switch_media_bug_t *bug);

#endif //AUDIO_STREAMER_GLUE_H
