import {Router, type Request, type Response} from 'express';
import {requireFirebaseAuth} from '../../middleware/firebaseAuth.js';
import {sendSuccess} from '../../utils/response.js';

const authRouter = Router();

authRouter.get('/me', requireFirebaseAuth, (req: Request, res: Response) => {
  const user = req.authUser!;
  sendSuccess(req, res, {
    uid: user.uid,
    email: user.email,
    emailVerified: user.emailVerified,
    displayName: user.name,
    photoURL: user.picture,
  });
});

export {authRouter};
