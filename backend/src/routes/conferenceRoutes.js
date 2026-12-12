import express from 'express';
import { conferenceService, ConferenceError } from '../services/conferenceService.js';

const ID_REGEX = /^otodial_conf_[a-f0-9]{24}_[a-f0-9]{4,16}$/;

export function createConferenceRouter(service = conferenceService) {
  const router = express.Router();

  router.use((req, res, next) => {
    if (!req.userId) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }
    next();
  });

  router.get('/active', async (req, res) => {
    try {
      const conf = service.getActiveConference(req.userId);
      res.json({ success: true, conference: conf });
    } catch (err) {
      handleError(err, res);
    }
  });

  router.post('/', async (req, res) => {
    try {
      const { callId, name } = req.body || {};
      const conf = await service.createOrMergeConference(req.userId, { callId, name });
      res.json({ success: true, conference: conf });
    } catch (err) {
      handleError(err, res);
    }
  });

  router.post('/:id/participants', async (req, res) => {
    try {
      const { id } = req.params;
      if (!ID_REGEX.test(id)) {
        return res.status(400).json({ success: false, error: 'Invalid conference ID', code: 'invalid_id' });
      }
      const { to, callerId } = req.body || {};
      const result = await service.addParticipant(req.userId, id, { to, callerId });
      res.json({ success: true, ...result });
    } catch (err) {
      handleError(err, res);
    }
  });

  router.get('/:id/participants', async (req, res) => {
    try {
      const { id } = req.params;
      if (!ID_REGEX.test(id)) {
        return res.status(400).json({ success: false, error: 'Invalid conference ID', code: 'invalid_id' });
      }
      const result = await service.listParticipants(req.userId, id);
      res.json({ success: true, ...result });
    } catch (err) {
      handleError(err, res);
    }
  });

  router.post('/:id/participants/:memberId/:action', async (req, res) => {
    try {
      const { id, memberId, action } = req.params;
      if (!ID_REGEX.test(id)) {
        return res.status(400).json({ success: false, error: 'Invalid conference ID', code: 'invalid_id' });
      }
      const result = await service.controlParticipant(req.userId, id, memberId, action);
      res.json({ success: true, ...result });
    } catch (err) {
      handleError(err, res);
    }
  });

  router.delete('/:id', async (req, res) => {
    try {
      const { id } = req.params;
      if (!ID_REGEX.test(id)) {
        return res.status(400).json({ success: false, error: 'Invalid conference ID', code: 'invalid_id' });
      }
      const result = await service.endConference(req.userId, id);
      res.json({ success: true, ...result });
    } catch (err) {
      handleError(err, res);
    }
  });

  function handleError(err, res) {
    if (err instanceof ConferenceError) {
      return res.status(err.httpStatus).json({
        success: false,
        error: err.message,
        code: err.code
      });
    }
    console.error('Conference route error:', err);
    res.status(500).json({ success: false, error: 'Conference request failed' });
  }

  return router;
}

export default createConferenceRouter();
