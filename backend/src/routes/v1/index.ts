import {Router} from 'express';
import {authRouter} from './auth.js';
import {healthRouter} from './health.js';
import {liveRouter} from './live.js';
import {platformsRouter} from './platforms.js';
import {publishRouter} from './publish.js';
import {statusRouter} from './status.js';
import {userRouter} from './user.js';

const v1Router = Router();

v1Router.use(healthRouter);
v1Router.use(statusRouter);
v1Router.use('/auth', authRouter);
v1Router.use('/user', userRouter);
v1Router.use('/platforms', platformsRouter);
v1Router.use('/publishing', publishRouter);
v1Router.use('/live', liveRouter);

export {v1Router};
