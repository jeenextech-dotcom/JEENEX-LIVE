import {Router, type NextFunction, type Request, type Response} from 'express';
import {z} from 'zod';
import {requireFirebaseAuth} from '../../middleware/firebaseAuth.js';
import {validateRequest} from '../../middleware/validateRequest.js';
import {
  getOrCreateFirestoreUserProfile,
  updateFirestoreUserProfile,
} from '../../services/firestoreUserService.js';
import {sendSuccess} from '../../utils/response.js';

const updateUserProfileSchema = z
  .object({
    displayName: z
      .string()
      .trim()
      .min(1, 'displayName must be at least 1 character.')
      .max(100, 'displayName must be 100 characters or fewer.'),
    photoURL: z
      .union([
        z
          .string()
          .trim()
          .max(1000)
          .url('photoURL must be a valid URL.')
          .refine(
            (url) => url.startsWith('http://') || url.startsWith('https://'),
            'photoURL must use http:// or https://.'
          ),
        z.literal(''),
        z.null(),
      ])
      .optional(),
  })
  .strict();

const userRouter = Router();

userRouter.get(
  '/profile',
  requireFirebaseAuth,
  async (req: Request, res: Response, next: NextFunction) => {
  try {
    const profile = await getOrCreateFirestoreUserProfile(req.authUser!);
    sendSuccess(req, res, {profile});
  } catch (error) {
    next(error);
  }
});

userRouter.put(
  '/profile',
  requireFirebaseAuth,
  validateRequest({body: updateUserProfileSchema}),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = req.body as z.infer<typeof updateUserProfileSchema>;
      const profile = await updateFirestoreUserProfile(req.authUser!, {
        displayName: body.displayName,
        photoURL: body.photoURL === '' ? null : body.photoURL,
      });
      sendSuccess(req, res, {profile});
    } catch (error) {
      next(error);
    }
  }
);

export {userRouter};
