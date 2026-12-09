import {Router} from 'express';
import {healthRouter} from './health.js';
import {statusRouter} from './status.js';

const v1Router = Router();

v1Router.use(healthRouter);
v1Router.use(statusRouter);

export {v1Router};
