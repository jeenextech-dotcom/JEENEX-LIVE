import {Router} from 'express';
import {getEnv} from '../../config/env.js';
import {checkDatabaseHealth} from '../../db/pool.js';
import {sendSuccess} from '../../utils/response.js';

const healthRouter = Router();

healthRouter.get('/health', async (req, res, next) => {
  try {
    const env = getEnv();
    const database = await checkDatabaseHealth();
    const isDegraded = database.status === 'disconnected';
    const httpStatus = isDegraded ? 503 : 200;

    sendSuccess(
      req,
      res,
      {
        status: isDegraded ? 'degraded' : 'ok',
        api: 'ok',
        database,
        timestamp: new Date().toISOString(),
        version: env.API_VERSION,
      },
      httpStatus
    );
  } catch (error) {
    next(error);
  }
});

export {healthRouter};
