import {Router, type NextFunction, type Request, type Response} from 'express';
import {getEnv} from '../../config/env.js';
import {getFirebaseAdminStatus} from '../../config/firebaseAdmin.js';
import {checkDatabaseHealth} from '../../db/pool.js';
import {triggerInstagramSchedulerWakeCatchUp} from '../../services/publishing/backgroundScheduler.js';
import {sendSuccess} from '../../utils/response.js';

const healthRouter = Router();

healthRouter.get('/health', async (req: Request, res: Response, next: NextFunction) => {
  try {
    triggerInstagramSchedulerWakeCatchUp('health_ping');
    const env = getEnv();
    const database = await checkDatabaseHealth();
    const firebase = getFirebaseAdminStatus();
    const isDegraded = database.status === 'disconnected';
    const httpStatus = isDegraded ? 503 : 200;

    sendSuccess(
      req,
      res,
      {
        status: isDegraded ? 'degraded' : 'ok',
        api: 'ok',
        database,
        firebase: {
          configured: firebase.configured,
          authReady: firebase.authReady,
          firestoreReady: firebase.firestoreReady,
        },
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
