import {Router} from 'express';
import {authRouter} from './auth.js';
import {healthRouter} from './health.js';
import {statusRouter} from './status.js';
import {userRouter} from './user.js';

const v1Router = Router();

v1Router.use(healthRouter);
v1Router.use(statusRouter);
v1Router.use('/auth', authRouter);
v1Router.use('/user', userRouter);

export {v1Router};
